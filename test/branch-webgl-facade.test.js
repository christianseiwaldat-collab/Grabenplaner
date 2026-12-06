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
  const [portalLow, portalHigh] = front.portal;
  for (let i = 0; i < scene.glass.length; i += 7) {
    const x = scene.glass[i], z = scene.glass[i + 2];
    const entranceGlass = x > 39.5 && x < 41.5 && z >= portalLow - .2 && z <= portalHigh;
    assert.ok(z >= scene.tenancy.shopEnd - .001 || entranceGlass, 'Fil18 is glazed only at its entrance');
  }
  const outline = scene.buildingFootprint;
  for (const [i, a] of outline.entries()) {
    const b = outline[(i + 1) % outline.length], length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    for (let d = .1; d < length; d += .19) {
      const x = a[0] + d / length * (b[0] - a[0]), z = a[1] + d / length * (b[1] - a[1]);
      if (z >= scene.tenancy.shopEnd - .1) continue;
      const inFront = Math.abs(x - front.center[0]) < .001 && z > front.storefront[0] && z < front.storefront[1];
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

test('the photographed shop front: entrance beside Orion, banners towards the corner and along the Grabenweg', () => {
  const Materials = require('../public/branch-webgl-materials');
  const scene = Scene.create(), front = scene.entrance;
  const [glassLow, glassHigh] = front.storefront;
  // The glazing occupies the left (Orion) half of the 9.5 m parking-side front.
  assert.ok(glassLow > (1.86 + scene.tenancy.shopEnd) / 2 - 1 && glassHigh <= scene.tenancy.shopEnd);
  assert.ok(front.center[1] - front.width / 2 > glassLow && front.center[1] + front.width / 2 < glassHigh);
  // Fixed panes beside the open door stop a walker; the opening itself is clear.
  const gx = front.center[0] - front.recess;
  assert.ok(Scene.blocked(scene, gx, (glassLow + front.center[1] - front.width / 2) / 2));
  assert.equal(Scene.blocked(scene, gx, front.center[1]), false);
  const themes = scene.labels.map(label => label.theme);
  const count = theme => themes.filter(value => value === theme).length;
  assert.equal(count('sign-fotowelt'), 1);
  assert.equal(count('banner-lamprechter'), 5);
  for (const theme of ['banner-fujifilm', 'banner-leica', 'banner-tamron', 'banner-druck', 'banner-fotobook', 'opening-hours']) {
    assert.equal(count(theme), 1, theme);
  }
  const north = scene.labels.filter(label => label.points.every(point => point[2] < 0 && point[2] > -.4));
  assert.equal(north.length, 8, 'banner wall along the Grabenweg');
  // Repeating patterns and product prints are allowed to stretch over differently sized surfaces.
  for (const label of scene.labels.filter(item => Materials.facadeArt[item.theme] && !Materials.facadeArt[item.theme].stretch)) {
    const [width, height] = Materials.facadeArt[label.theme].metres, [a, b, , d] = label.points;
    assert.ok(Math.abs(Math.hypot(b[0] - a[0], b[2] - a[2]) - width) < .07, label.theme + ' width');
    assert.ok(Math.abs(d[1] - a[1] - height) < .07, label.theme + ' height');
  }
});

test('every façade artwork paints onto a power-of-two canvas', () => {
  const Materials = require('../public/branch-webgl-materials');
  for (const [theme, { canvas: [width, height] }] of Object.entries(Materials.facadeArt)) {
    assert.ok([width, height].every(size => size >= 128 && (size & (size - 1)) === 0), theme);
    const calls = [];
    const ctx = new Proxy({ canvas: { width, height } }, {
      get: (target, name) => name in target ? target[name] : name === 'measureText' ? () => ({ width: 5 })
        : name.startsWith('create') ? () => ({ addColorStop() {} }) : (...args) => calls.push([name, args]),
      set: (target, name, value) => { target[name] = value; return true; },
    });
    assert.equal(Materials.paintFacadeArt(ctx, theme), true);
    // Pictogram signs such as the emergency exit carry no lettering.
    assert.ok(calls.some(([name]) => name === 'fillRect') && calls.some(([name]) => name === 'fillText' || name === 'fill'), theme);
    assert.equal(calls.filter(([name]) => name === 'save').length, calls.filter(([name]) => name === 'restore').length);
  }
  assert.equal(Materials.paintFacadeArt({}, 'unknown'), false);
});

test('the opening-hours plate hangs on the pier right of the glazing', () => {
  const scene = Scene.create(), plate = scene.labels.find(label => label.theme === 'opening-hours');
  for (const [, , z] of plate.points) assert.ok(z > scene.entrance.portal[0] && z < scene.entrance.storefront[0], `plate edge at ${z}`);
});

test('pushing a stand on its rollers moves geometry and obstacle together and stops at walls', () => {
  const scene = Scene.create(), stand = scene.movables.find(item => item.id === 'customer-stand-calendar');
  const before = scene.labels.length, first = stand.labels[0].vertices[2];
  let walker = { x: stand.obstacle.maxX + .55, z: (stand.obstacle.minZ + stand.obstacle.maxZ) / 2, yaw: Math.PI / 2, pitch: 0 };
  assert.equal(Scene.reachableMovable(scene, walker), stand);
  assert.equal(Scene.reachableMovable(scene, { ...walker, yaw: -Math.PI / 2 }), null, 'only objects in front are grabbed');
  // Walking backwards drags the stand away from the shop front.
  for (let i = 0; i < 20; i++) walker = Scene.move(scene, walker, 0, -1, .1, false, stand);
  Scene.placeMovable(stand);
  assert.ok(stand.offset[0] > 1, 'stand rolled outwards');
  assert.ok(Math.abs(stand.labels[0].vertices[0] - stand.rest.labels[0].vertices[0] - stand.offset[0]) < 1e-5);
  assert.equal(stand.labels[0].vertices[2], first);
  assert.equal(scene.labels.length, before, 'movable posters are kept apart from the static labels');
  assert.ok(Scene.blocked(scene, (stand.obstacle.minX + stand.obstacle.maxX) / 2, (stand.obstacle.minZ + stand.obstacle.maxZ) / 2));
  // Pushing it back towards the shop front stops at the glazing of the recessed entrance.
  walker = { x: stand.obstacle.maxX + .5, z: (stand.obstacle.minZ + stand.obstacle.maxZ) / 2, yaw: Math.PI / 2, pitch: 0 };
  for (let i = 0; i < 80; i++) walker = Scene.move(scene, walker, 0, 1, .1, false, stand);
  const stopped = stand.offset[0];
  walker = Scene.move(scene, walker, 0, 1, .1, false, stand);
  assert.equal(stand.offset[0], stopped, 'the stand rests against the front');
  assert.ok(stand.obstacle.minX > scene.entrance.center[0] - scene.entrance.recess, 'the stand never passes the glass');
  assert.equal(Scene.boxBlocked(scene, stand.obstacle, stand.obstacle, 0), false);
});

test('a remembered arrangement restores pushed furniture and the staff door, and rejects invalid entries', () => {
  const scene = Scene.create(), plotter = scene.movables.find(item => item.kind === 'plotter');
  plotter.offset = [0, 1.4];
  Scene.placeMovable(plotter);
  scene.staffDoor.snap(true);
  const snapshot = JSON.parse(JSON.stringify(Scene.layoutSnapshot(scene)));
  assert.deepEqual(snapshot.movables, { [plotter.id]: [0, 1.4] });
  assert.equal(snapshot.staffDoorOpen, true);
  const fresh = Scene.create();
  assert.equal(Scene.applyLayout(fresh, snapshot), true);
  const restored = fresh.movables.find(item => item.id === plotter.id);
  assert.deepEqual(restored.offset, [0, 1.4]);
  assert.ok(Math.abs(restored.obstacle.minZ - plotter.home.minZ - 1.4) < 1e-9);
  assert.equal(fresh.staffDoor.opening, true);
  assert.equal(fresh.staffDoor.moving, false);
  const other = Scene.create();
  assert.equal(snapshot.version, 2);
  assert.equal(Scene.applyLayout(other, { version: 2, movables: { [plotter.id]: [0, -3], 'customer-stand-canon': ['x', 1] } }), true);
  assert.ok(other.movables.every(item => item.offset[0] === 0 && item.offset[1] === 0), 'into the wall or malformed: skipped');
  // Version 1 offsets belong to the old floor plan: they are dropped, the door states are kept.
  const older = Scene.create();
  assert.equal(Scene.applyLayout(older, { version: 1, movables: { [plotter.id]: [0, .4] }, staffDoorOpen: true, doors: { cellar: true } }), true);
  assert.ok(older.movables.every(item => item.offset[0] === 0 && item.offset[1] === 0));
  assert.equal(older.staffDoor.opening, true);
  assert.equal(older.doors.find(item => item.id === 'cellar').opening, true);
  assert.equal(Scene.applyLayout(other, { version: 99 }), false);
  assert.equal(Scene.applyLayout(other, null), false);
});

test('space makes the walker hop about sixty centimetres and land again', () => {
  let player = Scene.jump(Scene.spawn()), top = 0, time = 0;
  assert.equal(Scene.jump(player), player, 'already rising');
  do {
    player = Scene.fall(player, .016);
    top = Math.max(top, player.lift);
    time += .016;
    if (player.lift > 0) assert.equal(Scene.jump(player), player, 'no double jump in the air');
  } while (player.lift > 0 && time < 3);
  assert.ok(top > .5 && top < .7, `apex ${top}`);
  assert.equal(player.lift, 0);
  assert.ok(time > .6 && time < .8);
});

test('the corner right of the staff door follows the interior photographs', () => {
  const scene = Scene.create(), Materials = require('../public/branch-webgl-materials');
  const themes = new Set(scene.labels.map(label => label.theme));
  for (const theme of ['exit-sign', 'poster-passbild', 'poster-bewerbung', 'nature-band', 'dji-screen', 'dji-lightbox',
    'counter-end', 'qr-card', 'dji-strip', 'dji-lightbox-valley', 'box-flash', 'dnp-ds620', 'dnp-ds40', 'flyer-digital']) assert.ok(themes.has(theme), theme);
  // The curtain closes the niche between the staff door and the tripod wall.
  assert.equal(Scene.blocked(scene, 16.7, 2.12, .1), true);
  assert.equal(Scene.blocked(scene, 16.7, 2.7, .25), false);
  const kinds = new Map(scene.obstacles.filter(o => o.kind).map(o => [o.kind, o]));
  for (const kind of ['tripod-wall', 'showcases', 'dji-island', 'counter', 'bin', 'boxes']) {
    const o = kinds.get(kind);
    assert.ok(o, kind);
    assert.ok(Scene.contains((o.minX + o.maxX) / 2, (o.minZ + o.maxZ) / 2), kind);
  }
  // Customers still walk between the showcases and the DJI island and past the counter.
  assert.equal(Scene.blocked(scene, 19.5, 1.07), false);
  assert.equal(Scene.blocked(scene, 21.7, 3.8), false);
  // The FineArt plotters moved east and do not stand in the new furniture.
  const overlaps = (a, b) => a.minX < b.maxX && b.minX < a.maxX && a.minZ < b.maxZ && b.minZ < a.maxZ;
  for (const plotter of scene.movables.filter(item => item.kind === 'plotter')) {
    for (const o of kinds.values()) assert.equal(overlaps(plotter.obstacle, o), false, o.kind);
  }
  // Showcase glass stays out of the façade glazing.
  assert.ok(scene.interiorGlass.length > 0);
  for (let i = 0; i < scene.interiorGlass.length; i += 7) assert.ok(Scene.contains(scene.interiorGlass[i], scene.interiorGlass[i + 2] + .01));
  // White staff door with frosted panes; 40 cm marble floor tiles with veins.
  const door = scene.staffDoor.vertices;
  let frosted = 0;
  for (let i = 0; i < door.length; i += 7) if (Math.abs(door[i + 5] - .77) < .2 && door[i + 5] > door[i + 3]) frosted += 1;
  assert.ok(frosted > 0);
  const ceramic = Materials.surfaces.ceramic;
  assert.ok(Math.abs(ceramic.tileMetres / ceramic.joints - .4) < 1e-9);
  const pixels = Materials.pixels('ceramic');
  let darkest = 255, brightest = 0;
  for (let i = 0; i < pixels.length; i += 4 * 97) { darkest = Math.min(darkest, pixels[i]); brightest = Math.max(brightest, pixels[i]); }
  assert.ok(brightest > 225 && darkest < 200);
});

test('the Tab floor plan lists walls, openings and furniture with their stored positions', () => {
  const scene = Scene.create(), plan = Scene.floorPlan(scene);
  assert.ok(Math.abs(plan.area - Scene.polygonArea(scene.footprint)) < .01 && plan.area > 280 && plan.area < 300);
  const names = plan.items.map(item => item.name);
  for (const name of ['Stativwand', 'Glasvitrinen', 'DJI-Insel', 'Kassa', 'Werbeständer', 'Canon imagePROGRAF PRO-2000']) assert.ok(names.includes(name), name);
  assert.equal(plan.items.filter(item => item.movable).length, 5);
  assert.equal(plan.entrance.width, scene.entrance.width);
  assert.equal(plan.staffDoor.open, false);
  // A pushed plotter and an opened staff door show up in the plan.
  Scene.applyLayout(scene, { version: 2, movables: { 'canon-pro-2000-1': [0, 1.2] }, staffDoorOpen: true });
  const moved = Scene.floorPlan(scene), plotter = moved.items.find(item => item.id === 'canon-pro-2000-1');
  assert.ok(Math.abs(plotter.minZ - plan.items.find(item => item.id === 'canon-pro-2000-1').minZ - 1.2) < 1e-9);
  assert.equal(moved.staffDoor.open, true);
  assert.equal(typeof require('../public/branch-webgl').createFloorPlan, 'function');
});

test('the sketched WC block holds a cellar stair, two WCs and two basin lobbies behind hinged doors', () => {
  const scene = Scene.create(), plan = Scene.floorPlan(scene);
  const door = id => scene.doors.find(item => item.id === id);
  // Five new doors besides the staff door, as sketched: one to the cellar, two lobbies and two WCs.
  assert.deepEqual(scene.doors.map(item => item.id), ['staff', 'cellar', 'lobby-north', 'lobby-south', 'wc-north', 'wc-south']);
  assert.deepEqual(plan.rooms.map(room => room.name), ['Kellerstiege', 'WC', 'WC', 'Vorraum', 'Vorraum']);
  assert.equal(plan.fixtures.filter(item => item.type === 'toilet').length, 2);
  assert.equal(plan.fixtures.filter(item => item.type === 'basin').length, 2);
  assert.equal(plan.stairs.treads.length, Scene.washroom.steps + 1);
  for (const room of plan.rooms) assert.ok(Scene.contains((room.minX + room.maxX) / 2, (room.minZ + room.maxZ) / 2), room.name);
  // Each fixture stands in its own room: WCs in the middle column, basins in the lobbies.
  for (const fixture of plan.fixtures) {
    const room = plan.rooms.find(item => fixture.minX >= item.minX - 1e-9 && fixture.maxX <= item.maxX + 1e-9 &&
      fixture.minZ >= item.minZ - 1e-9 && fixture.maxZ <= item.maxZ + 1e-9);
    assert.equal(room?.name, fixture.type === 'toilet' ? 'WC' : 'Vorraum');
  }
  // The cellar door swings out into the shop; lobby and WC doors swing inward, towards the west.
  const swung = id => { const item = door(id); item.snap(true); const tip = [...item.tip]; item.snap(false); return [item.hinge, tip]; };
  const [cellarHinge, cellarTip] = swung('cellar');
  assert.ok(cellarTip[1] < cellarHinge[1] - .8);
  for (const id of ['lobby-north', 'lobby-south', 'wc-north', 'wc-south']) {
    const [hinge, tip] = swung(id);
    assert.ok(tip[0] < hinge[0] - .6, id);
  }
  // A walker is stopped by the closed lobby door and reaches the WC once both doors are open.
  const walk = (start, yaw, steps) => { let p = { ...start, yaw }; for (let i = 0; i < steps; i++) p = Scene.move(scene, p, 0, 1, .1); return p; };
  const outside = { x: 19.6, z: 5.85, yaw: Math.PI / 2, pitch: 0 };
  assert.ok(walk(outside, Math.PI / 2, 25).x > 18.7);
  assert.equal(Scene.reachableDoor(scene, outside), door('lobby-north'));
  door('lobby-north').snap(true);
  door('wc-north').snap(true);
  const inside = walk(outside, Math.PI / 2, 45);
  assert.ok(inside.x < 16.9 && inside.x > 15.3, 'standing in the WC');
  // The cellar landing is as far as one can walk; the shop floor leaves the stair open.
  door('cellar').snap(true);
  const landing = walk({ x: 14.5, z: 4.3, yaw: Math.PI, pitch: 0 }, Math.PI, 40);
  assert.ok(landing.z > 5.1 && landing.z < Scene.washroom.stairHead);
  const pit = [14.5, 8];
  for (const surface of scene.surfaces.filter(item => item.group === 'normal' && Math.abs(item.vertices[1]) < .05)) {
    const v = surface.vertices;
    for (let i = 0; i < v.length; i += 15) {
      const triangle = [[v[i], v[i + 2]], [v[i + 5], v[i + 7]], [v[i + 10], v[i + 12]]];
      assert.equal(Scene.contains(...pit, triangle), false, surface.material + ' covers the stair');
    }
  }
  // Open doors are remembered with the layout, and their prints turn with the leaf.
  const snapshot = Scene.layoutSnapshot(scene);
  assert.deepEqual(snapshot.doors, { cellar: true, 'lobby-north': true, 'wc-north': true });
  const fresh = Scene.create();
  const rest = fresh.doors.find(item => item.id === 'lobby-north').labels[0].vertices.slice();
  Scene.applyLayout(fresh, snapshot);
  const print = fresh.doors.find(item => item.id === 'lobby-north');
  assert.equal(print.opening, true);
  assert.equal(print.labels[0].theme, 'door-print-cliff');
  assert.ok(Math.abs(print.labels[0].vertices[0] - rest[0]) > .3);
  assert.equal(fresh.doors.find(item => item.id === 'cellar').labels[0].theme, 'poster-digitalisieren');
  const themes = new Set(scene.labels.map(label => label.theme));
  for (const theme of ['pass-studio-screen', 'poster-coaching', 'poster-calendar-a3', 'price-list', 'owl-print', 'nikon-board', 'hazard-tape']) {
    assert.ok(themes.has(theme), theme);
  }
  assert.ok(scene.movables.some(item => item.kind === 'magazine-rack'));
});

test('the new south wall shortens the shop while the stair runs on beneath it', () => {
  const scene = Scene.create(), plan = Scene.floorPlan(scene), { shopEnd, thickness } = scene.tenancy;
  assert.ok(Math.abs(shopEnd - 9.55) < 1e-9);
  assert.ok(scene.footprint.every(([, z]) => z <= shopEnd + 1e-9));
  assert.deepEqual(scene.partition.from[1], shopEnd);
  // Pegboard with passport station and the cellar door stay where they were; the WC block ends at the new wall.
  assert.ok(plan.items.some(item => item.kind === 'pegboard' && Math.abs(item.minX - 15.13) < .01 && Math.abs(item.maxZ - 5.1) < .01));
  const cellar = scene.doors.find(item => item.id === 'cellar').hinge;
  assert.ok(Math.abs(cellar[0] - 15) < .01 && Math.abs(cellar[1] - 5.065) < .01);
  assert.ok(Math.abs(Scene.washroom.z1 - (shopEnd - thickness)) < 1e-9);
  for (const room of plan.rooms) assert.ok(room.maxZ <= shopEnd - thickness + 1e-9, room.name);
  // The stair keeps its length: its lower treads lie beyond the new wall and are drawn dashed.
  assert.equal(plan.stairs.end, Scene.washroom.z1);
  assert.ok(plan.stairs.treads.some(z => z > plan.stairs.end));
  assert.equal(plan.shopEnd, shopEnd);
  // The glass front with the sliding door moved north with the shorter facade.
  const [low, high] = scene.entrance.storefront;
  assert.ok(high < shopEnd && low > 1.86);
  assert.ok(scene.entrance.center[1] - scene.entrance.width / 2 >= low - 1e-9 && scene.entrance.center[1] + scene.entrance.width / 2 <= high + 1e-9);
});

test('a pegboard partition with sales goods and a silver base deck divides hardware from the Fotowelt', () => {
  const scene = Scene.create(), plan = Scene.floorPlan(scene), wall = Scene.salesWall;
  assert.deepEqual(plan.salesWall.segments, wall.segments.map(pair => [...pair]));
  assert.equal(plan.salesWall.deckHeight, .15);
  const walls = plan.items.filter(item => item.kind === 'sales-wall'), decks = plan.items.filter(item => item.kind === 'base-deck');
  assert.equal(walls.length, 2);
  assert.equal(decks.length, 2);
  for (const item of [...walls, ...decks]) assert.ok(Scene.contains(item.minX + .01, item.minZ + .01) && Scene.contains(item.maxX - .01, item.maxZ - .01));
  // Decks lie on the hardware side in front of the pegboard; nobody walks through the wall or onto the deck.
  for (const [a, b] of wall.decks) {
    const x = (a + b) / 2;
    assert.equal(Scene.blocked(scene, x, wall.z), true);
    assert.equal(Scene.blocked(scene, x, wall.z - wall.thickness / 2 - wall.deckDepth / 2), true);
  }
  // The gap between the segments is the passage into the Fotowelt.
  const gap = (wall.segments[0][1] + wall.segments[1][0]) / 2;
  assert.equal(Scene.blocked(scene, gap, wall.z), false);
  // Goods on the pegboard: retail cards, tripod packs and panorama prints above.
  const materials = new Set([...scene.surfaces.map(surface => surface.material), ...scene.labels.map(label => label.theme)]);
  for (const name of ['cards-straps', 'cards-cleaning', 'cards-coopph', 'pack-tripod', 'panorama-waterfall']) assert.ok(materials.has(name), name);
  // Both plotters stand in the Fotowelt, south of the partition, inside the shop.
  for (const printer of scene.equipment) {
    const [x, , z] = printer.position;
    assert.ok(z > wall.z + wall.thickness / 2 && z + printer.dimensions.depth < scene.tenancy.shopEnd - scene.tenancy.thickness, printer.id);
    assert.ok(x > 18.66 && x + printer.dimensions.width < 40);
  }
});

test('the E prompt names what the key does and hides the key while a door swings', () => {
  const { interactionPrompt } = require('../public/branch-webgl');
  const names = { plotter: 'Plotter', 'magazine-rack': 'Prospektständer' };
  assert.equal(interactionPrompt({}), null);
  assert.deepEqual(interactionPrompt({ door: { name: 'WC-Vorraum', opening: false, moving: false } }), { key: 'E', text: 'WC-Vorraum öffnen' });
  assert.deepEqual(interactionPrompt({ door: { name: 'Kellertür', opening: true, moving: false } }), { key: 'E', text: 'Kellertür schließen' });
  assert.equal(interactionPrompt({ door: { name: 'WC', opening: true, moving: true } }).key, null);
  assert.match(interactionPrompt({ door: { name: 'WC', opening: true, moving: true }, waiting: true }).text, /Platz/);
  assert.deepEqual(interactionPrompt({ nearby: { kind: 'magazine-rack' }, names }), { key: 'E', text: 'Prospektständer verschieben' });
  assert.deepEqual(interactionPrompt({ carried: { kind: 'plotter' }, nearby: { kind: 'plotter' }, names }), { key: 'E', text: 'Plotter abstellen' });
  // The prompt is built from DOM nodes only, never from markup strings.
  const source = require('node:fs').readFileSync(require.resolve('../public/branch-webgl'), 'utf8');
  assert.match(source, /className = 'branch-webgl-prompt'/);
  assert.doesNotMatch(source, /innerHTML|insertAdjacentHTML|outerHTML/);
});
