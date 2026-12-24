import type { DetectedLayoutEntry, ProgressCallback } from '../types/domain.js';
import { readHighresCache, writeHighresCache } from './highres-cache.js';
import { preferParallelCpu, preferredGpuAdapter } from '../models/gpu-device.js';
import { visionThreads } from '../models/vision-runtime.js';
import { withEngineFlag } from '../models/native-engine.js';

let retained: Worker | undefined;
let retainedCpu = false;
let idle: ReturnType<typeof setTimeout> | undefined;
let queue: Promise<unknown> = Promise.resolve();
const LIMIT = 15 * 60_000;
/** Three times what a page takes on an RTX 4060. A card whose memory another program holds takes over a minute. */
const SLOW_GPU = 15_000;
/** The page that will be asked for next, and whether the app's engine ran the last one on a graphics card in good time. */
let upcoming: Blob | undefined;
let spare = false;
const pending = new Map<string, { listeners: ProgressCallback[]; result: Promise<DetectedLayoutEntry[]> }>();

/**
 * Names the page that comes after the next one asked for. Its layout is found while the page
 * before it is read, cleaned and lettered, which leaves the graphics card idle most of the time.
 */
export function expectLayout(image: Blob | undefined): void {
  upcoming = image;
}

/** Serialize HighRes work off the OCR thread and retain one session across pages. */
export async function koharuLayout(image: Blob, rtl: boolean, progress: ProgressCallback, cpuOnly = false): Promise<DetectedLayoutEntry[]> {
  const entries = await pageLayout(image, rtl, progress, cpuOnly);
  const next = upcoming;
  upcoming = undefined;
  // On the CPU both would share the same cores, and on a slow card LaMa would wait for too long.
  // A failure is reported when that page is asked for.
  if (next && next !== image && spare && !cpuOnly) void pageLayout(next, rtl, () => {}, false).catch(() => {});
  return entries;
}

async function pageLayout(image: Blob, rtl: boolean, progress: ProgressCallback, cpuOnly: boolean): Promise<DetectedLayoutEntry[]> {
  const digest = await crypto.subtle.digest('SHA-256', await image.arrayBuffer());
  const forcedCpu = /[?&]cpu=1(?:&|$)/.test(globalThis.location?.search || '');
  const version = typeof __HASH_KOHARU_LAYOUT_WORKER__ === 'string' ? __HASH_KOHARU_LAYOUT_WORKER__ : 'dev';
  // Reading direction can affect room assignment in the worker, not just the display order.
  const key = `${version}-${forcedCpu || cpuOnly ? 'cpu' : 'auto'}-${rtl ? 'rtl' : 'ltr'}-` + Array.from(new Uint8Array(digest), x => x.toString(16).padStart(2, '0')).join('');
  const current = pending.get(key);
  if (current) {
    current.listeners.push(progress);
    // Each caller may annotate or edit its own geometry after inference.
    return structuredClone(await current.result);
  }
  const listeners = [progress];
  const notify = (message: string): void => {
    for (const listener of listeners) {
      try { listener(message); } catch (error) { console.warn('HighRes progress:', error); }
    }
  };
  const result = layoutOnce(image, rtl, notify, cpuOnly || forcedCpu, forcedCpu, version, key)
    .finally(() => pending.delete(key));
  pending.set(key, { listeners, result });
  return result;
}

async function layoutOnce(image: Blob, rtl: boolean, progress: ProgressCallback, cpuOnly: boolean, forcedCpu: boolean, version: string, key: string): Promise<DetectedLayoutEntry[]> {
  const saved = await readHighresCache(key);
  if (saved) { progress('HighRes: mask đã lưu.'); return saved; }
  const execute = (cpu: boolean): Promise<DetectedLayoutEntry[]> => new Promise((resolve, reject) => {
    clearTimeout(idle);
    if (retained && retainedCpu !== cpu) { retained.terminate(); retained = undefined; }
    const worker = retained ?? new Worker(withEngineFlag(`/assets/koharu-layout-worker.js?v=${version}${forcedCpu ? '&cpu=1' : ''}${/[?&]highresOriginal=1(?:&|$)/.test(globalThis.location?.search || '') ? '&original=1' : ''}`), { type: 'module' });
    retained = worker;
    retainedCpu = cpu;
    const finish = (failed = false) => {
      clearInterval(heartbeat); clearTimeout(deadline);
      worker.onmessage = worker.onerror = worker.onmessageerror = null;
      if (failed) { worker.terminate(); if (retained === worker) retained = undefined; }
      else idle = setTimeout(() => { worker.terminate(); if (retained === worker) retained = undefined; }, cpu ? 150_000 : 90_000);
    };
    let started = Infinity;
    const heartbeat = setInterval(() => {
      const elapsed = performance.now() - started;
      progress(!cpu && elapsed >= SLOW_GPU ? `Card đồ họa chạy chậm (${Math.round(elapsed / 1000)}s), có thể chương trình khác đang dùng`
        : `Koharu Layout HighRes đang xử lý trên ${cpu ? 'CPU' : 'GPU'}…`);
    }, 5_000);
    const deadline = setTimeout(() => { finish(true); reject(Error('Koharu Layout HighRes vượt quá thời gian xử lý.')); }, LIMIT);
    worker.onmessage = ({ data }) => {
      // Only the model counts, not the download before it.
      started = data.running ? performance.now() : Infinity;
      if (data.progress) { progress(data.progress); return; }
      finish(Boolean(data.error));
      if (data.error) reject(Error(data.error));
      else {
        console.info('Koharu Layout HighRes', data.metrics);
        spare = /^engine-(?:cuda|directml)$/.test(data.metrics.backend) && data.metrics.inferenceMs < SLOW_GPU;
        progress(`HighRes: ${data.metrics.blocks} khối · suy luận ${(data.metrics.inferenceMs / 1000).toFixed(1)} giây · tổng ${(data.metrics.totalMs / 1000).toFixed(1)} giây.`);
        resolve(data.result);
      }
    };
    worker.onerror = event => { finish(true); reject(Error(event.message || 'Không khởi tạo được Layout HighRes.')); };
    worker.onmessageerror = () => { finish(true); reject(Error('Không đọc được mask Layout HighRes.')); };
    try { worker.postMessage({ image, rtl, cpu }); }
    catch (error) { finish(true); reject(error); }
  });
  const run = (cpu: boolean): Promise<DetectedLayoutEntry[]> => {
    const next = queue.then(() => execute(cpu)); queue = next.catch(() => {}); return next;
  };
  let entries: DetectedLayoutEntry[];
  let gpu = !cpuOnly && Boolean(globalThis.navigator?.gpu);
  if (gpu) {
    try {
      const adapter = await preferredGpuAdapter();
      gpu = Boolean(adapter && !adapter.info?.isFallbackAdapter && !preferParallelCpu(adapter.info, visionThreads));
    } catch { gpu = false; }
  }
  if (gpu) {
    try { entries = await run(false); }
    catch (error) {
      console.warn('Koharu Layout HighRes GPU:', error);
      progress('GPU chưa chạy được Layout HighRes; đang dùng cùng model trên CPU…');
      entries = await run(true);
    }
  } else entries = await run(true);
  await writeHighresCache(key, entries);
  return entries;
}
