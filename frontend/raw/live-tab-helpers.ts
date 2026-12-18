import type { DetectedLayoutEntry, SfxMode } from '../types/domain.js';
import { wasmF64, wasmI32, wasmU8, wasmU8Copy } from '../types/wasm.js';
import { ReaderJsonOp } from '../types/wasm-reader.js';
import { readerJson, requireReaderCore } from './reader-wasm.js';

let textEncoder: TextEncoder | undefined;
let textDecoder: TextDecoder | undefined;
const enc = (): TextEncoder => (textEncoder ??= new TextEncoder());
const dec = (): TextDecoder => (textDecoder ??= new TextDecoder());

export interface LiveTabCropRegion {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface FrameStabilityOptions {
  changeThreshold?: number;
  settleThreshold?: number;
  settleTicks?: number;
  cooldownMs?: number;
}

export interface FrameStabilityDecision {
  shouldTranslate: boolean;
  diffFromLast: number;
  diffFromPrev: number;
  settledCount: number;
}

export function computeLumaGridFromRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): Uint8Array {
  const core = requireReaderCore();
  const ptr = core.reader_u8_input(rgba.length);
  wasmU8(core, ptr, rgba.length).set(rgba);
  const len = core.live_luma_grid(width, height);
  return wasmU8Copy(core, core.reader_u8_output(), len);
}

/** Computes a 64-bit difference hash (9x8 horizontal gradients) formatted as 16 lowercase hex chars. */
export function computeDHash64FromLumaGrid(
  grid: Uint8Array,
  width: number,
  height: number,
): string {
  if (!grid.length || width < 2 || height < 1 || grid.length < width * height) {
    return '0000000000000000';
  }
  const core = requireReaderCore();
  const ptr = core.reader_u8_input(grid.length);
  wasmU8(core, ptr, grid.length).set(grid);
  const len = core.live_dhash64(width, height);
  return dec().decode(wasmU8(core, core.reader_u8_output(), len));
}

/** Returns Hamming bit distance (0..64) between two 16-char 64-bit hex hashes. */
export function hammingDistanceHex64(a: string, b: string): number {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== 16 || b.length !== 16) {
    return 64;
  }
  const core = requireReaderCore();
  const ab = enc().encode(a);
  const bb = enc().encode(b);
  wasmU8(core, core.reader_u8_input(ab.length), ab.length).set(ab);
  wasmU8(core, core.reader_u8_input_b(bb.length), bb.length).set(bb);
  return core.live_hamming64();
}

export function computeFrameDiffScore(a: Uint8Array, b: Uint8Array): number {
  if (!a.length || a.length !== b.length) return 1;
  const core = requireReaderCore();
  wasmU8(core, core.reader_u8_input(a.length), a.length).set(a);
  wasmU8(core, core.reader_u8_input_b(b.length), b.length).set(b);
  return core.live_frame_diff(a.length);
}

export function isBlankSampleGrid(grid: Uint8Array): boolean {
  if (!grid.length) return true;
  const core = requireReaderCore();
  wasmU8(core, core.reader_u8_input(grid.length), grid.length).set(grid);
  return core.live_is_blank(grid.length) !== 0;
}

export function findMatchingCachedFrameIndex(
  cachedFrames: ReadonlyArray<{ sampleGrid?: Uint8Array; dHash?: string; settingsSig?: string }>,
  grid: Uint8Array,
  settingsSig: string,
  maxDiff = 0.038,
  dHash?: string,
  maxHamming = 6,
): number {
  let bestIdx = -1;
  let bestScore = Number.POSITIVE_INFINITY;
  for (let i = cachedFrames.length - 1; i >= 0; i--) {
    const frame = cachedFrames[i];
    if (!frame.sampleGrid || frame.settingsSig !== settingsSig) continue;
    const score = computeFrameDiffScore(frame.sampleGrid, grid);
    const hashMatch =
      Boolean(dHash && frame.dHash) &&
      hammingDistanceHex64(dHash!, frame.dHash!) <= maxHamming &&
      score <= 0.085;
    if (score <= maxDiff || hashMatch) {
      if (score < bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
  }
  return bestIdx;
}

/**
 * Detects uniform website sidebars and top navigation chrome from a small RGBA preview frame,
 * clamping trim ratios safely so comic panels are never over-cropped.
 */
export function detectAutoComicCropRect(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): LiveTabCropRegion {
  const core = requireReaderCore();
  wasmU8(core, core.reader_u8_input(rgba.length), rgba.length).set(rgba);
  const out = wasmF64(core, core.live_auto_crop(width, height), 4);
  return { x: out[0], y: out[1], w: out[2], h: out[3] };
}

export function computeCaptureCropRect(
  videoWidth: number,
  videoHeight: number,
  trimMargins: boolean,
  customRegion?: LiveTabCropRegion | null,
  autoRegion?: LiveTabCropRegion | null,
): { sx: number; sy: number; sw: number; sh: number; outW: number; outH: number } {
  const core = requireReaderCore();
  const inPtr = core.reader_f64_input(8);
  const inArr = wasmF64(core, inPtr, 8);
  const hasCustom = customRegion ? 1 : 0;
  const hasAuto = autoRegion ? 1 : 0;
  if (customRegion) {
    inArr[0] = customRegion.x;
    inArr[1] = customRegion.y;
    inArr[2] = customRegion.w;
    inArr[3] = customRegion.h;
  }
  if (autoRegion) {
    inArr[4] = autoRegion.x;
    inArr[5] = autoRegion.y;
    inArr[6] = autoRegion.w;
    inArr[7] = autoRegion.h;
  }
  const out = wasmI32(
    core,
    core.live_capture_crop(videoWidth, videoHeight, trimMargins ? 1 : 0, hasCustom, hasAuto),
    6,
  );
  return { sx: out[0], sy: out[1], sw: out[2], sh: out[3], outW: out[4], outH: out[5] };
}

export function createFrameStabilityTracker(opts: FrameStabilityOptions = {}): {
  observe: (sample: Uint8Array, now?: number) => FrameStabilityDecision;
  markTranslated: (sample: Uint8Array, now?: number) => void;
  reset: () => void;
} {
  const changeThreshold = opts.changeThreshold ?? 0.042;
  const settleThreshold = opts.settleThreshold ?? 0.015;
  const settleTicks = opts.settleTicks ?? 2;
  const cooldownMs = opts.cooldownMs ?? 1600;

  let lastTranslated: Uint8Array | null = null;
  let prevSample: Uint8Array | null = null;
  let settledCount = 0;
  let lastTranslatedAt = 0;

  return {
    observe(sample: Uint8Array, now = Date.now()): FrameStabilityDecision {
      if (!lastTranslated) {
        prevSample = sample.slice();
        return {
          shouldTranslate: true,
          diffFromLast: 1,
          diffFromPrev: 0,
          settledCount: settleTicks,
        };
      }
      const diffFromLast = computeFrameDiffScore(sample, lastTranslated);
      const diffFromPrev = prevSample ? computeFrameDiffScore(sample, prevSample) : 1;
      prevSample = sample.slice();

      if (diffFromLast < changeThreshold) {
        settledCount = 0;
        return { shouldTranslate: false, diffFromLast, diffFromPrev, settledCount };
      }

      if (diffFromPrev <= settleThreshold) {
        settledCount++;
      } else {
        settledCount = 0;
      }

      const ready = settledCount >= settleTicks && now - lastTranslatedAt >= cooldownMs;
      return { shouldTranslate: ready, diffFromLast, diffFromPrev, settledCount };
    },
    markTranslated(sample: Uint8Array, now = Date.now()): void {
      lastTranslated = sample.slice();
      prevSample = sample.slice();
      settledCount = 0;
      lastTranslatedAt = now;
    },
    reset(): void {
      lastTranslated = null;
      prevSample = null;
      settledCount = 0;
      lastTranslatedAt = 0;
    },
  };
}

/** Clones external stylesheets (zero inline <style>) so Document PiP stays CSP-clean. */
export function syncDocumentPipStyles(sourceDoc: Document, pipDoc: Document): void {
  const theme = sourceDoc.documentElement?.getAttribute?.('data-theme');
  if (theme) pipDoc.documentElement?.setAttribute?.('data-theme', theme);
  pipDoc.body?.classList?.add?.('live-pip-body');
  if (!pipDoc.head || !sourceDoc.head) return;

  const links = Array.from(
    sourceDoc.head.querySelectorAll?.<HTMLLinkElement>('link[rel="stylesheet"]') ?? [],
  );
  for (const link of links) {
    const href = link.href || link.getAttribute('href') || '';
    if (!href) continue;
    const clone = pipDoc.createElement('link') as HTMLLinkElement;
    clone.rel = 'stylesheet';
    clone.href = href;
    pipDoc.head.append?.(clone);
  }
}

/** Requires a different page to stay in place before interrupting costly work. */
export function createLivePageChangeTracker(holdMs = 1050) {
  let candidate: Uint8Array | undefined;
  let since = 0;
  return {
    observe(sample: Uint8Array, inProgress: Uint8Array, now = performance.now()): boolean {
      if (isBlankSampleGrid(sample) || computeFrameDiffScore(sample, inProgress) <= 0.06) {
        candidate = undefined;
        return false;
      }
      if (!candidate || computeFrameDiffScore(sample, candidate) > 0.025) {
        candidate = sample;
        since = now;
      }
      return now - since >= holdMs;
    },
    reset(): void {
      candidate = undefined;
    },
  };
}

export function shouldShowLivePreview(
  frame: Uint8Array,
  displayed: Uint8Array | undefined,
  settled: boolean,
  cacheMatch: boolean,
): boolean {
  return !cacheMatch && (!displayed || (settled && computeFrameDiffScore(frame, displayed) > 0.06));
}

const CROP_STORAGE_KEY = 'lilyzono.live-tab.crop';

export function readSavedLiveCrop(storage: Pick<Storage, 'getItem'>): LiveTabCropRegion | null {
  try {
    const raw = storage.getItem(CROP_STORAGE_KEY);
    if (!raw) return null;
    return readerJson(requireReaderCore(), ReaderJsonOp.LIVE_PARSE_CROP, raw);
  } catch {
    return null;
  }
}

export function saveLiveCrop(
  storage: Pick<Storage, 'setItem' | 'removeItem'>,
  crop: LiveTabCropRegion | null,
): void {
  try {
    if (crop) storage.setItem(CROP_STORAGE_KEY, JSON.stringify(crop));
    else storage.removeItem(CROP_STORAGE_KEY);
  } catch {}
}

export type LiveTabZoom = 'fit' | 'width' | '100' | '130' | '160';
export const LIVE_TAB_ZOOM_LEVELS: readonly LiveTabZoom[] = ['fit', 'width', '100', '130', '160'];

export function stepLiveTabZoom(zoom: LiveTabZoom, step: number, wrap = false): LiveTabZoom {
  const cur = LIVE_TAB_ZOOM_LEVELS.indexOf(zoom);
  const idx = requireReaderCore().live_zoom_step(cur < 0 ? 0 : cur, step, wrap ? 1 : 0, LIVE_TAB_ZOOM_LEVELS.length);
  return LIVE_TAB_ZOOM_LEVELS[idx];
}

export type LiveTabShortcut = 'peek' | 'prev' | 'next' | 'translate' | 'zoomIn' | 'zoomOut' | 'zoomReset' | 'expand' | 'escape';

export function bindLiveTabKeys(
  doc: Document,
  handle: (action: LiveTabShortcut) => boolean,
  releasePeek: () => void,
): () => void {
  const bindings = new Map<string, LiveTabShortcut>([
    [' ', 'peek'], ['ArrowLeft', 'prev'], ['ArrowRight', 'next'], ['d', 'translate'],
    ['Enter', 'translate'], ['+', 'zoomIn'], ['=', 'zoomIn'], ['-', 'zoomOut'],
    ['0', 'zoomReset'], ['f', 'expand'], ['Escape', 'escape'],
  ]);
  const keyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    const action = bindings.get(event.key) ?? bindings.get(event.key.toLowerCase());
    if (!action || (event.repeat && (action === 'translate' || action === 'expand'))) return;
    // The stage is adopted between documents, so avoid cross-window instanceof checks.
    const target = event.target as HTMLElement | null;
    if (action !== 'escape' && (target?.isContentEditable || target?.closest?.('input, textarea, select, [role="textbox"]'))) return;
    const control = target?.closest?.('button, a[href]');
    if (control && (event.key === 'Enter' || (action === 'peek' && control.id !== 'live-tab-orig'))) return;
    if (handle(action)) event.preventDefault();
  };
  const keyUp = (event: KeyboardEvent): void => {
    if (event.code === 'Space' || event.key === ' ') releasePeek();
  };
  doc.addEventListener('keydown', keyDown);
  doc.addEventListener('keyup', keyUp);
  doc.defaultView?.addEventListener('blur', releasePeek);
  return () => {
    doc.removeEventListener('keydown', keyDown);
    doc.removeEventListener('keyup', keyUp);
    doc.defaultView?.removeEventListener('blur', releasePeek);
    releasePeek();
  };
}

export const LIVE_STRIP_WIDTH = 24;
export const LIVE_STRIP_HEIGHT = 240;

/** Finds how many top rows of `next` repeat the bottom of `previous`. */
export function findLiveStripOverlap(previous: Uint8Array, next: Uint8Array, width = LIVE_STRIP_WIDTH): number {
  if (width <= 4 || previous.length !== next.length || next.length % width) return 0;
  const core = requireReaderCore();
  wasmU8(core, core.reader_u8_input(previous.length), previous.length).set(previous);
  wasmU8(core, core.reader_u8_input_b(next.length), next.length).set(next);
  return core.live_strip_overlap(width);
}

export async function encodeLiveTabImage(canvas: HTMLCanvasElement): Promise<Blob> {
  for (const type of ['image/webp', 'image/jpeg']) {
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, type, 0.92));
    // Browsers can silently return PNG when WebP encoding is unavailable.
    if (blob?.type === type) return blob;
  }
  throw new Error('Could not encode captured frame.');
}

export function liveTabSettingsSignature(parts: readonly unknown[], sfxMode: SfxMode): string {
  // Preserve the key of earlier dialogue-only frames.
  return JSON.stringify(sfxMode === 'keep' ? parts : [...parts, sfxMode]);
}

export function filterLiveTabRegions(regions: DetectedLayoutEntry[], sfxMode: SfxMode): DetectedLayoutEntry[] {
  if (!regions.length) return [];
  const keep = readerJson(requireReaderCore(), ReaderJsonOp.LIVE_FILTER_CLIPPED, {
    regions,
    sfxMode,
  });
  return regions.filter((_, index) => keep[index]);
}

export function liveTabCacheKey(dHash: string, settingsSignature: string): string {
  return JSON.stringify([dHash, settingsSignature]);
}

/** Discard small fragments or clipped balloons whose lettering reaches the capture edge. */
export function isClippedLiveDialogue(
  entry: Pick<import('../types/domain.js').DialogueEntry, 'source' | 'balloon'>,
): boolean {
  const keep = readerJson(requireReaderCore(), ReaderJsonOp.LIVE_FILTER_CLIPPED, {
    regions: [{ kind: 'dialogue', source: entry.source, balloon: entry.balloon }],
    sfxMode: 'remove',
  });
  return !keep[0];
}
