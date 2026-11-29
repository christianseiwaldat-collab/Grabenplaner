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
      blocks(x, z, radius) { return distanceToSegment(x, z, hinge, tip) < radius + thickness / 2; },
      advance(seconds, player) {
        if (angle === target || seconds <= 0) return false;
        const remaining = target - angle, step = Math.min(seconds, .05) * 2.1;
        const next = Math.abs(remaining) <= step ? target : angle + Math.sign(remaining) * step;
        const c = Math.cos(next), s = Math.sin(next);
        const end = [hinge[0] - width * c, hinge[1] - width * s];
        // The leaf waits if a walker is standing in its swing.
        if (player && distanceToSegment(player.x, player.z, hinge, end) < .25 + thickness / 2) return false;
        angle = next;
        tip[0] = end[0];
        tip[1] = end[1];
        for (let i = 0; i < vertices.length; i += 7) {
          const dx = rest[i] - hinge[0], dz = rest[i + 2] - hinge[1];
          vertices[i] = hinge[0] + dx * c - dz * s;
          vertices[i + 2] = hinge[1] + dx * s + dz * c;
        }
        return true;
      },
    };
  }

  function create() {
    const opaque = [], glass = [], shadows = [], labels = [];
    const obstacles = [], exteriorObstacles = [], walls = [], equipment = [];
    const surfaces = new Map();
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
    const east = z => [40, z];
    const entryLow = entrance.center[1] - entrance.width / 2, entryHigh = entrance.center[1] + entrance.width / 2;
    for (let i = 0; i < buildingFootprint.length; i++) {
      const a = buildingFootprint[i], b = buildingFootprint[(i + 1) % buildingFootprint.length];
      const outward = edgeNormal(a, b);
      fascia(a, b, outward);
      if (a[0] === 40 && b[0] === 40) {
        solidFacade(a, east(entryLow), outward, colors.plaster, 'plaster');
        solidFacade(east(entryHigh), east(tenancy.shopEnd), outward, colors.plaster, 'plaster');
        const p = east(entryLow), q = east(entryHigh);
        wall(p, q, colors.red, 3.54, 2.60, false);
        band(p, q, outward, 'EINGANG', 'red', 3.20, 2.74, .10, .90);
        for (const z of [entryLow - .065, entryHigh + .065]) {
          box(39.82, -.032, z - .072, .18, 2.68, .144, colors.red);
        }
        ground(rectangle(39.36, entryLow, 1.08, entrance.width), .013, 'pavers');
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
        solidFacade(a, b, outward, colors.plaster, 'plaster');
        band(a, b, outward, 'FOTO LAMPRECHTER', 'red', 3.44, 2.69, .04, .57);
        band(a, b, outward, 'FOTOWELT', 'dark', 3.43, 2.70, .64, .97);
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
      shadow(x + .02, z + .02, width - .04, depth - .04, .019, .29);
      Plotter.add(mesh, x, z, art);
      equipment.push({
        id, model: 'Canon imagePROGRAF PRO-2000', position: [x, 0, z], dimensions: Plotter.dimensions,
        basketPosition: 1, placementVerified: false, source: Plotter.source,
      });
      obstacles.push({ id, minX: x, maxX: x + width, minZ: z, maxZ: z + depth });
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
      labels, obstacles, exteriorObstacles, walls, equipment, footprint, buildingFootprint, neighborFootprint,
      tenancy, partition, dimensions, assumptions, entrance, walkway, sunOffset,
    };
  }

  function distanceToSegment(x, z, a, b) {
    const dx = b[0] - a[0], dz = b[1] - a[1], length = dx * dx + dz * dz;
    const t = length ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / length)) : 0;
    return Math.hypot(x - a[0] - t * dx, z - a[1] - t * dz);
  }
  function blocked(scene, x, z, radius = .25) {
    if (!Number.isFinite(x) || !Number.isFinite(z) || x < -98 || x > 154 || z < -132 || z > 129) return true;
    if (scene.staffDoor?.blocks(x, z, radius)) return true;
    if (scene.walls.some(([a, b]) => distanceToSegment(x, z, a, b) < radius)) return true;
    const overlaps = o => x > o.minX - radius && x < o.maxX + radius && z > o.minZ - radius && z < o.maxZ + radius;
    return scene.obstacles.some(overlaps) || scene.exteriorObstacles.some(overlaps);
  }
  function move(scene, player, right, forward, seconds, running = false) {
    const distance = Math.min(.1, Math.max(0, seconds)) * (running ? 3.6 : 1.7);
    const length = Math.max(1, Math.hypot(right, forward));
    const dx = (Math.cos(player.yaw) * right - Math.sin(player.yaw) * forward) / length * distance;
    const dz = (-Math.sin(player.yaw) * right - Math.cos(player.yaw) * forward) / length * distance;
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dz) / .1)), next = { ...player };
    for (let i = 0; i < steps; i++) {
      if (!blocked(scene, next.x + dx / steps, next.z)) next.x += dx / steps;
      if (!blocked(scene, next.x, next.z + dz / steps)) next.z += dz / steps;
    }
    return next;
  }

  const entranceView = distance => ({ x: entrance.center[0] + distance, z: entrance.center[1], yaw: Math.PI / 2, pitch: 0 });
  const spawn = () => entranceView(-1.65);
  const streetView = () => ({ x: 31.6, z: -21.8, yaw: Math.atan2(5.6, -23), pitch: -.035, fieldOfView: 64 });
  const fotoweltView = () => ({
    camera: { yaw: .075, pitch: .30, distance: 3.2, fieldOfView: 50 },
    target: [(plotters[0].x + plotters[1].x + Plotter.dimensions.width) / 2, .65, 3.04],
  });

  return Object.freeze({
    create, spawn, entranceView, streetView, fotoweltView, entrance, move, blocked, contains, triangulate,
    groundElevation: Site.groundElevation,
    footprint, buildingFootprint, neighborFootprint, tenancy, partition, dimensions, assumptions, walkway, sunOffset,
  });
}));
