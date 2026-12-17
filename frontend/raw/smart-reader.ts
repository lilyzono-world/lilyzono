import { getUiLanguage } from '../i18n.js';
import { blockGeometry, identifyBlocks } from '../local-typeset/image-scene.js';
import type { ImageBlock, SavedPageData } from '../types/domain.js';

export const readerText = (vi: string, en: string): string => getUiLanguage() === 'en' ? en : vi;

// A single-page request stays pinned during OCR and retry; follow always uses the latest viewport.
export type ReaderScope = 'chapter' | 'follow' | { page: number };
export type Lookahead = 0 | 2 | 3;

export function nextReaderPage(
  scope: ReaderScope,
  current: number,
  ahead: Lookahead,
  total: number,
  done: ReadonlySet<number>,
  skipped: ReadonlySet<number>,
  inFlight?: number,
): number | undefined {
  if (scope === 'follow' && !ahead) return;
  const start = scope === 'chapter' ? 0 : scope === 'follow' ? current : scope.page;
  if (!Number.isInteger(start) || start < 0) return;
  const end = scope === 'chapter' ? total : Math.min(total, start + 1 + (scope === 'follow' ? ahead : 0));
  for (let i = start; i < end; i++) {
    if (i !== inFlight && !done.has(i) && !skipped.has(i)) return i;
  }
}

// New entries are tied to the source pixels as well as the existing chapter/variant/index key.
// A same-named replacement must not receive old lettering or cleanup masks.
export const sourceFingerprint = async (image: Blob): Promise<string | undefined> => {
  try {
    if (!globalThis.crypto?.subtle || !image.size) return;
    const bytes = await crypto.subtle.digest('SHA-256', await image.arrayBuffer());
    return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
  } catch {
    return undefined;
  }
};

export type CachedReaderPage = SavedPageData & { readerSource?: string };

const VERIFIED_VARIANT_PREFIX = 'reader-sparse-v1:';
export const readerCacheSignature = (variant: string | undefined): string | undefined =>
  variant?.startsWith(VERIFIED_VARIANT_PREFIX) ? variant.slice(VERIFIED_VARIANT_PREFIX.length) : variant;
export const verifiedReaderVariant = (signature: string): string => `${VERIFIED_VARIANT_PREFIX}${signature}`;

export async function isMatchingReaderPage(
  saved: CachedReaderPage | undefined,
  fingerprint: () => Promise<string | undefined>,
  allowLegacy: boolean,
): Promise<boolean> {
  if (!saved || !Array.isArray(saved.entries) || typeof saved.font !== 'string') return false;
  if (saved.readerSource === undefined) return allowLegacy;
  return /^[a-f0-9]{64}$/.test(saved.readerSource) && saved.readerSource === await fingerprint();
}

export type ReaderLayout = 'vertical' | 'horizontal-rtl' | 'horizontal-ltr' | 'spread-rtl';

/** Saved scene geometry may include OCR-only entries without cleanup masks.
 * Keep them editable, but don't request a new model to detect them during history restore. */
export function savedSceneForReading(page: SavedPageData): SavedPageData {
  const scene = page.scene;
  if (!scene || page.cleanKey === undefined) return page;
  const entries = identifyBlocks(page.entries);
  const ids = new Set(scene.blocks.map(block => block.id));
  const pending = entries.flatMap((entry): ImageBlock[] => entry.id && !ids.has(entry.id) && (!entry.manual || entry.polygon)
    ? [{ id: entry.id, geometry: blockGeometry(entry), status: 'needs-mask' }]
    : []);
  return pending.length ? { ...page, entries, scene: { ...scene, blocks: [...scene.blocks, ...pending] } } : page;
}

/** The median ignores a stray wide cover. Long strips must stay full width, not fit to height. */
export function inferReaderLayout(
  ratios: readonly number[], width: number, height: number, ltr: boolean,
): ReaderLayout {
  const sorted = ratios.filter(r => Number.isFinite(r) && r > 0).sort((a, b) => a - b);
  if (!sorted.length) return 'vertical';
  const aspect = sorted[Math.floor(sorted.length / 2)];
  if (sorted.length < 2 || aspect >= 2.2 || aspect < 1.12) return 'vertical';
  if (!ltr && sorted.length >= 2 && aspect >= 1.12 && width >= 960 && width / height >= 1.22) {
    return 'spread-rtl';
  }
  return ltr ? 'horizontal-ltr' : 'horizontal-rtl';
}
