'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Scene = require('../public/branch-webgl-scene');
const Webgl = require('../public/branch-webgl');

const scene = Scene.create();

// Intersect the actual textured triangles, independently of the walking-height lookup.
function surfaceHeight(material, x, z) {
  let top = -Infinity;
  for (const surface of scene.surfaces) {
    if (surface.group !== 'normal' || surface.material !== material) continue;
    const v = surface.vertices;
    for (let i = 0; i < v.length; i += 15) {
      const ax = v[i], az = v[i + 2], bx = v[i + 5] - ax, bz = v[i + 7] - az;
      const cx = v[i + 10] - ax, cz = v[i + 12] - az, area = bx * cz - bz * cx;
      if (Math.abs(area) < 1e-10) continue;
      const u = ((x - ax) * cz - (z - az) * cx) / area;
      const w = (bx * (z - az) - bz * (x - ax)) / area;
      if (u >= -1e-6 && w >= -1e-6 && u + w <= 1 + 1e-6) {
        top = Math.max(top, v[i + 1] + u * (v[i + 6] - v[i + 1]) + w * (v[i + 11] - v[i + 1]));
      }
    }
  }
  return top;
}

test('the lower paved circuit follows the façades on all four sides and meets the shop floor', () => {
  const [, entranceZ] = scene.entrance.center;
  const floor = surfaceHeight('ceramic', 36, entranceZ);
  for (const [x, z, material] of [[26, -2.3, 'worn'], [-3.7, 30, 'worn'], [24, 68, 'worn'],
    [51, 30, 'parking'], [41.3, entranceZ, 'worn'], [40, entranceZ, 'pavers']]) {
    const pavement = surfaceHeight(material, x, z);
    assert.ok(Math.abs(floor - pavement) < .03, `pavement at ${x}, ${z}`);
    assert.ok(surfaceHeight('grass', x, z) < pavement);
    assert.equal(Scene.blocked(scene, x, z), false);
  }
  for (const [i, a] of scene.walkway.entries()) {
    const b = scene.walkway[(i + 1) % scene.walkway.length];
    const steps = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / .25);
    for (let j = 0; j <= steps; j++) {
      const x = a[0] + (b[0] - a[0]) * j / steps, z = a[1] + (b[1] - a[1]) * j / steps;
      assert.ok(Math.abs(Scene.groundElevation(x, z)) < .001, `perimeter at ${x}, ${z}`);
    }
  }
  for (const [x, z] of [[26, -13.3], [-15.8, 32], [27, 86.2]]) {
    assert.ok(Math.abs(surfaceHeight('road', x, z) - floor - 1) < .02);
  }
});

test('the grassy banks meet the lower path and the upper street along three sides', () => {
  for (const [low, high] of [[[-6.60, 32], [-11.31, 32]], [[16, -4.32], [16, -5.14]],
    [[40, -5.1], [40, -8.2]], [[26, 72.15], [26, 82.75]]]) {
    let previous = 0;
    for (let step = 0; step <= 40; step++) {
      const x = low[0] + (high[0] - low[0]) * step / 40, z = low[1] + (high[1] - low[1]) * step / 40;
      const h = Scene.groundElevation(x, z);
      assert.ok(h >= previous - 1e-6 && h < previous + .07, `continuous bank at ${x}, ${z}`);
      assert.ok(Math.abs(h - surfaceHeight('grass', x, z)) < .051);
      previous = h;
    }
    assert.ok(previous > .99);
  }
});

test('the customer entrance opens onto unstriped asphalt', () => {
  for (let x = 40.65; x < 47; x += .16) {
    for (const z of [-1.6, -.6, .4, 1.1].map(offset => scene.entrance.center[1] + offset)) {
      assert.equal(surfaceHeight('paint', x, z), -Infinity, `paint outside the entrance at ${x}, ${z}`);
      assert.ok(Math.abs(Math.max(surfaceHeight('parking', x, z), surfaceHeight('worn', x, z))) < .02);
    }
  }
  assert.ok(Number.isFinite(surfaceHeight('paint', 44, 10.84)), 'parking bay');
  assert.ok(Number.isFinite(surfaceHeight('paint', 66, -15.55)), 'public crossing');
});

test('only the green verge lies between the two marked edges, including the narrow neck and the rounded tip', () => {
  // Independent cross sections read off the registered overhead, in metres.
  for (const [inner, outer] of [
    [[18, -4.42], [18, -5.42]], [[34, -5], [34, -7.25]], [[50, -4.05], [50, -10.19]],
    [[-3.75, 8.75], [-10.05, 8.75]], [[-6.75, 30], [-11.6, 30]], [[-5.45, 45], [-9.5, 45]],
    [[4, 68.3], [4, 74.75]], [[22, 72.3], [22, 82.3]], [[48, 71.47], [48, 82.24]],
  ]) {
    const dx = outer[0] - inner[0], dz = outer[1] - inner[1], width = Math.hypot(dx, dz);
    for (const fraction of [.23, .5, .77]) {
      const x = inner[0] + fraction * dx, z = inner[1] + fraction * dz;
      assert.ok(Number.isFinite(surfaceHeight('grass', x, z)));
      for (const overlay of ['parking', 'worn', 'road', 'concrete', 'paint', 'repair']) {
        assert.equal(surfaceHeight(overlay, x, z), -Infinity, `${overlay} in the grass at ${x}, ${z}`);
      }
    }
    const outside = [outer[0] + .6 * dx / width, outer[1] + .6 * dz / width];
    const inside = [inner[0] - .6 * dx / width, inner[1] - .6 * dz / width];
    assert.equal(surfaceHeight('road', ...outside), 1, `street at ${outside}`);
    assert.ok(Math.abs(surfaceHeight('worn', ...inside)) < .01, `private asphalt at ${inside}`);
    assert.equal(surfaceHeight('parking', ...inside), -Infinity, 'one asphalt surface at the façade side');
  }
  for (const [x, z] of [[-9, 2], [-12, -2], [-15, 6], [-15, 24]]) {
    assert.equal(surfaceHeight('road', x, z), 1, 'paved public junction outside the western curve');
  }
  assert.ok(Number.isFinite(surfaceHeight('grass', 58.3, -8.7)));
  assert.equal(surfaceHeight('grass', 59.3, -8.7), -Infinity);
  assert.ok(Number.isFinite(surfaceHeight('parking', 59.3, -8.7)));
});

test('the tree at the entrance and the southern row are rooted in the marked grass and grow to about ten metres', () => {
  const trees = scene.exteriorObstacles.filter(obstacle => obstacle.kind === 'tree')
    .map(o => [(o.minX + o.maxX) / 2, (o.minZ + o.maxZ) / 2])
    .filter(([x, z]) => x < 62 && z > -13);
  const north = trees.filter(([, z]) => z < 0), south = trees.filter(([, z]) => z > 70);
  assert.equal(north.length, 1);
  assert.ok(Math.hypot(north[0][0] - 54.7, north[0][1] + 8.2) < 1);
  assert.ok(south.length >= 5 && south.every(([x, z]) => x > 20 && x < 56 && z > 74 && z < 79));
  assert.equal(trees.length, north.length + south.length, 'the western arc is uninterrupted grass');
  const foliage = scene.surfaces.filter(s => s.material.startsWith('leaves'));
  for (const [x, z] of trees) {
    const base = surfaceHeight('grass', x, z);
    let top = -Infinity;
    for (const { vertices } of foliage) {
      for (let i = 0; i < vertices.length; i += 5) {
        if (Math.hypot(vertices[i] - x, vertices[i + 2] - z) < 3) top = Math.max(top, vertices[i + 1]);
      }
    }
    assert.ok(top - base > 9 && top - base < 11, `crown height ${top - base} at ${x}, ${z}`);
  }
});

test('walking down the paved driveway keeps eye height from the Grabenweg to the forecourt', () => {
  let player = { x: 60.2, z: -16.7, yaw: Math.PI, pitch: 0 }, previous = 1;
  while (player.z < 6.15) {
    const { x, z } = player;
    const pavement = Math.max(surfaceHeight('road', x, z), surfaceHeight('parking', x, z), surfaceHeight('worn', x, z));
    const h = Scene.groundElevation(x, z);
    assert.ok(h <= previous + 1e-6 && h > previous - .03 && Math.abs(h - pavement) < .021);
    assert.ok(surfaceHeight('grass', x, z) < pavement);
    const matrix = Webgl.walkProjection(player, 1.6);
    const horizonPoint = [x, pavement + 1.55, z + 2, 1];
    const clip = row => horizonPoint.reduce((sum, v, i) => sum + matrix[row + 4 * i] * v, 0);
    assert.ok(Math.abs(clip(1) / clip(3)) < .016);
    const next = Scene.move(scene, player, 0, 1, .1);
    assert.ok(next.z > z + .16);
    player = next;
    previous = h;
  }
  assert.equal(previous, 0);
  for (const [x, z, material] of [[55.5, 3, 'paint'], [54.6, 1.5, 'repair']]) {
    const aboveAsphalt = surfaceHeight(material, x, z) - surfaceHeight('parking', x, z);
    assert.ok(aboveAsphalt > .001 && aboveAsphalt < .1, material);
  }
});
