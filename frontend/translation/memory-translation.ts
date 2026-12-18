import { editorCore } from '../local-typeset/wasm.js';
import { type DetectedLayoutEntry } from '../types/domain.js';
import { beginSeriesTranslation } from './memory-store.js';

type LocalEngine = typeof import('./index-page.js')['translateIndexPage'];
type LocalOptions = Parameters<LocalEngine>[1] & { series?: string };

/** Same interface as the existing local translator, with an explicit series override for queued chapters. */
export async function translateWithSeriesAi(entries: DetectedLayoutEntry[], options: LocalOptions): ReturnType<LocalEngine> {
  options.signal?.throwIfAborted();
  await editorCore();
  const context = beginSeriesTranslation(options.instructions ?? '', options.language, options.series);
  const model = options.translationModel ?? 'index-translate-9b';
  const pivot = model === 'hy-mt3-vi';
  const { numbered, panelGroupSummary, translateIndexPage } = await import('./index-page.js');
  options.signal?.throwIfAborted();
  const guide = pivot ? context.baseGuide : context.guide;
  // Hy-MT3 records English intermediate page history; a reused final page would skip that step.
  // For Hy-MT3 → Vietnamese, English-stage prompts cannot apply Vietnamese terminology reliably.
  const cache = context.enabled && (model === 'index-translate-9b' || model === 'jvr' || model === 'jvr-lite' || model === 'jvr-9-quality')
    ? context.cache<string[]>([
        'local-ai', model, ...(model === 'jvr-9-quality' ? ['12b-qat-768-v1'] : []), options.sourceLang ?? 'ja', guide,
        JSON.stringify(numbered(entries)),
        JSON.stringify(entries.map(entry => entry.kind)),
        panelGroupSummary(entries),
        JSON.stringify(options.pages.map(page => page.entries.map(entry => [entry.ja, entry.translation]))),
      ])
    : null;
  const cached = cache?.read();
  if (cached) {
    return { entries: entries.map((entry, i) => ({ ...entry, translation: cached[i] })) };
  }
  const result = await translateIndexPage(entries, {
    ...options,
    instructions: context.enabled || options.instructions !== undefined ? guide : undefined,
  });
  options.signal?.throwIfAborted();
  if (cache && entries.some(entry => entry.ja.trim()) &&
      result.entries.every(entry => !entry.ja.trim() || Boolean(entry.translation))) {
    cache.write(result.entries.map(entry => entry.translation));
  }
  return result;
}
