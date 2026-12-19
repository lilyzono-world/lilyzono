import { readStudioTranslationSettings, type StudioTranslationSettings } from '../editor/process.js';
import { t } from '../i18n.js';
import { applyGaiBang } from '../local-typeset/gai-bang.js';
import { cleanupLayoutDetector } from '../local-typeset/cleanup-version.js';
import { renderPage } from '../local-typeset/lettering.js';
import { cleanJapanesePage, readJapaneseLayout } from '../translation/japanese-page.js';
import { hasSourceScript } from '../translation/source-scripts.js';
import { encodeLiveTabImage } from './live-tab-helpers.js';

const progress = (): void => {};

export type WindowTranslator = StudioTranslationSettings & Required<Pick<StudioTranslationSettings, 'translationModel'>>;

/** The translator and languages chosen in Studio settings. Captured frames go only to a model on this computer. */
export function windowTranslator(): WindowTranslator {
  const settings = readStudioTranslationSettings();
  const { translationModel } = settings;
  if (!translationModel) {
    throw new Error(t('window.needsLocal', 'Dịch cửa sổ dùng model trên máy. Chọn JVR hoặc Index / Hy-MT3 trong Cấu hình.'));
  }
  return { ...settings, translationModel };
}

/** A transient preview: no Studio session, chapter context or usage reporting. */
export async function translateWindowFrame(
  image: Blob,
  settings: WindowTranslator,
  signal: AbortSignal,
  onTranslating: () => void,
): Promise<Blob | null> {
  signal.throwIfAborted();
  const { sourceLang, sfxMode, cleanupStrategy, keepScreentone, target } = settings;
  // HighRes stores masks keyed by the image digest. Keep captured windows out of that cache.
  const layout = await readJapaneseLayout(
    image, progress, settings.readingOrder !== 'ltr', undefined, sfxMode, sourceLang, false, signal,
    cleanupStrategy === 'medium', cleanupLayoutDetector(cleanupStrategy),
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
  const clean = await cleanJapanesePage(image, regions, progress, keepScreentone, undefined, cleanupStrategy, false, true);
  signal.throwIfAborted();
  const { preview } = await renderPage({
    image, entries, language: target, uniform: true, clean: clean.overlay,
    cleanupSkipped: clean.skipped.map(index => index + 1),
  });
  try {
    signal.throwIfAborted();
    const output = await encodeLiveTabImage(preview);
    signal.throwIfAborted();
    return output;
  } finally {
    preview.width = preview.height = 0;
  }
}
