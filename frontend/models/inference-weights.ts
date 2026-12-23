import { fetchModel } from './model-fetch.js';

const CACHE = 'lilyzono-redraw-models-v1';
const TRANSIENT_STATUSES = new Set([429, 502, 503, 504]);
const MAX_RETRY_AFTER_MS = 8_000;

class NonRetryableDownloadError extends Error {}

function retryAfterMs(header: string | null): number | null {
  if (!header) return null;
  const trimmed = header.trim();
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    return Math.min(MAX_RETRY_AFTER_MS, Math.max(0, Math.round(Number(trimmed) * 1000)));
  }
  const timestamp = Date.parse(trimmed);
  return Number.isFinite(timestamp)
    ? Math.min(MAX_RETRY_AFTER_MS, Math.max(0, timestamp - Date.now()))
    : null;
}

const saving = new Map<string, Promise<void>>();

/**
 * Downloads the weights that are not saved yet, once however many ask. A worker with a time limit is started after
 * this and finds them in Cache Storage; otherwise the limit would end a slow download, and the next try would
 * start it again.
 */
export function saveWeights(url: string): Promise<void> {
  const current = saving.get(url);
  if (current) return current;
  const task = (async () => {
    const cache = await globalThis.caches?.open(CACHE).catch(() => null);
    if (cache && !await cache.match(url).catch(() => null)) await inferenceWeights(url);
  })().finally(() => saving.delete(url));
  saving.set(url, task);
  return task;
}

/** Download pinned ONNX/tokenizer weights with Cache Storage reuse, retries, and byte-length checks. */
export async function inferenceWeights(url: string): Promise<ArrayBuffer> {
  const cache = await globalThis.caches?.open(CACHE).catch(() => null);
  const saved = await cache?.match(url).catch(() => null);
  if (saved) {
    try {
      const cached = await saved.arrayBuffer();
      if (cached.byteLength > 0) return cached;
      await cache?.delete(url).catch(() => {});
    } catch {
      await cache?.delete(url).catch(() => {});
    }
  }

  let lastError: unknown;
  for (let attempt = 0; attempt <= 2; attempt++) {
    try {
      const response = await fetchModel(url, { credentials: 'omit' });
      if (!response.ok) {
        response.body?.cancel?.().catch(() => {});
        if (TRANSIENT_STATUSES.has(response.status) && attempt < 2) {
          const delay = retryAfterMs(response.headers?.get?.('Retry-After') ?? null) ?? 1_000 * (attempt + 1);
          if (delay > 0) await new Promise<void>(resolve => setTimeout(resolve, delay));
          lastError = new Error(`HTTP ${response.status}`);
          continue;
        }
        throw new NonRetryableDownloadError(`HTTP ${response.status}`);
      }
      const bytes = await response.arrayBuffer();
      if (!bytes.byteLength) {
        throw new Error('tệp rỗng');
      }
      if (!response.headers?.get?.('content-encoding')) {
        const expected = Number(response.headers?.get?.('content-length'));
        if (Number.isInteger(expected) && expected > 0 && bytes.byteLength !== expected) {
          throw new Error(`tải thiếu dữ liệu (${bytes.byteLength}/${expected} byte)`);
        }
      }
      // Cache only verified bytes; URL already pins the upstream commit revision.
      if (cache && typeof Response === 'function') await cache.put(url, new Response(bytes)).catch(() => {});
      return bytes;
    } catch (error) {
      lastError = error;
      if (error instanceof NonRetryableDownloadError || attempt === 2) break;
      await new Promise<void>(resolve => setTimeout(resolve, 1_000 * (attempt + 1)));
    }
  }
  const detail = lastError instanceof Error ? lastError.message : String(lastError);
  throw new Error(`Không tải được trọng số AI (${detail}). Kiểm tra mạng và thử lại.`);
}
