import { WORKER_DEFAULT_IDLE_LIMIT } from '../local-typeset/cleanup-limit.js';
import { asNormalizedBox, type DetectedLayoutEntry, type ReadingOrder, type SourceLanguage } from '../types/domain.js';
import type { JapaneseWorkerInputMap, JapaneseWorkerResponse, JapaneseWorkerResultMap } from '../types/worker.js';

const bounds = asNormalizedBox({ left: 0, top: 0, right: 1, bottom: 1 });

export function createBubbleOcr() {
  let worker: Worker | undefined;
  let rejectActive: (() => void) | undefined;
  function terminate(): void {
    worker?.terminate();
    worker = undefined;
  }

  function run<K extends 'layout' | 'ocr-regions'>(
    type: K,
    input: JapaneseWorkerInputMap[K],
    signal: AbortSignal,
  ): Promise<JapaneseWorkerResultMap[K]> {
    signal.throwIfAborted();
    if (rejectActive) rejectActive();
    const version = typeof __HASH_JA_EN_WORKER__ === 'string' ? __HASH_JA_EN_WORKER__ : 'dev';
    // Use the existing reader OCR worker protocol, with a separate instance so aborting
    // quick translation never terminates work in the Studio or full chapter session.
    worker ??= new Worker(`/assets/ja-en-worker.js?v=${version}`, { type: 'module' });
    const active = worker;
    return new Promise((resolve, reject) => {
      let idle: ReturnType<typeof setTimeout>;
      let settled = false;
      const cleanup = (): void => {
        settled = true;
        clearTimeout(idle);
        signal.removeEventListener('abort', onAbort);
        active.onmessage = active.onerror = active.onmessageerror = null;
        rejectActive = undefined;
      };
      const fail = (error: unknown): void => {
        if (settled) return;
        cleanup();
        terminate();
        reject(error);
      };
      const onAbort = (): void => fail(signal.reason);
      const stop = (): void => fail(new Error('Bubble OCR stopped'));
      const watch = (): void => {
        clearTimeout(idle);
        idle = setTimeout(stop, WORKER_DEFAULT_IDLE_LIMIT);
      };
      rejectActive = stop;
      signal.addEventListener('abort', onAbort, { once: true });
      active.onmessage = ({ data }: MessageEvent<JapaneseWorkerResponse<JapaneseWorkerResultMap[K]>>) => {
        if (settled) return;
        if (data.progress) watch();
        else if (Array.isArray(data.result)) {
          cleanup();
          resolve(data.result);
        } else stop();
      };
      active.onerror = active.onmessageerror = stop;
      watch();
      try {
        active.postMessage({ type, input });
      } catch (error) {
        fail(error);
      }
    });
  }

  return {
    detect(image: Blob, order: ReadingOrder, signal: AbortSignal): Promise<DetectedLayoutEntry[]> {
      return run('layout', { image, rtl: order === 'rtl', recognize: false, sfxMode: 'keep', detector: 'legacy' }, signal);
    },
    async recognize(image: Blob, sourceLang: SourceLanguage, signal: AbortSignal): Promise<string> {
      const [text] = await run('ocr-regions', { image, sourceLang, regions: [{ source: bounds, room: bounds, kind: 'dialogue', ja: '' }] }, signal);
      return text?.trim() || '';
    },
    close(): void {
      if (rejectActive) rejectActive();
      else terminate();
    },
  };
}
