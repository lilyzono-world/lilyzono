import type { ProgressCallback } from '../types/domain.js';

/** A download ends when nothing arrives for this long. One that is only slow goes on. */
const STALL_SECONDS = 30;
let report: ProgressCallback | undefined;
let running = 0, received = 0, total = 0, reportedAt = -Infinity;

/** Where this worker says how much of its models has arrived. */
export function reportModelDownloads(to: ProgressCallback): void {
  report = to;
}

/** thinking-progress.ts shows this text next to the percentage. */
export function downloadMessage(done: number, all: number): string {
  const megabytes = (bytes: number): number => Math.round(bytes / 1e6);
  return `Đang tải mô hình lần đầu: ${megabytes(Math.min(done, all))}/${megabytes(all)} MB`;
}

export const PREPARING_MODEL = 'Đang nạp mô hình…';

/** fetch for a model's files. Files that download at the same time are reported as one. */
export async function fetchModel(url: string | URL, init: RequestInit = {}): Promise<Response> {
  const stopped = new AbortController();
  // The time limit covers waiting for the network, not what the caller does between reads.
  const arrives = async <T>(next: Promise<T>): Promise<T> => {
    const timer = setTimeout(() => stopped.abort(new Error(`không nhận được dữ liệu trong ${STALL_SECONDS} giây`)), STALL_SECONDS * 1000);
    try { return await next; } finally { clearTimeout(timer); }
  };
  const signal = init.signal ? AbortSignal.any([init.signal, stopped.signal]) : stopped.signal;
  const response = await arrives(fetch(url, { ...init, signal }));
  const size = Number(response.headers.get('content-length')) || 0;
  if (!response.ok || !response.body || !size) return response;
  running++;
  total += size;
  let open = true;
  const close = (): void => {
    if (!open) return;
    open = false;
    if (--running) return;
    received = total = 0;
    reportedAt = -Infinity;
    report?.(PREPARING_MODEL);
  };
  const reader = response.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await arrives(reader.read());
        if (done) { close(); controller.close(); return; }
        received += value.byteLength;
        controller.enqueue(value);
        // A model's settings are small files, over before anyone could read about them.
        if (total < 1e6 || performance.now() - reportedAt < 500) return;
        reportedAt = performance.now();
        report?.(downloadMessage(received, total));
      } catch (error) {
        close();
        controller.error(error);
      }
    },
    cancel(reason) {
      close();
      return reader.cancel(reason);
    },
  });
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}
