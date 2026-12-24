const assert = require('node:assert/strict');
const { test } = require('node:test');
const { setImmediate: tick } = require('node:timers/promises');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('../helpers/bundle-frontend.cts');

// Exercise the actual Studio form/selection path; intercept processing before any OCR or API work.
const bundle = bundleFrontend(`
  export { reviewScan } from './companion/scan-import.js';
  export { editorState as state } from './editor/state.js';
`, ['../editor/process.js']);
const png = name => new File(['png'], `${name}.png`, { type: 'image/png' });

function fixture() {
  const calls = [], draws = [], urls = new Set(), fields = new Map();
  function element(tag) {
    return {
      tag, style: {}, children: [], hidden: true, checked: false, classList: { toggle() {} },
      append(...nodes) { this.children.push(...nodes); },
      prepend(...nodes) { this.children.unshift(...nodes); },
      replaceChildren(...nodes) { this.children = nodes; },
      setAttribute(key, value) { this[key] = value; },
      scrollIntoView() {}, remove() {},
      showModal() { this.open = true; },
      close(result) { this.open = false; this.returnValue = result; this.onclose(); },
      naturalHeight: 400, naturalWidth: 80, async decode() {},
      getBoundingClientRect: () => ({ top: 10, height: 100 }),
      getContext: () => ({ drawImage: (_, ...args) => draws.push(args) }),
      toBlob: done => done(new Blob(['copied'])),
    };
  }
  function field(id) {
    if (!fields.has(id)) fields.set(id, element('input'));
    return fields.get(id);
  }
  field('scan-auto-open').checked = true;
  const body = element('body');
  const app = runInNewContext(`${bundle}\nfrontend`, {
    File, Blob, TextEncoder, TextDecoder, AbortController, AbortSignal, setTimeout, clearTimeout,
    require(name) {
      assert.equal(name, '../editor/process.js');
      return { runEditorProcess: async ({ pageIndices }) => calls.push([...pageIndices]) };
    },
    fetch: () => assert.fail('No network access during scan import'),
    URL: { createObjectURL(file) { urls.add(file); return file; }, revokeObjectURL(file) { urls.delete(file); } },
    document: { body, createElement: element, getElementById: field, addEventListener() {} },
    window: { location: { hostname: 'localhost', href: 'http://localhost/' } },
  });
  function review() {
    const dialog = body.children.at(-1);
    assert.ok(dialog?.open);
    const [, thumbs, viewport, , actions, notice, footer] = dialog.children;
    const [cut, split, join, remove, reset] = actions.children;
    const [label, cancel, accept] = footer.children;
    return { dialog, thumbs, image: viewport.children[0].children[0], cut, split, join, remove, reset,
      notice, translate: label.children[0], cancel, accept };
  }
  return { ...app, calls, draws, urls, field, review, body };
}

test('a clean scan opens in capture order without sorting, OCR or translation', async () => {
  const f = fixture();
  const pages = [png(10), png(2), png(1)];
  await f.reviewScan(pages, [false, false, false]);
  assert.deepEqual([...f.state.files], pages);
  assert.notEqual(f.state.files, pages);
  assert.equal(f.body.children.length, 0);
  assert.deepEqual(f.calls, []);
});

test('a one-shot translation preference applies only to the next scan', async () => {
  const f = fixture();
  f.field('scan-translate').checked = true;
  await f.reviewScan([png(1), png(2)], []);
  assert.deepEqual(f.calls, [[0, 1]]);
  assert.equal(f.field('scan-translate').checked, false);
  f.state.files = [];
  await f.reviewScan([png(3)], []);
  assert.deepEqual(f.calls, [[0, 1]]);
});

test('flagged review starts on the suspect page and cancels without changing the project', async () => {
  const f = fixture();
  const pages = [png(1), png(2)];
  const done = f.reviewScan(pages, [false, true]);
  await tick();
  const { image, thumbs, remove, cancel, translate } = f.review();
  assert.equal(image.src, pages[1]);
  assert.equal(translate.checked, false);
  remove.onclick();
  assert.equal(thumbs.children.length, 1);
  cancel.onclick();
  await done;
  assert.equal(f.state.files.length, 0);
  assert.equal(pages.length, 2);
  assert.equal(f.urls.size, 0);
  assert.deepEqual(f.calls, []);
});

test('existing work is appended to only on confirmation and translation is scoped to the accepted pages', async () => {
  const f = fixture();
  const old = png('old'), first = png(8), last = png(3);
  const project = f.state.files = [old];
  const done = f.reviewScan([first, last], [false, false]);
  await tick();
  assert.deepEqual(project, [old]);
  const { translate, accept } = f.review();
  translate.checked = true;
  accept.onclick();
  await done;
  assert.equal(f.state.files, project);
  assert.deepEqual(project, [old, first, last]);
  assert.deepEqual(f.calls, [[1, 2]]);
});

test('manual review splits at the clicked image row and joins without scaling or dropping rows', async () => {
  const f = fixture();
  const done = f.reviewScan([png('page')], [], { reviewFirst: true, translate: false });
  await tick();
  const { image, cut, split, join, thumbs, accept } = f.review();
  image.onload();
  image.onclick({ clientY: 35 });
  assert.equal(cut.value, '100');
  await split.onclick();
  assert.equal(thumbs.children.length, 2);
  assert.deepEqual(f.draws, [[0, 0, 80, 100, 0, 0, 80, 100], [0, 100, 80, 300, 0, 0, 80, 300]]);
  image.naturalHeight = 100;
  await join.onclick();
  assert.deepEqual(f.draws.slice(2), [[0, 0, 80, 100, 0, 0, 80, 100], [0, 0, 80, 400, 0, 100, 80, 400]]);
  accept.onclick();
  await done;
  assert.equal(f.state.files.length, 1);
  assert.equal(f.state.files[0].type, 'image/png');
  assert.equal(f.urls.size, 0);
  assert.deepEqual(f.calls, []);
});

test('busy Studio, pending drafts and project changes cannot silently replace work', async () => {
  const f = fixture();
  f.state.processing = true;
  await assert.rejects(f.reviewScan([png(1)], []));
  f.state.processing = false;
  f.field('draft-recovery-banner').hidden = false;
  await assert.rejects(f.reviewScan([png(1)], []));
  f.field('draft-recovery-banner').hidden = true;
  f.field('scan-auto-open').checked = false;
  const done = f.reviewScan([png(1)], []);
  await tick();
  const other = png('other');
  f.state.files.push(other);
  f.review().accept.onclick();
  await assert.rejects(done);
  assert.deepEqual([...f.state.files], [other]);
  assert.deepEqual(f.calls, []);
});

test('the page limit requires a deliberate edit; Escape discards edits and translation consent', async () => {
  const f = fixture();
  const done = f.reviewScan(Array.from({ length: 121 }, (_, i) => png(i)), [], { reviewFirst: false, translate: true });
  await tick();
  const { accept, remove, reset, translate, dialog } = f.review();
  assert.equal(accept.disabled, true);
  assert.equal(translate.checked, true);
  remove.onclick();
  assert.equal(accept.disabled, false);
  reset.onclick();
  assert.equal(accept.disabled, true);
  dialog.close();
  await done;
  assert.equal(f.state.files.length, 0);
  assert.deepEqual(f.calls, []);
  assert.equal(f.urls.size, 0);
});
