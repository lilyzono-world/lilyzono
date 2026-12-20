import { readLocalTranslationSettings, type StudioTranslationSettings } from '../editor/process.js';
import { t } from '../i18n.js';
import { cleanJapanesePage, readJapaneseLayout } from '../translation/japanese-page.js';
import { hasSourceScript } from '../translation/source-scripts.js';
import { LIGHT_CLEANUP } from './cleanup-version.js';
import { applyGaiBang } from './gai-bang.js';
import { renderPage } from './lettering.js';

const progress = (): void => {};

/** The frame as WebP, or JPEG where WebP cannot be encoded. */
async function encodeFrame(frame: ImageData): Promise<Blob> {
  const canvas = new OffscreenCanvas(frame.width, frame.height);
  canvas.getContext('2d')!.putImageData(frame, 0, 0);
  for (const type of ['image/webp', 'image/jpeg']) {
    const blob = await canvas.convertToBlob({ type, quality: 0.92 });
    // Browsers can silently return PNG when WebP encoding is unavailable.
    if (blob.type === type) return blob;
  }
  throw new Error(t('window.error', 'Không xử lý được vùng này. Kiểm tra model trên máy rồi thử lại.'));
}

export type WindowTranslator = StudioTranslationSettings & Required<Pick<StudioTranslationSettings, 'translationModel'>>;

/** The translator and languages chosen in Studio settings. Captured frames go only to a model on this computer. */
export function windowTranslator(): WindowTranslator {
  const settings = readLocalTranslationSettings();
  const translationModel = settings?.translationModel;
  if (!settings || !translationModel) {
    throw new Error(t('window.needsLocal', 'Dịch cửa sổ dùng model trên máy. Chọn JVR hoặc Index / Hy-MT3 trong Cấu hình.'));
  }
  return { ...settings, translationModel };
}

/** A transient preview: no Studio session, chapter context or usage reporting. */
export async function translateWindowFrame(
  frame: ImageData,
  settings: WindowTranslator,
  signal: AbortSignal,
  onTranslating: () => void,
): Promise<ImageData | null> {
  const image = await encodeFrame(frame);
  signal.throwIfAborted();
  const { sourceLang, sfxMode, cleanupStrategy, keepScreentone, target } = settings;
  // The HighRes detector keeps masks of recent pages in a cache keyed by the image digest.
  // The legacy detector keeps captured windows out of it; the cleanup chosen in Settings still applies.
  const layout = await readJapaneseLayout(
    image, progress, settings.readingOrder !== 'ltr', undefined, sfxMode, sourceLang, cleanupStrategy === 'medium', LIGHT_CLEANUP.detector,
    signal,
  );
  signal.throwIfAborted();
  const source = layout.filter(entry => hasSourceScript(entry.ja, sourceLang));
  if (!source.length) return null;

  onTranslating();
  signal.throwIfAborted();
  const { translateIndexPage } = await import('../translation/index-page.js');
  signal.throwIfAborted();
  const translated = await translateIndexPage(source, {
    sourceLang, language: target, translationModel: settings.translationModel, pages: [], progress, signal,
    // A preview is not a page of the open chapter: keep it out of the chapter's translation history.
    keepHistory: false,
  });
  signal.throwIfAborted();
  const visible = translated.entries.filter(entry => entry.translation.trim() && entry.translation.trim() !== entry.ja.trim());
  if (!visible.length) {
    throw new Error(t('window.error', 'Không xử lý được vùng này. Kiểm tra model trên máy rồi thử lại.'));
  }

  // Clean only regions we can replace. Without automatic discovery the cleanup and lettering indices match.
  const entries = await applyGaiBang(image, visible);
  signal.throwIfAborted();
  const regions = entries.map(({ source, kind, balloon, outlinedEffect, corroboratedSmall }) => ({
    source, kind, balloon, outlinedEffect, corroboratedSmall,
  }));
  const clean = await cleanJapanesePage(
    image, regions, progress, keepScreentone, undefined, cleanupStrategy, false, false, undefined, signal,
  );
  signal.throwIfAborted();
  const { preview } = await renderPage({
    image, entries, language: target, uniform: keepScreentone, clean: clean.overlay,
    cleanupSkipped: clean.skipped.map(index => index + 1),
  });
  try {
    signal.throwIfAborted();
    return preview.getContext('2d')!.getImageData(0, 0, preview.width, preview.height);
  } finally {
    preview.width = preview.height = 0;
  }
}
