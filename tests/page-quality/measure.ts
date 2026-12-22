// Compares what Studio made of a drawn page with the true text and the picture without it.
import { createTypesetSession } from '../../frontend/local-typeset/session.js';
import type { Line } from './draw.js';

/** Text and its edge, as pixels that differ from the picture without text by more than this. */
const TEXT = 48;
/** A pixel counts as changed when it differs from the original page by more than this. */
const CHANGED = 16;
/** Cleaning may repaint this many pixels around the text before it counts as damage. */
const MARGIN = 8;

/** The pictures drawn over each other, the first one at the bottom. */
async function draw(...layers: Blob[]): Promise<{ canvas: OffscreenCanvas; pixels: ImageData }> {
  const bitmaps = await Promise.all(layers.map(layer => createImageBitmap(layer)));
  const canvas = new OffscreenCanvas(bitmaps[0].width, bitmaps[0].height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('No canvas');
  for (const bitmap of bitmaps) {
    if (bitmap.width !== canvas.width || bitmap.height !== canvas.height) throw new Error('The layers differ in size');
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
  }
  return { canvas, pixels: ctx.getImageData(0, 0, canvas.width, canvas.height) };
}

/** Number of single-character edits between two strings. */
function edits(a: string, b: string): number {
  const x = [...a], y = [...b];
  let row = y.map((_, i) => i + 1);
  row.unshift(0);
  for (let i = 0; i < x.length; i++) {
    const next = [i + 1];
    for (let j = 0; j < y.length; j++) next.push(Math.min(next[j] + 1, row[j + 1] + 1, row[j] + (x[i] === y[j] ? 0 : 1)));
    row = next;
  }
  return row[y.length];
}

/** The same words in full-width or half-width forms are the same reading. */
const reading = (text: string): string => text.normalize('NFKC').replace(/\s+/gu, '').replace(/\.{2,}|…/gu, '…').replace(/〜/gu, '~');

export interface LineResult { text: string; kind: Line['kind']; found: boolean; read: string; wrongCharacters: number; left: number }
export interface PageResult {
  lines: LineResult[];
  /** Regions Studio reported where the page has no text. */
  falseRegions: number;
  /** Share of all pixels that lie outside the text and still changed, in percent. */
  damage: number;
  /** Mean difference from the true picture where text was, 0 to 255. */
  repair: number;
  detectSeconds: number;
  cleanSeconds: number;
}

export async function measurePage(name: string, raw: Blob, art: Blob, lines: Line[]): Promise<{ result: PageResult; clean: Blob }> {
  const image = new File([raw], `${name}.png`, { type: 'image/png' });
  const session = createTypesetSession();
  const settings = {
    language: 'en', sourceLang: 'ja', readingOrder: 'rtl', sfxMode: 'remove', keepScreentone: true, cleanupStrategy: 'medium', pageIndex: 0,
  } as const;
  const results = document.createElement('div');
  const start = performance.now();
  await session.appendDetect(image, settings, results, () => {});
  const detected = performance.now();
  const draft = (await session.prepareCleanup(settings)).get(image);
  const entries = (await session.exportPages())[0].entries;
  await session.appendCleanup(image, { ...settings, draft }, results, () => {});
  const cleaned = performance.now();
  // Studio keeps the repairs as a transparent layer over the original page.
  const repairs = (await session.exportPages())[0].clean;
  if (!repairs) throw new Error(`${name}: Studio returned no cleaned page`);

  const [{ pixels: before }, { pixels: truth }, { pixels: patch }, { pixels: after, canvas }] = await Promise.all([
    draw(raw), draw(art), draw(repairs), draw(raw, repairs),
  ]);
  const { width, height } = before;
  const text = new Uint8Array(width * height);
  const near = new Uint8Array(width * height);
  for (let i = 0; i < text.length; i++) {
    if (Math.abs(before.data[i * 4] - truth.data[i * 4]) <= TEXT) continue;
    text[i] = 1;
    const x = i % width, y = (i - x) / width;
    for (let dy = Math.max(0, y - MARGIN); dy <= Math.min(height - 1, y + MARGIN); dy++) {
      near.fill(1, dy * width + Math.max(0, x - MARGIN), dy * width + Math.min(width - 1, x + MARGIN) + 1);
    }
  }
  let damaged = 0, repairSum = 0, repairCount = 0;
  for (let i = 0; i < text.length; i++) {
    if (!near[i] && Math.abs(after.data[i * 4] - before.data[i * 4]) > CHANGED) damaged++;
    if (near[i]) { repairSum += Math.abs(after.data[i * 4] - truth.data[i * 4]); repairCount++; }
  }

  const regions = entries.map(entry => ({
    ja: entry.ja,
    box: [entry.source.left * width, entry.source.top * height, entry.source.right * width, entry.source.bottom * height],
    used: false,
  }));
  const lineResults = lines.map((line): LineResult => {
    const [left, top, right, bottom] = line.box;
    let inside = 0, count = 0, leftover = 0;
    // Regions belong to a line when they share 30% of the smaller of the two boxes. The line counts
    // as found when they cover 70% of its text pixels.
    const own = regions.filter(({ box: [l, t, r, b] }) => {
      const overlap = Math.max(0, Math.min(r, right) - Math.max(l, left)) * Math.max(0, Math.min(b, bottom) - Math.max(t, top));
      return overlap > 0.3 * Math.min((r - l) * (b - t), (right - left) * (bottom - top));
    });
    for (const region of own) region.used = true;
    for (let y = top; y < bottom; y++) {
      for (let x = left; x < right; x++) {
        const i = y * width + x;
        if (!text[i]) continue;
        count++;
        if (own.some(({ box: [l, t, r, b] }) => x >= l - 4 && x < r + 4 && y >= t - 4 && y < b + 4)) inside++;
        // A repainted pixel can come out as dark as the letter was, where a line of the drawing passes.
        if (patch.data[i * 4 + 3] < 128 && Math.abs(after.data[i * 4] - before.data[i * 4]) <= CHANGED) leftover++;
      }
    }
    const expected = reading(line.text);
    const read = reading(own.map(region => region.ja).join(''));
    return {
      text: expected, kind: line.kind, found: inside > 0.7 * count, read,
      wrongCharacters: Math.min(edits(read, expected), [...expected].length),
      left: Math.round((leftover / count) * 1000) / 10,
    };
  });
  return {
    clean: await canvas.convertToBlob(),
    result: {
      lines: lineResults,
      falseRegions: regions.filter(region => !region.used).length,
      damage: Math.round((damaged / text.length) * 1e5) / 1e3,
      repair: Math.round((repairSum / repairCount) * 10) / 10,
      detectSeconds: Math.round((detected - start) / 100) / 10,
      cleanSeconds: Math.round((cleaned - detected) / 100) / 10,
    },
  };
}
