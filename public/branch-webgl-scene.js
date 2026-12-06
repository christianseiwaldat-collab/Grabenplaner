(function (root, factory) {
  'use strict';
  const common = typeof module === 'object' && module.exports;
  const scene = factory(common ? require('./branch-webgl-plotter') : root.GrabenplanerBranchPlotter,
    common ? require('./branch-webgl-materials') : root.GrabenplanerBranchMaterials,
    common ? require('./branch-webgl-site') : root.GrabenplanerBranchSite);
  if (common) module.exports = scene;
  else root.GrabenplanerBranchScene = scene;
}(globalThis, function (Plotter, Materials, Site) {
  'use strict';

  const { buildingFootprint, dimensions, tenancy, shopEntrance: entrance, staffEntrance, walkway, sunOffset } = Site;
  const jamb = .055;
  const assumptions = Object.freeze({
    status: 'owner_exterior_dimensions', scaleVerified: true, interiorLayoutVerified: false, heightVerified: false,
    provisionalHeight: dimensions.height, clearCeilingHeight: dimensions.ceiling,
    location: 'Grabenweg 2, Innsbruck', branch: '18', tenancySource: tenancy.source,
  });
  const colors = {
    base: [.57, .569, .541], plaster: [.77, .776, .751], trim: [.69, .709, .710], dark: [.233, .253, .257],
    red: [.61, .058, .084], blue: [.24, .315, .40], green: [.49, .642, .30], partition: [.70, .696, .665],
  };

  function clipDepth(polygon, z, side) {
    const result = [];
    for (let i = 0; i < polygon.length; i++) {
      const a = polygon[i], b = polygon[(i + 1) % polygon.length];
      const inside = side * (a[1] - z) >= 0;
      if (inside) result.push(a);
      if (inside !== (side * (b[1] - z) >= 0)) {
        const ratio = (z - a[1]) / (b[1] - a[1]);
        result.push([a[0] + (b[0] - a[0]) * ratio, z]);
      }
    }
    return result;
  }

  const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  // Clipping on a line that runs along an existing wall leaves repeated points and a zero-width spur.
  function tidy(polygon) {
    let points = polygon.slice();
    for (let changed = true; changed && points.length > 3;) {
      changed = false;
      for (let i = 0; i < points.length && points.length > 3; i++) {
        const a = points[(i + points.length - 1) % points.length], b = points[i], c = points[(i + 1) % points.length];
        if (Math.abs(cross(a, b, c)) < 1e-9) { points.splice(i, 1); changed = true; i--; }
      }
    }
    return points;
  }
  const footprint = tidy(clipDepth(buildingFootprint, tenancy.shopEnd, -1));
  const neighborFootprint = tidy(clipDepth(buildingFootprint, tenancy.shopEnd, 1));
  const [partitionStart, partitionEnd] = footprint.filter(point => point[1] === tenancy.shopEnd).sort((a, b) => a[0] - b[0]);
  const partition = Object.freeze({ from: partitionStart, to: partitionEnd, thickness: tenancy.thickness, height: dimensions.ceiling });

  function contains(x, z, polygon = footprint) {
    let inside = false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
      const a = polygon[i], b = polygon[j];
      if ((a[1] > z) !== (b[1] > z) && x < (b[0] - a[0]) * (z - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
    }
    return inside;
  }

  function triangulate(polygon) {
    const area = polygon.reduce((sum, point, i) => {
      const next = polygon[(i + 1) % polygon.length];
      return sum + point[0] * next[1] - next[0] * point[1];
    }, 0);
    const ids = polygon.map((_, i) => i);
    if (area < 0) ids.reverse();
    const triangles = [];
    while (ids.length > 3) {
      let found = false;
      for (let i = 0; i < ids.length; i++) {
        const a = ids[(i + ids.length - 1) % ids.length], b = ids[i], c = ids[(i + 1) % ids.length];
        if (cross(polygon[a], polygon[b], polygon[c]) <= 1e-8) continue;
        const enclosed = ids.some(k => ![a, b, c].includes(k) &&
          cross(polygon[a], polygon[b], polygon[k]) >= -1e-8 &&
          cross(polygon[b], polygon[c], polygon[k]) >= -1e-8 &&
          cross(polygon[c], polygon[a], polygon[k]) >= -1e-8);
        if (enclosed) continue;
        triangles.push([a, b, c]);
        ids.splice(i, 1);
        found = true;
        break;
      }
      if (!found) throw Error('Invalid branch footprint');
    }
    triangles.push(ids);
    return triangles;
  }

  const rectangle = (x, z, w, d) => [[x, z], [x + w, z], [x + w, z + d], [x, z + d]];
  const at = ([x, z], y) => [x, y, z];
  const mix = (a, b, fraction) => a.map((value, axis) => value + (b[axis] - value) * fraction);
  const shifted = (point, direction, distance) => point.map((value, axis) => value + direction[axis] * distance);
  const edgeNormal = (a, b) => {
    const x = b[0] - a[0], z = b[1] - a[1], span = Math.hypot(x, z);
    return [z / span, -x / span];
  };
  // The FineArt corner sits east of the sales counter; the showcases photographed by the owner
  // occupy the north wall beside the tripod wall.
  // The owner's sketch of 6 December 2026 puts both plotters into the Fotowelt behind the sales wall.
  const plotters = [{ x: 26.4, z: 6.66, art: 'fine-art-colour' }, { x: 28.24, z: 6.66, art: 'fine-art-mono' }];
  // Gondola between the hardware floor and the Fotowelt: two runs with a passage, base decks on the north side.
  const salesWall = Object.freeze({
    z: 4.9, thickness: .28, height: 3.15, segments: Object.freeze([[20.98, 23.75], [25.17, 36.23]].map(Object.freeze)),
    decks: Object.freeze([[20.98, 23.75], [25.17, 31.86]].map(Object.freeze)), deckDepth: .45, deckHeight: .15,
  });
  const doorWhite = [.92, .925, .915], frostedGlass = [.63, .77, .91], indoorAlpha = .995;
  // Indoor colours are lit by the cool shade light (.63, .70, .79); `warm` pre-balances a colour so white paint reads white.
  const indoorLight = [.63, .70, .79];
  const warm = (tint, level = .93) => tint.map((value, i) => i < 3 ? value * level / indoorLight[i] : value);

  function createStaffDoor(box) {
    const [cx, z] = staffEntrance.center, bottom = .022, thickness = .05;
    const width = staffEntrance.width - 2 * jamb - .012, height = staffEntrance.height - jamb - .007;
    const hinge = [cx + staffEntrance.width / 2 - jamb - .006, z - .04];
    const latchX = hinge[0] - width, tip = [latchX, hinge[1]];
    const rest = [], steel = [.56, .58, .58], frame = doorWhite, front = hinge[1] - thickness / 2;
    // White aluminium leaf with two panes of blue-tinted textured glass, as photographed inside.
    box(latchX, bottom, front, .1, height - bottom, thickness, frame, rest);
    box(latchX + width - .1, bottom, front, .1, height - bottom, thickness, frame, rest);
    for (const [y, h] of [[bottom, .15], [.98, .12], [height - .1, .1]]) box(latchX + .1, y, front, width - .2, h, thickness, frame, rest);
    for (const [y0, y1] of [[bottom + .15, .98], [1.1, height - .1]]) {
      box(latchX + .1, y0, hinge[1] - .008, width - .2, y1 - y0, .016, frostedGlass, rest);
    }
    for (const side of [-1, 1]) {
      const face = hinge[1] + side * thickness / 2;
      box(latchX + .095, .93, face + Math.min(0, side * .012), .058, .18, .012, steel, rest);
      box(latchX + .107, 1.05, face + Math.min(0, side * .055), .033, .027, .055, steel, rest);
      box(latchX + .108, 1.049, face + side * .056 - .011, .14, .029, .022, steel, rest);
    }
    const vertices = new Float32Array(rest);
    let angle = 0, target = 0;
    function swing(next) {
      const c = Math.cos(next), s = Math.sin(next);
      angle = next;
      tip[0] = hinge[0] - width * c;
      tip[1] = hinge[1] - width * s;
      for (let i = 0; i < vertices.length; i += 7) {
        const dx = rest[i] - hinge[0], dz = rest[i + 2] - hinge[1];
        vertices[i] = hinge[0] + dx * c - dz * s;
        vertices[i + 2] = hinge[1] + dx * s + dz * c;
      }
    }
    function reachable(player) {
      return distanceToSegment(player.x, player.z, hinge, tip) < 1.85;
    }
    return {
      id: 'staff', name: 'Personaltür', swingText: 'nach außen', closed: [-1, 0], opens: [0, -1], labels: [],
      hinge, tip, width, height, vertices, reachable,
      get moving() { return angle !== target; },
      get opening() { return target > 0; },
      toggle(player) {
        if (!reachable(player)) return false;
        target = target === 0 ? Math.PI / 2 : 0;
        return true;
      },
      // Restores a remembered state without animating the leaf.
      snap(open) {
        target = open ? Math.PI / 2 : 0;
        swing(target);
      },
      blocks(x, z, radius) { return distanceToSegment(x, z, hinge, tip) < radius + thickness / 2; },
      advance(seconds, player) {
        if (angle === target || seconds <= 0) return false;
        const remaining = target - angle, step = Math.min(seconds, .05) * 2.1;
        const next = Math.abs(remaining) <= step ? target : angle + Math.sign(remaining) * step;
        const c = Math.cos(next), s = Math.sin(next);
        const end = [hinge[0] - width * c, hinge[1] - width * s];
        // The leaf waits if a walker is standing in its swing.
        if (player && distanceToSegment(player.x, player.z, hinge, end) < .25 + thickness / 2) return false;
        swing(next);
        return true;
      },
    };
  }

  // WC block and cellar stair south of the staff door, drawn by the owner on the Tab floor plan (December 2026):
  // stair on the west, then two mirrored WC units of a WC and a hand-basin lobby entered from the east.
  // The new south wall (owner sketch, 6 December 2026) shortens the WC rooms; the cellar stair keeps its
  // length and runs on beneath the wall to its landing (`stairEnd`).
  const washroomEnd = tenancy.shopEnd - tenancy.thickness;
  const washroom = Object.freeze({
    x0: 13.70, x1: 18.66, z0: 5.10, z1: washroomEnd, split: Math.round((5.22 + washroomEnd) / 2 * 100) / 100,
    stairWall: 15.31, wcWall: 16.94, outer: .12, inner: .10, stairHead: 5.62, steps: 17, rise: .171, tread: .27, stairEnd: 11.16,
  });
  const washroomDoors = Object.freeze([
    { id: 'cellar', name: 'Kellertür', opening: [14.00, 15.06], wall: 'north', hinge: [15.06 - jamb - .006, washroom.z0 - .035],
      closed: [-1, 0], opens: [0, -1], height: 2.05, outward: true, art: 'poster-digitalisieren', artFace: 1, artBottom: .58, artShift: .09 },
    { id: 'lobby-north', name: 'WC-Vorraum', opening: [5.30, 6.30], wall: 'east', hinge: [18.57, 5.30 + jamb + .006],
      closed: [0, 1], opens: [-1, 0], height: 2.05, art: 'door-print-cliff', artFace: -1, artBottom: .07 },
    { id: 'lobby-south', name: 'WC-Vorraum', opening: [washroomEnd - 1.1, washroomEnd - .1], wall: 'east', hinge: [18.57, washroomEnd - .1 - jamb - .006],
      closed: [0, -1], opens: [-1, 0], height: 2.05 },
    { id: 'wc-north', name: 'WC', opening: [5.34, 6.20], wall: 'wc', hinge: [16.915, 5.34 + jamb + .006],
      closed: [0, 1], opens: [-1, 0], height: 2.0, art: 'note-close-door', artFace: -1, artBottom: 1.4 },
    { id: 'wc-south', name: 'WC', opening: [washroomEnd - .96, washroomEnd - .1], wall: 'wc', hinge: [16.915, washroomEnd - .1 - jamb - .006],
      closed: [0, -1], opens: [-1, 0], height: 2.0, art: 'note-close-door', artFace: -1, artBottom: 1.4 },
  ].map(Object.freeze));

  // A hinged white leaf: geometry is built in the door's own frame (along the closed leaf, across its thickness)
  // and turned about the hinge towards `opens`. Printed artwork on a face turns with it.
  function createDoor(spec, box) {
    const { hinge, closed, opens } = spec, thickness = .045, bottom = .02;
    const width = spec.opening[1] - spec.opening[0] - 2 * jamb - .012, height = spec.height - jamb - .007;
    const turn = closed[0] * opens[1] - closed[1] * opens[0];
    const world = (s, t) => [hinge[0] + s * closed[0] + t * opens[0], hinge[1] + s * closed[1] + t * opens[1]];
    const local = [], steel = warm([.56, .58, .58, indoorAlpha]), white = warm([...doorWhite, indoorAlpha]);
    box(0, bottom, -thickness / 2, width, height - bottom, thickness, white, local);
    box(width - .02, bottom + .1, -thickness / 2 - .002, .02, height - bottom - .2, thickness + .004, warm([.86, .86, .85, indoorAlpha]), local);
    for (const side of [-1, 1]) {
      const face = side * thickness / 2;
      box(width - .1, .95, face + Math.min(0, side * .01), .045, .2, .01, steel, local);
      box(width - .092, 1.07, face + Math.min(0, side * .055), .028, .026, .055, steel, local);
      box(width - .23, 1.068, face + side * .055 - .01, .14, .028, .02, steel, local);
    }
    const rest = new Float32Array(local.length);
    for (let i = 0; i < local.length; i += 7) {
      const [x, z] = world(local[i], local[i + 2]);
      rest.set([x, local[i + 1], z, local[i + 3], local[i + 4], local[i + 5], local[i + 6]], i);
    }
    const labels = [];
    if (spec.art) {
      const [artWidth, artHeight] = Materials.facadeArt[spec.art].metres;
      // `artShift` moves a print towards the hinge, clear of the lever handle.
      const t = spec.artFace * (thickness / 2 + .003), mid = width / 2 - (spec.artShift ?? 0);
      // The print's left edge sits on the viewer's left, whichever way the leaf is hung.
      const bottomY = spec.artBottom, leftAlong = -spec.artFace * turn;
      const a = mid + leftAlong * artWidth / 2, b = mid - leftAlong * artWidth / 2;
      const corners = [[a, bottomY], [b, bottomY], [b, bottomY + artHeight], [a, bottomY + artHeight]];
      const uvs = [[0, 1], [1, 1], [1, 0], [0, 0]], values = [];
      for (const i of [0, 1, 2, 0, 2, 3]) {
        const [x, z] = world(corners[i][0], t);
        values.push(x, corners[i][1], z, ...uvs[i]);
      }
      labels.push({ text: spec.art, theme: spec.art, vertical: false, rest: new Float32Array(values), vertices: new Float32Array(values) });
    }
    const vertices = rest.slice(), tip = world(width, 0);
    let angle = 0, target = 0;
    const turnPoint = (target, source, offset, stride, c, s) => {
      for (let i = 0; i < source.length; i += stride) {
        const dx = source[i] - hinge[0], dz = source[i + 2] - hinge[1];
        target[i] = hinge[0] + dx * c - turn * dz * s;
        target[i + 2] = hinge[1] + turn * dx * s + dz * c;
      }
    };
    function swing(next) {
      const c = Math.cos(next), s = Math.sin(next);
      angle = next;
      tip[0] = hinge[0] + width * (closed[0] * c + opens[0] * s);
      tip[1] = hinge[1] + width * (closed[1] * c + opens[1] * s);
      turnPoint(vertices, rest, 0, 7, c, s);
      for (const label of labels) turnPoint(label.vertices, label.rest, 0, 5, c, s);
    }
    const reach = player => distanceToSegment(player.x, player.z, hinge, tip);
    return {
      id: spec.id, name: spec.name, hinge, tip, width, height, closed, opens, vertices, labels,
      swingText: spec.outward ? 'nach außen' : 'nach innen',
      reachable: player => reach(player) < 1.6, distance: reach,
      get moving() { return angle !== target; },
      get opening() { return target > 0; },
      toggle(player) {
        if (reach(player) >= 1.6) return false;
        target = target === 0 ? Math.PI / 2 : 0;
        return true;
      },
      snap(open) { target = open ? Math.PI / 2 : 0; swing(target); },
      blocks(x, z, radius) { return distanceToSegment(x, z, hinge, tip) < radius + thickness / 2; },
      advance(seconds, player) {
        if (angle === target || seconds <= 0) return false;
        const remaining = target - angle, step = Math.min(seconds, .05) * 2.1;
        const next = Math.abs(remaining) <= step ? target : angle + Math.sign(remaining) * step;
        const c = Math.cos(next), s = Math.sin(next);
        const end = [hinge[0] + width * (closed[0] * c + opens[0] * s), hinge[1] + width * (closed[1] * c + opens[1] * s)];
        if (player && distanceToSegment(player.x, player.z, hinge, end) < .25 + thickness / 2) return false;
        swing(next);
        return true;
      },
    };
  }

  function create() {
    // Static geometry; `movable` temporarily redirects these buckets for objects that can be pushed.
    let opaque = [], shadows = [], labels = [], surfaces = new Map();
    const glass = [], interiorGlass = [], obstacles = [], exteriorObstacles = [], walls = [], equipment = [], movables = [];
    const vertex = (bucket, point, tint) => bucket.push(...point, tint[0], tint[1], tint[2], tint[3] ?? 1);
    const triangle = (bucket, a, b, c, tint) => {
      for (const point of [a, b, c]) vertex(bucket, point, tint);
    };
    const quad = (bucket, a, b, c, d, tint) => {
      triangle(bucket, a, b, c, tint);
      triangle(bucket, a, c, d, tint);
    };
    const shade = (tint, strength) => tint.map((value, i) => i < 3 ? value * strength : value);
    const surface = (material, group, light = 1, paint) => {
      const key = [group, material, light, paint].join('/');
      if (!surfaces.has(key)) surfaces.set(key, { material, group, light, paint, vertices: [] });
      return surfaces.get(key).vertices;
    };
    function slopeLight(a, b, c, riseB, riseC) {
      const area = cross(a, b, c);
      const dx = (riseB * (c[1] - a[1]) - riseC * (b[1] - a[1])) / area;
      const dz = ((b[0] - a[0]) * riseC - (c[0] - a[0]) * riseB) / area;
      const direct = Math.max(0, (1 + dx * sunOffset[0] + dz * sunOffset[1]) / Math.hypot(1, dx, dz));
      // Batch similarly exposed banks together; level pavement has unit brightness.
      return Math.round((.32 + .68 * direct) * 24) / 24;
    }
    function ground(polygon, y, material, group = 'normal') {
      const graded = Array.isArray(y), size = Materials.surfaces[material].tileMetres;
      for (const triangle of triangulate(polygon)) {
        const [a, b, c] = triangle;
        const light = graded ? slopeLight(polygon[a], polygon[b], polygon[c], y[b] - y[a], y[c] - y[a]) : 1;
        const vertices = surface(material, group, light);
        for (const index of triangle) {
          const [x, z] = polygon[index];
          vertices.push(x, graded ? y[index] : y, z, x / size, z / size);
        }
      }
    }
    function texturedQuad(material, points, uv, group = 'normal') {
      const vertices = surface(material, group);
      for (const index of [0, 1, 2, 0, 2, 3]) vertices.push(...points[index], ...uv[index]);
    }
    function box(x, y, z, w, h, d, tint, bucket = opaque) {
      quad(bucket, [x, y, z], [x + w, y, z], [x + w, y + h, z], [x, y + h, z], tint);
      quad(bucket, [x + w, y, z + d], [x, y, z + d], [x, y + h, z + d], [x + w, y + h, z + d], shade(tint, .86));
      quad(bucket, [x, y, z + d], [x, y, z], [x, y + h, z], [x, y + h, z + d], shade(tint, .92));
      quad(bucket, [x + w, y, z], [x + w, y, z + d], [x + w, y + h, z + d], [x + w, y + h, z], shade(tint, .78));
      quad(bucket, [x, y + h, z], [x + w, y + h, z], [x + w, y + h, z + d], [x, y + h, z + d], shade(tint, 1.04));
    }
    function wall(a, b, tint, height, base = 0, collide = true, bucket = opaque) {
      quad(bucket, at(a, base), at(b, base), at(b, height), at(a, height), tint);
      if (collide) walls.push([a, b]);
    }
    function clad(a, b, material, top, bottom) {
      const tile = Materials.surfaces[material].tileMetres;
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]) / tile;
      texturedQuad(material, [at(a, bottom), at(b, bottom), at(b, top), at(a, top)],
        [[0, bottom / tile], [length, bottom / tile], [length, top / tile], [0, top / tile]]);
    }
    function shadow(x, z, w, d, y, opacity, yaw = 0) {
      const cx = x + w / 2, cz = z + d / 2, c = Math.cos(yaw), s = Math.sin(yaw);
      const project = ([px, pz]) => {
        const point = [cx + (px - cx) * c - (pz - cz) * s, cz + (px - cx) * s + (pz - cz) * c];
        return at(point, typeof y === 'function' ? y(point) : y);
      };
      const inner = rectangle(x, z, w, d).map(project);
      const outer = rectangle(x - .19, z - .19, w + .38, d + .38).map(project);
      const tint = [.055, .070, .087, opacity], transparent = [.055, .070, .087, 0];
      quad(shadows, ...inner, tint);
      for (let i = 0; i < 4; i++) {
        const next = (i + 1) % 4;
        for (const [point, color] of [[inner[i], tint], [outer[i], transparent], [outer[next], transparent],
          [inner[i], tint], [outer[next], transparent], [inner[next], tint]]) vertex(shadows, point, color);
      }
    }
    const label = (text, ...args) => {
      const [a, b, c, d, theme = 'dark', vertical = false] = args;
      labels.push({ text, points: [a, b, c, d], theme, vertical });
    };
    // The shop floor and the paving traced under the building leave the cellar stair open.
    const swap = polygon => polygon.map(([a, b]) => [b, a]);
    const clipX = (polygon, x, side) => swap(clipDepth(swap(polygon), x, side));
    const pit = { x0: washroom.x0 + washroom.outer, x1: washroom.stairWall - washroom.inner / 2, z0: washroom.stairHead, z1: washroom.z1 };
    const groundAround = (polygon, y, material, group) => {
      if (Array.isArray(y) || y < -.1 || y > .05 || !contains((pit.x0 + pit.x1) / 2, (pit.z0 + pit.z1) / 2, polygon)) {
        return ground(polygon, y, material, group);
      }
      const strip = clipX(clipX(polygon, pit.x0, 1), pit.x1, -1);
      for (const piece of [clipX(polygon, pit.x0, -1), clipX(polygon, pit.x1, 1), clipDepth(strip, pit.z0, -1), clipDepth(strip, pit.z1, 1)]) {
        if (piece.length >= 3) ground(piece, y, material, group);
      }
    };
    const mesh = {
      ground: groundAround, box, wall, shade, shadow, label, texturedQuad,
      vehicleBatch(material, paint) { return surface(material, 'vehicles', 1, paint); },
      obstacle(kind, minX, maxX, minZ, maxZ) { exteriorObstacles.push({ kind, minX, maxX, minZ, maxZ }); },
      tri: (a, b, c, color) => triangle(opaque, a, b, c, color),
      quad: (a, b, c, d, color) => quad(opaque, a, b, c, d, color),
    };

    Site.landscape(mesh);
    groundAround(footprint, .011, 'ceramic');
    ground(footprint, dimensions.ceiling, 'ceiling', 'ceiling');
    ground(footprint, dimensions.height - .15, 'roof', 'shopRoof');
    ground(neighborFootprint, dimensions.height - .15, 'roof', 'neighborRoof');

    // The wall along the marked boundary has solid faces from floor to slab.
    const insideA = [partition.from[0], partition.from[1] - partition.thickness], insideB = [partition.to[0], partition.to[1] - partition.thickness];
    box(insideA[0], .011, insideA[1], insideB[0] - insideA[0], partition.height - .011, partition.thickness, colors.partition);
    clad([insideA[0], insideA[1] - .012], [insideB[0], insideB[1] - .012], 'ceiling', partition.height - .01, .07);
    wall([insideA[0], insideA[1] - .004], [insideB[0], insideB[1] - .004], colors.base, .10, .012, false);
    walls.push([insideA, insideB], [partition.from, partition.to]);

    function fascia(a, b, normal, tint = colors.trim) {
      const ra = shifted(a, normal, -.10), rb = shifted(b, normal, -.10);
      wall(a, b, tint, dimensions.height, 3.53, false);
      wall(ra, rb, shade(tint, .84), dimensions.height, 3.64, false);
      quad(opaque, at(a, dimensions.height), at(b, dimensions.height), at(rb, dimensions.height), at(ra, dimensions.height), [.81, .819, .815]);
    }
    function band(a, b, outward, text, theme, top, bottom, from = 0, to = 1) {
      const p = shifted(mix(a, b, from), outward, .049), q = shifted(mix(a, b, to), outward, .049);
      label(text, at(p, bottom), at(q, bottom), at(q, top), at(p, top), theme);
    }
    function mullion(point, height, base) {
      box(point[0] - .034, base, point[1] - .034, .068, height - base, .068, colors.trim);
    }
    function neighborWindows(a, b, tenant, outward) {
      const paneTop = 2.49, cladding = tenant === 'jysk' ? colors.blue : colors.dark;
      wall(a, b, colors.base, .19, -.035, false);
      wall(a, b, cladding, 3.54, paneTop, false);
      wall(shifted(a, outward, -.026), shifted(b, outward, -.026),
        tenant === 'orion' ? [.139, .19, .22] : [.225, .304, .359], paneTop, .19, false);
      wall(a, b, [.45, .60, .67, .22], paneTop, .19, false, glass);
      const divisions = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / 1.43));
      for (let i = 0; i <= divisions; i++) mullion(shifted(mix(a, b, i / divisions), outward, -.034), paneTop + .015, .18);
      for (const y of [.194, 1.96, paneTop - .044]) {
        wall(shifted(a, outward, .011), shifted(b, outward, .011), colors.trim, y + .034, y, false);
      }
      walls.push([a, b]);
    }
    function solidFacade(a, b, outward, tint, panelMaterial = null) {
      wall(a, b, tint, 3.54, -.035);
      if (panelMaterial) clad(shifted(a, outward, .004), shifted(b, outward, .004), panelMaterial, 3.53, .29);
      wall(shifted(a, outward, .013), shifted(b, outward, .013), colors.base, .28, -.035, false);
      if (panelMaterial === 'plaster') return;
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      for (let t = 1.24; t < length - .28; t += 1.24) {
        const p = shifted(mix(a, b, t / length), outward, .006);
        const q = shifted(mix(a, b, (t + .02) / length), outward, .006);
        wall(p, q, shade(tint, .77), 3.53, .29, false);
      }
    }
    // A square steel section between two points, used for struts, tie rods and lamp arms.
    function rod(a, b, radius, tint, bucket = opaque) {
      const axis = b.map((value, i) => value - a[i]), length = Math.hypot(...axis);
      const d = axis.map(value => value / length);
      const across = Math.hypot(d[0], d[2]) > .2 ? [-d[2], 0, d[0]] : [1, 0, 0];
      const scale = Math.hypot(...across), u = across.map(value => value * radius / scale);
      const v = [d[1] * u[2] - d[2] * u[1], d[2] * u[0] - d[0] * u[2], d[0] * u[1] - d[1] * u[0]];
      const corner = (point, su, sv) => point.map((value, i) => value + su * u[i] + sv * v[i]);
      const ring = [[1, 1], [-1, 1], [-1, -1], [1, -1]];
      ring.forEach(([su, sv], i) => {
        const [tu, tv] = ring[(i + 1) % 4];
        quad(bucket, corner(a, su, sv), corner(a, tu, tv), corner(b, tu, tv), corner(b, su, sv), shade(tint, .8 + .07 * i));
      });
    }
    // A flat printed panel; `center` lies on the wall line and `normal` points away from it.
    // The viewer's left is (-normal.z, normal.x) in plan.
    function panel(center, normal, width, bottom, top, theme, standoff = .14, back = [.24, .25, .27]) {
      const left = [-normal[1], normal[0]];
      const at2 = (along, out) => [center[0] + left[0] * along + normal[0] * out, center[1] + left[1] * along + normal[1] * out];
      const l = at2(width / 2, standoff), r = at2(-width / 2, standoff);
      const bl = at2(width / 2, standoff - .035), br = at2(-width / 2, standoff - .035);
      quad(opaque, at(bl, bottom), at(br, bottom), at(br, top), at(bl, top), back);
      quad(opaque, at(bl, top), at(br, top), at(r, top), at(l, top), shade(back, 1.2));
      label(theme, at(l, bottom), at(r, bottom), at(r, top), at(l, top), theme);
      return { l, r };
    }
    // Brackets behind a tall banner and the arm of the floodlight that lights it from above.
    function bannerMount(center, normal, bottom, top, standoff = .14) {
      const inside = [center[0] - normal[0] * .3, center[1] - normal[1] * .3];
      const out = d => [center[0] + normal[0] * d, center[1] + normal[1] * d];
      rod(at(inside, dimensions.height), at(out(standoff - .05), top - .25), .03, [.55, .57, .58]);
      for (const y of [bottom + .3, Math.min(top - .4, dimensions.height - .45)]) {
        rod(at(out(.005), y), at(out(standoff - .04), y), .025, [.55, .57, .58]);
      }
    }
    // Outrigger floodlight as photographed: a post rises behind the banner, clears its top edge
    // and bends forward into a diagonal arm carrying a flat lamp head.
    function floodlight(center, normal, top, standoff = .14, reach = 1.75) {
      const steel = [.66, .68, .69], out = d => [center[0] + normal[0] * d, center[1] + normal[1] * d];
      const post = out(Math.max(.05, standoff - .075)), elbow = top + .24, tip = out(reach), y = top + 1.7;
      rod(at(post, dimensions.height - .3), at(post, elbow), .033, steel);
      rod(at(post, elbow - .04), at(tip, y), .033, steel);
      const left = [-normal[1], normal[0]], head = out(reach + .1);
      const side = (point, sign) => [point[0] + left[0] * .27 * sign, point[1] + left[1] * .27 * sign];
      rod(at(side(head, 1), y + .01), at(side(head, -1), y + .01), .075, [.74, .76, .77]);
      const near = out(reach - .02), far = out(reach + .24);
      quad(opaque, at(side(far, 1), y - .07), at(side(far, -1), y - .07), at(side(near, -1), y - .09),
        at(side(near, 1), y - .09), [.98, .97, .90]);
    }
    // Oriented helpers for free-standing objects. `yaw` turns the local normal (b axis) away from +x.
    function frameOf(x, z, yaw) {
      const n = [Math.cos(yaw), Math.sin(yaw)], u = [-n[1], n[0]];
      return (a, y, b) => [x + u[0] * a + n[0] * b, y, z + u[1] * a + n[1] * b];
    }
    function obox(P, a0, a1, y0, y1, b0, b1, tint) {
      const c = (a, y, b) => P(a, y, b);
      quad(opaque, c(a0, y0, b1), c(a1, y0, b1), c(a1, y1, b1), c(a0, y1, b1), tint);
      quad(opaque, c(a1, y0, b0), c(a0, y0, b0), c(a0, y1, b0), c(a1, y1, b0), shade(tint, .82));
      quad(opaque, c(a0, y0, b0), c(a0, y0, b1), c(a0, y1, b1), c(a0, y1, b0), shade(tint, .9));
      quad(opaque, c(a1, y0, b1), c(a1, y0, b0), c(a1, y1, b0), c(a1, y1, b1), shade(tint, .76));
      quad(opaque, c(a0, y1, b1), c(a1, y1, b1), c(a1, y1, b0), c(a0, y1, b0), shade(tint, 1.06));
      quad(opaque, c(a0, y0, b0), c(a1, y0, b0), c(a1, y0, b1), c(a0, y0, b1), shade(tint, .6));
    }
    function cylinder(start, axis, radius, tint, sides = 12) {
      const length = Math.hypot(...axis), d = axis.map(value => value / length);
      const helper = Math.abs(d[1]) < .9 ? [0, 1, 0] : [1, 0, 0];
      const u = [d[1] * helper[2] - d[2] * helper[1], d[2] * helper[0] - d[0] * helper[2], d[0] * helper[1] - d[1] * helper[0]];
      const un = Math.hypot(...u), uu = u.map(value => value / un);
      const v = [d[1] * uu[2] - d[2] * uu[1], d[2] * uu[0] - d[0] * uu[2], d[0] * uu[1] - d[1] * uu[0]];
      const end = start.map((value, i) => value + axis[i]);
      const rim = (center, angle) => center.map((value, i) => value + radius * (uu[i] * Math.cos(angle) + v[i] * Math.sin(angle)));
      for (let k = 0; k < sides; k++) {
        const a = k / sides * Math.PI * 2, b = (k + 1) / sides * Math.PI * 2;
        quad(opaque, rim(start, a), rim(start, b), rim(end, b), rim(end, a), shade(tint, .78 + .22 * Math.abs(Math.cos(a))));
        triangle(opaque, start, rim(start, b), rim(start, a), shade(tint, .7));
        triangle(opaque, end, rim(end, a), rim(end, b), shade(tint, .95));
      }
    }
    // A double-sided A1 pavement sign on a water-filled roller base, as beside the shop door.
    function customerStand(id, x, z, yaw, theme) {
      return movable(id, 'customer-stand', () => {
        const P = frameOf(x, z, yaw), plastic = [.19, .2, .215], metal = [.79, .81, .82], spring = [.33, .34, .36];
        obox(P, -.39, .39, .015, .12, -.24, .24, plastic);
        obox(P, -.36, .36, .12, .165, -.215, .215, shade(plastic, 1.08));
        obox(P, -.3, .3, .165, .19, -.16, .16, shade(plastic, 1.14));
        obox(P, -.33, -.21, .12, .125, -.07, .07, [.1, .1, .11]);
        for (const b of [-.2, .2]) {
          const hub = P(.34, .055, b - .03), rim = P(.34, .055, b + .03);
          cylinder(hub, rim.map((value, i) => value - hub[i]), .055, [.08, .08, .09]);
        }
        for (const a of [-.2, .2]) {
          cylinder(P(a, .19, 0), [0, .12, 0], .03, spring, 10);
          for (let k = 0; k < 5; k++) cylinder(P(a, .2 + k * .022, 0), [0, .008, 0], .037, shade(spring, 1.25), 10);
        }
        const [width, height] = Materials.facadeArt[theme].metres, bottom = .335, top = bottom + height;
        obox(P, -.33, .33, .3, .335, -.032, .032, metal);
        obox(P, -.33, .33, top, top + .035, -.032, .032, metal);
        obox(P, -.33, -.3, .3, top + .035, -.032, .032, shade(metal, .96));
        obox(P, .3, .33, .3, top + .035, -.032, .032, shade(metal, .96));
        obox(P, -.3, .3, bottom, top, -.012, .012, [.62, .63, .64]);
        for (const side of [1, -1]) {
          const a = width / 2 * side, b = .028 * side;
          label(theme, P(a, bottom, b), P(-a, bottom, b), P(-a, top, b), P(a, top, b), theme);
        }
        const corners = [[-.39, -.24], [.39, -.24], [.39, .24], [-.39, .24]].map(([a, b]) => P(a, 0, b));
        const obstacle = {
          kind: 'customer-stand', minX: Math.min(...corners.map(c => c[0])), maxX: Math.max(...corners.map(c => c[0])),
          minZ: Math.min(...corners.map(c => c[2])), maxZ: Math.max(...corners.map(c => c[2])),
        };
        exteriorObstacles.push(obstacle);
        return obstacle;
      });
    }
    // Builds an object into its own buckets so the viewer can push it around on rollers.
    function movable(id, kind, build) {
      const saved = [opaque, shadows, labels, surfaces];
      opaque = []; shadows = []; labels = []; surfaces = new Map();
      try {
        const obstacle = build();
        const item = createMovable(id, kind, obstacle, opaque, shadows, labels, surfaces);
        movables.push(item);
        return item;
      } finally {
        [opaque, shadows, labels, surfaces] = saved;
      }
    }
    function storefront(outward) {
      const [glassLow, glassHigh] = entrance.storefront, [portalLow] = entrance.portal;
      const gx = 40 - entrance.recess, span = glassHigh - glassLow;
      const doorLow = entrance.center[1] - entrance.width / 2, doorHigh = entrance.center[1] + entrance.width / 2;
      const frame = [.86, .87, .865], red = [.80, .07, .10], pane = [.52, .63, .68, .26];
      // Rendered lintel and reveals around the recessed glazing.
      wall(east(glassLow), east(glassHigh), colors.plaster, 3.54, 3.0, false);
      clad(shifted(east(glassLow), outward, .004), shifted(east(glassHigh), outward, .004), 'plaster', 3.53, 3.0);
      for (const [z, inward] of [[glassLow, 1], [glassHigh, -1]]) {
        wall([gx, z], [40, z], colors.plaster, 3.0, -.035);
        clad([gx, z + inward * .006], [40, z + inward * .006], 'plaster', 3.0, .29);
      }
      box(gx + .02, 2.80, glassLow, entrance.recess + .2, .2, span, frame);
      // Fixed glass beside the door and the three-pane transom light above it.
      for (const [from, to] of [[glassLow, doorLow], [doorHigh, glassHigh]]) wall([gx, from], [gx, to], pane, 2.22, .09, true, glass);
      for (const [from, to] of [[glassLow + .036, doorLow - .061], [doorHigh + .061, glassHigh - .036]]) {
        box(gx - .035, -.02, from, .07, .11, to - from, frame);
      }
      wall([gx, glassLow], [gx, glassHigh], pane, 2.74, 2.30, false, glass);
      box(gx - .04, 2.225, glassLow + .036, .08, .07, span - .072, frame);
      box(gx - .04, 2.742, glassLow + .036, .08, .052, span - .072, frame);
      for (const z of [glassLow + span / 3, glassLow + span * 2 / 3]) box(gx - .03, 2.296, z - .03, .06, .445, .06, frame);
      for (const z of [glassLow, glassHigh]) box(gx - .036, -.02, z - .036, .072, 2.815, .072, frame);
      // The red sliding door stands open: both leaves are parked behind the fixed glass.
      for (const z of [doorLow - .06, doorHigh]) box(gx - .05, -.02, z, .1, 2.24, .06, red);
      box(gx - .05, 2.145, doorLow - .06, .1, .074, entrance.width + .12, red);
      box(gx + .05, 2.05, entrance.center[1] - .26, .07, .085, .52, colors.dark);
      const leaf = (entrance.width + .1) / 2;
      for (const z of [doorLow - leaf + .05, doorHigh - .05]) {
        const lx = gx - .1;
        quad(glass, [lx, .05, z], [lx, .05, z + leaf], [lx, 2.12, z + leaf], [lx, 2.12, z], [.55, .66, .70, .18]);
        for (const [dz, w] of [[0, .055], [leaf - .055, .055]]) box(lx - .02, .02, z + dz, .04, 2.12, w, red);
        for (const y of [.02, 2.07]) box(lx - .02, y, z, .04, .07, leaf, red);
      }
      ground(rectangle(gx - .4, doorLow, .85 + entrance.recess, entrance.width), .019, 'pavers');
      // Cantilevered glass canopy on steel ribs, held by tie rods from the wall.
      const [c0, c1] = [portalLow - .1, tenancy.shopEnd - .05], reach = 1.35, low = 3.02, high = 3.14;
      quad(glass, [40.02, high + .02, c0], [40 + reach, low + .02, c0], [40 + reach, low + .02, c1], [40.02, high + .02, c1], [.70, .79, .82, .42]);
      box(40, high - .06, c0, .06, .1, c1 - c0, [.62, .64, .65]);
      box(40 + reach - .05, low - .05, c0, .07, .09, c1 - c0, [.62, .64, .65]);
      const ribs = 5;
      for (let k = 0; k <= ribs; k++) {
        const z = c0 + (c1 - c0) * k / ribs;
        rod([40.03, high, z], [40 + reach, low, z], .028, [.60, .62, .63]);
        if (k % 2 === 0 || k === ribs) rod([40.03, high + .62, z], [40 + reach - .03, low + .03, z], .012, [.66, .68, .69]);
      }
      // Illuminated roof sign above the entrance.
      const [s0, s1] = [c1 - Materials.facadeArt['sign-fotowelt'].metres[0], c1], top = dimensions.height + .82;
      for (const z of [s0 + .4, (s0 + s1) / 2, s1 - .4]) box(40.03, dimensions.height - .02, z - .04, .12, .12, .08, [.5, .52, .53]);
      box(40.01, dimensions.height + .08, s0, .2, top - dimensions.height - .08, s1 - s0, [.80, .81, .82]);
      panel([40.01, (s0 + s1) / 2], [1, 0], s1 - s0 - .06, dimensions.height + .11, top - .03, 'sign-fotowelt', .22);
      // Doorbell and opening hours on the pier right of the glazing, as photographed.
      const pier = (glassLow + portalLow) / 2;
      box(40, 1.86, pier - .045, .03, .09, .09, [.66, .67, .66]);
      box(40.012, 1.888, pier - .02, .025, .04, .04, [.3, .31, .3]);
      panel([40, pier], [1, 0], .42, 1.14, 1.74, 'opening-hours', .045, [.9, .9, .9]);
      customerStand('customer-stand-canon', 40.95, glassHigh - .3, .32, 'poster-camera');
      customerStand('customer-stand-calendar', 40.9, glassLow + .5, 1.18, 'poster-calendar');
    }
    const east = z => [40, z], banner = Materials.facadeArt['banner-lamprechter'].metres;
    for (let i = 0; i < buildingFootprint.length; i++) {
      const a = buildingFootprint[i], b = buildingFootprint[(i + 1) % buildingFootprint.length];
      const outward = edgeNormal(a, b);
      fascia(a, b, outward);
      if (a[0] === 40 && b[0] === 40) {
        solidFacade(a, east(entrance.storefront[0]), outward, colors.plaster, 'plaster');
        solidFacade(east(entrance.storefront[1]), east(tenancy.shopEnd), outward, colors.plaster, 'plaster');
        storefront(outward);
        // Lamprechter and Fujifilm banners on the closed wall between the entrance and the corner,
        // edge to edge since the entrance moved north.
        for (const [z, theme] of [[3.69, 'banner-lamprechter'], [2.47, 'banner-fujifilm']]) {
          panel(east(z), outward, banner[0], .65, .65 + banner[1], theme);
          bannerMount(east(z), outward, .65, .65 + banner[1]);
        }
        floodlight(east(3.08), outward, .65 + banner[1]);
        neighborWindows(east(tenancy.shopEnd), east(27.7), 'orion', outward);
        band(east(tenancy.shopEnd), east(27.7), outward, 'ORION', 'burgundy', 3.40, 2.69, .19, .67);
        neighborWindows(east(27.7), east(53.4), 'jysk', outward);
        band(east(27.7), east(53.4), outward, 'JYSK', 'blue', 3.42, 2.63, .31, .67);
        solidFacade(east(53.4), b, outward, colors.green);
        const awnings = [[12.0, 26.8, .96, 2.65], [37.0, 46.2, 1.65, 3.12]];
        for (const [start, end, extension, height] of awnings) {
          const count = Math.max(1, Math.round((end - start) / 1.36)), step = (end - start) / count;
          quad(glass, [40.01, height + .21, start], [40 + extension, height, start],
            [40 + extension, height, end], [40.01, height + .21, end], [.64, .73, .76, .63]);
          for (let k = 0; k <= count; k++) {
            const z = start + step * k;
            quad(opaque, [40, height + .18, z], [40 + extension, height - .03, z],
              [40 + extension, height + .02, z + .045], [40, height + .235, z + .045], colors.trim);
          }
          box(40 + extension - .049, height - .055, start, .075, .098, end - start, colors.trim);
        }
        continue;
      }
      if (a[1] === 0 && b[1] === 0) {
        // The banner wall along the Grabenweg, lit by floodlights on outriggers from the roof.
        solidFacade(a, b, outward, colors.plaster, 'plaster');
        for (const [x, theme] of [[36.5, 'banner-leica'], [34.7, 'banner-lamprechter'], [33.0, 'banner-tamron'],
          [31.3, 'banner-lamprechter'], [29.6, 'banner-druck'], [27.9, 'banner-lamprechter']]) {
          panel([x, 0], outward, banner[0], .65, .65 + banner[1], theme);
          bannerMount([x, 0], outward, .65, .65 + banner[1]);
          floodlight([x, 0], outward, .65 + banner[1]);
        }
        for (const [x, theme] of [[23.6, 'banner-fotobook'], [17.85, 'banner-service']]) {
          const [width, height] = Materials.facadeArt[theme].metres, bottom = .78;
          panel([x, 0], outward, width, bottom, bottom + height, theme, .3);
          const left = x + width / 2 + .06, right = x - width / 2 - .06;
          for (const px of [left, right]) {
            rod([px, -.02, -.3], [px, bottom + height + .08, -.3], .03, [.72, .73, .74]);
            for (const y of [bottom + .2, bottom + height - .2]) rod([px, y, -.3], [px, y, -.01], .02, [.66, .67, .68]);
          }
          for (const y of [bottom - .04, bottom + height + .04]) rod([left, y, -.3], [right, y, -.3], .025, [.72, .73, .74]);
          const lamps = Math.round(width / 1.7);
          for (let k = 0; k < lamps; k++) floodlight([right + (k + .5) * (width + .12) / lamps, 0], outward, bottom + height + .08, .3, 1.9);
        }
        continue;
      }
      if (a[0] === 37.57 && b[1] === 1.86) {
        // The chamfered corner carries the Lamprechter banner that faces both approaches.
        solidFacade(a, b, outward, colors.plaster, 'plaster');
        const middle = mix(a, b, .5);
        panel(middle, outward, banner[0], .65, .65 + banner[1], 'banner-lamprechter');
        bannerMount(middle, outward, .65, .65 + banner[1]);
        floodlight(middle, outward, .65 + banner[1]);
        continue;
      }
      if (Math.max(a[1], b[1]) <= tenancy.shopEnd) {
        const [x, z] = staffEntrance.center;
        const staffBay = a[1] === z && b[1] === z && a[0] < x && x < b[0];
        if (staffBay) {
          const left = [x - staffEntrance.width / 2, z], right = [x + staffEntrance.width / 2, z];
          solidFacade(a, left, outward, colors.plaster, 'plaster');
          solidFacade(right, b, outward, colors.plaster, 'plaster');
          wall(left, right, colors.plaster, 3.54, staffEntrance.height, false);
          clad(shifted(left, outward, .004), shifted(right, outward, .004), 'plaster', 3.53, staffEntrance.height);
          for (const frameX of [left[0], right[0] - jamb]) {
            box(frameX, .008, z - .038, jamb, staffEntrance.height, .16, doorWhite);
            walls.push([[frameX, z], [frameX + jamb, z]]);
          }
          box(left[0], staffEntrance.height - jamb, z - .038, staffEntrance.width, jamb, .16, doorWhite);
          ground(rectangle(left[0], z - .08, staffEntrance.width, .25), .015, 'concrete');
        } else {
          solidFacade(a, b, outward, colors.plaster, 'plaster');
        }
        const span = Math.hypot(b[0] - a[0], b[1] - a[1]), count = Math.floor(span / 1.56);
        for (let n = 0; n < count; n += 2) {
          const p = mix(a, b, (n + .20) / count), q = mix(a, b, (n + .48) / count);
          if (staffBay && q[0] > x - staffEntrance.width / 2 && p[0] < x + staffEntrance.width / 2) continue;
          wall(shifted(p, outward, .009), shifted(q, outward, .009), colors.red, 3.53, .56, false);
        }
      } else if (b[1] < tenancy.shopEnd && a[1] > tenancy.shopEnd) {
        const seam = mix(a, b, (tenancy.shopEnd - a[1]) / (b[1] - a[1]));
        solidFacade(a, seam, outward, colors.plaster, 'facade');
        solidFacade(seam, b, outward, colors.plaster, 'plaster');
      } else if (Math.min(a[1], b[1]) > 47 || Math.min(a[0], b[0]) > 36) {
        solidFacade(a, b, outward, colors.green);
        const span = Math.hypot(b[0] - a[0], b[1] - a[1]), count = Math.floor(span / 3.7);
        for (let p = 0; p < count; p++) {
          const start = shifted(mix(a, b, (p + .26) / count), outward, .016);
          const end = shifted(mix(a, b, (p + .77) / count), outward, .016);
          wall(start, end, colors.dark, 2.37, 1.46, false);
          wall(start, end, colors.trim, 2.42, 2.36, false);
        }
      } else {
        const span = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (span > 7.0) {
          neighborWindows(a, b, 'jysk', outward);
          if (span > 25) band(a, b, outward, 'JYSK', 'blue', 3.42, 2.65, .42, .66);
        } else {
          solidFacade(a, b, outward, colors.plaster, 'facade');
        }
      }
    }
    for (const [x, z, width, depth] of [[35.4, 32.1, .69, .62], [16.1, 56, .49, .47], [28.8, 49, .86, 1.12]]) {
      ground(rectangle(x - .11, z - .09, width + .27, depth + .22), 3.657, 'worn', 'neighborRoof');
      ground(rectangle(x, z, width, depth), 3.727, 'ceiling', 'neighborRoof');
    }

    // Interior furnishings are built apart and flagged as indoor before they join the static geometry.
    function indoor(build, balanced = false) {
      const outdoor = opaque;
      opaque = [];
      try {
        build();
        // Flag the furniture as indoor so the renderer never lets sunlight leak onto it past nearby walls.
        for (let i = 6; i < opaque.length; i += 7) opaque[i] = indoorAlpha;
        if (balanced) {
          for (let i = 0; i < opaque.length; i += 7) for (let k = 0; k < 3; k++) opaque[i + 3 + k] *= .93 / indoorLight[k];
        }
        for (const value of opaque) outdoor.push(value);
      } finally {
        opaque = outdoor;
      }
    }
    // WC block and cellar stair as sketched by the owner: walls in red, doors in blue with their swing,
    // basins in yellow and WCs in magenta; finishes after the photographs of the stair door, the WC lobby
    // and the pegboard with the passport-photo station.
    function furnishWashroom() {
      const { x0, x1, z0, z1, stairWall, wcWall, split, outer, inner, stairHead, steps, rise, tread, stairEnd } = washroom;
      const top = dimensions.ceiling, paint = [.97, .965, .94], blueGrey = [.55, .61, .67], stone = [.56, .56, .54];
      const red = [.78, .07, .09], alu = [.78, .79, .80], black = [.07, .07, .08], white = [.95, .95, .94];
      const byWall = wall => washroomDoors.filter(door => door.wall === wall).sort((a, b) => a.opening[0] - b.opening[0]);
      // A wall of the block along x (fixed z) or along z (fixed x) with its door openings left open.
      function blockWall(axis, fixed, half, from, to, doors) {
        const put = (a, b, y0, y1) => {
          if (b - a < 1e-6) return;
          if (axis === 'x') box(a, y0, fixed - half, b - a, y1 - y0, 2 * half, paint);
          else box(fixed - half, y0, a, 2 * half, y1 - y0, b - a, paint);
        };
        const collide = (a, b) => walls.push(axis === 'x' ? [[a, fixed], [b, fixed]] : [[fixed, a], [fixed, b]]);
        let cursor = from, guard = from;
        for (const door of doors) {
          const [a, b] = door.opening;
          put(cursor, a, .012, top);
          put(a, b, door.height, top);
          collide(guard, a + jamb);
          cursor = b;
          guard = b - jamb;
          doorFrame(axis, fixed, half, door);
        }
        put(cursor, to, .012, top);
        collide(guard, to);
      }
      function doorFrame(axis, fixed, half, door) {
        const [a, b] = door.opening, h = door.height;
        const put = (s0, s1, y0, y1, t0, t1) => axis === 'x'
          ? box(s0, y0, fixed + t0, s1 - s0, y1 - y0, t1 - t0, doorWhite) : box(fixed + t0, y0, s0, t1 - t0, y1 - y0, s1 - s0, doorWhite);
        put(a, a + jamb, .012, h, -half - .015, half + .015);
        put(b - jamb, b, .012, h, -half - .015, half + .015);
        put(a, b, h - jamb, h, -half - .015, half + .015);
        for (const t0 of [-half - .027, half + .015]) {
          put(a - .07, a, .012, h + .07, t0, t0 + .012);
          put(b, b + .07, .012, h + .07, t0, t0 + .012);
          put(a - .07, b + .07, h, h + .07, t0, t0 + .012);
        }
      }
      // Paint on one face of a wall, skipping its door openings.
      function face(axis, fixed, from, to, doors, tint, y0 = .012, y1 = top - .005) {
        const sheet = (a, b, low, high) => {
          if (b - a < 1e-6) return;
          if (axis === 'x') quad(opaque, [a, low, fixed], [b, low, fixed], [b, high, fixed], [a, high, fixed], tint);
          else quad(opaque, [fixed, low, a], [fixed, low, b], [fixed, high, b], [fixed, high, a], tint);
        };
        let cursor = from;
        for (const door of doors) {
          sheet(cursor, door.opening[0], y0, y1);
          sheet(door.opening[0], door.opening[1], door.height, y1);
          cursor = door.opening[1];
        }
        sheet(cursor, to, y0, y1);
      }
      const west = x0 + outer / 2, north = z0 + outer / 2, east = x1 - outer / 2, room0 = z0 + outer;
      blockWall('z', west, outer / 2, z0, z1, []);
      blockWall('x', north, outer / 2, x0, x1, byWall('north'));
      blockWall('z', east, outer / 2, z0, z1, byWall('east'));
      blockWall('z', stairWall, inner / 2, room0, z1, []);
      blockWall('z', wcWall, inner / 2, room0, z1, byWall('wc'));
      blockWall('x', split, inner / 2, stairWall + inner / 2, x1 - outer, []);
      face('z', x1 + .003, z0, z1, byWall('east'), blueGrey);
      const sx0 = x0 + outer, sx1 = stairWall - inner / 2;
      face('z', sx0 + .003, room0, z1, [], stone);
      face('z', sx1 - .003, room0, z1, [], stone);
      face('x', room0 + .003, sx0, sx1, byWall('north'), stone);

      // Floors and the lower suspended ceiling of the WC rooms.
      const wc0 = stairWall + inner / 2, lobby1 = x1 - outer;
      ground(rectangle(wc0, room0, lobby1 - wc0, split - inner / 2 - room0), .013, 'wc-tiles');
      ground(rectangle(wc0, split + inner / 2, lobby1 - wc0, z1 - split - inner / 2), .013, 'wc-tiles');
      ground(rectangle(sx0, room0, sx1 - sx0, stairHead - room0), .013, 'concrete');
      ground(rectangle(wc0, room0, lobby1 - wc0, z1 - room0), 2.62, 'ceiling', 'ceiling');
      for (const z of [(room0 + split) / 2, (split + z1) / 2]) {
        for (const x of [(wc0 + wcWall) / 2, (wcWall + lobby1) / 2]) box(x - .15, 2.58, z - .15, .3, .04, .3, [.97, .97, .95]);
      }

      // Cellar stair: seventeen concrete steps down to a landing with the doorway into the basement.
      const floorY = .011, landingY = floorY - steps * rise, bottom = landingY - .12, landing0 = stairHead + steps * tread;
      for (let i = 0; i < steps; i++) {
        const y = floorY - (i + 1) * rise, z = stairHead + i * tread;
        const dim = 1 - i * .03;
        box(sx0, bottom, z, sx1 - sx0, y - bottom, tread, shade(stone, dim));
        // Lighter treads and a dark steel nosing so each step reads in the even cellar light.
        quad(opaque, [sx0, y + .002, z], [sx1, y + .002, z], [sx1, y + .002, z + tread], [sx0, y + .002, z + tread], shade(stone, 1.22 * dim));
        box(sx0, y - .004, z - .004, sx1 - sx0, .01, .035, shade([.3, .31, .32], dim));
      }
      box(sx0, bottom, landing0, sx1 - sx0, landingY - bottom, stairEnd - landing0, shade(stone, .5));
      quad(opaque, [sx0, floorY - rise, stairHead], [sx1, floorY - rise, stairHead], [sx1, floorY, stairHead], [sx0, floorY, stairHead], shade(stone, .9));
      // Shaft walls darken with depth; the end wall is a shade lighter so the corners read.
      const bands = 6;
      for (const [a, b, tone] of [[[sx0, stairHead], [sx0, stairEnd], .95], [[sx1, stairHead], [sx1, stairEnd], .88], [[sx0, stairEnd], [sx1, stairEnd], 1.08]]) {
        for (let k = 0; k < bands; k++) {
          const high = floorY + (bottom - floorY) * k / bands, low = floorY + (bottom - floorY) * (k + 1) / bands;
          quad(opaque, at(a, low), at(b, low), at(b, high), at(a, high), shade(stone, tone * (.92 - k * .09)));
        }
      }
      box(sx0 + .45, landingY + 2.25, stairEnd - .03, .5, .12, .03, [1.05, 1.05, .98]);
      box(sx0 + .55, landingY + 2.45, stairEnd - .02, .3, .13, .02, [.05, .6, .3]);
      quad(opaque, [sx0 + .004, landingY, stairEnd - .9], [sx0 + .004, landingY, stairEnd - .08], [sx0 + .004, landingY + 2.05, stairEnd - .08],
        [sx0 + .004, landingY + 2.05, stairEnd - .9], [.05, .05, .06]);
      // Beyond the new south wall the flight runs on under a concrete soffit.
      quad(opaque, [sx0, -.03, z1], [sx1, -.03, z1], [sx1, -.03, stairEnd], [sx0, -.03, stairEnd], shade(stone, .72));
      box(sx0, -.33, z1, sx1 - sx0, .3, .06, shade(stone, .82));
      rod([sx0 + .06, floorY + .92, stairHead + .1], [sx0 + .06, landingY + .92, landing0], .02, [.16, .17, .18]);
      rod([sx0 + .06, landingY + .92, landing0], [sx0 + .06, landingY + .92, stairEnd - .1], .02, [.16, .17, .18]);
      for (let k = 0; k <= 4; k++) {
        const z = stairHead + .3 + k * (landing0 - stairHead - .5) / 4, y = floorY + .92 - (z - stairHead - .1) / tread * rise;
        rod([sx0 + .004, y - .02, z], [sx0 + .06, y, z], .008, [.3, .31, .32]);
      }
      panel([sx1, 6.9], [-1, 0], .55, .55, 1.5, 'nikon-board', .012, [.42, .43, .44]);
      box(sx1 - .015, 1.0, 5.38, .012, .09, .06, white);
      obstacles.push({ kind: 'stairs', minX: sx0, maxX: sx1, minZ: stairHead + .04, maxZ: z1 });

      // WC pans against the dividing wall and basins with tiles, mirror and dispensers in the lobbies.
      function toilet(cx, wallZ, facing) {
        const P = frameOf(cx, wallZ, facing * Math.PI / 2), ceramic = [.95, .95, .94];
        obox(P, -.19, .19, .76, 1.1, .015, .2, ceramic);
        obox(P, -.07, .07, 1.0, 1.06, .2, .206, [.8, .81, .82]);
        obox(P, -.15, .15, .012, .36, .19, .48, ceramic);
        cylinder(P(0, .012, .48), [0, .35, 0], .15, ceramic, 14);
        obox(P, -.18, .18, .37, .40, .19, .52, [.98, .98, .97]);
        cylinder(P(0, .37, .52), [0, .03, 0], .18, [.98, .98, .97], 14);
        obox(P, -.17, .17, .40, .82, .2, .225, [.97, .97, .96]);
        // Paper holder on the WC wall beside the pan.
        box(wcWall - inner / 2 - .035, .7, wallZ + facing * .3 - .06, .035, .12, .12, [.85, .86, .87]);
        cylinder([cx + .3, .025, wallZ + facing * .3], [0, .32, 0], .05, [.75, .77, .78], 10);
        obstacles.push({ kind: 'toilet', minX: cx - .2, maxX: cx + .2, minZ: Math.min(wallZ, wallZ + facing * .68), maxZ: Math.max(wallZ, wallZ + facing * .68) });
      }
      function basin(cx, wallZ, facing, from, to) {
        const P = frameOf(cx, wallZ, facing * Math.PI / 2), ceramic = [.96, .96, .95];
        const tileZ = wallZ + facing * .004;
        clad([from, tileZ], [to, tileZ], 'wall-tiles', 2.02, .015);
        obox(P, -.28, .28, .78, .86, .015, .46, ceramic);
        obox(P, -.2, .2, .855, .862, .1, .38, [.80, .82, .83]);
        obox(P, -.08, .08, .012, .78, .06, .24, ceramic);
        rod(P(0, .86, .06), P(0, .99, .08), .014, [.82, .84, .86]);
        rod(P(0, .99, .08), P(0, .97, .18), .011, [.82, .84, .86]);
        obox(P, -.25, .25, 1.15, 1.8, .015, .025, [.62, .7, .74]);
        obox(P, .34, .5, 1.05, 1.27, .015, .12, white);
        obox(P, -.62, -.36, 1.25, 1.62, .015, .14, white);
        obox(P, -.6, -.38, .012, .42, .03, .3, [.36, .38, .41]);
        obstacles.push({ kind: 'basin', minX: cx - .3, maxX: cx + .3, minZ: Math.min(wallZ, wallZ + facing * .48), maxZ: Math.max(wallZ, wallZ + facing * .48) });
      }
      const wcMid = (wc0 + wcWall - inner / 2) / 2 + .05, lobbyMid = (wcWall + inner / 2 + lobby1) / 2 + .1;
      toilet(wcMid, split - inner / 2, -1);
      toilet(wcMid, split + inner / 2, 1);
      basin(lobbyMid, split - inner / 2, -1, wcWall + inner / 2, lobby1);
      basin(lobbyMid, split + inner / 2, 1, wcWall + inner / 2, lobby1);
      for (const z of [room0 + .55, z1 - .55]) box(wcWall + inner / 2 + .002, 1.05, z - .04, .012, .08, .08, white);

      // East face: blue-grey paint, slatted panel with the owl print and a switch beside the lobby door.
      box(x1, .28, 6.55, .03, 2.82, 1.2, [.62, .63, .64]);
      for (let y = .32; y < 3.08; y += .08) box(x1 + .03, y, 6.55, .01, .03, 1.2, [.5, .51, .52]);
      panel([x1 + .04, 7.15], [1, 0], .7, 1.95, 2.95, 'owl-print', .02, [.14, .15, .14]);
      box(x1, .98, 6.42, .015, .1, .065, black);
      panel([19.95, z1], [0, -1], .62, 1.35, 2.15, 'tree-painting', .03, [.12, .13, .16]);
      box(19.6, .3, z1 - .03, .7, .9, .03, [.62, .63, .64]);
      for (const z of [4.62, 5.05]) label('hazard-tape', [x1 + .02, .017, z], [x1 + 1.92, .017, z], [x1 + 1.92, .017, z - .05], [x1 + .02, .017, z - .05], 'hazard-tape');

      // Pegboard on the white north face: reflector bags, the passport-photo station and two posters.
      const pz = z0 - .035, posts = [15.16, 16.36, 17.62, 18.40];
      clad([posts[3], pz], [posts[0], pz], 'pegboard', 2.3, .27);
      for (const y of [.81, 1.35, 1.89]) box(posts[0], y, pz - .003, posts[3] - posts[0], .006, .004, [.6, .61, .62]);
      for (const [i, x] of posts.entries()) {
        const end = i === 0 || i === posts.length - 1;
        box(x - .025, .05, z0 - (end ? .06 : .03), .05, end ? 2.33 : .23, end ? .06 : .03, red);
        if (end) for (let y = .12; y < 2.3; y += .05) box(x - .008, y, z0 - .061, .016, .022, .002, [.3, .03, .04]);
        box(x - .018, .012, z0 - .05, .036, .04, .036, [.62, .63, .64]);
      }
      for (const x of posts.slice(1, -1)) box(x - .003, .27, pz - .003, .006, 2.03, .003, [.6, .61, .62]);
      const bag = (cx, hook, w, h, depth) => {
        const cz = pz - .015 - depth / 2, cy = hook - .05 - h / 2, n = 18, ring = [];
        for (let k = 0; k < n; k++) ring.push([cx + Math.cos(k / n * Math.PI * 2) * w / 2, cy + Math.sin(k / n * Math.PI * 2) * h / 2]);
        const tint = [.055, .056, .06];
        for (let k = 0; k < n; k++) {
          const [ax, ay] = ring[k], [bx, by] = ring[(k + 1) % n];
          triangle(opaque, [cx, cy, cz - depth / 2], [ax, ay, cz - depth / 2 + .01], [bx, by, cz - depth / 2 + .01], shade(tint, 1.25));
          quad(opaque, [ax, ay, cz - depth / 2 + .01], [bx, by, cz - depth / 2 + .01], [bx, by, cz + depth / 2], [ax, ay, cz + depth / 2], shade(tint, .8 + .4 * Math.abs(Math.sin(k / n * Math.PI * 2))));
        }
        rod([cx, hook, pz], [cx, hook + .035, pz - .2], .005, [.75, .76, .77]);
        box(cx - .015, hook - .07, cz - depth / 2 - .006, .03, .035, .004, [.95, .85, .1]);
      };
      for (const [cx, hook, w, h, d] of [[15.5, 2.2, .48, .74, .1], [16.0, 2.2, .5, .85, .12], [15.4, 1.48, .36, .46, .08],
        [15.73, 1.48, .42, .52, .14], [16.04, 1.48, .38, .48, .1], [15.42, .95, .34, .42, .1], [15.74, .95, .28, .36, .08], [16.02, .95, .28, .38, .1]]) {
        bag(cx, hook, w, h, d);
      }
      cylinder([16.24, .72, pz - .06], [0, .82, 0], .035, [.93, .93, .92], 10);
      cylinder([16.24, .62, pz - .06], [0, .1, 0], .008, [.6, .6, .6], 6);
      rod([16.24, 1.56, pz], [16.24, 1.58, pz - .18], .005, [.75, .76, .77]);
      // Passport-photo station in the middle bay: monitor, keyboard and printer on perforated shelves.
      const sx = (posts[1] + posts[2]) / 2, front = pz - .42;
      for (const y of [1.0, .62]) {
        box(posts[1] + .04, y, front, posts[2] - posts[1] - .08, .022, .42, alu);
        box(posts[1] + .04, y + .022, front, posts[2] - posts[1] - .08, .03, .012, shade(alu, .9));
        for (const x of [posts[1] + .05, posts[2] - .07]) box(x, y - .1, front + .04, .02, .1, .37, shade(alu, .8));
      }
      box(sx - .14, 1.022, front + .17, .28, .012, .18, [.8, .81, .82]);
      box(sx - .025, 1.034, front + .27, .05, .3, .03, [.8, .81, .82]);
      box(sx - .28, 1.22, front + .22, .56, .34, .03, black);
      label('pass-studio-screen', [sx + .265, 1.24, front + .218], [sx - .265, 1.24, front + .218], [sx - .265, 1.54, front + .218],
        [sx + .265, 1.54, front + .218], 'pass-studio-screen');
      box(sx - .27, 1.022, front + .04, .42, .018, .14, [.1, .1, .11]);
      box(sx + .2, 1.022, front + .05, .24, .004, .2, [.16, .17, .18]);
      box(sx + .28, 1.026, front + .1, .05, .022, .08, black);
      box(posts[1] + .1, .642, front + .06, .34, .24, .33, [.11, .11, .12]);
      box(posts[1] + .12, .7, front + .059, .3, .02, .002, [.25, .26, .28]);
      box(sx - .02, .642, front + .08, .2, .12, .28, [.84, .55, .78]);
      box(sx + .2, .642, front + .05, .36, .15, .33, [.86, .9, .92, .35], interiorGlass);
      panel([sx - .14, pz], [0, -1], .3, 1.62, 2.085, 'poster-calendar-a3', .008, [.9, .9, .9]);
      panel([sx + .3, pz], [0, -1], .15, 1.3, 1.54, 'price-list', .008, [.9, .9, .9]);
      panel([(posts[2] + posts[3]) / 2, pz], [0, -1], .3, 1.5, 1.92, 'poster-coaching', .008, [.9, .9, .9]);
      obstacles.push({ kind: 'pegboard', minX: posts[0] - .03, maxX: posts[3] + .03, minZ: front - .02, maxZ: z0 });
    }
    // Gondola between the hardware floor and the Fotowelt, after the owner's sketch and photographs
    // (6 December 2026): anthracite slotted uprights, pegboard with goods on the north face, landscape prints
    // above, a silver base deck 15 cm above the floor with a red kick plate, and a framed passage.
    function furnishSalesWall() {
      const rand = k => { const v = Math.sin(k * 91.7 + 13.1) * 43758.5453; return v - Math.floor(v); };
      const { z, thickness, height, segments, decks, deckDepth, deckHeight } = salesWall;
      const north = z - thickness / 2, south = z + thickness / 2, face = north - .008;
      const steel = [.25, .26, .28], panelGrey = [.68, .69, .70], back = [.88, .88, .86], red = [.78, .07, .09];
      const silver = [.76, .77, .78], black = [.07, .07, .08], wire = [.80, .81, .82];
      const pegBottom = .62, pegTop = 2.28, printBottom = 2.4, printTop = 3.08;
      const motifs = ['panorama-waterfall', 'panorama-dolomites', 'panorama-hut', 'panorama-lake'];
      let motif = 0;
      // Prints read from the hardware side, so the viewer's left is east.
      const print = (x0, x1) => {
        const theme = motifs[motif++ % motifs.length], y0 = printBottom, y1 = printTop, f = face - .006;
        label(theme, [x1 - .02, y0, f], [x0 + .02, y0, f], [x0 + .02, y1, f], [x1 - .02, y1, f], theme);
      };
      const passage = [segments[0][1], segments[1][0]];
      for (const [a, b] of segments) {
        box(a, .012, north, b - a, height - .012, thickness, back);
        box(a, height, north - .01, b - a, .03, thickness + .02, steel);
        walls.push([[a, z], [b, z]]);
        const bays = Math.max(1, Math.round((b - a) / 1.25)), bay = (b - a) / bays;
        box(a, .012, face, b - a, pegBottom - .012, .006, panelGrey);
        clad([b, face - .001], [a, face - .001], 'pegboard', pegTop, pegBottom);
        box(a, pegTop, face, b - a, printBottom - pegTop, .006, panelGrey);
        for (const y of [1.04, 1.46, 1.88]) box(a, y, face - .004, b - a, .005, .003, [.56, .57, .58]);
        for (let k = 0; k <= bays; k++) {
          const x = a + k * bay;
          box(x - .025, .012, north - .03, .05, printTop + .04, .03, steel);
          for (let y = .2; y < pegTop; y += .06) box(x - .006, y, north - .0315, .012, .03, .002, [.06, .06, .07]);
        }
        for (let k = 0; k < bays; k += 2) print(a + k * bay, Math.min(b, a + (k + 2) * bay));
        // Deep anthracite cheeks close the gondola ends, also beside the passage.
        for (const x of [a - .05, b]) box(x, .012, north - deckDepth - .02, .05, height + .03, thickness + deckDepth + .02, steel);
        obstacles.push({ kind: 'sales-wall', minX: a - .05, maxX: b + .05, minZ: north - .32, maxZ: south });
      }
      // Header and print bridging the passage into the Fotowelt.
      box(passage[0], pegTop - .05, north, passage[1] - passage[0], height - pegTop + .05, thickness, back);
      box(passage[0], pegTop - .05, face, passage[1] - passage[0], printBottom - pegTop + .05, .006, panelGrey);
      print(passage[0], passage[1]);
      for (const [a, b] of decks) {
        box(a, .012, north - deckDepth, b - a, deckHeight - .03, .03, red);
        box(a, .012, north - deckDepth + .03, b - a, deckHeight - .042, deckDepth - .03, shade(silver, .55));
        box(a, deckHeight - .03, north - deckDepth, b - a, .03, deckDepth, silver);
        box(a, deckHeight, north - deckDepth, b - a, .004, .02, shade(silver, 1.1));
        obstacles.push({ kind: 'base-deck', minX: a, maxX: b, minZ: north - deckDepth, maxZ: north });
      }
      const plain = segments.map(([a, b]) => [Math.max(a, ...decks.filter(d => d[0] <= a + 1e-6).map(d => d[1])), b]).filter(([a, b]) => b - a > .1);
      for (const [a, b] of plain) box(a, .012, north - .06, b - a, .12, .06, shade(panelGrey, .8));

      // Goods hang on wire hooks standing out of the pegboard.
      const hook = (x, y, length = .24) => {
        rod([x, y, face], [x, y + .025, face - length], .0035, wire);
        rod([x, y + .025, face - length], [x, y + .045, face - length - .015], .0035, wire);
      };
      // A soft camera bag: body, front pocket, optional flap with leather straps, carry handle and tag.
      function bag(cx, top, w, h, d, tint, k, style = rand(k) > .55 ? 'messenger' : 'shoulder') {
        const zb = face - .02, zf = zb - d, y0 = top - h;
        hook(cx, top + .04, d + .06);
        box(cx - w / 2, y0, zf, w, h, d, tint);
        box(cx - w / 2 + .012, top, zf + .01, w - .024, .018, d - .02, shade(tint, 1.08));
        box(cx - w * .4, y0 + h * .1, zf - .03, w * .8, h * .45, .03, shade(tint, .9));
        if (style === 'messenger') {
          box(cx - w / 2 - .004, top - h * .48, zf - .036, w + .008, h * .5, .012, shade(tint, .82));
          for (const side of [-1, 1]) box(cx + side * w * .24 - .015, top - h * .62, zf - .042, .03, h * .4, .006, [.58, .37, .2]);
        } else {
          box(cx - w * .36, y0 + h * .58, zf - .012, w * .72, .012, .012, shade(tint, .6));
        }
        rod([cx - w * .22, top + .005, zf + d / 2], [cx - w * .12, top + .06, zf + d / 2], .009, shade(tint, .7));
        rod([cx - w * .12, top + .06, zf + d / 2], [cx + w * .12, top + .06, zf + d / 2], .009, shade(tint, .7));
        rod([cx + w * .12, top + .06, zf + d / 2], [cx + w * .22, top + .005, zf + d / 2], .009, shade(tint, .7));
        if (rand(k + 5) > .35) {
          box(cx + w / 2 - .03, top - .2, zf - .045, .05, .09, .003, [.94, .93, .9]);
          box(cx + w / 2 - .025, top - .14, zf - .047, .04, .025, .002, [.95, .78, .12]);
        }
      }
      function packs(x0, x1, top, theme, w = .16, h = .3) {
        const count = Math.max(1, Math.floor((x1 - x0 + .03) / (w + .04)));
        for (let i = 0; i < count; i++) {
          const cx = x0 + w / 2 + i * (w + .04);
          hook(cx, top + .02, .1);
          box(cx - w / 2, top - h, face - .085, w, h, .06, [.9, .9, .88]);
          label(theme, [cx + w / 2, top - h, face - .087], [cx - w / 2, top - h, face - .087], [cx - w / 2, top, face - .087], [cx + w / 2, top, face - .087], theme);
        }
      }
      function cards(x0, x1, top, theme, h) {
        for (let k = 0; k < 4; k++) hook(x0 + .08 + k * (x1 - x0 - .16) / 3, top + .02, .1);
        box(x0, top - h, face - .07, x1 - x0, h, .05, [.82, .83, .84]);
        label(theme, [x1, top - h, face - .072], [x0, top - h, face - .072], [x0, top, face - .072], [x1, top, face - .072], theme);
      }
      function monopod(x, top, length, k) {
        hook(x, top + .02, .1);
        rod([x, top + .02, face - .1], [x, top - .08, face - .1], .006, black);
        cylinder([x, top - .08, face - .1], [0, -length * .45, 0], .019, black, 10);
        cylinder([x, top - .08 - length * .45, face - .1], [0, -length * .35, 0], .015, [.1, .1, .11], 10);
        cylinder([x, top - .08 - length * .8, face - .1], [0, -length * .2, 0], .011, [.12, .12, .13], 10);
        cylinder([x, top - .1, face - .1], [0, -.18, 0], .022, rand(k) > .5 ? [.62, .07, .09] : [.14, .14, .15], 10);
      }
      function gloves(x, top, k) {
        hook(x, top + .02, .12);
        for (const side of [-1, 1]) {
          const cx = x + side * .055, tint = shade(black, 1 + rand(k + side) * .6);
          box(cx - .045, top - .32, face - .16, .09, .2, .045, tint);
          for (let f = 0; f < 4; f++) box(cx - .042 + f * .022, top - .44, face - .155, .018, .13 - Math.abs(f - 1.5) * .02, .035, tint);
          box(cx - .05, top - .14, face - .165, .1, .1, .055, shade(tint, 1.2));
        }
      }
      function pouch(x, top, r, tall, tint) {
        hook(x, top + .02, .12 + r);
        cylinder([x, top - tall, face - .03 - r], [0, tall, 0], r, tint, 14);
        cylinder([x, top - .03, face - .03 - r], [0, .03, 0], r * 1.03, [.12, .32, .62], 14);
        rod([x - r * .5, top, face - .03 - r], [x + r * .5, top, face - .03 - r], .008, black);
      }
      const palette = [[.08, .08, .09], [.2, .21, .23], [.42, .43, .45], [.6, .6, .58], [.13, .18, .32], [.3, .33, .21],
        [.56, .44, .3], [.36, .47, .5], [.5, .48, .44], [.15, .15, .17]];
      const [s0, s1] = segments[0], half = (s0 + s1) / 2;
      // Tripod bay (photo 1): phone-tripod packs, monopods and mini tripods.
      packs(s0 + .06, s0 + .48, 2.1, 'pack-tripod');
      for (const [i, x] of [s0 + .62, s0 + .8, s0 + 1.04].entries()) monopod(x, 2.08, .9 - i * .06, i);
      packs(s0 + .06, s0 + .48, 1.56, 'pack-tripod');
      packs(s0 + .06, s0 + .48, 1.04, 'pack-hama');
      packs(s0 + .58, half - .06, .92, 'pack-hama');
      // Standing monopod on its feet and a boxed gimbal on the deck.
      const mx = s0 + .75, deck = deckHeight;
      cylinder([mx, deck + .12, north - .25], [0, .9, 0], .018, black, 10);
      cylinder([mx, deck + .55, north - .25], [0, .32, 0], .024, [.55, .08, .1], 10);
      for (let leg = 0; leg < 3; leg++) {
        const a = leg * 2.094 + .4;
        rod([mx, deck + .14, north - .25], [mx + Math.cos(a) * .16, deck + .01, north - .25 + Math.sin(a) * .12], .008, black);
      }
      box(s0 + .12, deck, north - .3, .17, .4, .13, [.1, .1, .11]);
      box(s0 + .12, deck + .1, north - .305, .17, .12, .004, [.9, .9, .9]);
      // Cleaning bay (photo 2, right): rows of blister cards with caps and blowers.
      for (const [i, y] of [2.12, 1.76, 1.4, 1.04].entries()) cards(half + .06, s1 - .06, y, i % 2 ? 'cards-cleaning' : 'cards-straps', .26);
      const [l0] = segments[1], bay = (segments[1][1] - l0) / Math.round((segments[1][1] - l0) / 1.25);
      // Strap bay (photo 2, middle): strap boxes, wrist straps, cleaning cards; transparent boxes on the deck.
      cards(l0 + .06, l0 + bay - .06, 2.16, 'cards-straps', .3);
      cards(l0 + .06, l0 + bay - .06, 1.74, 'cards-straps', .3);
      cards(l0 + .06, l0 + bay - .06, 1.32, 'cards-cleaning', .24);
      cards(l0 + .06, l0 + bay * .55, .96, 'cards-cleaning', .22);
      for (const [i, x] of [l0 + .25, l0 + .62].entries()) {
        box(x - .16, deck, north - .38, .32, .2, .3, [.86, .9, .92, .32], interiorGlass);
        for (let k = 0; k < 4; k++) box(x - .13 + k * .065, deck + .01, north - .32 + (k % 2) * .08, .055, .14 + rand(k + i) * .04, .1, [.93, .93, .92]);
      }
      box(l0 + .86, deck, north - .3, .2, .14, .16, black);
      // Glove bay with the slanted wire shelf of glove boxes and lens pouches above.
      const g0 = l0 + bay;
      box(g0 + .05, 1.18, face - .4, bay - .1, .012, .34, wire);
      quad(opaque, [g0 + .05, 1.19, face - .4], [g0 + bay - .05, 1.19, face - .4], [g0 + bay - .05, 1.29, face - .02], [g0 + .05, 1.29, face - .02], shade(wire, .9));
      box(g0 + .05, 1.18, face - .42, bay - .1, .06, .02, wire);
      const shelfY = 1.2;
      for (let k = 0; k < 8; k++) {
        const x = g0 + .1 + k * (bay - .2) / 8;
        box(x, shelfY, face - .36, (bay - .2) / 8 - .015, .11, .26, [.9, .9, .91]);
      }
      label('cards-coopph', [g0 + bay - .1, shelfY + .002, face - .365], [g0 + .1, shelfY + .002, face - .365],
        [g0 + .1, shelfY + .112, face - .365], [g0 + bay - .1, shelfY + .112, face - .365], 'cards-coopph');
      for (const [i, x] of [g0 + .3, g0 + .62, g0 + .94].entries()) gloves(x, .98, i + 20);
      pouch(g0 + .3, 2.1, .055, .16, [.08, .08, .09]);
      pouch(g0 + .5, 2.1, .06, .2, [.07, .07, .08]);
      box(g0 + .67, 1.5, face - .02, .3, .42, .02, [.18, .17, .16]);
      label('poster-coaching', [g0 + .97, 1.5, face - .022], [g0 + .67, 1.5, face - .022], [g0 + .67, 1.92, face - .022], [g0 + .97, 1.92, face - .022], 'poster-coaching');
      // Camo stool on the deck, as photographed.
      const st = [g0 + .45, north - .22];
      for (const [dx, dz] of [[-.13, -.1], [.13, -.1], [0, .12]]) rod([st[0] + dx, deck + .005, st[1] + dz], [st[0] - dx * .2, deck + .42, st[1] - dz * .2], .008, black);
      triangle(opaque, [st[0] - .17, deck + .44, st[1] - .12], [st[0] + .17, deck + .44, st[1] - .12], [st[0], deck + .44, st[1] + .16], [.34, .37, .22]);
      triangle(opaque, [st[0] - .17, deck + .44, st[1] - .12], [st[0], deck + .44, st[1] + .16], [st[0] - .1, deck + .36, st[1] + .02], [.24, .27, .16]);
      // Pouch bay, then rows of camera bags along the east bays (photo 3) and backpacks at the end.
      const p0 = g0 + bay;
      for (const [i, x] of [p0 + .15, p0 + .36, p0 + .58].entries()) pouch(x, 2.12, .07 + i * .01, .26 + i * .03, [.06, .06, .07]);
      bag(p0 + .9, 2.14, .26, .32, .14, palette[1], 41, 'shoulder');
      for (const [i, x] of [p0 + .15, p0 + .45].entries()) bag(x, 1.62, .26, .2, .1, palette[i ? 1 : 0], 50 + i, 'shoulder');
      bag(p0 + .85, 1.62, .32, .24, .12, palette[2], 52);
      bag(p0 + .3, 1.12, .34, .22, .1, palette[0], 53, 'shoulder');
      bag(p0 + .82, 1.12, .3, .24, .1, palette[8], 54);
      for (let k = 0; k < 2; k++) box(p0 + .1 + k * .5, deck, north - .42, .44, .26 - k * .06, .34, [.06, .06, .07]);
      box(p0 + .1, deck + .26, north - .4, .44, .05, .3, [.1, .1, .11]);
      let k = 60;
      for (let x0 = p0 + bay; x0 < segments[1][1] - .3; x0 += bay) {
        const backpacks = x0 > segments[1][1] - 2 * bay - .01;
        for (const top of backpacks ? [2.15, 1.35] : [2.16, 1.74, 1.32, .92]) {
          const count = backpacks ? 2 : 3;
          for (let i = 0; i < count; i++) {
            const w = backpacks ? .36 : .26 + rand(k) * .1, h = backpacks ? .62 : .2 + rand(k + 1) * .1;
            const cx = x0 + (i + .5) * bay / count + (rand(k + 2) - .5) * .05;
            bag(cx, top, Math.min(w, bay / count - .03), h, backpacks ? .2 : .1 + rand(k + 3) * .06, palette[Math.floor(rand(k + 4) * palette.length)], k);
            k += 7;
          }
        }
        if (decks.some(([a, b]) => x0 >= a - 1e-6 && x0 + bay <= b + 1e-6)) {
          for (let i = 0; i < 2; i++) {
            const w = .34 + rand(k) * .12, tint = palette[Math.floor(rand(k + 1) * palette.length)];
            box(x0 + .08 + i * bay / 2, deck, north - .36, w, .22 + rand(k + 2) * .08, .28, tint);
            box(x0 + .08 + i * bay / 2 + .03, deck + .05, north - .365, w - .06, .1, .005, shade(tint, .85));
            k += 5;
          }
        }
      }
    }
    // Aluminium brochure rack on castors beside the WC block; it can be pushed like the stands.
    function magazineRack(id, x, z) {
      return movable(id, 'magazine-rack', () => {
        const P = frameOf(x, z, -Math.PI / 2), I = tint => warm([...tint, indoorAlpha]), alu = I([.8, .81, .82]);
        obox(P, -.42, .42, .07, .11, -.22, .22, alu);
        for (const [a, b] of [[-.38, -.18], [.38, -.18], [-.38, .18], [.38, .18]]) {
          cylinder(P(a, .035, b - .02), [0, 0, .04], .035, I([.12, .12, .13]), 8);
          obox(P, a - .015, a + .015, .06, .08, b - .02, b + .02, alu);
        }
        for (const a of [-.4, .37]) obox(P, a, a + .03, .11, 1.78, -.03, .03, alu);
        obox(P, -.37, .37, .16, 1.72, -.03, -.018, I([.74, .75, .76]));
        obox(P, -.4, .4, 1.75, 1.79, -.03, .03, alu);
        for (const [k, y] of [.36, .74, 1.12, 1.5].entries()) {
          obox(P, -.37, .37, y - .03, y + .02, .09, .13, alu);
          obox(P, -.37, .37, y - .03, y - .01, -.02, .13, shade(alu, .85));
          const theme = k % 2 ? 'magazines-b' : 'magazines-a';
          label(theme, P(.37, y, .105), P(-.37, y, .105), P(-.37, y + .21, .04), P(.37, y + .21, .04), theme);
        }
        const corners = [[-.43, -.23], [.43, -.23], [.43, .23], [-.43, .23]].map(([a, b]) => P(a, 0, b));
        const obstacle = {
          kind: 'magazine-rack', minX: Math.min(...corners.map(c => c[0])), maxX: Math.max(...corners.map(c => c[0])),
          minZ: Math.min(...corners.map(c => c[2])), maxZ: Math.max(...corners.map(c => c[2])),
        };
        obstacles.push(obstacle);
        return obstacle;
      });
    }
    // The area right of the staff door, rebuilt from the owner's interior photographs (December 2026):
    // curtain to the ceiling, tripod wall, red-framed showcases, DJI island and the sales counter.
    function furnishServiceCorner() {
      const rand = k => { const v = Math.sin(k * 12.9898 + 78.233) * 43758.5453; return v - Math.floor(v); };
      const red = [.78, .07, .09], alu = [.80, .81, .82], black = [.07, .07, .08], white = [.93, .93, .91];
      const pane = [.74, .84, .88, .16], dark = [.18, .19, .2], oak = [.80, .65, .47];
      const [doorX, wallZ] = staffEntrance.center;

      // Exit sign above the door, thermostats and switches on the narrow wall beside it.
      box(doorX - .2, 2.33, wallZ + .005, .4, .18, .06, white);
      panel([doorX, wallZ], [0, 1], .36, 2.345, 2.495, 'exit-sign', .067, white);
      const strip = doorX + staffEntrance.width / 2 + .03;
      for (const y of [1.5, 1.33]) {
        box(strip, y, wallZ + .004, .1, .13, .022, [.9, .9, .88]);
        box(strip + .02, y + .055, wallZ + .026, .06, .05, .003, [.16, .2, .22]);
      }
      for (const y of [1.06, .96, .78]) box(strip + .015, y, wallZ + .004, .075, .075, .014, [.95, .95, .93]);

      // Pleated curtain from the ceiling closing the storage niche up to the tripod wall.
      const niche = [15.52, 17.95], curtainZ = wallZ + .06, top = 3.34, cloth = [.8, .68, .55];
      const folds = Math.round((niche[1] - niche[0]) / .15), fold = (niche[1] - niche[0]) / folds;
      for (let k = 0; k < folds; k++) {
        const x0 = niche[0] + k * fold, seam = k === Math.round(folds * .45), low = .05 + rand(k) * .035;
        const a = [x0 + (seam ? .008 : 0), curtainZ], m = [x0 + fold / 2, curtainZ + .055], b = [x0 + fold, curtainZ];
        quad(opaque, at(a, low), at(m, low + .012), at(m, top), at(a, top), shade(cloth, .88 + rand(k + 40) * .06));
        quad(opaque, at(m, low + .012), at(b, low), at(b, top), at(m, top), shade(cloth, 1.02));
      }
      wall([niche[0], curtainZ + .059], [niche[1], curtainZ + .059], shade(cloth, .8), top, top - .07, false);
      rod([niche[0] - .04, top + .035, curtainZ + .03], [niche[1] + .02, top + .035, curtainZ + .03], .013, black);
      for (const x of [niche[0], niche[1] - .1]) box(x, top + .03, curtainZ + .015, .03, dimensions.ceiling - top - .03, .03, black);
      walls.push([[niche[0], curtainZ + .03], [niche[1], curtainZ + .03]]);

      // Tripod wall: red slotted posts, pegboard panels, fork hooks with black QR cards and two poster heads.
      const back = 17.95, face = 18.05, z0 = .58, z1 = 3.08, mid = (z0 + z1) / 2;
      box(back, .012, 0, face - back, 2.98, z1, [.70, .71, .72]);
      clad([face + .003, z1], [face + .003, z0], 'pegboard', 2.22, .14);
      for (const y of [.74, 1.62]) box(face + .003, y, z0 + .03, .004, .006, z1 - z0 - .06, [.58, .59, .6]);
      panel([face, (mid + z1) / 2], [1, 0], 1.2, 2.26, 2.88, 'poster-passbild', .03, [.85, .86, .87]);
      panel([face, (z0 + mid) / 2], [1, 0], 1.2, 2.26, 2.88, 'poster-bewerbung', .03, [.85, .86, .87]);
      box(back, 2.88, z0, face - back + .05, .1, z1 - z0, [.86, .86, .86]);
      for (const z of [z0, mid, z1]) {
        box(back - .005, .012, z - .03, face - back + .03, 3.0, .06, red);
        for (let y = .2; y < 2.8; y += .05) box(face + .026, y, z - .006, .002, .025, .012, [.35, .03, .04]);
      }
      box(face, .012, z0, .42, .1, z1 - z0, red);
      box(face, .112, z0 + .03, .41, .028, z1 - z0 - .06, [.76, .77, .78]);
      let n = 0;
      for (const [b0, b1] of [[z0, mid], [mid, z1]]) {
        for (const [row, y] of [[0, 2.06], [1, 1.32]]) {
          box(face, y, b0 + .03, .06, .03, b1 - b0 - .06, alu);
          for (let k = 0; k < 8; k++) {
            const z = b0 + .12 + k * (b1 - b0 - .24) / 7, cx = face + .13;
            n += 1;
            // Black fork hook rising from the rail, the QR card standing on the rail behind it.
            for (const side of [-.018, .018]) rod([face + .05, y + .015, z + side], [face + .2, y + .07, z + side * 1.4], .005, black);
            label('qr-card', [face + .075, y + .03, z - .04], [face + .075, y + .03, z + .04],
              [face + .045, y + .135, z + .04], [face + .045, y + .135, z - .04], 'qr-card');
            if (row === 0 || rand(n) > .3) {
              const length = row === 0 ? .5 + rand(n) * .2 : .42 + rand(n + 3) * .3;
              box(cx - .028, y - .045, z - .028, .056, .06, .056, black);
              cylinder([cx, y - .06, z], [0, -.08, 0], .022, [.12, .12, .13], 8);
              if (rand(n + 7) > .5) cylinder([cx, y - .1, z], [0, -.018, 0], .025, rand(n + 8) > .5 ? [.15, .4, .78] : [.7, .1, .12], 8);
              const legs = row === 0 || rand(n + 2) > .5 ? [[-.016, -.012], [.016, -.012], [0, .016]] : [[0, 0]];
              for (const [dx, dz] of legs) {
                cylinder([cx + dx, y - .14, z + dz], [0, -length * .55, 0], .013, black, 6);
                cylinder([cx + dx, y - .14 - length * .55, z + dz], [0, -length * .45, 0], .01, [.1, .1, .11], 6);
                cylinder([cx + dx, y - .14 - length * .55, z + dz], [0, -.025, 0], .016, [.05, .05, .05], 6);
              }
            }
          }
        }
        // Three tripods with video or ball heads standing on the base, legs spread onto the floor.
        for (const f of [.2, .5, .8]) {
          const cz = b0 + (b1 - b0) * f, cx = face + .24, headY = 1.05 + rand(n + f * 10) * .25;
          box(cx - .055, headY, cz - .05, .11, .1, .1, black);
          cylinder([cx, headY - .04, cz], [0, .04, 0], .045, rand(n + f) > .4 ? [.75, .08, .1] : [.12, .12, .13], 10);
          if (rand(n + f * 3) > .4) rod([cx, headY + .08, cz], [cx + .34, headY + .02, cz + .05], .009, black);
          for (let leg = 0; leg < 3; leg++) {
            const angle = leg * 2.094 + .5 + f, knee = headY * .5;
            const foot = [cx + Math.cos(angle) * .3, .015, cz + Math.sin(angle) * .26];
            const middle = [cx + (foot[0] - cx) * .5, knee, cz + (foot[2] - cz) * .5];
            rod([cx, headY - .04, cz], middle, .014, black);
            rod(middle, foot, .01, [.1, .1, .11]);
          }
        }
      }
      obstacles.push({ kind: 'tripod-wall', minX: back - .01, maxX: face + .5, minZ: 0, maxZ: z1 + .04 });

      // Orange case on the back of the tripod wall, DNP media boxes and the blue bin by the curtain.
      box(back - .22, 1.08, z1 - .46, .22, .3, .36, [.93, .40, .12]);
      box(back - .25, 1.3, z1 - .33, .03, .03, .1, [.7, .27, .07]);
      box(back - .224, 1.2, z1 - .44, .004, .05, .32, [.98, .96, .92]);
      const cardboard = [.78, .62, .41];
      for (const [theme, y] of [['dnp-ds40', .012], ['dnp-ds40', .247], ['dnp-ds620', .482]]) {
        box(17.43, y, 2.2, .46, .235, .3, cardboard);
        panel([17.66, 2.5], [0, 1], .45, y + .003, y + .232, theme, .003, cardboard);
      }
      obstacles.push({ kind: 'boxes', minX: 17.42, maxX: 17.9, minZ: 2.19, maxZ: 2.51 });
      const bin = [strip + .01, 2.2];
      box(bin[0], .012, bin[1], .38, .46, .3, [.46, .51, .6]);
      box(bin[0] - .015, .46, bin[1] - .015, .41, .05, .33, [.30, .34, .40]);
      box(bin[0] - .008, .42, bin[1] - .008, .396, .11, .316, [.14, .29, .70]);
      quad(opaque, [bin[0] + .03, .534, bin[1] + .03], [bin[0] + .35, .534, bin[1] + .03],
        [bin[0] + .35, .534, bin[1] + .27], [bin[0] + .03, .534, bin[1] + .27], [.05, .09, .25]);
      for (let k = 0; k < 5; k++) box(bin[0] + .07 + k * .055, .1, bin[1] + .3, .025, .25, .004, [.17, .19, .23]);
      obstacles.push({ kind: 'bin', minX: bin[0] - .02, maxX: bin[0] + .4, minZ: bin[1] - .02, maxZ: bin[1] + .32 });

      // Glass showcases in a red frame along the north wall: grey filler beside the tripod wall,
      // red plinths, pegboard backs, glass shelves and boxed goods; alpine photographs above.
      const filler = [face, face + .45], run = [filler[1], 25.25], depth = .6, cabinets = 6;
      const cabinet = (run[1] - run[0] - .14) / cabinets;
      const palette = [white, white, white, [.13, .13, .14], [.88, .42, .14], [.6, .61, .63], [.55, .72, .86], [.9, .74, .76]];
      box(filler[0], .012, 0, filler[1] - filler[0], 2.3, depth, [.72, .73, .74]);
      box(run[0], .012, .02, .07, 2.3, depth, red);
      box(run[1] - .07, .012, .02, .07, 2.3, depth, red);
      box(run[0], 1.98, .02, run[1] - run[0], .32, depth + .04, red);
      for (let i = 0; i < cabinets; i++) {
        const xa = run[0] + .07 + i * cabinet, xb = xa + cabinet;
        box(xa, .012, .03, cabinet, .1, depth - .03, red);
        box(xa, .112, .03, cabinet, .02, depth - .05, [.93, .93, .92]);
        clad([xa, .035], [xb, .035], 'pegboard', 1.98, .132);
        box(xa, 1.93, .05, cabinet, .016, .5, [1, .99, .95]);
        if (i > 0) box(xa - .01, .112, .04, .02, 1.87, .55, alu);
        for (const y of [.5, .88, 1.26, 1.64]) {
          quad(interiorGlass, [xa + .01, y, .04], [xb - .01, y, .04], [xb - .01, y, .55], [xa + .01, y, .55], [.72, .84, .86, .28]);
          box(xa + .01, y - .012, .54, cabinet - .02, .012, .012, alu);
        }
        for (const x of [xa + .01, xa + cabinet / 2]) {
          wall([x, depth - .015], [x + cabinet / 2 - .01, depth - .015], pane, 1.93, .142, false, interiorGlass);
          box(x, .132, depth - .02, .015, 1.8, .01, alu);
        }
        for (const [level, y] of [.132, .5, .88, 1.26, 1.64].entries()) {
          for (let k = 0, cursor = xa + .05; ; k++) {
            const seed = i * 101 + level * 17 + k;
            const w = .09 + rand(seed) * .12, h = .1 + rand(seed + 1) * .18, d = .08 + rand(seed + 2) * .14;
            if (cursor + w > xb - .05) break;
            const tint = palette[Math.floor(rand(seed + 4) * palette.length)], z = .1 + rand(seed + 3) * (.4 - d);
            box(cursor, y + .003, z, w, h, d, tint);
            if (tint === white && w > .1 && h > .14) {
              const theme = rand(seed + 6) > .45 ? 'box-flash' : 'box-camera', front = z + d + .002;
              label(theme, [cursor, y + .003, front], [cursor + w, y + .003, front], [cursor + w, y + .003 + h, front], [cursor, y + .003 + h, front], theme);
            }
            cursor += w + .02 + rand(seed + 5) * .035;
          }
        }
      }
      panel([filler[0] + 2.3, 0], [0, 1], 4.6, 2.32, 3.17, 'nature-band', .03, [.3, .3, .3]);
      panel([(filler[0] + 4.6 + run[1]) / 2, 0], [0, 1], run[1] - filler[0] - 4.6, 2.32, 3.17, 'nature-band-east', .03, [.3, .3, .3]);
      box(run[1] + .1, 2.92, .01, 1.05, .3, .24, [.94, .93, .89]);
      box(run[1] + .13, 2.94, .25, .99, .03, .004, [.62, .62, .6]);
      obstacles.push({ kind: 'showcases', minX: filler[0], maxX: run[1], minZ: 0, maxZ: depth + .06 });

      // DJI island in oak: on each long side a backlit picture and a glass cabinet, arranged point-symmetrically;
      // a low screen strip and a backlit dji box on the top, a tall grey screen wall towards the counter.
      const ix0 = 18.85, ix1 = 21.05, iz0 = 1.55, iz1 = 2.45, split = (ix0 + ix1) / 2, spine = (iz0 + iz1) / 2;
      box(ix0, .012, iz0, ix1 - ix0, .06, iz1 - iz0, shade(oak, .7));
      box(ix0, .072, iz0, .04, .85, iz1 - iz0, oak);
      box(ix1 - .04, .072, iz0, .04, .85, iz1 - iz0, oak);
      box(ix0 + .04, .072, spine - .015, ix1 - ix0 - .08, .85, .03, shade(oak, .92));
      box(split - .02, .072, iz0, .04, .85, iz1 - iz0, oak);
      for (const [z, outward, lightFrom, theme] of [[iz1, 1, ix0, 'dji-lightbox-valley'], [iz0, -1, split, 'dji-lightbox']]) {
        const glassFrom = lightFrom === ix0 ? split : ix0, inner = outward > 0 ? spine + .015 : spine - .015;
        const near = Math.min(z, inner), far = Math.max(z, inner);
        // Solid backlit half.
        const half = (ix1 - ix0) / 2;
        box(lightFrom + (lightFrom === ix0 ? .04 : .02), .072, near, half - .06, .85, far - near, oak);
        panel([lightFrom + half / 2, z], [0, outward], half - .16, .12, .84, theme, .004, [.9, .9, .88]);
        // Glass cabinet half with two shelves of white DJI boxes.
        const gx0 = glassFrom + (glassFrom === ix0 ? .04 : .02), gx1 = gx0 + (ix1 - ix0) / 2 - .06;
        box(gx0, .4, near, gx1 - gx0, .018, far - near, oak);
        for (const yy of [.072, .418]) {
          for (let k = 0, cursor = gx0 + .04; ; k++) {
            const seed = Math.round(z * 100 + yy * 1000) + k, w = .1 + rand(seed) * .12;
            if (cursor + w > gx1 - .03) break;
            const h = .1 + rand(seed + 1) * .2, d = Math.min(far - near - .08, .14 + rand(seed + 4) * .12);
            box(cursor, yy + .002, outward > 0 ? z - .04 - d : z + .04, w, h, d, rand(seed + 2) > .15 ? [.95, .95, .94] : [.2, .2, .22]);
            cursor += w + .03;
          }
        }
        box(gx0, .9, near, gx1 - gx0, .012, far - near, [1, .98, .92]);
        for (const x of [gx0, (gx0 + gx1) / 2]) wall([x, z - outward * .012], [x + (gx1 - gx0) / 2, z - outward * .012], pane, .9, .08, false, interiorGlass);
        box((gx0 + gx1) / 2 - .02, .45, z - outward * .02 - .005, .04, .04, .01, [.75, .76, .78]);
      }
      box(ix0 - .02, .92, iz0 - .02, ix1 - ix0 + .04, .04, iz1 - iz0 + .04, oak);
      box(ix0 + .1, .96, 1.74, 1.55, .42, .07, [.42, .44, .46]);
      panel([ix0 + .875, 1.81], [0, 1], 1.5, .985, 1.355, 'dji-strip', .003, [.42, .44, .46]);
      box(ix0 + 1.65, .96, 1.74, .55, .42, .07, [.62, .64, .66]);
      panel([ix0 + 1.925, 1.81], [0, 1], .5, .985, 1.355, 'dji-logo', .003, [.62, .64, .66]);
      label('dji-sign', [ix0 + .75, 1.38, 1.79], [ix0 + 1.05, 1.38, 1.79], [ix0 + 1.05, 1.78, 1.785], [ix0 + .75, 1.78, 1.785], 'dji-sign');
      box(ix0 + .73, 1.38, 1.76, .34, .012, .06, [.85, .9, .92]);
      const drone = (x, y, z, s, ducted = false) => {
        box(x - .06 * s, y, z - .1 * s, .12 * s, .06 * s, .2 * s, [.42, .43, .45]);
        for (const [ax, az] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
          const tip = [x + ax * .12 * s, y + .035 * s, z + az * .1 * s];
          if (ducted) {
            for (let k = 0; k < 8; k++) {
              const a = k / 8 * Math.PI * 2, b = (k + 1) / 8 * Math.PI * 2, r = .065 * s;
              rod([tip[0] + Math.cos(a) * r, tip[1], tip[2] + Math.sin(a) * r], [tip[0] + Math.cos(b) * r, tip[1], tip[2] + Math.sin(b) * r], .008 * s, [.45, .46, .48]);
            }
          } else {
            rod([x, y + .03 * s, z], tip, .008 * s, [.3, .31, .33]);
            box(tip[0] - .06 * s, tip[1] + .012 * s, tip[2] - .012 * s, .12 * s, .004, .024 * s, [.55, .56, .58]);
          }
        }
      };
      const stand = (x, z, height) => {
        box(x - .14, .96, z - .1, .28, .006, .2, [.58, .6, .62]);
        cylinder([x, .966, z], [0, height, 0], .018, [.6, .61, .63], 10);
        return .966 + height;
      };
      const tent = (x, z) => box(x, .96, z, .09, .055, .012, [.97, .97, .96]);
      drone(ix0 + 1.2, stand(ix0 + 1.2, 2.05, .3), 2.05, 1.1, true);
      drone(ix0 + 1.45, .966, 2.22, 1.0);
      box(ix0 + 1.62, .96, 2.15, .2, .035, .1, [.33, .34, .36]);
      box(ix0 + 1.64, .995, 2.16, .14, .003, .07, [.08, .12, .15]);
      for (const x of [ix0 + .35, ix0 + .55]) {
        box(x - .12, .96, 2.0, .24, .006, .3, [.58, .6, .62]);
        cylinder([x, .966, 2.15], [0, .26, 0], .022, [.12, .12, .13], 10);
        box(x - .03, 1.22, 2.12, .06, .05, .06, [.15, .15, .16]);
        rod([x, 1.25, 2.15], [x + .05, 1.33, 2.15], .015, [.15, .15, .16]);
      }
      for (const x of [ix0 + .3, ix0 + .55, ix0 + 1.1, ix0 + 1.35, ix0 + 1.75]) tent(x, 2.36);
      drone(ix0 + .5, .966, 1.65, .9);
      tent(ix0 + .8, 1.58);
      obstacles.push({ kind: 'dji-island', minX: ix0 - .03, maxX: ix1 + .1, minZ: iz0 - .03, maxZ: iz1 + .03 });
      // Tall grey screen wall between island and counter, the DJI Mini screen on its counter side.
      box(ix1, .012, iz0, .07, 1.62, iz1 - iz0, [.62, .64, .66]);
      panel([ix1 + .07, 2.0], [1, 0], .8, .98, 1.48, 'dji-screen', .004, [.3, .31, .32]);

      // Sales counter continuing east of the island: white top, red perforated panels in grey frames,
      // staff side towards the showcases with the monitor, plants and the digitising flyers.
      const cx0 = ix1 + .07, cx1 = 24.6, cz0 = 1.65, cz1 = 2.4;
      box(cx0, .012, cz0, cx1 - cx0, .95, cz1 - cz0, [.74, .75, .76]);
      for (let k = 0, count = Math.round((cx1 - cx0) / .62), span = (cx1 - cx0) / count; k < count; k++) {
        panel([cx0 + (k + .5) * span, cz1], [0, 1], span - .05, .08, .9, 'counter-end', .012, red);
      }
      panel([cx1, (cz0 + cz1) / 2], [1, 0], cz1 - cz0 - .04, .08, .9, 'counter-end', .012, red);
      box(cx0 - .01, .95, cz0 - .03, cx1 - cx0 + .05, .045, cz1 - cz0 + .1, [.93, .92, .89]);
      drone(cx0 + .3, stand(cx0 + .3, 2.15, .22) - .015, 2.15, 1.3);
      box(cx0 + .55, .995, 2.1, .24, .04, .12, [.38, .39, .41]);
      box(cx0 + .58, 1.035, 2.11, .14, .003, .08, [.08, .12, .15]);
      box(23.2, .995, 1.8, .24, .03, .18, black);
      box(23.295, 1.025, 1.87, .05, .3, .04, black);
      box(23.03, 1.2, 1.83, .62, .38, .035, [.05, .05, .06]);
      for (let k = 0; k < 4; k++) {
        const px = 23.85 + k * .16, pz = 2.18 + (k % 2) * .08;
        cylinder([px, .995, pz], [0, .1, 0], .055, [.87, .85, .77], 10);
        for (let l = 0; l < 9; l++) {
          const a = l * .7 + k, reach = .035 + rand(k * 10 + l + 5) * .03;
          rod([px, 1.08, pz], [px + Math.cos(a) * reach, 1.12 + rand(k * 10 + l) * .07, pz + Math.sin(a) * reach], .008, shade([.32, .5, .27], .85 + rand(l) * .3));
        }
      }
      box(24.25, .995, 2.05, .21, .02, .3, [.85, .88, .9]);
      for (let k = 0; k < 3; k++) {
        const x = 24.28, y = 1.015 + k * .07, z = 2.4 - k * .07;
        label('flyer-digital', [x, y, z], [x + .15, y, z], [x + .15, y + .21, z - .03], [x, y + .21, z - .03], 'flyer-digital');
      }
      obstacles.push({ kind: 'counter', minX: cx0, maxX: cx1 + .03, minZ: cz0 - .04, maxZ: cz1 + .07 });
    }

    for (const [index, { x, z, art }] of plotters.entries()) {
      const id = 'canon-pro-2000-' + (index + 1);
      const { width, depth } = Plotter.dimensions;
      const item = movable(id, 'plotter', () => {
        shadow(x + .02, z + .02, width - .04, depth - .04, .019, .29);
        Plotter.add(mesh, x, z, art);
        const obstacle = { id, minX: x, maxX: x + width, minZ: z, maxZ: z + depth };
        obstacles.push(obstacle);
        return obstacle;
      });
      item.equipment = {
        id, model: 'Canon imagePROGRAF PRO-2000', position: [x, 0, z], dimensions: Plotter.dimensions,
        basketPosition: 1, placementVerified: false, source: Plotter.source,
      };
      equipment.push(item.equipment);
      // Fine-art samples hang on the Fotowelt side of the sales wall behind each plotter.
      const frameX = x - .04, wallZ = salesWall.z + salesWall.thickness / 2;
      box(frameX, 1.02, wallZ, 1.19, .64, .044, colors.dark);
      box(frameX + .02, 1.04, wallZ + .044, 1.15, .60, .011, [.86, .846, .805]);
      texturedQuad(art, [[frameX + .104, 1.12, wallZ + .056], [frameX + 1.09, 1.12, wallZ + .056],
        [frameX + 1.09, 1.556, wallZ + .056], [frameX + .104, 1.556, wallZ + .056]], [[0, 1], [1, 1], [1, 0], [0, 0]]);
    }
    band([25.6, salesWall.z + salesWall.thickness / 2 - .04], [33.55, salesWall.z + salesWall.thickness / 2 - .04], [0, 1],
      'FOTOWELT  |  FINEART-DRUCK', 'red', 2.37, 1.92);
    // Large framed panoramas fill the rest of the Fotowelt face; read from the south, the viewer's left is west.
    for (const [x0, theme] of [[30.42, 'panorama-dolomites'], [33.36, 'panorama-lake']]) {
      const wallZ = salesWall.z + salesWall.thickness / 2, x1 = x0 + 2.56;
      box(x0, .98, wallZ, x1 - x0, .86, .044, colors.dark);
      box(x0 + .025, 1.005, wallZ + .044, x1 - x0 - .05, .81, .011, [.86, .846, .805]);
      label(theme, [x0 + .08, 1.07, wallZ + .057], [x1 - .08, 1.07, wallZ + .057], [x1 - .08, 1.75, wallZ + .057], [x0 + .08, 1.75, wallZ + .057], theme);
    }
    indoor(furnishServiceCorner);
    indoor(furnishWashroom, true);
    indoor(furnishSalesWall, true);
    magazineRack('magazine-rack', 20.45, 4.9);
    const doors = [createStaffDoor(box), ...washroomDoors.map(spec => createDoor(spec, box))];

    return {
      opaque: new Float32Array(opaque), glass: new Float32Array(glass), interiorGlass: new Float32Array(interiorGlass),
      staffDoor: doors[0], doors,
      shadows: new Float32Array(shadows), surfaces: Array.from(surfaces.values(), item =>
        ({ ...item, vertices: new Float32Array(item.vertices) })),
      labels, obstacles, exteriorObstacles, walls, equipment, movables, footprint, buildingFootprint, neighborFootprint,
      tenancy, partition, dimensions, assumptions, entrance, walkway, sunOffset,
    };
  }

  function distanceToSegment(x, z, a, b) {
    const dx = b[0] - a[0], dz = b[1] - a[1], length = dx * dx + dz * dz;
    const t = length ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / length)) : 0;
    return Math.hypot(x - a[0] - t * dx, z - a[1] - t * dz);
  }
  const doorsOf = scene => scene.doors ?? (scene.staffDoor ? [scene.staffDoor] : []);
  // The nearest door within arm's length, preferring the one the walker faces.
  function reachableDoor(scene, player) {
    const forward = [-Math.sin(player.yaw), -Math.cos(player.yaw)];
    let best = null, bestScore = Infinity;
    for (const door of doorsOf(scene)) {
      if (!door.reachable(player)) continue;
      const mid = [(door.hinge[0] + door.tip[0]) / 2 - player.x, (door.hinge[1] + door.tip[1]) / 2 - player.z];
      const score = distanceToSegment(player.x, player.z, door.hinge, door.tip) + (forward[0] * mid[0] + forward[1] * mid[1] < 0 ? 1.5 : 0);
      if (score < bestScore) { best = door; bestScore = score; }
    }
    return best;
  }
  function blocked(scene, x, z, radius = .25, ignore = null) {
    if (!Number.isFinite(x) || !Number.isFinite(z) || x < -98 || x > 154 || z < -132 || z > 129) return true;
    if (doorsOf(scene).some(door => door.blocks(x, z, radius))) return true;
    if (scene.walls.some(([a, b]) => distanceToSegment(x, z, a, b) < radius)) return true;
    const overlaps = o => o !== ignore && x > o.minX - radius && x < o.maxX + radius && z > o.minZ - radius && z < o.maxZ + radius;
    return scene.obstacles.some(overlaps) || scene.exteriorObstacles.some(overlaps);
  }

  // Liang–Barsky: does the segment a–b touch the rectangle?
  function segmentHitsBox(a, b, box) {
    let t0 = 0, t1 = 1;
    const dx = b[0] - a[0], dz = b[1] - a[1];
    for (const [p, q] of [[-dx, a[0] - box.minX], [dx, box.maxX - a[0]], [-dz, a[1] - box.minZ], [dz, box.maxZ - a[1]]]) {
      if (Math.abs(p) < 1e-12) { if (q < 0) return false; continue; }
      const r = q / p;
      if (p < 0) t0 = Math.max(t0, r); else t1 = Math.min(t1, r);
      if (t0 > t1) return false;
    }
    return true;
  }
  // Whether a pushed object's footprint would touch walls, the staff door or other furniture.
  function boxBlocked(scene, box, ignore, margin = .03) {
    const grown = { minX: box.minX - margin, maxX: box.maxX + margin, minZ: box.minZ - margin, maxZ: box.maxZ + margin };
    if (![box.minX, box.maxX, box.minZ, box.maxZ].every(Number.isFinite) || grown.minX < -98 || grown.maxX > 154 ||
      grown.minZ < -132 || grown.maxZ > 129) return true;
    if (scene.walls.some(([a, b]) => segmentHitsBox(a, b, grown))) return true;
    if (doorsOf(scene).some(door => segmentHitsBox(door.hinge, door.tip, grown))) return true;
    const overlaps = o => o !== ignore && grown.minX < o.maxX && grown.maxX > o.minX && grown.minZ < o.maxZ && grown.maxZ > o.minZ;
    return scene.obstacles.some(overlaps) || scene.exteriorObstacles.some(overlaps);
  }
  function move(scene, player, right, forward, seconds, running = false, carried = null) {
    const distance = Math.min(.1, Math.max(0, seconds)) * (running && !carried ? 3.6 : carried ? 1.3 : 1.7);
    const length = Math.max(1, Math.hypot(right, forward));
    const dx = (Math.cos(player.yaw) * right - Math.sin(player.yaw) * forward) / length * distance;
    const dz = (-Math.sin(player.yaw) * right - Math.cos(player.yaw) * forward) / length * distance;
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dz) / .1)), next = { ...player };
    const attempt = (sx, sz) => {
      if (blocked(scene, next.x + sx, next.z + sz, .25, carried?.obstacle)) return;
      if (carried && !shiftMovable(scene, carried, sx, sz)) return;
      next.x += sx;
      next.z += sz;
    };
    for (let i = 0; i < steps; i++) {
      attempt(dx / steps, 0);
      attempt(0, dz / steps);
    }
    return next;
  }

  // Movable furniture keeps its built geometry as a rest pose and is shifted on the floor plan.
  function createMovable(id, kind, obstacle, opaque, shadows, labels, surfaces) {
    const uvs = [[0, 1], [1, 1], [1, 0], [0, 0]];
    const rest = {
      opaque: new Float32Array(opaque), shadows: new Float32Array(shadows),
      surfaces: Array.from(surfaces.values(), item => ({ ...item, vertices: new Float32Array(item.vertices) })),
      labels: labels.map(({ text, theme, vertical, points }) => ({
        text, theme, vertical, vertices: new Float32Array([0, 1, 2, 0, 2, 3].flatMap(i => [...points[i], ...uvs[i]])),
      })),
    };
    const copy = part => ({ ...part, vertices: part.vertices.slice() });
    return {
      id, kind, obstacle, home: { ...obstacle }, offset: [0, 0], rest,
      origin: [(obstacle.minX + obstacle.maxX) / 2, (obstacle.minZ + obstacle.maxZ) / 2],
      opaque: rest.opaque.slice(), shadows: rest.shadows.slice(),
      surfaces: rest.surfaces.map(copy), labels: rest.labels.map(copy),
    };
  }
  function shiftMovable(scene, item, dx, dz) {
    const { obstacle: o } = item;
    const moved = { minX: o.minX + dx, maxX: o.maxX + dx, minZ: o.minZ + dz, maxZ: o.maxZ + dz };
    if (boxBlocked(scene, moved, o)) return false;
    item.offset = [item.offset[0] + dx, item.offset[1] + dz];
    Object.assign(o, moved);
    return true;
  }
  // Writes the current offset into the vertex arrays (positions, then the rest of each vertex).
  function placeMovable(item) {
    const [dx, dz] = item.offset, [ox, oz] = item.origin;
    const dy = Site.groundElevation(ox + dx, oz + dz) - Site.groundElevation(ox, oz);
    const write = (target, source, stride) => {
      for (let i = 0; i < source.length; i += stride) {
        target[i] = source[i] + dx;
        target[i + 1] = source[i + 1] + dy;
        target[i + 2] = source[i + 2] + dz;
      }
    };
    write(item.opaque, item.rest.opaque, 7);
    write(item.shadows, item.rest.shadows, 7);
    item.surfaces.forEach((part, i) => write(part.vertices, item.rest.surfaces[i].vertices, 5));
    item.labels.forEach((part, i) => write(part.vertices, item.rest.labels[i].vertices, 5));
    Object.assign(item.obstacle, { minX: item.home.minX + dx, maxX: item.home.maxX + dx, minZ: item.home.minZ + dz, maxZ: item.home.maxZ + dz });
    if (item.equipment) item.equipment.position = [ox - (item.home.maxX - item.home.minX) / 2 + dx, dy, oz - (item.home.maxZ - item.home.minZ) / 2 + dz];
    return item;
  }
  // The nearest movable object within reach in front of the walker.
  function reachableMovable(scene, player, reach = 1.3) {
    const forward = [-Math.sin(player.yaw), -Math.cos(player.yaw)];
    let best = null, bestDistance = reach;
    for (const item of scene.movables) {
      const o = item.obstacle;
      const nx = Math.max(o.minX, Math.min(player.x, o.maxX)), nz = Math.max(o.minZ, Math.min(player.z, o.maxZ));
      const distance = Math.hypot(nx - player.x, nz - player.z);
      const cx = (o.minX + o.maxX) / 2 - player.x, cz = (o.minZ + o.maxZ) / 2 - player.z;
      if (distance < bestDistance && forward[0] * cx + forward[1] * cz > 0) { best = item; bestDistance = distance; }
    }
    return best;
  }
  // Version 2: smaller floor plan with the new south wall; plotters and stands have new home positions.
  const layoutVersion = 2;
  function layoutSnapshot(scene) {
    const movables = {};
    for (const item of scene.movables) {
      if (Math.hypot(...item.offset) > 1e-4) movables[item.id] = item.offset.map(value => Math.round(value * 1000) / 1000);
    }
    const doors = {};
    for (const door of doorsOf(scene)) if (door !== scene.staffDoor && door.opening) doors[door.id] = true;
    return { version: layoutVersion, movables, staffDoorOpen: !!scene.staffDoor?.opening, doors };
  }
  // Restores a remembered arrangement; entries that no longer fit the model are skipped.
  function applyLayout(scene, layout) {
    if (!layout || typeof layout !== 'object' || ![1, layoutVersion].includes(layout.version)) return false;
    // Offsets from version 1 were relative to the old home positions, so only the door states carry over.
    const saved = layout.version === layoutVersion && layout.movables && typeof layout.movables === 'object' ? layout.movables : {};
    for (const item of scene.movables) {
      const offset = saved[item.id];
      if (!Array.isArray(offset) || offset.length !== 2 || !offset.every(value => Number.isFinite(value) && Math.abs(value) < 250)) continue;
      const target = { minX: item.home.minX + offset[0], maxX: item.home.maxX + offset[0],
        minZ: item.home.minZ + offset[1], maxZ: item.home.maxZ + offset[1] };
      if (boxBlocked(scene, target, item.obstacle, .005)) continue;
      item.offset = [offset[0], offset[1]];
      placeMovable(item);
    }
    if (typeof layout.staffDoorOpen === 'boolean') scene.staffDoor?.snap(layout.staffDoorOpen);
    const doors = layout.doors && typeof layout.doors === 'object' ? layout.doors : {};
    for (const door of doorsOf(scene)) if (door.id && typeof doors[door.id] === 'boolean') door.snap(doors[door.id]);
    return true;
  }
  // A small hop on the spot or while walking; `lift` is added to the eye height.
  const gravity = 9.81;
  function jump(player) {
    return player.lift > 0 || player.climb > 0 ? player : { ...player, lift: 0, climb: 3.4 };
  }
  function fall(player, seconds) {
    if (!(player.lift > 0) && !(player.climb > 0)) return player;
    const t = Math.min(.05, Math.max(0, seconds));
    const climb = player.climb - gravity * t, lift = player.lift + (player.climb + climb) / 2 * t;
    return lift > 0 ? { ...player, lift, climb } : { ...player, lift: 0, climb: 0 };
  }

  // Plain data for the 2D floor plan: outlines, openings and furniture in plan metres (x east, z south).
  const furnitureNames = Object.freeze({
    'tripod-wall': 'Stativwand', showcases: 'Glasvitrinen', 'dji-island': 'DJI-Insel', counter: 'Kassa',
    bin: 'Mülleimer', boxes: 'DNP-Kartons', plotter: 'Canon imagePROGRAF PRO-2000', 'customer-stand': 'Werbeständer',
    pegboard: 'Lochwand mit Passbild-Station', 'magazine-rack': 'Prospektständer',
    'sales-wall': 'Lochwand mit Verkaufsartikeln', 'base-deck': 'Metallablage 15 cm',
  });
  function polygonArea(polygon) {
    let sum = 0;
    for (let i = 0; i < polygon.length; i++) {
      const a = polygon[i], b = polygon[(i + 1) % polygon.length];
      sum += a[0] * b[1] - b[0] * a[1];
    }
    return Math.abs(sum) / 2;
  }
  function floorPlan(scene) {
    const items = [];
    const add = (o, kind, movable, id) => items.push({
      id: id ?? kind, kind, name: furnitureNames[kind] ?? kind, movable,
      minX: o.minX, maxX: o.maxX, minZ: o.minZ, maxZ: o.maxZ,
      width: Math.round((o.maxX - o.minX) * 100) / 100, depth: Math.round((o.maxZ - o.minZ) * 100) / 100,
    });
    const pushed = new Set(scene.movables.map(item => item.obstacle));
    for (const o of scene.obstacles) if (o.kind && furnitureNames[o.kind] && !pushed.has(o)) add(o, o.kind, false);
    for (const item of scene.movables) add(item.obstacle, item.kind, true, item.id);
    const [glassLow, glassHigh] = entrance.storefront;
    const door = staffEntrance;
    return {
      footprint: scene.footprint.map(point => [...point]),
      building: scene.buildingFootprint.map(point => [...point]),
      neighbor: scene.neighborFootprint.map(point => [...point]),
      partition: [[...scene.partition.from], [...scene.partition.to]],
      glass: [[40 - entrance.recess, glassLow], [40 - entrance.recess, glassHigh]],
      entrance: { center: [40 - entrance.recess, entrance.center[1]], width: entrance.width, type: 'Schiebetür' },
      staffDoor: {
        hinge: [door.center[0] + door.width / 2 - jamb, door.center[1]], width: door.width - 2 * jamb,
        open: !!scene.staffDoor?.opening, clear: door.width,
      },
      curtain: [[15.52, door.center[1] + .09], [17.95, door.center[1] + .09]],
      ...washroomPlan(scene),
      salesWall: { z: salesWall.z, thickness: salesWall.thickness, segments: salesWall.segments.map(pair => [...pair]),
        decks: salesWall.decks.map(pair => [...pair]), deckDepth: salesWall.deckDepth, deckHeight: salesWall.deckHeight },
      shopEnd: tenancy.shopEnd,
      items,
      area: Math.round(polygonArea(scene.footprint) * 100) / 100,
      ceiling: scene.dimensions.ceiling,
    };
  }

  // Walls, doors, rooms and sanitary fixtures of the WC block with the cellar stair.
  function washroomPlan(scene) {
    const { x0, x1, z0, z1, stairWall, wcWall, split, outer, inner, stairHead, steps, tread } = washroom;
    const solid = [];
    const run = (axis, fixed, thickness, from, to, wall) => {
      let cursor = from;
      for (const door of washroomDoors.filter(item => item.wall === wall).sort((a, b) => a.opening[0] - b.opening[0])) {
        solid.push({ axis, fixed, thickness, from: cursor, to: door.opening[0] });
        cursor = door.opening[1];
      }
      solid.push({ axis, fixed, thickness, from: cursor, to });
    };
    run('z', x0 + outer / 2, outer, z0, z1);
    run('x', z0 + outer / 2, outer, x0, x1, 'north');
    run('z', x1 - outer / 2, outer, z0, z1, 'east');
    run('z', stairWall, inner, z0 + outer, z1);
    run('z', wcWall, inner, z0 + outer, z1, 'wc');
    run('x', split, inner, stairWall + inner / 2, x1 - outer);
    const walls = solid.map(({ axis, fixed, thickness, from, to }) => ({
      from: axis === 'x' ? [from, fixed] : [fixed, from], to: axis === 'x' ? [to, fixed] : [fixed, to], thickness,
    }));
    const doors = (scene.doors ?? []).filter(door => door !== scene.staffDoor).map(door => ({
      id: door.id, name: door.name, hinge: [...door.hinge], closed: [...door.closed], opens: [...door.opens],
      width: Math.round(door.width * 100) / 100, open: !!door.opening, swing: door.swingText,
    }));
    const room = (name, a, b, c, d, wet) => ({ name, minX: a, maxX: b, minZ: c, maxZ: d, wet,
      area: Math.round((b - a) * (d - c) * 100) / 100 });
    const sx0 = x0 + outer, sx1 = stairWall - inner / 2, wc0 = stairWall + inner / 2, wc1 = wcWall - inner / 2;
    const lobby0 = wcWall + inner / 2, lobby1 = x1 - outer;
    const rooms = [
      room('Kellerstiege', sx0, sx1, z0 + outer, z1, false),
      room('WC', wc0, wc1, z0 + outer, split - inner / 2, true), room('WC', wc0, wc1, split + inner / 2, z1, true),
      room('Vorraum', lobby0, lobby1, z0 + outer, split - inner / 2, true), room('Vorraum', lobby0, lobby1, split + inner / 2, z1, true),
    ];
    const fixtures = scene.obstacles.filter(o => o.kind === 'toilet' || o.kind === 'basin').map(o => ({
      type: o.kind, name: o.kind === 'toilet' ? 'WC' : 'Waschbecken', minX: o.minX, maxX: o.maxX, minZ: o.minZ, maxZ: o.maxZ,
      facing: (o.minZ + o.maxZ) / 2 < split ? -1 : 1,
    }));
    return {
      walls, doors, rooms, fixtures,
      stairs: { minX: sx0, maxX: sx1, head: stairHead, treads: Array.from({ length: steps + 1 }, (_, i) => stairHead + i * tread), end: z1, direction: 'abwärts' },
    };
  }

  const entranceView = distance => ({ x: entrance.center[0] + distance, z: entrance.center[1], yaw: Math.PI / 2, pitch: 0 });
  const spawn = () => entranceView(-1.65);
  const streetView = () => ({ x: 31.6, z: -21.8, yaw: Math.atan2(5.6, -23), pitch: -.035, fieldOfView: 64 });
  const fotoweltView = () => ({
    camera: { yaw: .075, pitch: .42, distance: 2.1, fieldOfView: 56 },
    target: [(plotters[0].x + plotters[1].x + Plotter.dimensions.width) / 2, .65, plotters[0].z + Plotter.dimensions.depth / 2],
  });

  return Object.freeze({
    create, spawn, entranceView, streetView, fotoweltView, entrance, move, blocked, boxBlocked, contains, triangulate,
    placeMovable, reachableMovable, reachableDoor, layoutSnapshot, applyLayout, jump, fall, floorPlan, polygonArea,
    groundElevation: Site.groundElevation,
    footprint, buildingFootprint, neighborFootprint, tenancy, partition, dimensions, assumptions, walkway, sunOffset, washroom, salesWall,
  });
}));
