(function (root, factory) {
  'use strict';
  const common = typeof module === 'object' && module.exports;
  const site = factory(common ? require('./branch-webgl-map-data') : root.GrabenplanerBranchMapData,
    common ? require('./branch-webgl-vehicles') : root.GrabenplanerBranchVehicles);
  if (common) module.exports = site;
  else root.GrabenplanerBranchSite = site;
}(globalThis, function (MapData, Vehicles) {
  'use strict';

  const dimensions = Object.freeze({ length: 62, width: 40, height: 3.80, ceiling: 3.46 });
  // The owner's floor-plan sketch of 6 December 2026 moves the south wall onto the line of the western step (z 9.55).
  const tenancy = Object.freeze({ shopEnd: 9.55, thickness: .24, dimensionsVerified: false, source: 'owner-floor-plan-sketch-20261206' });

  // X runs from the curved road towards the car park. Z increases southwards.
  // Straightened from the OSM roof outline and the owner's four aerial angles.
  const buildingFootprint = Object.freeze([
    [15.52, 0], [37.57, 0], [40, 1.86], [40, 59.86], [38.19, 62],
    [8.35, 62], [8.35, 57.46], [4.11, 57.46], [4.11, 48.03], [0, 48.03],
    [0, 15.2], [3.67, 15.2], [3.67, 9.55], [5.46, 9.55], [5.46, 7.74],
    [11.32, 2.04], [15.52, 2.04],
  ].map(point => Object.freeze(point)));
  // Read off the owner's street photographs (December 2026): the glazed entrance sits in the
  // left part of the parking-side front, next to Orion, with a closed rendered wall towards the
  // corner. The red sliding door is centred in a recessed glass front between two piers; with the
  // shorter shop the owner moved the glazing north to z 4.85–9.3 (floor-plan sketch, 6 December 2026).
  const shopEntrance = Object.freeze({
    center: Object.freeze([40, 7.075]), tangent: Object.freeze([0, 1]), normal: Object.freeze([1, 0]),
    width: 2.4, type: 'sliding', state: 'open', positionVerified: false, widthVerified: false,
    storefront: Object.freeze([4.85, 9.3]), portal: Object.freeze([4.4, 9.55]), recess: .25,
    source: 'owner-street-photographs-20261205, owner-floor-plan-sketch-20261206',
  });
  // The owner's marked bay is the recessed 4.20 m face beside the Lamprechter sign.
  const staffEntrance = Object.freeze({ center: Object.freeze([14.65, 2.04]), width: 1.30, height: 2.18 });

  // Express the surrounding OSM features in the same locally calibrated axes.
  const angle = Math.atan2(-6.56, 20.16);
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const rotate = ([x, z]) => [x * cos + z * sin, z * cos - x * sin];
  const reference = MapData.buildings.find(building => building.id === '47110371').points.map(rotate);
  const origin = [0, 1].map(axis => Math.min(...reference.map(point => point[axis])));
  const scale = [dimensions.width, dimensions.length].map((span, axis) =>
    span / (Math.max(...reference.map(point => point[axis])) - origin[axis]));
  const local = point => rotate(point).map((value, axis) => (value - origin[axis]) * scale[axis]);
  const openRing = polygon => polygon.slice(0, -1).map(local);
  const rectangle = (x1, z1, x2, z2) => [[x1, z1], [x2, z1], [x2, z2], [x1, z2]];
  const between = (a, b, t) => a.map((value, axis) => value + (b[axis] - value) * t);
  const ellipse = (x, z, width, depth, count = 24) => Array.from({ length: count }, (_, i) => {
    const angle = i * Math.PI * 2 / count;
    return [x + width * Math.cos(angle), z + depth * Math.sin(angle)];
  });
  const normal = (a, b) => {
    const x = b[0] - a[0], z = b[1] - a[1], length = Math.hypot(x, z);
    return [z / length, -x / length];
  };
  const offset = (point, direction, distance) => point.map((value, axis) => value + direction[axis] * distance);
  const ringEdges = (points, visit) => points.forEach((point, i) => visit(point, points[(i + 1) % points.length], i));
  const sunOffset = Object.freeze([.83, .53]);
  // Heights are relative to the shop floor. The owner estimates a metre up to the public roads.
  const streetRise = 1;
  const walkwayY = -.006, lotY = -.016, grassY = -.048;

  function smoothPath(points) {
    const result = [points[0]];
    for (let i = 1; i < points.length; i++) {
      result.push(between(points[i - 1], points[i], .22), between(points[i - 1], points[i], .78));
    }
    result.push(points.at(-1));
    return result;
  }

  function track(points) {
    const segments = [];
    const normals = points.slice(1).map((point, index) => normal(points[index], point));
    const corners = [normals[0]];
    for (let i = 1; i < normals.length; i++) {
      const previous = normals[i - 1], next = normals[i];
      const joint = Math.max(.64, 1 + previous[0] * next[0] + previous[1] * next[1]);
      corners.push([(previous[0] + next[0]) / joint, (previous[1] + next[1]) / joint]);
    }
    corners.push(normals.at(-1));
    let length = 0;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i], span = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (span < .015) continue;
      segments.push({ a, b, start: length, span, startNormal: corners[i - 1], endNormal: corners[i] });
      length += span;
    }
    function point(distance, side) {
      const segment = segments.find(item => distance <= item.start + item.span) ?? segments.at(-1);
      const ratio = Math.max(0, Math.min(1, (distance - segment.start) / segment.span));
      return offset(between(segment.a, segment.b, ratio), between(segment.startNormal, segment.endNormal, ratio), side);
    }
    return { length, point, segments };
  }

  const roadWidths = { primary: 8.25, primary_link: 7.1, secondary: 6.8, residential: 7.0 };
  const roadNames = new Set(['Grabenweg', 'Amraser-See-Straße', 'Andechsstraße', 'Dr.-Ferdinand-Kogler-Straße']);
  const roads = MapData.roads.filter(road => roadNames.has(road.name) && roadWidths[road.type])
    .map(road => ({ ...road, width: roadWidths[road.type], line: road.points.map(local) }))
    .filter(road => road.line.some(([x, z]) => Math.hypot(x - 25, z - 30) < 155));
  const streetTracks = roads.map(road => ({ ...road, path: track(smoothPath(road.line)) }));
  // Building-facing halves of the public carriageway, in order from south to north.
  const frontageSides = new Map([['366502193', -1], ['6268553', -1], ['366502199', -1],
    ['533973752', 1], ['740944139', 1]]);
  const frontage = Array.from(frontageSides.keys(), id => streetTracks.find(street => street.id === id));
  const southStreet = frontage[0], northStreet = frontage.at(-1);
  const southJoin = southStreet.path.point(0, -southStreet.width / 2);
  const northJoin = northStreet.path.point(0, northStreet.width / 2);
  const hervisEntry = track(MapData.roads.find(road => road.id === '73323676').points.map(local));
  const entryHalfWidth = 2.75;
  const entryEast = hervisEntry.point(roadWidths.residential / 2, entryHalfWidth)[0];
  // Each pair is the inner (low) and outer (street-height) black line in the
  // owner's overhead, registered to the 62 × 40 m roof. The two traces have
  // different radii at the junction and almost meet along the Grabenweg.
  const vergeSections = [
    [[59.6, 71.1], southJoin], [[54, 71.3], [54, 82.1]], [[26, 72.15], [26, 82.75]],
    [[20, 72.34], [20, 82.05]], [[14, 72.55], [14, 80.26]], [[10, 72], [10, 78.41]],
    [[6, 70.1], [6, 76.16]], [[3, 67.3], [2, 73.34]], [[-.06, 64], [-1.4, 70.4]],
    [[-2.27, 60], [-4.27, 66]], [[-3.34, 58], [-6.14, 62]], [[-4.4, 55], [-7.42, 58]],
    [[-5.1, 52], [-8.49, 52]], [[-5.16, 48], [-9.07, 48]], [[-5.9, 40], [-10.22, 40]],
    [[-6.6, 32], [-11.31, 32]], [[-6.9, 28], [-11.9, 28]], [[-6.75, 24], [-12.47, 24]],
    [[-6.60, 20], [-12.92, 20]], [[-6.52, 17.5], [-12.77, 17.5]], [[-5.6, 15], [-12.54, 15]],
    [[-5, 12.5], [-11.85, 12.5]], [[-4.33, 10], [-10.74, 10]], [[-3.19, 7.5], [-9.34, 7.5]],
    [[-1.32, 5], [-7.77, 5]], [[.41, 3], [-6, 3]], [[2, 1.49], [-3.19, 1]],
    [[4, .09], [0, -1.36]], [[6, -1.09], [3.8, -3]], [[8, -1.97], [6.4, -4.02]],
    [[10, -2.56], [9, -4.7]], [[12, -3.22], [12, -5.07]], [[16, -4.32], [16, -5.14]],
    [[20, -4.69], [20, -5.65]], [[24, -4.69], [24, -5.97]], [[32, -4.97], [32, -6.99]],
    [[36, -5.05], [36, -7.46]], [[40, -5.1], [40, -8.2]], [[44, -4.6], [44, -9.34]],
    [[48, -4.22], [48, -10.02]], [[52, -4.19], [52, -10.45]], [[55.5, -4.77], [56.1, -11.23]],
  ];
  const toe = vergeSections.map(section => section[0]), crest = vergeSections.map(section => section[1]);
  const roundedEnd = [crest.at(-1), [56.8, -10.85], [57.55, -10.2], [58.46, -9.52], [58.86, -8.76],
    [58.57, -8], [57.52, -6.8], [56.5, -5.61], toe.at(-1)];
  // The tip of the grass and the paved entrance meet on a single sloping plane.
  const entranceToe = northJoin.map((v, i) => v + toe.at(-1)[i] - crest.at(-1)[i]);
  const sections = [...vergeSections, [entranceToe, northJoin],
    [[61.0, -5.4], [61.55, -13.38]], [[61.32, -.6], [61.75, -9.42]], [[61.35, 7], [62.52, 4.3]],
    [[62.5, 61.7], [63.9, 61.9]], [[62.6, 70.55], [63.95, 70.95]]];
  const parkingSeam = [[51.15, 2.5], [45.4, 1.5], [43.35, 2.05], [42.55, 3.55],
    [42.55, 59.86], [43.8, 62.65], [50.1, 65.3]];
  const walkway = [...toe, ...parkingSeam];
  const branchParking = [toe.at(-1), ...sections.slice(vergeSections.length).map(section => section[0]),
    toe[0], ...parkingSeam.slice().reverse()];
  const roadCenters = frontage.flatMap(({ path, id }, i) => {
    const points = [path.segments[0].a, ...path.segments.map(segment => segment.b)];
    if (frontageSides.get(id) === 1) points.reverse();
    return i ? points.slice(1) : points;
  });
  const publicFrontage = [...crest, northJoin, ...roadCenters.reverse()];
  const apronCenter = [27, 30];
  const terrainFaces = [];
  function terrainFace(a, b, c, hA, hB, hC, material) {
    const bx = b[0] - a[0], bz = b[1] - a[1], cx = c[0] - a[0], cz = c[1] - a[1];
    const determinant = bx * cz - bz * cx;
    terrainFaces.push({ points: [a, b, c], heights: [hA, hB, hC], material,
      sample(x, z) {
        const dx = x - a[0], dz = z - a[1];
        const u = (dx * cz - dz * cx) / determinant, v = (bx * dz - bz * dx) / determinant;
        if (u < -1e-8 || v < -1e-8 || u + v > 1 + 1e-8) return null;
        return hA + u * (hB - hA) + v * (hC - hA);
      },
    });
  }
  ringEdges(sections, ([a, upperA], [b, upperB], i) => {
    const grass = i < vergeSections.length - 1 || i === sections.length - 1;
    const material = grass ? 'grass' : i === vergeSections.length - 1 ? null : 'parking';
    terrainFace(apronCenter, a, b, 0, 0, 0, null);
    // Follow gradual changes of slope when the two edges converge or fan out.
    const span = Math.max(Math.hypot(b[0] - a[0], b[1] - a[1]), Math.hypot(upperB[0] - upperA[0], upperB[1] - upperA[1]));
    const steps = grass ? Math.ceil(span / 1.5) : 1;
    let inner = a, outer = upperA;
    for (let j = 1; j <= steps; j++) {
      const nextInner = between(a, b, j / steps), nextOuter = between(upperA, upperB, j / steps);
      terrainFace(inner, nextInner, nextOuter, 0, 0, streetRise, material);
      terrainFace(inner, nextOuter, outer, 0, streetRise, streetRise, material);
      inner = nextInner;
      outer = nextOuter;
    }
  });
  function groundElevation(x, z) {
    for (const face of terrainFaces) {
      const height = face.sample(x, z);
      if (height !== null) return height;
    }
    return streetRise;
  }
  const paintY = y => y + .004;

  function landscape(mesh) {
    const { ground, box, wall, quad, shade, shadow, obstacle, label, texturedQuad } = mesh;
    const parkingHeight = height => lotY + (streetRise - .003 - lotY) * height / streetRise;
    const forecourtY = ([x, z]) => parkingHeight(groundElevation(x, z));
    function forecourtSurface(polygon, lift, material) {
      ground(polygon, polygon.map(point => forecourtY(point) + lift), material);
    }
    for (const face of terrainFaces) {
      if (!face.material) continue; // The apron and rounded driveway end have their own pavement outlines.
      const heights = face.heights.map(y => face.material === 'grass' ? y + grassY : parkingHeight(y));
      ground(face.points, heights, face.material);
    }
    ground(roundedEnd, roundedEnd.map(([x, z]) => groundElevation(x, z) + grassY), 'grass');
    forecourtSurface([...roundedEnd, entranceToe, northJoin], 0, 'parking');
    ground(branchParking, lotY, 'parking');
    // Finish the paved join to the neighbouring access and car park on the upper level.
    const easternCrests = sections.slice(vergeSections.length + 1).map(([, upper]) => upper);
    ground([...easternCrests, [65.2, 69], [66.5, 4.3], [64.5, -13.7]], streetRise + lotY, 'parking');
    // Extend the upper ground out to the horizon, keeping the lower terrace open.
    const outer = point => between(apronCenter, point, 19);
    ringEdges(sections, ([, a], [, b]) => ground([a, b, outer(b), outer(a)], streetRise + grassY, 'grass'));
    const point3 = ([x, z], y) => [x, y, z];
    for (const [z, height, phase, tone] of [[238, 38, 9, [.55, .645, .71]], [208, 22, 15, [.55, .654, .68]]]) {
      const summit = x => {
        const ridge = height + 6.8 * Math.cos((x + phase) / 36) + 4.2 * Math.sin((x - phase) / 18) +
          2.15 * Math.sin((x * 1.4 + phase) / 8);
        const fade = Math.max(0, Math.min(1, (x + 420) / 90, (540 - x) / 90));
        return grassY + streetRise + ridge * fade;
      };
      for (let x = -420; x < 540; x += 6) {
        quad([x, -.21, z], [x + 6, -.21, z], [x + 6, summit(x + 6), z], [x, summit(x), z], tone);
      }
    }
    const strip = (path, from, to, low, high, y, material, skipAt) => {
      for (let start = from; start < to - .001; start += 1.8) {
        const end = Math.min(to, start + 1.8);
        if (skipAt && skipAt(path.point((start + end) / 2, (low + high) / 2))) continue;
        ground([path.point(start, low), path.point(end, low), path.point(end, high), path.point(start, high)], y, material);
      }
    };
    ground(publicFrontage, streetRise, 'road');
    const junctions = new Map();
    for (const street of streetTracks) {
      for (const point of [street.line[0], street.line.at(-1)]) {
        const key = point.join(',');
        const existing = junctions.get(key);
        if (existing) {
          existing.junction = true;
          existing.radius = Math.max(existing.radius, street.width * .5);
        } else {
          junctions.set(key, { point, radius: street.width * .5, junction: false });
        }
      }
    }
    for (const { point: [x, z], radius, junction } of junctions.values()) {
      if (junction) ground(ellipse(x, z, radius, radius), streetRise, 'road');
    }
    const distanceToRoad = (point, street) => street.path.segments.some(({ a, b, span }) => {
      const t = Math.max(0, Math.min(1, ((point[0] - a[0]) * (b[0] - a[0]) + (point[1] - a[1]) * (b[1] - a[1])) / (span * span)));
      return Math.hypot(point[0] - a[0] - (b[0] - a[0]) * t, point[1] - a[1] - (b[1] - a[1]) * t) < street.width / 2 + .27;
    });
    for (const street of streetTracks) {
      const { path, width, type } = street, half = width / 2;
      const frontageSide = frontageSides.get(street.id);
      const intersectsStreet = point => streetTracks.some(other => other !== street && distanceToRoad(point, other));
      strip(path, 0, path.length, frontageSide === -1 ? 0 : -half, frontageSide === 1 ? 0 : half, streetRise, 'road');
      if (path.length < 12) continue;
      for (let d = 3.6; d < path.length - 3; d += 6.6) {
        strip(path, d, Math.min(d + 2.85, path.length - 2), -.062, .062, paintY(streetRise), 'paint');
      }
      if (type === 'primary_link' || type === 'primary') {
        for (const side of [-1, 1]) {
          if (side === frontageSide) continue;
          const edge = side * (half - .23);
          strip(path, 1, path.length - 1, edge - .052, edge + .052, paintY(streetRise), 'paint', intersectsStreet);
        }
      }
      for (const side of [-1, 1]) {
        if (side === frontageSide) continue;
        const near = half + .055, far = half + .24;
        const buildingSide = street.name === 'Grabenweg' && side * normal(street.line[0], street.line.at(-1))[1] > 0;
        for (let d = 1.8; d + .45 < path.length - 1.4; d += 1.15) {
          const p = path.point(d, side * near), q = path.point(Math.min(path.length - 1.4, d + 1.13), side * near);
          if (intersectsStreet(between(p, q, .5))) continue;
          // Leave the building-facing kerb open across the full mouth of the driveway.
          if (buildingSide && Math.max(p[0], q[0]) > northJoin[0] && Math.min(p[0], q[0]) < entryEast) continue;
          const u = path.point(d, side * far), v = path.point(Math.min(path.length - 1.4, d + 1.13), side * far);
          ground([p, q, v, u], streetRise + .064, 'concrete');
          wall(p, q, [.45, .45, .435], streetRise + .064, streetRise, false);
          wall(u, v, [.50, .49, .47], streetRise + .064, streetRise + grassY, false);
        }
      }
    }

    const upperLotY = streetRise + lotY;
    strip(hervisEntry, 0, hervisEntry.length, -entryHalfWidth, entryHalfWidth, upperLotY - .003, 'parking');
    for (const id of ['73323684', '322709780']) {
      const lot = MapData.areas.find(area => area.id === id);
      ground(openRing(lot.points), upperLotY, 'parking');
    }
    ground(walkway, walkwayY, 'worn');
    // Place the kerbs on the paved sides of the two traced lines.
    const innerEdge = track(toe), outerEdge = track(crest);
    strip(innerEdge, 0, innerEdge.length, -.12, 0, walkwayY + .008, 'concrete');
    strip(outerEdge, 0, outerEdge.length, 0, .16, streetRise + .014, 'concrete');
    for (const { a, b } of innerEdge.segments) wall(a, b, [.45, .44, .414], walkwayY + .008, grassY, false);
    for (const { a, b } of outerEdge.segments) wall(a, b, [.52, .51, .49], streetRise + .014, streetRise + grassY, false);
    const tipEdge = track(roundedEnd);
    for (const { start, span } of tipEdge.segments) {
      forecourtSurface([tipEdge.point(start, 0), tipEdge.point(start + span, 0),
        tipEdge.point(start + span, .12), tipEdge.point(start, .12)], .012, 'concrete');
    }

    // Forecourt traffic, flush gutters and marks embedded in the asphalt.
    for (let z = 10.8; z <= 59; z += 2.53) ground(rectangle(43.05, z, 48.45, z + .095), paintY(lotY), 'paint');
    ground(rectangle(48.36, 10.8, 48.45, 58.91), paintY(lotY), 'paint');
    for (let x = 64; x < 130; x += 2.57) {
      ground(rectangle(x, -8.45, x + .095, -3.2), paintY(upperLotY), 'paint');
      ground(rectangle(x, 12.2, x + .095, 17.35), paintY(upperLotY), 'paint');
    }
    const parallelBays = track([[11, -17.6], [38, -20.64], [64, -23.1], [94, -26.1]]);
    for (let d = 1; d < parallelBays.length - 2.4; d += 2.78) {
      ground([parallelBays.point(d, 0), parallelBays.point(d + .11, 0),
        parallelBays.point(d + 1.65, 4.34), parallelBays.point(d + 1.54, 4.34)], paintY(upperLotY), 'paint');
    }
    for (const [x, z] of [[55.5, 3], [55.1, 11], [55.8, 26], [56.1, 40.5], [56.4, 57.5]]) {
      forecourtSurface([[x - .075, z + 1.33], [x + .075, z + 1.33], [x + .075, z + .25],
        [x + .395, z + .25], [x, z - .61], [x - .395, z + .25], [x - .075, z + .25]], .004, 'paint');
    }
    forecourtSurface([[53.7, .55], [58.1, .15], [58.1, 2.4], [53.9, 2.8]], .002, 'repair');
    ground([[20.4, -12.77], [24.42, -13.34], [24.91, -11.90], [20.68, -11.23]], streetRise + .002, 'repair');
    for (let z = -18.88; z < -12.2; z += .79) {
      ground(rectangle(65.41, z, 68, z + .37), paintY(streetRise), 'paint');
    }
    for (const [x, z, y] of [[42.54, 13.25, walkwayY], [52.31, 8.78, lotY], [42.64, 23.68, lotY],
      [54.15, 39.52, lotY], [42.29, 54.14, walkwayY], [31.85, -2.16, walkwayY]]) {
      box(x, y, z, .46, .012, .33, [.18, .181, .172]);
      for (let i = 0; i < 7; i++) box(x + .035 + i * .059, y + .012, z + .027, .021, .007, .275, [.38, .38, .36]);
    }
    for (const [x, z, y] of [[51.17, 20.45, lotY], [53.51, 51.12, lotY], [25.18, -13.69, streetRise], [7.99, -10.9, streetRise]]) {
      ground(ellipse(x, z, .37, .37, 16), y + .003, 'repair');
      ground(ellipse(x, z, .285, .285, 16), y + .005, 'concrete');
      for (const delta of [-.13, -.04, .05, .14]) {
        box(x - .15, y + .006, z + delta, .30, .004, .017, [.23, .235, .232]);
      }
    }

    for (const [type, x, z, paint, length, yaw = 0] of [
      ['peugeot',45.69,14.62,[1,1,1],4.30,Math.PI], ['hatch',45.72,19.71,[.24,.34,.47],4.30],
      ['hatch',45.66,24.76,[.79,.16,.135],4.12], ['estate',45.72,32.36,[.65,.69,.71],4.41],
      ['hatch',45.70,37.41,[.98,1,1],4.35], ['estate',45.77,47.51,[.27,.39,.42],4.25],
      ['hatch',45.74,55.08,[.52,.17,.19],4.30], ['estate',74.45,14.6,[.81,.84,.88],4.42,Math.PI/2],
      ['hatch',79.60,14.8,[.31,.37,.42],4.38,Math.PI/2], ['estate',90.02,14.6,[1,.99,.93],4.49,Math.PI/2],
      ['estate',103.10,-6,[.28,.43,.51],4.38,-Math.PI/2], ['hatch',115.76,-6,[.79,.23,.13],4.16,-Math.PI/2],
      ['hatch',18.9,-20.45,[.75,.79,.81],4.15,-1.20], ['estate',24.33,-20.77,[.26,.36,.39],4.31,-1.20],
      ['estate',46.41,-23.39,[1,.98,.91],4.41,-1.20], ['hatch',63.46,-25.64,[.48,.54,.59],4.36,-1.20],
    ]) {
      Vehicles.park(mesh, {type, x, z, paint, length, yaw, base: parkingHeight(groundElevation(x, z))});
    }

    function block(polygon, height, wallColor, roofColor, name, signSide) {
      const roofY = streetRise + height;
      ground(polygon, roofY, roofColor);
      ringEdges(polygon, (a, b, index) => {
        const outward = normal(a, b);
        const tone = .84 + .16 * Math.max(0, -outward[0] * .8 - outward[1] * .6);
        wall(a, b, shade(wallColor, tone), roofY, streetRise + grassY);
        wall(offset(a, outward, .05), offset(b, outward, .05), [.71, .704, .684], roofY + .14, roofY - .27, false);
        if (index === signSide) {
          const edgeA = offset(a, outward, .043), edgeB = offset(b, outward, .043);
          wall(edgeA, edgeB, roofColor === 'light-roof' ? [.67, .20, .11] : [.19, .24, .30], roofY - .24, roofY - .47, false);
          const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
          for (let start = 2.5; start < length - 4.5; start += 5.25) {
            const p = between(edgeA, edgeB, start / length), q = between(edgeA, edgeB, (start + 3.18) / length);
            wall(p, q, [.27, .32, .37], streetRise + 3.03, streetRise + .72, false);
            wall(offset(p, outward, .01), offset(q, outward, .01), [.54, .57, .58], streetRise + 3.09, streetRise + 3.00, false);
          }
          const p = offset(between(a, b, .32), outward, .075), q = offset(between(a, b, .68), outward, .075);
          label(name, point3(p, roofY - 2.1), point3(q, roofY - 2.1), point3(q, roofY - .62), point3(p, roofY - .62), 'blue');
        }
      });
    }
    const hervis = [[64.8, 23.9], [134.9, 25.5], [134, 65.9], [64.1, 64.3]];
    const greif = openRing(MapData.buildings.find(building => building.id === '47081455').points);
    block(hervis, 7.7, [.48, .486, .487], 'light-roof', 'HERVIS', 3);
    const greifSide = greif.findIndex((point, index) => index === greif.length - 1 && point[1] > -60);
    block(greif, 9.6, [.29, .32, .36], 'roof', 'GREIF CENTER', greifSide);
    block(rectangle(121.0, -12.1, 128.4, -7.6), 3.07, [.34, .347, .352], 'roof', 'Onkel Hasan', 2);
    for (const neighbor of MapData.buildings) {
      if (['47081455', '47110371', '47110638', '254079689'].includes(neighbor.id)) continue;
      const polygon = openRing(neighbor.points);
      if (polygon.length < 3) continue;
      const center = polygon.reduce(([x, z], point) => [x + point[0] / polygon.length, z + point[1] / polygon.length], [0, 0]);
      if (center[0] < -110 || center[0] > 172 || center[1] < -142 || center[1] > 131) continue;
      const height = neighbor.name === 'Ust. Grabenweg' ? 3.42 : 5.8 + (Number(neighbor.id) % 5) * 1.25;
      block(polygon, height, [.51, .529, .544], 'light-roof');
    }
    for (const [x, z] of [[61.2, 10.1], [60, 37], [60.8, 54.6], [36.7, -22.85], [63.2, -26.56], [94, -30.7]]) {
      lamp(x, z);
    }

    function lamp(x, z) {
      const base = groundElevation(x, z) + grassY;
      box(x - .071, base, z - .071, .142, 5.6, .142, [.373, .40, .409]);
      box(x - .68, base + 5.4, z - .07, .73, .12, .14, [.45, .46, .466]);
      box(x - .82, base + 5.33, z - .133, .51, .11, .266, [.49, .496, .507]);
      box(x - .77, base + 5.315, z - .112, .37, .02, .224, [.90, .895, .85]);
    }

    // Brown marks in the owner's plan: one crown at the Grabenweg entrance
    // and a row along the eastern part of the Amraser-See-Straße verge.
    for (const [x, z, height, spread] of [
      [54.7, -8.19, 8.95, 3.22], [21.8, 76.38, 8.85, 3.61], [28.1, 74.94, 9.0, 3.34],
      [34.8, 76.92, 9.1, 3.76], [41.1, 75.96, 8.9, 3.3], [48, 76.75, 9.05, 3.72], [54, 76.98, 8.95, 3.41],
      // Neighbouring properties beyond the modelled verge.
      [73.2, -13.61, 7.6, 1.25], [90.1, -16.63, 7.35, 1.16], [115.3, -18.58, 7.6, 1.2],
      [5.4, -29.8, 6.3, 2.71], [-13.2, -23.15, 6.25, 2.73],
    ]) tree(x, z, height, spread);

    function tree(x, z, height, spread) {
      const surfaceY = ([px, pz]) => groundElevation(px, pz) + grassY;
      let seed = (Math.round(x * 3907 + z * 1723) >>> 0) || 1;
      const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
      const rootY = surfaceY([x, z]), trunk = Math.max(.112, .032 * height), base = [x, rootY - .08, z];
      const fork = [x + spread * .09, rootY + height * .39, z - spread * .07];
      const crown = [x - spread * .08, rootY + height * .84, z + spread * .04];
      limb(base, fork, trunk, trunk * .58, 10);
      limb(fork, crown, trunk * .58, .028, 8);
      obstacle('tree', x - trunk, x + trunk, z - trunk, z + trunk);
      shadow(x - .42, z - .42, .84, .84, point => surfaceY(point) + .006, .12);
      for (let b = 0; b < 10; b++) {
        const a = b * 2.39996 + random() * .49;
        const proportion = .07 + b * .077;
        const start = between(fork, crown, proportion);
        const reach = spread * (.49 + .48 * random()) * (b > 7 ? .65 : 1);
        const end = [start[0] + Math.cos(a) * reach, Math.min(rootY + height * .94, start[1] + height * (.18 + .14 * random())), start[2] + Math.sin(a) * reach];
        const elbow = between(start, end, .63);
        elbow[1] -= .16;
        limb(start, elbow, trunk * (.40 - .022 * b), trunk * .16, 6);
        limb(elbow, end, trunk * .155, .012, 5);
        for (let fan = 0; fan < 3; fan++) {
          const attachment = between(elbow, end, .37 + .24 * fan);
          const bearing = a + (fan - 1) * 1.03 + .36 * random();
          const endpoint = [attachment[0] + Math.cos(bearing) * spread * .37, attachment[1] + .47 + random() * .67,
            attachment[2] + Math.sin(bearing) * spread * .37];
          limb(attachment, endpoint, .033, .007, 5);
          for (let card = 0; card < 6; card++) {
            const position = between(attachment, endpoint, .45 + .55 * random());
            position[0] += (random() - .5) * spread * .31;
            position[1] += (random() - .5) * 1.18;
            position[2] += (random() - .5) * spread * .31;
            leafSpray(position, random() * Math.PI * 2, .2 + random() * 1.17,
              Math.min(1.68, .71 + .27 * spread) * (.67 + .5 * random()), card);
          }
        }
      }
    }

    function limb(a, b, radiusA, radiusB, sides) {
      const axis = b.map((value, i) => value - a[i]);
      const length = Math.hypot(...axis), direction = axis.map(value => value / length);
      const unit = Math.hypot(direction[0], direction[1]);
      const u = unit > .001 ? [direction[1] / unit, -direction[0] / unit, 0] : [1, 0, 0];
      const v = [direction[1] * u[2] - direction[2] * u[1], direction[2] * u[0] - direction[0] * u[2],
        direction[0] * u[1] - direction[1] * u[0]];
      const point = (center, radius, angle) => center.map((value, i) =>
        value + radius * (u[i] * Math.cos(angle) + v[i] * Math.sin(angle)));
      for (let s = 0; s < sides; s++) {
        const first = s / sides, last = (s + 1) / sides, r = first * Math.PI * 2, t = last * Math.PI * 2;
        texturedQuad(s % 3 === 0 ? 'bark-dark' : 'bark', [point(a, radiusA, r), point(a, radiusA, t),
          point(b, radiusB, t), point(b, radiusB, r)], [[first, 0], [last, 0], [last, length * .64], [first, length * .64]]);
      }
    }

    function leafSpray(center, yaw, pitch, size, variant) {
      const u = [Math.cos(yaw), 0, Math.sin(yaw)].map(value => value * size * .44);
      const v = [-Math.sin(yaw) * Math.sin(pitch), Math.cos(pitch), Math.cos(yaw) * Math.sin(pitch)].map(value => value * size * .63);
      const point = (a, b) => center.map((value, i) => value + a * u[i] + b * v[i]);
      const material = ['leaves', 'leaves-sun', 'leaves-shade'][variant % 3];
      texturedQuad(material, [point(-1, -1), point(1, -1), point(1, 1), point(-1, 1)],
        [[.526, .615], [.840, .615], [.840, .035], [.526, .035]]);
    }
  }

  return Object.freeze({ dimensions, tenancy, buildingFootprint, shopEntrance, staffEntrance, walkway, sunOffset, streetRise, groundElevation, landscape });
}));
