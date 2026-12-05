'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Webgl = require('../public/branch-webgl');

test('Draufsicht frames the entire branch after Fotowelt at desktop and mobile widths', () => {
 const { footprint, assumptions } = require('../public/branch-webgl-scene');
 const noop = () => {};
 const events = { addEventListener: noop, removeEventListener: noop };
 const graphics = methods => new Proxy(methods, { get: (target, name) => target[name] ?? noop });
 let draw, click, matrix;
 const gl = graphics({
  MAX_VIEWPORT_DIMS: 'viewport',
  getParameter: name => name === 'viewport' ? [4096, 4096] : 4096,
  createProgram: () => ({}), getShaderParameter: () => true, getProgramParameter: () => true,
  uniformMatrix4fv(location, transpose, value) { matrix = value; },
 });
 const bounds = { width: 1030, height: 520 };
 const canvas = { ...events, getContext: () => gl, getBoundingClientRect: () => bounds };
 const doc = {
  ...events,
  defaultView: { ...events, requestAnimationFrame(callback) { draw = callback; return 1; }, cancelAnimationFrame: noop },
  createElement() {
   const texture = { getContext: () => graphics({ canvas: texture, createLinearGradient: () => ({ addColorStop: noop }), measureText: () => ({ width: 1 }) }) };
   return texture;
  },
 };
 const nodes = { canvas, '[data-webgl-status]': {}, '[data-webgl-fallback]': {} };
 const viewer = Webgl.mount({
  ...events, ownerDocument: doc, dataset: {}, querySelector: name => nodes[name], querySelectorAll: () => [],
  addEventListener(type, handler) { if (type === 'click') click = handler; },
 });
 function render() {
  const frame = draw;
  draw = matrix = undefined;
  frame(0);
  assert.ok(matrix);
  return matrix;
 }
 function select(action) {
  click({ target: { closest: () => ({ dataset: { webglAction: action } }) } });
  return render();
 }
 viewer.activate();
 render();
 for (const size of [{ width: 1030, height: 520 }, { width: 360, height: 360 }]) {
  Object.assign(bounds, size);
  select('reset');
  const initialTop = select('top');
  for (const previous of ['fotowelt', 'building', 'in']) {
   select(previous);
   assert.deepEqual(select('top'), initialTop, `Draufsicht changed after ${previous}`);
  }
  for (const [x, z] of footprint) {
   for (const y of [0, assumptions.provisionalHeight]) {
    const clip = row => initialTop[row] * x + initialTop[row + 4] * y + initialTop[row + 8] * z + initialTop[row + 12];
    assert.ok(clip(3) > 0 && Math.max(Math.abs(clip(0)), Math.abs(clip(1))) < .95 * clip(3));
   }
  }
 }
 viewer.destroy();
});
