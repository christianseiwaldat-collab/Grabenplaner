'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Scene = require('../public/branch-webgl-scene');
const Materials = require('../public/branch-webgl-materials');

const scene = Scene.create();
const vehicles = scene.surfaces.filter(batch => batch.group === 'vehicles');
const publicDir = path.resolve(__dirname, '../public');

test('the scene loads every car atlas locally with a paint mask and mipmap-compatible dimensions', () => {
  const scripts = [...fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8')
    .matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map(match => match[1].split('/').pop());
  assert.ok(scripts.indexOf('branch-webgl-vehicles.js') >= 0);
  assert.ok(scripts.indexOf('branch-webgl-vehicles.js') < scripts.indexOf('branch-webgl-site.js'));

  const models = [...new Set(vehicles.map(batch => batch.material))].sort();
  assert.deepEqual(models, ['car-estate', 'car-hatchback', 'car-peugeot-2008']);
  for (const name of models) {
    const { asset, vehicle } = Materials.surfaces[name];
    assert.equal(vehicle, true);
    const bytes = fs.readFileSync(path.join(publicDir, 'assets/branch-webgl', asset + '.webp'));
    assert.equal(bytes.toString('ascii', 8, 16), 'WEBPVP8X');
    assert.ok(bytes[20] & 0x10, 'WebP alpha channel used for body paint');
    assert.equal(bytes.readUIntLE(24, 3) + 1, 2048);
    assert.equal(bytes.readUIntLE(27, 3) + 1, 1024);
  }
  for (const { vertices } of vehicles) {
    assert.ok(vertices.length > 0 && vertices.length % 15 === 0);
    for (let i = 0; i < vertices.length; i += 5) {
      assert.ok(Number.isFinite(vertices[i]) && Number.isFinite(vertices[i+1]) && Number.isFinite(vertices[i+2]));
      const u = vertices[i+3], v = vertices[i+4];
      assert.ok(u >= 0 && u <= 1 && v >= 0 && v <= 1, 'UV coordinates inside the atlas');
    }
  }
  assert.ok(new Set(vehicles.map(batch => batch.paint.join(','))).size > 3, 'varied parking fleet');
});

test('one white 2008 faces the aisle in the first occupied bay with its wheels at pavement level', () => {
  const cars = scene.exteriorObstacles.filter(obstacle => obstacle.kind === 'car');
  const entranceRow = cars.filter(car => car.minX > 40 && car.maxX < 50 && car.minZ > 0)
    .sort((a, b) => a.minZ - b.minZ);
  assert.equal(cars.length, 16);
  assert.equal(entranceRow.length, 7);
  const bay = entranceRow[0];
  const match = vehicles.filter(batch => batch.material === 'car-peugeot-2008');
  assert.equal(match.length, 1);
  assert.deepEqual(match[0].paint, [1, 1, 1]);
  const v = match[0].vertices, front = [], rear = [], tyres = new Set();
  const cx = (bay.minX + bay.maxX) / 2, cz = (bay.minZ + bay.maxZ) / 2;
  const grade = Scene.groundElevation(cx, cz);
  let bottom = Infinity, roof = -Infinity, left = Infinity, right = -Infinity;
  for (let i = 0; i < v.length; i += 5) {
    const x = v[i], y = v[i+1], z = v[i+2];
    assert.ok(x >= bay.minX - .001 && x <= bay.maxX + .001 && z >= bay.minZ - .001 && z <= bay.maxZ + .001);
    bottom = Math.min(bottom, y);
    roof = Math.max(roof, y);
    left = Math.min(left, z);
    right = Math.max(right, z);
    if (Math.abs(y - grade) < .02) tyres.add([x < cx, z < cz].join(','));
    // The grille and tailgate occupy the central parts of the front and rear atlas tiles.
    const atlasX = v[i+3] * 2048, atlasY = v[i+4] * 1024;
    if (atlasX < 1550 || atlasX > 1770) continue;
    if (atlasY > 160 && atlasY < 475) front.push(x);
    if (atlasY > 672 && atlasY < 987) rear.push(x);
  }
  assert.ok(front.length && rear.length);
  assert.ok(Math.min(...front) > bay.maxX - .05 && Math.max(...rear) < bay.minX + .05);
  assert.ok(Math.abs(Math.max(...front) - Math.min(...rear) - 4.30) < .015);
  assert.ok(Math.abs(right - left - 1.987) < .015);
  assert.ok(Math.abs(roof - bottom - 1.55) < .025);
  assert.ok(Math.abs(bottom - grade) < .025 && tyres.size === 4);
  assert.equal(Scene.blocked(scene, cx, cz), true);
  assert.equal(Scene.blocked(scene, bay.maxX + 1, cz), false);
  assert.equal(Scene.blocked(scene, cx, Scene.entrance.center[1]), false, 'customer entrance stays clear');
});
