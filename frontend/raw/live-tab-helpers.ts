import type { DetectedLayoutEntry, SfxMode } from '../types/domain.js';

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
  const total = Math.max(0, Math.round(width) * Math.round(height));
  const out = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    const i4 = i * 4;
    out[i] = Math.round(0.299 * rgba[i4] + 0.587 * rgba[i4 + 1] + 0.114 * rgba[i4 + 2]);
  }
  return out;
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
  const gw = 9;
  const gh = 8;
  const sampled = new Float64Array(gw * gh);
  for (let y = 0; y < gh; y++) {
    const sy = Math.min(height - 1, Math.floor(((y + 0.5) / gh) * height));
    for (let x = 0; x < gw; x++) {
      const sx = Math.min(width - 1, Math.floor(((x + 0.5) / gw) * width));
      sampled[y * gw + x] = grid[sy * width + sx];
    }
  }
  let hex = '';
  for (let row = 0; row < gh; row++) {
    let byteVal = 0;
    for (let col = 0; col < 8; col++) {
      const idx = row * gw + col;
      if (sampled[idx] > sampled[idx + 1]) {
        byteVal |= 1 << (7 - col);
      }
    }
    hex += byteVal.toString(16).padStart(2, '0');
  }
  return hex;
}

const POPCOUNT_NIBBLE = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4];

/** Returns Hamming bit distance (0..64) between two 16-char 64-bit hex hashes. */
export function hammingDistanceHex64(a: string, b: string): number {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== 16 || b.length !== 16) {
    return 64;
  }
  let dist = 0;
  for (let i = 0; i < 16; i++) {
    const na = Number.parseInt(a[i], 16);
    const nb = Number.parseInt(b[i], 16);
    if (!Number.isFinite(na) || !Number.isFinite(nb) || Number.isNaN(na) || Number.isNaN(nb)) {
      return 64;
    }
    dist += POPCOUNT_NIBBLE[(na ^ nb) & 0xf];
  }
  return dist;
}

export function computeFrameDiffScore(a: Uint8Array, b: Uint8Array): number {
  if (!a.length || a.length !== b.length) return 1;
  let sumDelta = 0;
  let changedCells = 0;
  for (let i = 0; i < a.length; i++) {
    const delta = Math.abs(a[i] - b[i]);
    sumDelta += delta;
    if (delta >= 16) changedCells++;
  }
  const meanNorm = sumDelta / (a.length * 255);
  const changedRatio = changedCells / a.length;
  return 0.5 * meanNorm + 0.5 * changedRatio;
}

export function isBlankSampleGrid(grid: Uint8Array): boolean {
  if (!grid.length) return true;
  let min = 255;
  let max = 0;
  for (let i = 0; i < grid.length; i++) {
    const v = grid[i];
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return max - min <= 8;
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
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  if (w < 8 || h < 8 || rgba.length < w * h * 4) {
    return { x: 0, y: 0, w: 1, h: 1 };
  }
  const luma = computeLumaGridFromRgba(rgba, w, h);

  const colUniform = (x: number): boolean => {
    let sumGrad = 0;
    let minL = 255;
    let maxL = 0;
    const yStart = Math.floor(h * 0.08);
    const yEnd = Math.ceil(h * 0.92);
    for (let y = yStart; y < yEnd; y++) {
      const v = luma[y * w + x];
      if (v < minL) minL = v;
      if (v > maxL) maxL = v;
      if (y > yStart) {
        sumGrad += Math.abs(v - luma[(y - 1) * w + x]);
      }
    }
    const span = Math.max(1, yEnd - yStart - 1);
    const avgGrad = sumGrad / span;
    return avgGrad <= 4.5 && maxL - minL <= 24;
  };

  const rowUniform = (y: number, xStart: number, xEnd: number): boolean => {
    let sumGrad = 0;
    let minL = 255;
    let maxL = 0;
    for (let x = xStart; x < xEnd; x++) {
      const v = luma[y * w + x];
      if (v < minL) minL = v;
      if (v > maxL) maxL = v;
      if (x > xStart) {
        sumGrad += Math.abs(v - luma[y * w + (x - 1)]);
      }
    }
    const span = Math.max(1, xEnd - xStart - 1);
    const avgGrad = sumGrad / span;
    return avgGrad <= 5.5 && maxL - minL <= 28;
  };

  const maxLeftCols = Math.floor(w * 0.28);
  const maxRightCols = Math.floor(w * 0.28);
  const maxTopRows = Math.floor(h * 0.14);
  const maxBotRows = Math.floor(h * 0.08);

  let leftCols = 0;
  while (leftCols < maxLeftCols && colUniform(leftCols)) leftCols++;

  let rightCols = 0;
  while (rightCols < maxRightCols && colUniform(w - 1 - rightCols)) rightCols++;

  // Require real uniform gutter width (>= 2 sample cols) before trimming horizontal sides
  if (leftCols < 2) leftCols = 0;
  if (rightCols < 2) rightCols = 0;

  let leftRatio = Math.min(0.28, leftCols / w);
  let rightRatio = Math.min(0.28, rightCols / w);
  if (1 - leftRatio - rightRatio < 0.44) {
    const scale = 0.56 / Math.max(0.01, leftRatio + rightRatio);
    leftRatio *= scale;
    rightRatio *= scale;
  }

  const x0 = Math.max(0, Math.min(w - 2, Math.floor(leftRatio * w)));
  const x1 = Math.max(x0 + 2, Math.min(w, Math.ceil((1 - rightRatio) * w)));

  let topRows = 0;
  while (topRows < maxTopRows && rowUniform(topRows, x0, x1)) topRows++;
  if (topRows < 1) topRows = 0;

  let botRows = 0;
  while (botRows < maxBotRows && rowUniform(h - 1 - botRows, x0, x1)) botRows++;
  if (botRows < 1) botRows = 0;

  let topRatio = Math.min(0.14, topRows / h);
  let botRatio = Math.min(0.08, botRows / h);
  if (1 - topRatio - botRatio < 0.72) {
    const scale = 0.28 / Math.max(0.01, topRatio + botRatio);
    topRatio *= scale;
    botRatio *= scale;
  }

  return {
    x: Math.round(leftRatio * 1000) / 1000,
    y: Math.round(topRatio * 1000) / 1000,
    w: Math.round((1 - leftRatio - rightRatio) * 1000) / 1000,
    h: Math.round((1 - topRatio - botRatio) * 1000) / 1000,
  };
}

export function computeCaptureCropRect(
  videoW: number,
  videoH: number,
  trimMargins: boolean,
  customRegion?: LiveTabCropRegion | null,
  autoRegion?: LiveTabCropRegion | null,
): { sx: number; sy: number; sw: number; sh: number; outW: number; outH: number } {
  const vw = Math.max(1, Math.round(videoW));
  const vh = Math.max(1, Math.round(videoH));

  if (customRegion && customRegion.w >= 0.08 && customRegion.h >= 0.08) {
    const cx = Math.max(0, Math.min(0.92, customRegion.x));
    const cy = Math.max(0, Math.min(0.92, customRegion.y));
    const cw = Math.max(0.08, Math.min(1 - cx, customRegion.w));
    const ch = Math.max(0.08, Math.min(1 - cy, customRegion.h));
    const sx = Math.round(vw * cx);
    const sy = Math.round(vh * cy);
    const sw = Math.max(1, Math.round(vw * cw));
    const sh = Math.max(1, Math.round(vh * ch));
    const maxSide = 1600;
    const scale = Math.min(1, maxSide / Math.max(sw, sh));
    return {
      sx,
      sy,
      sw,
      sh,
      outW: Math.max(1, Math.round(sw * scale)),
      outH: Math.max(1, Math.round(sh * scale)),
    };
  }

  if (trimMargins && autoRegion) {
    const ax = Math.max(0, Math.min(0.45, autoRegion.x));
    const ay = Math.max(0, Math.min(0.25, autoRegion.y));
    const aw = Math.max(0.44, Math.min(1 - ax, autoRegion.w));
    const ah = Math.max(0.7, Math.min(1 - ay, autoRegion.h));
    const sx = Math.round(vw * ax);
    const sy = Math.round(vh * ay);
    const sw = Math.max(1, Math.round(vw * aw));
    const sh = Math.max(1, Math.round(vh * ah));
    const maxSide = 1600;
    const scale = Math.min(1, maxSide / Math.max(sw, sh));
    return {
      sx,
      sy,
      sw,
      sh,
      outW: Math.max(1, Math.round(sw * scale)),
      outH: Math.max(1, Math.round(sh * scale)),
    };
  }

  const wide = trimMargins && vw / vh >= 1.15;
  const sx = wide ? Math.round(vw * 0.11) : 0;
  const sy = wide ? Math.round(vh * 0.02) : 0;
  const sw = wide ? Math.max(1, Math.round(vw * 0.78)) : vw;
  const sh = wide ? Math.max(1, Math.round(vh * 0.96)) : vh;
  const maxSide = 1600;
  const scale = Math.min(1, maxSide / Math.max(sw, sh));
  return {
    sx,
    sy,
    sw,
    sh,
    outW: Math.max(1, Math.round(sw * scale)),
    outH: Math.max(1, Math.round(sh * scale)),
  };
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
    const crop = JSON.parse(storage.getItem(CROP_STORAGE_KEY) ?? 'null') as LiveTabCropRegion | null;
    if (!crop) return null;
    const { x, y, w, h } = crop;
    if ([x, y, w, h].every(Number.isFinite) &&
        x >= 0 && y >= 0 && w >= 0.12 && h >= 0.12 && x + w <= 1.001 && y + h <= 1.001) {
      return { x, y, w, h };
    }
  } catch {}
  return null;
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
  const index = LIVE_TAB_ZOOM_LEVELS.indexOf(zoom) + step;
  return LIVE_TAB_ZOOM_LEVELS[wrap
    ? (index + LIVE_TAB_ZOOM_LEVELS.length) % LIVE_TAB_ZOOM_LEVELS.length
    : Math.max(0, Math.min(LIVE_TAB_ZOOM_LEVELS.length - 1, index))];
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

/** Returns the number of matching rows at the top of the next captured frame. */
export function findLiveStripOverlap(
  previous: Uint8Array,
  next: Uint8Array,
  width = LIVE_STRIP_WIDTH,
): number {
  if (width <= 4 || previous.length !== next.length || next.length % width) return 0;
  const height = next.length / width;
  const matches: { rows: number; error: number }[] = [];
  for (let rows = Math.ceil(height * 0.08); rows <= Math.floor(height * 0.96); rows++) {
    const offset = (height - rows) * width;
    let error = 0;
    let texturedRows = 0;
    const samples = Math.ceil(rows / 2) * (width - 4);
    const maxError = 13 * samples;
    for (let y = 0; y < rows && error < maxError; y += 2) {
      let min = 255;
      let max = 0;
      for (let x = 2; x < width - 2; x++) {
        const i = y * width + x;
        const value = next[i];
        error += Math.abs(previous[offset + i] - value);
        min = Math.min(min, value);
        max = Math.max(max, value);
      }
      if (max - min >= 28) texturedRows++;
    }
    if (samples && texturedRows >= Math.max(3, rows / 10) && error < maxError) {
      matches.push({ rows, error: error / samples });
    }
  }
  matches.sort((a, b) => a.error - b.error);
  const best = matches[0];
  // Repeated patterns and flat gutters provide no reliable scroll offset.
  if (!best || matches.some(match => Math.abs(match.rows - best.rows) > 3 && match.error <= best.error + 2)) return 0;
  return best.rows;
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
  return regions.filter(entry => entry.kind === 'dialogue'
    ? !isClippedLiveDialogue(entry)
    : sfxMode === 'remove');
}

export function liveTabCacheKey(dHash: string, settingsSignature: string): string {
  return JSON.stringify([dHash, settingsSignature]);
}

/** Discard small fragments or clipped balloons whose lettering reaches the capture edge. */
export function isClippedLiveDialogue(
  { source, balloon }: Pick<import('../types/domain.js').DialogueEntry, 'source' | 'balloon'>,
): boolean {
  const width = source.right - source.left;
  const height = source.bottom - source.top;
  const atTop = source.top < 0.015;
  const atBottom = source.bottom > 0.985;
  const smallOrDistorted = height < 0.06 || width < 0.035 || width > 5 * height || height > 8 * width;
  return ((atTop || atBottom) && smallOrDistorted) ||
    Boolean(balloon && ((balloon.top < 0.015 && source.top < 0.035) ||
      (balloon.bottom > 0.985 && source.bottom > 0.965)));
}
