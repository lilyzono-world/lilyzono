import { t } from '../i18n.js';
import { LIGHT_CLEANUP } from '../local-typeset/cleanup-version.js';
import { applyGaiBang } from '../local-typeset/gai-bang.js';
import { renderPage } from '../local-typeset/lettering.js';
import { cleanJapanesePage, readJapaneseLayout } from '../translation/japanese-page.js';
import { hasSourceScript } from '../translation/source-scripts.js';
import { encodeLiveTabImage } from './live-tab-helpers.js';

const progress = (): void => {};

/** A transient preview: no Studio session, chapter context or usage reporting. */
export async function translateWindowFrame(
  image: Blob,
  signal: AbortSignal,
  onTranslating: () => void,
): Promise<Blob | null> {
  signal.throwIfAborted();
  // HighRes stores masks keyed by the image digest. Keep captured windows out of that cache.
  const layout = await readJapaneseLayout(
    image, progress, true, undefined, 'remove', 'ja', false, signal, false, LIGHT_CLEANUP.detector,
  );
  signal.throwIfAborted();
  const japanese = layout.filter(entry => hasSourceScript(entry.ja, 'ja'));
  if (!japanese.length) return null;

  onTranslating();
  signal.throwIfAborted();
  const { translateIndexPage } = await import('../translation/index-page.js');
  signal.throwIfAborted();
  const translated = await translateIndexPage(japanese, {
    sourceLang: 'ja', language: 'vi', translationModel: 'jvr-lite', pages: [], progress, signal,
  });
  signal.throwIfAborted();
  const visible = translated.entries.filter(entry => entry.translation.trim() && entry.translation.trim() !== entry.ja.trim());
  if (!visible.length) {
    throw new Error(t('window.error', 'Không thể xử lý vùng này. Kiểm tra các mô hình cục bộ và thử lại.'));
  }

  // Clean only regions we can replace. Without automatic discovery the cleanup and lettering indices match.
  const entries = await applyGaiBang(image, visible);
  signal.throwIfAborted();
  const regions = entries.map(({ source, kind, balloon, outlinedEffect, corroboratedSmall }) => ({
    source, kind, balloon, outlinedEffect, corroboratedSmall,
  }));
  const clean = await cleanJapanesePage(image, regions, progress, true, undefined, LIGHT_CLEANUP.strategy, false, true);
  signal.throwIfAborted();
  const { preview } = await renderPage({
    image, entries, language: 'vi', uniform: true, clean: clean.overlay,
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
