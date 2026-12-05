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

  const footprint = clipDepth(buildingFootprint, tenancy.shopEnd, -1);
  const neighborFootprint = clipDepth(buildingFootprint, tenancy.shopEnd, 1);
  const [partitionStart, partitionEnd] = footprint.filter(point => point[1] === tenancy.shopEnd).sort((a, b) => a[0] - b[0]);
  const partition = Object.freeze({ from: partitionStart, to: partitionEnd, thickness: tenancy.thickness, height: dimensions.ceiling });

  const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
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
  const plotters = [{ x: 19.55, z: 2.9, art: 'fine-art-colour' }, { x: 21.95, z: 2.9, art: 'fine-art-mono' }];

  function createStaffDoor(box) {
    const [cx, z] = staffEntrance.center, bottom = .022, thickness = .05;
    const width = staffEntrance.width - 2 * jamb - .012, height = staffEntrance.height - jamb - .007;
    const hinge = [cx + staffEntrance.width / 2 - jamb - .006, z - .04];
    const latchX = hinge[0] - width, tip = [latchX, hinge[1]];
    const rest = [], steel = [.56, .58, .58];
    box(latchX, bottom, hinge[1] - thickness / 2, width, height - bottom, thickness, [.245, .264, .27], rest);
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
      hinge, tip, height, vertices, reachable,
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

  function create() {
    // Static geometry; `movable` temporarily redirects these buckets for objects that can be pushed.
    let opaque = [], shadows = [], labels = [], surfaces = new Map();
    const glass = [], obstacles = [], exteriorObstacles = [], walls = [], equipment = [], movables = [];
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
    const mesh = {
      ground, box, wall, shade, shadow, label, texturedQuad,
      vehicleBatch(material, paint) { return surface(material, 'vehicles', 1, paint); },
      obstacle(kind, minX, maxX, minZ, maxZ) { exteriorObstacles.push({ kind, minX, maxX, minZ, maxZ }); },
      tri: (a, b, c, color) => triangle(opaque, a, b, c, color),
      quad: (a, b, c, d, color) => quad(opaque, a, b, c, d, color),
    };

    Site.landscape(mesh);
    ground(footprint, .011, 'ceramic');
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
        // Lamprechter and Fujifilm banners on the closed wall between the entrance and the corner.
        for (const [z, theme] of [[4.35, 'banner-lamprechter'], [3.0, 'banner-fujifilm']]) {
          panel(east(z), outward, banner[0], .65, .65 + banner[1], theme);
          bannerMount(east(z), outward, .65, .65 + banner[1]);
        }
        floodlight(east(3.675), outward, .65 + banner[1]);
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
            box(frameX, .008, z - .038, jamb, staffEntrance.height, .16, colors.dark);
            walls.push([[frameX, z], [frameX + jamb, z]]);
          }
          box(left[0], staffEntrance.height - jamb, z - .038, staffEntrance.width, jamb, .16, colors.dark);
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
      const frameX = x - .04;
      box(frameX, 1.02, .021, 1.19, .64, .044, colors.dark);
      box(frameX + .02, 1.04, .065, 1.15, .60, .011, [.86, .846, .805]);
      texturedQuad(art, [[frameX + .104, 1.12, .077], [frameX + 1.09, 1.12, .077],
        [frameX + 1.09, 1.556, .077], [frameX + .104, 1.556, .077]], [[0, 1], [1, 1], [1, 0], [0, 0]]);
    }
    ground(rectangle(17.22, .38, 7.80, 4.76), .014, 'wood');
    band([16.4, 0], [24.35, 0], [0, 1], 'FOTOWELT  |  FINEART-DRUCK', 'red', 2.37, 1.92);

    return {
      opaque: new Float32Array(opaque), glass: new Float32Array(glass),
      staffDoor: createStaffDoor(box),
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
  function blocked(scene, x, z, radius = .25, ignore = null) {
    if (!Number.isFinite(x) || !Number.isFinite(z) || x < -98 || x > 154 || z < -132 || z > 129) return true;
    if (scene.staffDoor?.blocks(x, z, radius)) return true;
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
    if (scene.staffDoor && segmentHitsBox(scene.staffDoor.hinge, scene.staffDoor.tip, grown)) return true;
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
  const layoutVersion = 1;
  function layoutSnapshot(scene) {
    const movables = {};
    for (const item of scene.movables) {
      if (Math.hypot(...item.offset) > 1e-4) movables[item.id] = item.offset.map(value => Math.round(value * 1000) / 1000);
    }
    return { version: layoutVersion, movables, staffDoorOpen: !!scene.staffDoor?.opening };
  }
  // Restores a remembered arrangement; entries that no longer fit the model are skipped.
  function applyLayout(scene, layout) {
    if (!layout || typeof layout !== 'object' || layout.version !== layoutVersion) return false;
    const saved = layout.movables && typeof layout.movables === 'object' ? layout.movables : {};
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

  const entranceView = distance => ({ x: entrance.center[0] + distance, z: entrance.center[1], yaw: Math.PI / 2, pitch: 0 });
  const spawn = () => entranceView(-1.65);
  const streetView = () => ({ x: 31.6, z: -21.8, yaw: Math.atan2(5.6, -23), pitch: -.035, fieldOfView: 64 });
  const fotoweltView = () => ({
    camera: { yaw: .075, pitch: .30, distance: 3.2, fieldOfView: 50 },
    target: [(plotters[0].x + plotters[1].x + Plotter.dimensions.width) / 2, .65, 3.04],
  });

  return Object.freeze({
    create, spawn, entranceView, streetView, fotoweltView, entrance, move, blocked, boxBlocked, contains, triangulate,
    placeMovable, reachableMovable, layoutSnapshot, applyLayout, jump, fall,
    groundElevation: Site.groundElevation,
    footprint, buildingFootprint, neighborFootprint, tenancy, partition, dimensions, assumptions, walkway, sunOffset,
  });
}));
