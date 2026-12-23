const assert = require('node:assert/strict');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('../helpers/bundle-frontend.cts');

const bundle = bundleFrontend(`export { renderStudioLayers } from './editor/studio-layers.js';`);
function harness() {
  class Node {
    children = []; dataset = {}; attributes = {}; listeners = {}; textContent = '';
    classList = { add() {}, remove() {} };
    constructor(tag) { this.tag = tag; }
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = nodes; }
    setAttribute(key, value) { this.attributes[key] = value; }
    addEventListener(event, cb) { this.listeners[event] = cb; }
    contains(node) { return this === node || this.children.some(n => n.contains(node)); }
    flat() { return [this, ...this.children.flatMap(n => n.flat())]; }
  }
  class Button extends Node {}
  const root = new Node('section');
  const document = { createElement: tag => tag === 'button' ? new Button(tag) : new Node(tag), activeElement: null, addEventListener() {} };
  const { renderStudioLayers } = runInNewContext(`${bundle}; frontend`, { document, window: { location: { href: 'https://example.test/' } }, HTMLButtonElement: Button });
  const calls = [];
  return {
    calls, root,
    render(options) { renderStudioLayers(root, { index: 0, total: 1, busy: false, view: v => calls.push(v), edit: i => calls.push(i), ...options }); },
    rows() { return root.flat().filter(n => n.dataset.layerKey); },
  };
}

test('layer inspector shows no assets without a file and only the actual source before editing', () => {
  const h = harness();
  h.render({});
  assert.deepEqual(h.rows(), []);
  h.render({ file: { name: '01.png' }, thumbnail: 'blob:test' });
  assert.deepEqual(h.rows().map(n => n.dataset.layerKey), ['edit', 'original']);
  assert.equal(h.root.flat().find(n => n.tag === 'img').src, 'blob:test');
  h.rows()[0].listeners.click();
  assert.deepEqual(h.calls, [undefined]);
});

test('real assets mirror active page state and dialogue/view actions target the chosen row', () => {
  const h = harness();
  const editor = { hasMask: true, hasCleanLayer: true, hasPaintLayer: true, viewMode: 'clean', selectedDialogue: 1,
    dialogueEntries: [{ translation: 'Rendered text', ja: '' }, { translation: '', ja: '<source>', visible: false }] };
  h.render({ file: { name: '02.png' }, editor });
  const rows = Object.fromEntries(h.rows().map(n => [n.dataset.layerKey, n]));
  assert.deepEqual(Object.keys(rows), ['text-0', 'text-1', 'mask', 'paint', 'clean', 'original']);
  assert.equal(rows['text-1'].attributes['aria-current'], 'true');
  assert.match(rows['text-1'].attributes['aria-label'], /<source>.*Ẩn/);
  assert.equal(rows.clean.attributes['aria-current'], 'true');
  for (const key of ['text-1', 'mask', 'clean', 'original']) rows[key].listeners.click();
  assert.deepEqual(h.calls, [1, 'mask', 'clean', 'original']);
  h.render({ file: { name: '03.png' }, busy: true });
  assert.deepEqual(h.rows().map(n => n.dataset.layerKey), ['edit', 'original']);
  assert.equal(h.rows()[0].disabled, true);
});
