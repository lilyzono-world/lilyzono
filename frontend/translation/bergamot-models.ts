const origin = 'https://storage.googleapis.com/download/storage/v1/b/moz-fx-translations-data--303e-prod-translations-data/o/';
export const BERGAMOT_CACHE_NAME = 'lilyzono-bergamot-models-v1';

async function usable(response: Response | null | undefined, hash: string, size: number): Promise<ArrayBuffer | null> {
  if (!response?.ok) return null;
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength !== size) return null;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const actual = Array.from(digest, value => value.toString(16).padStart(2, '0')).join('');
  return actual === hash ? bytes : null;
}

async function download(
  folder: string,
  [path, hash, size]: [string, string, number],
  signal?: AbortSignal,
): Promise<ArrayBuffer> {
  const url = origin + encodeURIComponent(folder + path) + '?alt=media';
  const cache = await globalThis.caches?.open(BERGAMOT_CACHE_NAME).catch(() => null);
  const cached = await cache?.match(url).catch(() => null);
  const local = await usable(cached, hash, size).catch(() => null);
  if (local) return local;
  const options: RequestInit = { credentials: 'omit', signal: signal || AbortSignal.timeout(90000) };
  const response = await fetch(url, options);
  if (!response.ok || !response.body) throw new Error(`Không tải được model Mozilla (HTTP ${response.status})`);
  const uncompressed = new Response(response.body.pipeThrough(new DecompressionStream('gzip')));
  const bytes = await usable(uncompressed, hash, size);
  if (!bytes) throw new Error('Model Mozilla sai kích thước hoặc SHA-256');
  await cache?.put(url, new Response(bytes)).catch(() => {});
  return bytes;
}

export function mozillaBacking(
  TranslatorBacking: BergamotTranslatorBackingCtor,
  models: BergamotModelEntry[],
): unknown {
  return new (class extends TranslatorBacking {
    async loadModelRegistery(): Promise<BergamotModelEntry[]> {
      return models;
    }

    async loadTranslationModel(
      { from, to }: { from: string; to: string },
      options?: { signal?: AbortSignal },
    ): Promise<{ model: ArrayBuffer; shortlist: ArrayBuffer; vocabs: [ArrayBuffer] }> {
      const entry = models.find(model => model.from === from && model.to === to);
      if (!entry) throw new Error(`Thiếu model Bergamot ${from} → ${to}.`);
      const { model, shortlist, vocab } = entry.files;
      const [weights, lex, dictionary] = await Promise.all(
        [model, shortlist, vocab].map(file => download(entry.folder, file, options?.signal)),
      );
      return { model: weights, shortlist: lex, vocabs: [dictionary] };
    }
  })({ pivotLanguage: 'en', useNativeIntGemm: false } as BergamotTranslatorBackingOptions);
}
