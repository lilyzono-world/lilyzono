import { requireOffscreen2d } from '../types/dom.js';
import { asPixelBox, type DetectedLayoutEntry, type ProgressCallback } from '../types/domain.js';
import { letteringRooms, relativeBox } from '../local-typeset/geometry.js';
import { growMask } from './highres-processing.js';

export const NATIVE_URL = 'http://127.0.0.1:16344';
export interface NativeHealth { server: 'lilyzono-native'; protocol: 1; revision: string; runtime: { state: string; compute?: string; device?: { description: string } } }
let checked = 0;
let health: Promise<NativeHealth | null> | undefined;

/** Probe on processing, never on page load. A stopped service costs at most 800ms. */
export function nativeBackend(): Promise<NativeHealth | null> {
  if (/[?&](?:cpu=1|native=0)(?:&|$)/.test(globalThis.location?.search || '')) return Promise.resolve(null);
  if (!health || Date.now() - checked > 5_000) {
    checked = Date.now();
    health = fetch(`${NATIVE_URL}/health`, { signal: AbortSignal.timeout(800), credentials: 'omit', cache: 'no-store' })
      .then(async response => {
        if (!response.ok) return null;
        const data = await response.json();
        return data.server === 'lilyzono-native' && data.protocol === 1 && typeof data.revision === 'string' ? data as NativeHealth : null;
      }).catch(() => null);
  }
  return health;
}

async function callNative(path: string, image: Blob, progress: ProgressCallback, mask?: Blob): Promise<Response> {
  const body = new FormData();
  body.append('image', image, 'page.png');
  if (mask) body.append('mask', mask, 'mask.png');
  progress(path === 'layout' ? 'HighRes: đang xử lý bằng LibTorch…' : 'LaMa: đang xử lý bằng LibTorch…');
  const heartbeat = setInterval(() => progress(path === 'layout' ? 'HighRes đang xử lý…' : 'LaMa đang xử lý…'), 10_000);
  try {
    const response = await fetch(`${NATIVE_URL}/${path}`, { method: 'POST', headers: { 'X-Lilyzono-Native': '1' },
      credentials: 'omit', body, signal: AbortSignal.timeout(900_000) });
    if (!response.ok) {
      const message = await response.json().catch(() => ({}));
      throw Error(message.error || `HTTP ${response.status}`);
    }
    return response;
  } catch (error) {
    throw Error(`Lilyzono Native: ${error instanceof Error ? error.message : String(error)}. Kiểm tra cửa sổ backend rồi thử lại.`);
  } finally { clearInterval(heartbeat); }
}

interface NativeEntry {
  label: number; score: number; box: number[]; balloon?: number[]; panel?: number[];
  mask: { x: number; y: number; width: number; height: number; png: string };
}
const pixelBox = ([left, top, right, bottom]: number[]) => asPixelBox({ left, top, right, bottom });

export async function nativeLayout(image: Blob, progress: ProgressCallback): Promise<DetectedLayoutEntry[]> {
  const response = await callNative('layout', image, progress);
  const { entries, width, height, metrics } = await response.json() as { entries: NativeEntry[]; width: number; height: number; metrics: unknown };
  if (!Array.isArray(entries) || entries.length > 300 || !(width > 0 && height > 0 && width * height <= 24_000_000)) throw Error('Invalid native layout');
  const rooms = await letteringRooms(entries.map(e => pixelBox(e.box)), entries.flatMap(e => e.balloon ? [pixelBox(e.balloon)] : []));
  const result: DetectedLayoutEntry[] = [];
  for (const [index, entry] of entries.entries()) {
    const mask = entry.mask;
    if (!(mask.width > 0 && mask.height > 0 && mask.width * mask.height <= width * height)) throw Error('Invalid native mask');
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(mask.png), c => c.charCodeAt(0))], { type: 'image/png' }));
    const canvas = new OffscreenCanvas(mask.width, mask.height), ctx = requireOffscreen2d(canvas);
    ctx.drawImage(bitmap, 0, 0); bitmap.close();
    const rgba = ctx.getImageData(0, 0, mask.width, mask.height).data;
    const source = pixelBox(entry.box);
    const grown = growMask({ box: pixelBox([mask.x, mask.y, mask.x + mask.width, mask.y + mask.height]),
      pixels: Uint8Array.from({ length: mask.width * mask.height }, (_, i) => rgba[i * 4]) }, source, width, height);
    const b = grown.box;
    canvas.width = b.right - b.left; canvas.height = b.bottom - b.top;
    const output = ctx.createImageData(canvas.width, canvas.height);
    for (let i = 0; i < grown.pixels.length; i++) { output.data.fill(255, i * 4, i * 4 + 3); output.data[i * 4 + 3] = grown.pixels[i]; }
    ctx.putImageData(output, 0, 0);
    const normalized = relativeBox(source, width, height);
    result.push({ kind: entry.label === 0 ? 'dialogue' : 'free_text', ja: '', label: entry.label, score: entry.score,
      source: normalized, room: relativeBox(rooms[index], width, height), layoutModel: 'koharu-highres', layoutSource: { ...normalized },
      layoutMask: { box: b, blob: await canvas.convertToBlob({ type: 'image/png' }) },
      ...(entry.balloon ? { balloon: relativeBox(pixelBox(entry.balloon), width, height) } : {}),
      ...(entry.panel ? { panel: relativeBox(pixelBox(entry.panel), width, height) } : {}) });
    canvas.width = canvas.height = 0;
  }
  console.info('Lilyzono Native HighRes', metrics);
  return result;
}

/** Keep the caller's windows and exact block ownership; only replace LaMa inference. */
export async function nativeInpaint(rgba: Uint8ClampedArray, mask: Uint8ClampedArray, width: number, height: number, progress: ProgressCallback): Promise<Float32Array> {
  const canvas = new OffscreenCanvas(width, height), ctx = requireOffscreen2d(canvas);
  ctx.putImageData(new ImageData(rgba.slice(), width, height), 0, 0);
  const image = await canvas.convertToBlob({ type: 'image/png' });
  const pixels = ctx.createImageData(width, height);
  for (let i = 0; i < width * height; i++) {
    const alpha = mask[i * 4 + 3] ? 255 : 0;
    pixels.data.fill(alpha, i * 4, i * 4 + 3); pixels.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(pixels, 0, 0);
  const response = await callNative('inpaint', image, progress, await canvas.convertToBlob({ type: 'image/png' }));
  const bitmap = await createImageBitmap(await response.blob());
  if (bitmap.width !== width || bitmap.height !== height) { bitmap.close(); throw Error('Invalid native LaMa dimensions'); }
  ctx.drawImage(bitmap, 0, 0); bitmap.close();
  const output = ctx.getImageData(0, 0, width, height).data;
  const area = width * height, floats = new Float32Array(area * 3);
  for (let i = 0; i < area; i++) for (let c = 0; c < 3; c++) floats[c * area + i] = output[i * 4 + c] / 255;
  canvas.width = canvas.height = 0;
  return floats;
}
