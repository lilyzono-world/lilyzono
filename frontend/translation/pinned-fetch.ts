import { fetchModel } from '../local-typeset/model-fetch.js';

/**
 * Fetch for transformers.js that keeps a model on its pinned revision.
 *
 * The library (4.3.2) asks for tokenizer_config.json on the `main` branch even
 * when a revision is given. That copy is never cached, so without a connection
 * OCR stopped although every file it needs was already saved. Requests for
 * `main` are sent to the pinned revision and answered from its cache first.
 */
export function pinnedFetch(
  model: string,
  revision: string,
  cacheName: string,
): (input: string | URL, init?: RequestInit) => Promise<Response> {
  const main = `https://huggingface.co/${model}/resolve/main/`;
  return async (input, init) => {
    const url = String(input);
    if (!url.startsWith(main)) return fetchModel(input, init);
    const pinned = `https://huggingface.co/${model}/resolve/${revision}/${url.slice(main.length)}`;
    const cache = await globalThis.caches?.open(cacheName).catch(() => undefined);
    const saved = await cache?.match(pinned).catch(() => undefined);
    return saved ?? fetchModel(pinned, init);
  };
}
