import { pictureBlob } from '../core/picture-blob.js';
import { readStudioTranslationSettings, type StudioTranslationSettings } from '../editor/process.js';
import { t } from '../i18n.js';
import { cleanJapanesePage, readJapaneseLayout } from '../page-worker/japanese-page.js';
import { hasSourceScript } from '../ocr/source-scripts.js';
import type { DetectedLayoutEntry, DialogueEntry, ProgressCallback } from '../types/domain.js';
import { LIGHT_CLEANUP } from '../cleanup/cleanup-version.js';
import { applyGaiBang } from '../lettering/gai-bang.js';
import { renderPage } from '../lettering/lettering.js';
import { fastPaper } from './live-pixels.js';
import { liveFrame, type CompanionRequest, type LiveJob, type LiveOptions } from './live-session.js';
import { composeFrame, freshStrip, joinStrip, type Join, type LiveResult } from './live-strip.js';
import { translateWithGoogle } from '../translation/providers.js';

export { resetLiveSession } from './live-session.js';

export type FrameStep = 'reading' | 'translating';

/** The frame as WebP, or JPEG where WebP cannot be encoded. */
async function encodeFrame(frame: ImageData, top = 0, height = frame.height): Promise<Blob> {
  const canvas = new OffscreenCanvas(frame.width, height);
  canvas.getContext('2d')!.putImageData(frame, 0, -top);
  for (const type of ['image/webp', 'image/jpeg']) {
    const blob = await pictureBlob(canvas, type, 0.92);
    // Browsers can silently return PNG when WebP encoding is unavailable.
    if (blob.type === type) return blob;
  }
  throw new Error(t('window.error', 'Không xử lý được vùng này. Thử lại hoặc đổi cách dịch trong Studio.'));
}

/** The translator and languages chosen in Studio settings. */
export function windowTranslator(): StudioTranslationSettings {
  const settings = readStudioTranslationSettings();
  if (!settings) {
    throw new Error(t('window.needsTranslator', 'Đồng hành không dùng được bản dịch có sẵn. Mở Studio rồi chọn Google Dịch, API key hoặc model trên máy ở ô chọn model.'));
  }
  return settings;
}

/** Google and APIs get the recognised text only: a captured window can show more than the comic. */
async function translateText(
  source: DetectedLayoutEntry[],
  { translationModel, apiKeyConfig, sourceLang, target }: StudioTranslationSettings,
  signal: AbortSignal,
  progress: ProgressCallback,
  companion?: CompanionRequest,
): Promise<DialogueEntry[]> {
  // A preview is not a page of the open chapter: no chapter context goes in, and nothing is remembered for it.
  const options = { sourceLang, language: target, pages: [], progress, signal };
  if (translationModel) {
    const { translateIndexPage } = await import('../translation/index-page.js');
    signal.throwIfAborted();
    return (await translateIndexPage(source, { ...options, translationModel, keepHistory: false })).entries;
  }
  if (apiKeyConfig) {
    const { translateWithApiKey } = await import('../translation/api-key.js');
    signal.throwIfAborted();
    return (await translateWithApiKey(source, { ...options, config: apiKeyConfig, ...(companion ? { companion } : {}) })).entries;
  }
  return translateWithGoogle(source, { target, sourceLang, progress, signal });
}

/** A transient preview. Live memory belongs to this window, never the Studio chapter. */
export async function translateWindowFrame(
  frame: ImageData,
  settings: StudioTranslationSettings,
  signal: AbortSignal,
  report: (step: FrameStep, note: string) => void,
  live?: LiveOptions,
): Promise<ImageData | null> {
  signal.throwIfAborted();
  if (live) return liveFrame(frame, settings, signal, live, job => processFrame(frame, settings, job.signal, report, job));
  return (await processFrame(frame, settings, signal, report)).pixels;
}

async function processFrame(
  frame: ImageData, settings: StudioTranslationSettings, signal: AbortSignal,
  report: (step: FrameStep, note: string) => void, job?: LiveJob,
): Promise<LiveResult> {
  let step: FrameStep = 'reading';
  const progress = (note: string): void => { if (!signal.aborted) report(step, note); };
  const { sourceLang, sfxMode, cleanupStrategy, keepScreentone, target } = settings;
  const read = async (top?: number, height?: number) => {
    const image = await encodeFrame(frame, top, height);
    signal.throwIfAborted();
    // The legacy detector keeps captured windows out of the HighRes page mask cache.
    const layout = await readJapaneseLayout(
      image, progress, settings.readingOrder !== 'ltr', undefined, sfxMode, sourceLang, cleanupStrategy === 'medium',
      LIGHT_CLEANUP.detector, signal,
    );
    signal.throwIfAborted();
    return { image, source: layout.filter(entry => hasSourceScript(entry.ja, sourceLang)) };
  };
  const strip = job && await freshStrip(job.session.previous, frame);
  signal.throwIfAborted();
  // Some readers cannot handle very wide, shallow crops. Retry only the read,
  // never a paid translation, and never retry after cancellation.
  const crop = strip && await read(strip.top, strip.height).catch(() => undefined);
  signal.throwIfAborted();
  const join: Join | undefined = strip && crop && joinStrip(strip, frame.height, crop.source);
  const { image, source } = join && crop ? { image: crop.image, source: join.source } : await read();
  signal.throwIfAborted();
  if (job) {
    job.stats.readMs = performance.now() - job.start;
    job.stats.reused = join?.retained.length ?? 0;
  }
  if (!source.length) {
    const result = composeFrame(frame, null, [], join);
    if (job) job.stats.renderMs = performance.now() - job.start - job.stats.readMs;
    return result;
  }

  step = 'translating';
  progress('');
  signal.throwIfAborted();
  const request = (entries: DetectedLayoutEntry[], companion?: CompanionRequest) =>
    translateText(entries, settings, signal, progress, companion);
  const translated = job ? await job.translate(source, request) : await request(source);
  signal.throwIfAborted();
  const visible = translated.filter(entry => entry.translation.trim() && entry.translation.trim() !== entry.ja.trim());
  if (!visible.length) {
    throw new Error(t('window.error', 'Không xử lý được vùng này. Thử lại hoặc đổi cách dịch trong Studio.'));
  }

  if (job) job.stats.translateMs = performance.now() - job.start - job.stats.readMs;
  // Clean only regions we can replace. Without automatic discovery the cleanup and lettering indices match.
  const entries = await applyGaiBang(image, visible);
  signal.throwIfAborted();
  const regions = entries.map(({ source, kind, balloon, outlinedEffect, corroboratedSmall }) => ({
    source, kind, balloon, outlinedEffect, corroboratedSmall,
  }));
  const clean = job?.mode === 'fast'
    ? { overlay: await fastPaper(image, entries), skipped: [] }
    : await cleanJapanesePage(
      image, regions, progress, keepScreentone, undefined, cleanupStrategy, false, false, undefined, signal,
    );
  signal.throwIfAborted();
  const { preview } = await renderPage({
    image, entries, language: target, uniform: keepScreentone, clean: clean.overlay,
    cleanupSkipped: clean.skipped.map(index => index + 1),
  });
  try {
    signal.throwIfAborted();
    const pixels = preview.getContext('2d')!.getImageData(0, 0, preview.width, preview.height);
    if (!job) return { pixels, bands: [] };
    const result = composeFrame(frame, pixels, entries, join);
    job.stats.renderMs = performance.now() - job.start - job.stats.readMs - job.stats.translateMs;
    return result;
  } finally {
    preview.width = preview.height = 0;
  }
}
