const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');

const readerModule = new WebAssembly.Module(readFileSync(join(__dirname, '../dist/site/assets/reader-core.wasm')));
const bundle = bundleFrontend(`export * from './raw/chapter-scan-matcher.ts';
  export * from './raw/chapter-scan-capture.ts';
  export * from './raw/chapter-scan-seams.ts';
  export { setReaderCore } from './raw/reader-wasm.ts';`);
const frontend = runInNewContext(bundle + '\nfrontend', { Math, setTimeout, clearTimeout });
frontend.setReaderCore(new WebAssembly.Instance(readerModule, {}).exports);
const { SCAN_W: W, SCAN_H: H, isEmptyScan, sameScan, scanOverlap, scanSharpness, createScanSampler, overlapRows } = frontend;

const grid = pixel => Uint8Array.from({ length: W * H }, (_, i) => pixel(i % W, Math.floor(i / W)));
const clamp = v => Math.max(0, Math.min(255, Math.round(v)));

// Fixed gutters, panel frames and balloons; each panel has its own ink and screen tones.
function comic(x, y, seed) {
  if (x < 5 || x >= W - 5) return 25;
  const row = y % 31;
  if (x < 7 || x >= W - 7 || row >= 28) return 248;
  if (x === 7 || x === W - 8 || row === 0 || row === 27) return 12;
  const panel = Math.floor(y / 31) + seed;
  const balloon = (x - 17) ** 2 + 2 * (row - 9) ** 2;
  if (balloon < 52) return balloon >= 40 || (row % 3 === 0 && x % 5 !== 0) ? 35 : 253;
  const ink = ((x * 29 + panel * 97) * (y * 53 + panel * 13) ^ (x + panel) * 331) & 255;
  return ink < 46 ? 18 : 150 + ink % 90;
}

function viewport(top, seed = 1, noise = 0) {
  const fraction = top % 1;
  return grid((x, y) => {
    const line = y + Math.floor(top);
    const a = comic(x, line, seed);
    const b = comic(x, line + 1, seed);
    return clamp(a + fraction * (b - a) + noise * Math.sin(17 * x + 11 * y));
  });
}

test('ignores plain loading scans, including a bright page with dark gutters and a small spinner', () => {
  for (const luma of [0, 123, 255]) assert.equal(isEmptyScan(grid(() => luma)), true);
  const loading = grid((x, y) => {
    if (x < 10 || x >= W - 10 || y < 9 || y >= H - 9) return 22;
    if ((x - W / 2) ** 2 + (y - H / 2) ** 2 < 9) return 120;
    return 245 + (x * y) % 9;
  });
  assert.equal(isEmptyScan(loading), true);
  assert.equal(isEmptyScan(viewport(0)), false);
  assert.equal(isEmptyScan(grid((x, y) => 25 + x * 2 + y)), false, 'smooth shading');
});

test('recognizes a noisy duplicate with a local overlay but not scattered changes or a new page', () => {
  const a = viewport(0);
  const overlay = viewport(0, 1, 4);
  for (let y = 2; y < 9; y++) overlay.fill(80, y * W + 25, y * W + 42);
  assert.equal(sameScan(a, a.slice()), true);
  assert.equal(sameScan(a, overlay), true);
  assert.equal(scanOverlap(a, overlay), 0);
  assert.equal(scanOverlap(a, a), 0);
  assert.equal(sameScan(a, a.map((v, i) => i % 59 === 0 ? v ^ 128 : v)), false);
  assert.equal(sameScan(a, viewport(0, 8)), false);
  assert.equal(sameScan(a, viewport(2)), false);
});

test('returns the remaining rows, not the distance scrolled, only in the forward direction', () => {
  const a = viewport(0);
  for (const shift of [3, 31, 74, 109]) {
    const b = viewport(shift);
    assert.equal(scanOverlap(a, b), H - shift, `forward ${shift}`);
    assert.equal(scanOverlap(b, a), 0, `reverse ${shift}`);
  }
});

test('matches fractional downsample alignment with capture noise to within one row', () => {
  for (const shift of [17.3, 48.5, 82.75, 99.5]) {
    const rows = scanOverlap(viewport(0), viewport(shift, 1, 6));
    assert.ok(Math.abs(rows - (H - shift)) <= 1, `shift ${shift} gave ${rows} rows`);
  }
});

test('matches independently averaged samples a half row apart', () => {
  let seed = 1931;
  const source = Uint8Array.from({ length: W * H * 4 }, () => {
    seed = (seed * 16807) % 2147483647;
    return (seed / 2147483647) * 255;
  });
  const sample = top => grid((x, y) => {
    const i = (top + 2 * y) * W + x;
    return (source[i] + source[i + W]) / 2;
  });
  for (const shift of [21, 91, 177]) {
    const rows = scanOverlap(sample(0), sample(shift));
    assert.equal(Math.abs(rows - (H - shift / 2)), 0.5);
  }
});

test('shared layout, unrelated artwork and insufficient overlap do not justify a cut', () => {
  const a = viewport(0);
  assert.equal(scanOverlap(a, viewport(63, 7)), 0);
  assert.equal(scanOverlap(a, viewport(63).map(v => v * 0.6)), 0, 'same edges, different tones');
  assert.equal(scanOverlap(a, grid((x, y) => ((x + 17) * (y + 31) * 53) % 256)), 0);
  assert.equal(scanOverlap(a, viewport(H - 4)), 0);
});

test('rejects blank and periodic intersections even when the rest of the scans differ', () => {
  const a = viewport(0);
  const b = viewport(47, 3);
  for (const pattern of [x => x < 6 ? 20 : 245, (x, y) => comic(x, y % 16, 5)]) {
    const strip = grid(pattern).slice(0, W * 64);
    a.set(strip, (H - 64) * W);
    b.set(strip, 0);
    assert.equal(scanOverlap(a, b), 0);
  }
});

test('edge energy favors the sharper scan of the same artwork', () => {
  const a = viewport(0);
  const softened = a.map((v, i) => i < W || i >= a.length - W ? v : (a[i - W] + 2 * v + a[i + W]) / 4);
  assert.equal(scanSharpness(grid(() => 200)), 0);
  assert.ok(scanSharpness(a) > scanSharpness(softened));
});

function sampler(mode) {
  const captured = [];
  let skipped = 0, current;
  const engine = createScanSampler(mode, () => captured.at(-1), g => {
    assert.equal(g, current, 'save the correct snapshot, not a later video frame');
    captured.push(g);
  }, () => skipped++);
  return { captured, skipped: () => skipped, engine,
    show(g, ms) { engine.observe(g, () => { current = g; }, ms); } };
}

test('30 distinct pages at three turns per second with blank frames and brief animation', () => {
  const s = sampler('page');
  const pages = Array.from({ length: 30 }, (_, i) => viewport(0, i + 1));
  pages.forEach((page, i) => {
    const at = i * 333;
    s.show(page, at);
    s.show(page.slice(), at + 152);
    s.show(grid(() => 255), at + 230);
    s.show(viewport(0, i + 100), at + 295);
  });
  s.engine.clear();
  assert.equal(s.skipped(), 29);
  assert.deepEqual(s.captured, pages);
});

test('end-of-stream keeps the final frame exactly once and cancellation drops pending work', () => {
  const s = sampler('auto');
  s.show(viewport(0), 0);
  s.show(viewport(0, 15), 220);
  s.engine.flush(); s.engine.flush();
  assert.equal(s.captured.length, 2);
  s.show(viewport(0, 25), 430);
  s.engine.clear(); s.engine.flush();
  assert.equal(s.captured.length, 2);
});

test('HD prioritizes fine detail even if the overview is identical, including at a scroll stop', () => {
  const pages = [], saved = [];
  let current;
  const engine = createScanSampler('scroll', () => pages.at(-1), grid => {
    pages.push(grid);
    saved.push(current);
  }, () => {});
  const show = (top, time, detail) => {
    engine.observe(viewport(top), () => { current = detail; }, time, () => detail);
  };
  show(0, 0, 10);
  show(0, 154, 60);
  show(0, 210, 30);
  assert.equal(pages.length, 1);
  show(64, 240, 12);
  show(64, 298, 54);
  show(64, 315, 15);
  engine.flush();
  assert.deepEqual(saved, [60, 54]);
  assert.equal(pages.length, 2);
});

test('HD detail selection does not skip keyframes during uninterrupted fast scrolling', () => {
  const frames = [];
  const engine = createScanSampler('scroll', () => frames.at(-1), grid => frames.push(grid), () => {});
  for (let n = 0; n <= 20; n++) engine.observe(viewport(n * 10), () => {}, 22 * n, () => 10);
  engine.flush();
  assert.deepEqual(frames, [0, 60, 120, 180, 200].map(top => viewport(top)));
});

test('continuous scroll keeps overlapping keyframes and captures the short final strip', () => {
  const s = sampler('auto');
  s.show(viewport(0), 0);
  s.show(viewport(0), 140);
  for (let n = 1; n <= 20; n++) s.show(viewport(n * 10), 140 + 22 * n);
  s.engine.flush();
  assert.equal(s.captured.length, 5);
  assert.equal(s.skipped(), 0);
  const pages = s.captured.map(grid => ({ grid, width: 960, height: 1280 }));
  const seams = pages.map((p, i) => overlapRows(pages[i - 1], p, 'auto'));
  assert.deepEqual(seams, [0, 680, 680, 680, 1080]);
  assert.equal(overlapRows(pages[0], pages[1], 'page'), 0);
  assert.equal(overlapRows(pages[0], { ...pages[1], width: 800 }, 'scroll'), 0);
});

test('scrolling immediately after sharing retains the first viewport', () => {
  const s = sampler('scroll');
  s.show(viewport(0), 0);
  s.show(viewport(8), 22);
  s.show(viewport(60), 55);
  s.engine.flush();
  assert.deepEqual(s.captured, [viewport(0), viewport(60)]);
});

test('a tab emitting only one stable frame need not produce another to be saved', async () => {
  const s = sampler('page');
  s.show(viewport(0), 0);
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(s.captured.length, 1);
});

// Simulate a different viewport scale for matching than for rendering. Each
// source row carries its absolute y-coordinate through every canvas copy.
function stripFixture() {
  const height = 960, width = 720;
  let live = 0, peak = 0;
  const source = new Map();
  const page = top => {
    const blob = new Blob([String(top)]);
    source.set(blob, top);
    return { blob, width, height, grid: viewport(top * H / height) };
  };
  const canvas = () => {
    const rows = [];
    return { rows,
      getContext() {
        return { canvas: this,
          drawImage(src, ...args) {
            const [, from, , count, , dest] = args.length === 4 ? [0, 0, width, height, 0, 0] : args;
            const copy = src.rows.slice(from, from + count);
            assert.equal(copy.length, count);
            rows.splice(dest, count, ...copy);
          },
          getImageData(x, y, w, h) {
            const data = new Uint8ClampedArray(w * h * 4);
            for (let i = 0; i < w * h; i++) {
              const line = rows[Math.floor(i / w)], col = i % w;
              const ink = line >= 2780 && line <= 2830 ? 255 : ((line * 171 + col * 163) ^ (col * line * 33)) & 255;
              data.fill(ink, i * 4, i * 4 + 3);
            }
            return { data };
          },
        };
      },
      toBlob(done) { done(new Blob([JSON.stringify(rows.slice(0, this.height))])); },
    };
  };
  const api = runInNewContext(bundle + '\nfrontend', {
    document: { createElement: canvas }, File, Math,
    async createImageBitmap(blob) {
      peak = Math.max(peak, ++live);
      return { width, height, rows: Array.from({length: height}, (_, y) => source.get(blob) + y), close() { live--; } };
    },
  });
  api.setReaderCore(new WebAssembly.Instance(readerModule, {}).exports);
  return { api, page, height, live: () => live, peak: () => peak };
}

test('pixel alignment and a quiet panel break preserve every row across multiple output strips', async () => {
  const { api, page, height, peak, live } = stripFixture();
  const tops = [0, 407, 802, 1264, 1795, 2245, 2640, 3102, 3509, 4039, 4453, 4915, 5365, 5760, 6180];
  const images = tops.map(page);
  assert.notEqual(overlapRows(images[0], images[1], 'scroll'), height - tops[1], 'fixture requires sub-grid refinement');
  const files = await api.assembleScans(images, 'scroll', () => {});
  const strips = await Promise.all(files.map(async file => JSON.parse(await file.text())));
  assert.ok(strips.length >= 3 && strips.every(strip => Array.isArray(strip) && strip.length <= 3600));
  assert.ok(strips[0].length > 2780 && strips[0].length < 2830, 'cut in the blank panel gutter');
  assert.deepEqual(strips.flat(), Array.from({ length: height + tops.at(-1) }, (_, y) => y));
  assert.equal(peak(), 2);
  assert.equal(live(), 0);
});

test('fine alignment tolerates noise and different toolbar pixels at the viewport edges', () => {
  const { api, height } = stripFixture();
  const w = api.ROW_WIDTH;
  const rows = Uint8Array.from({ length: height * 2 * w }, (_, i) => (i * 37 ^ Math.floor(i / w) * 53) & 255);
  const a = rows.slice(0, height * w);
  const b = rows.slice(407 * w, (407 + height) * w).map((value, i) => clamp(value + 3 * Math.sin(i)));
  a.fill(40, (height - 36) * w);
  b.fill(240, 0, 48 * w);
  assert.equal(api.preciseOverlap(a, b, 555), 553);
});

test('ambiguous and false coarse matches cannot discard a single source row', async () => {
  const { api, page, height, live } = stripFixture();
  const a = page(0), b = page(1310);
  b.grid = viewport(56); // identical thumbnails do not guarantee matching source pixels
  assert.ok(overlapRows(a, b, 'auto'));
  const files = await api.assembleScans([a, b], 'auto', () => {});
  assert.deepEqual(await Promise.all(files.map(file => file.text())), ['0', '1310']);
  assert.equal(live(), 0);
  for (const period of [1, 4]) {
    const sample = Uint8Array.from({ length: height * api.ROW_WIDTH }, (_, i) => (Math.floor(i / api.ROW_WIDTH) % period) * 60);
    assert.equal(api.preciseOverlap(sample, sample, 400), 0);
  }
});

test('explicit processing crops a spread to its outside edges; disabled cropping keeps the original file', async () => {
  const width = 1000, height = 450;
  let closed = 0, decoded = 0;
  const blob = new Blob(['untouched'], { type: 'image/png' });
  const page = { blob, width, height, grid: viewport(0) };
  const canvas = () => {
    let bounds;
    return { getContext: () => ({
      drawImage(bitmap, ...args) { if (args.length === 8) bounds = args.slice(0, 4); },
      getImageData(_, __, w, h) {
        const data = new Uint8ClampedArray(w * h * 4);
        for (let i = 0; i < w * h; i++) {
          const x = i % w, y = Math.floor(i / w);
          const bar = y < 36 || y >= 395;
          const arrow = y > 200 && y < 234 && (x < 85 || x > 915);
          const inPage = x >= 245 && x < 755;
          const gutter = x > 495 && x < 505;
          data.fill(bar || arrow || (inPage && !gutter) ? 245 : 67, 4 * i, 4 * i + 3);
          data[4 * i + 3] = 255;
        }
        return { data };
      },
    }), toBlob(done, type) { done(new Blob([JSON.stringify(bounds)], { type })); } };
  };
  const api = runInNewContext(bundle + '\nfrontend', {
    File, Math, document: { createElement: canvas },
    async createImageBitmap() { decoded++; return { width, height, close() { closed++; } }; },
  });
  api.setReaderCore(new WebAssembly.Instance(readerModule, {}).exports);
  const raw = await api.assembleScans([page], 'page', () => {}, false);
  assert.equal(await raw[0].text(), 'untouched');
  assert.equal(decoded, 0);
  const trimmed = await api.assembleScans([page], 'page', () => {}, true);
  assert.deepEqual(JSON.parse(await trimmed[0].text()), [245, 36, 510, 359]);
  assert.equal(trimmed[0].type, 'image/png');
  assert.equal(trimmed[0].name, '001.png');
  assert.equal(closed, 1);
  assert.equal(page.blob, blob);
});
