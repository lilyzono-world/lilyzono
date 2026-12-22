import type { CacheManager } from '@wllama/wllama';
import type { ProgressCallback } from '../types/domain.js';

const repository = 'https://huggingface.co/surinatheworld/JVR/resolve/cfb0cdcca07fdfe5741def2157f79281f1b2eb25/jvr9-quality';
const parts = [
  [1_913_116_448, '4ad84151e856ff7496e73e7bbaf19a5ef2cbebbb48cfd4fe6ab2d6834436132a'],
  [1_888_776_864, 'c25ffcd77105d784ea0ed87aa74674a19747c6b4a28ebe2fc5bc778d90d63888'],
  [1_898_727_008, '6180d1705bbef256847bf13ce15bd9c43cd49321f97b8b255c9a4eb4900f8fe1'],
  [1_015_736_928, 'e532a03128040b33c66838d24ea338f2d744182e1537421c3888ed3d21ae99b8'],
] as const;
export const jvr9Shards = parts.map(([size, sha256], i) => ({
  url: `${repository}/JVR-9-12B-QAT-Q4_0-0000${i + 1}-of-00004.gguf`, size, sha256,
}));
const original = {
  url: 'https://huggingface.co/unsloth/gemma-4-12B-it-qat-GGUF/resolve/980b060c40a8539ac159e0501a3e0f66a6365af3/gemma-4-12B-it-qat-UD-Q4_K_XL.gguf',
  size: 6_716_356_800,
  sha256: '90fd44e29e0d7cffeb0fd00dc73cfdab9ed0b0e95306ecf7821ea634c940c370',
};
type Entries = Awaited<ReturnType<CacheManager['list']>>;
function complete(entries: Entries, part: typeof original) {
  return entries.some(e => e.metadata?.originalURL === part.url && e.size === part.size && e.metadata.originalSize === part.size);
}

export function jvr9Cache(entries: Entries) {
  const downloaded: number[] = jvr9Shards.map(part => complete(entries, part) ? part.size : 0);
  const url = downloaded.every(Boolean) ? jvr9Shards[0].url : complete(entries, original) ? original.url : undefined;
  return { url, downloaded, savedBytes: downloaded.reduce((sum, n) => sum + n, 0) };
}

export function transferMeter(describe: (amount: string) => string, progress: ProgressCallback) {
  let lastTime = 0, lastBytes = 0, rate = 0;
  return ({ loaded, total }: { loaded: number; total: number }) => {
    const now = Date.now();
    if (lastTime && loaded >= lastBytes && now - lastTime < 400 && loaded < total) return;
    if (lastTime && now > lastTime && loaded > lastBytes) {
      const sample = (loaded - lastBytes) * 1000 / (now - lastTime);
      rate = rate ? rate * 0.7 + sample * 0.3 : sample;
    } else if (loaded < lastBytes) rate = 0;
    lastBytes = loaded;
    lastTime = now;
    const seconds = rate ? Math.ceil((total - loaded) / rate) : 0;
    const speed = rate ? ` · ${(rate / 1e6).toFixed(2)} MB/s` : '';
    const amount = total ? ` / ${(total / 1e9).toFixed(2)} GB (${Math.floor(loaded * 100 / total)}%)` : ' GB';
    const text = describe(`${(loaded / 1e9).toFixed(2)}${amount}${speed}`);
    progress(seconds > 0 ? `${text} · còn ~${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : text);
  };
}

// Bypass ModelManager's four HEAD requests: the pinned manifest gives us the total
// and lets us include completed shards in progress after an interrupted transfer.
export async function fetchJvr9(cache: CacheManager, signal: AbortSignal, progress: ProgressCallback) {
  const { url, downloaded } = jvr9Cache(await cache.list());
  if (url) return;
  const total = jvr9Shards.reduce((sum, part) => sum + part.size, 0);
  const meter = transferMeter(amount => `Đang tải JVR 9 Quality: ${amount}`, progress);
  const report = () => meter({ loaded: downloaded.reduce((sum, n) => sum + n, 0), total });
  const group = new AbortController();
  const abort = () => group.abort();
  signal.throwIfAborted();
  signal.addEventListener('abort', abort, { once: true });
  try {
    const jobs = jvr9Shards.map(async (part, i) => {
      if (downloaded[i]) return;
      await cache.download(part.url, {
        signal: group.signal, connections: 2, retries: 5,
        progressCallback: ({ loaded }) => { downloaded[i] = Math.min(part.size, loaded); report(); },
      });
      downloaded[i] = part.size;
      report();
    });
    try {
      await Promise.all(jobs);
    } catch (error) {
      group.abort();
      await Promise.allSettled(jobs);
      throw error;
    }
    signal.throwIfAborted();
    if (!jvr9Cache(await cache.list()).url) throw new Error('Chưa đủ 4 phần JVR 9. Bấm Cài đặt JVR để tải tiếp.');
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

/**
 * Room left for models, or null when the browser does not say. Chromium and WebView2 never
 * report more than 10 GiB free, so exactly that much means "10 GiB or more".
 */
export async function freeStorageBytes(): Promise<number | null> {
  const estimate = await navigator.storage?.estimate?.().catch(() => null);
  if (typeof estimate?.quota !== 'number' || typeof estimate.usage !== 'number') return null;
  const free = Math.max(0, estimate.quota - estimate.usage);
  return free === 10 * 2 ** 30 ? null : free;
}

export async function importJvr9(cache: CacheManager, files: File[], signal: AbortSignal, progress: ProgressCallback) {
  const selected = files.length === 1 ? [original] : jvr9Shards;
  // All five files have unique sizes. Match independently of picker order and renamed files.
  if (files.length !== selected.length || selected.some(part => !files.some(file => file.size === part.size))) {
    throw new Error('Hãy chọn đủ 4 tệp GGUF JVR 9 Quality hoặc một tệp GGUF gốc 6,72 GB.');
  }
  const entries = await cache.list();
  if (jvr9Cache(entries).url) { progress('JVR 9 Quality đã có sẵn trên thiết bị.'); return; }
  const missing = selected.filter(part => !complete(entries, part));
  const total = missing.reduce((sum, part) => sum + part.size, 0);
  const free = await freeStorageBytes();
  if (free !== null && free < total) {
    throw new Error(`Cần thêm ${(total / 1e9).toFixed(2)} GB trống để nhập JVR 9 Quality.`);
  }
  const { createSHA256 } = await import('hash-wasm');
  const meter = transferMeter(amount => `Đang nhập và kiểm tra JVR 9 Quality: ${amount}`, progress);
  let loaded = 0;
  for (const part of missing) {
    signal.throwIfAborted();
    const file = files.find(file => file.size === part.size)!;
    const key = await cache.getNameFromURL(part.url);
    const hash = await createSHA256();
    let size = 0;
    // Check the final bytes before releasing them to OPFS. Never mark an invalid
    // file complete, even if the tab closes before cleanup can run.
    const stream = file.stream().pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        signal.throwIfAborted();
        hash.update(chunk);
        size += chunk.byteLength;
        if (size === part.size && hash.digest('hex') !== part.sha256) {
          throw new Error(`SHA-256 không khớp: ${file.name}. Vui lòng chọn lại đúng tệp JVR 9 Quality.`);
        }
        loaded += chunk.byteLength;
        meter({ loaded, total });
        controller.enqueue(chunk);
      },
      flush() {
        if (size !== part.size) throw new Error(`Tệp không đầy đủ: ${file.name}`);
      },
    }));
    try {
      await cache.write(key, stream, { originalURL: part.url, originalSize: part.size, etag: part.sha256 });
    } catch (error) {
      await cache.delete(part.url).catch(() => {});
      throw error;
    }
  }
  if (!jvr9Cache(await cache.list()).url) throw new Error('Không lưu được JVR 9 Quality trên thiết bị.');
}
