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
  const floor = surfaceHeight('ceramic', 36, 6.15);
  for (const [x, z, material] of [[26, -2.3, 'worn'], [-3.7, 30, 'worn'], [24, 68, 'worn'],
    [51, 30, 'parking'], [41.3, 6.15, 'worn'], [40, 6.15, 'pavers']]) {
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
  for (const [low, high] of [[[-5.9, 32], [-12, 32]], [[25, -4.65], [25, -10]],
    [[27, 70.5], [27, 78]]]) {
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

test('walking down the paved driveway keeps eye height from the Grabenweg to the forecourt', () => {
  let player = { x: 54, z: -16.7, yaw: Math.PI, pitch: 0 }, previous = 1;
  while (player.z < 6.15) {
    const { x, z } = player;
    const pavement = Math.max(surfaceHeight('road', x, z), surfaceHeight('parking', x, z), surfaceHeight('worn', x, z));
    const h = Scene.groundElevation(x, z);
    assert.ok(h <= previous + 1e-6 && h > previous - .025 && Math.abs(h - pavement) < .021);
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
  for (const [x, z, material] of [[55.5, -10, 'paint'], [54, -6, 'repair'], [50, -9, 'grass']]) {
    const aboveAsphalt = surfaceHeight(material, x, z) - surfaceHeight('parking', x, z);
    assert.ok(aboveAsphalt > .001 && aboveAsphalt < .1, material);
  }
});
