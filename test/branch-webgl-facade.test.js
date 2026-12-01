'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Scene = require('../public/branch-webgl-scene');
const Site = require('../public/branch-webgl-site');

function plasterFaces(scene) {
  const faces = [];
  for (const { material, vertices: v } of scene.surfaces) {
    if (material !== 'plaster') continue;
    for (let i = 0; i < v.length; i += 30) {
      faces.push({ x: v[i], z: v[i + 2], dx: v[i + 5] - v[i], dz: v[i + 7] - v[i + 2],
        bottom: v[i + 1], top: v[i + 11] });
    }
  }
  return (x, z, y) => faces.some(face => {
    if (y < face.bottom || y > face.top) return false;
    const t = Math.max(0, Math.min(1, ((x - face.x) * face.dx + (z - face.z) * face.dz) /
      (face.dx * face.dx + face.dz * face.dz)));
    return Math.hypot(face.x + t * face.dx - x, face.z + t * face.dz - z) < .012;
  });
}

test('solid exterior walls enclose Foto Lamprechter except at the two door openings', () => {
  const scene = Scene.create(), plaster = plasterFaces(scene);
  const front = scene.entrance, rear = Site.staffEntrance;
  for (let i = 0; i < scene.glass.length; i += 7) {
    assert.ok(scene.glass[i + 2] >= scene.tenancy.shopEnd - .001, 'glazing belongs to the neighbouring tenants');
  }
  const outline = scene.buildingFootprint;
  for (const [i, a] of outline.entries()) {
    const b = outline[(i + 1) % outline.length], length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    for (let d = .1; d < length; d += .19) {
      const x = a[0] + d / length * (b[0] - a[0]), z = a[1] + d / length * (b[1] - a[1]);
      if (z >= scene.tenancy.shopEnd - .1) continue;
      const inFront = Math.abs(x - front.center[0]) < .001 && Math.abs(z - front.center[1]) < front.width / 2;
      const inRear = Math.abs(z - rear.center[1]) < .001 && Math.abs(x - rear.center[0]) < rear.width / 2;
      assert.equal(plaster(x, z, 1.55), !(inFront || inRear), `exterior at ${x}, ${z}`);
    }
  }
  assert.ok(plaster(...rear.center, rear.height + .1), 'solid lintel above the staff entrance');
});

test('the marked staff door swings onto the service apron, blocks the real leaf and admits a walker when open', () => {
  const scene = Scene.create(), door = scene.staffDoor;
  const [x, z] = Site.staffEntrance.center;
  assert.ok(x > 14 && x < 15 && z === 2.04, 'marked end of the recessed bay beside the shop sign');
  const inside = { x, z: z + 1.3, yaw: 0, pitch: 0 }, outside = { x, z: z - 1.6, yaw: Math.PI, pitch: 0 };
  const rest = door.vertices.slice(), closedTip = [...door.tip];
  const swingRadius = Math.hypot(door.tip[0] - door.hinge[0], door.tip[1] - door.hinge[1]);
  const walk = start => {
    let p = start;
    for (let i = 0; i < 17; i++) p = Scene.move(scene, p, 0, 1, .1);
    return p;
  };
  assert.equal(door.toggle(Scene.spawn()), false);
  assert.ok(walk(inside).z > z && walk(outside).z < z);
  assert.ok(door.toggle(inside));
  let lastZ = closedTip[1];
  for (let i = 0; i < 40 && door.moving; i++) {
    assert.ok(door.advance(.05, inside));
    assert.ok(door.tip[1] < lastZ);
    assert.ok(Math.abs(Math.hypot(door.tip[0] - door.hinge[0], door.tip[1] - door.hinge[1]) - swingRadius) < 1e-8);
    lastZ = door.tip[1];
  }
  assert.equal(door.moving, false);
  assert.ok(Math.abs(door.tip[0] - door.hinge[0]) < 1e-8 && z - door.tip[1] > 1);
  assert.notDeepEqual(door.vertices, rest);
  assert.ok(Scene.blocked(scene, door.hinge[0], (door.hinge[1] + door.tip[1]) / 2));
  assert.ok(walk(inside).z < z - .8 && walk(outside).z > z + .8);

  assert.ok(door.toggle(outside));
  const inSwing = { x, z: z - .42 };
  for (let i = 0; i < 40; i++) door.advance(.05, inSwing);
  assert.ok(door.moving && !door.blocks(inSwing.x, inSwing.z, .25), 'leaf stops before reaching the walker');
  for (let i = 0; i < 40 && door.moving; i++) door.advance(.05, outside);
  assert.equal(door.moving, false);
  assert.deepEqual(door.tip, closedTip);
  assert.deepEqual(door.vertices, rest);
  assert.ok(Scene.blocked(scene, x, z));
});
