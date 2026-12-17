import { SCAN_H, SCAN_W, scanOverlap, scanSharpness, type ScanMode } from './chapter-scan-matcher.js';

// Coordinates are thousandths of the original viewport, not CSS pixels. The
// same selection survives resizing the preview or sharing a different-size tab.
export type ScanRegion = { left: number; top: number; right: number; bottom: number };
export type ScanSize = { width: number; height: number };
export const fullRegion = (): ScanRegion => ({ left: 0, top: 0, right: 1000, bottom: 1000 });
export function validRegion(box: ScanRegion): boolean {
  return !!box && [box.left, box.top, box.right, box.bottom].every(n => Number.isInteger(n) && n >= 0 && n <= 1000)
    && box.right - box.left >= 20 && box.bottom - box.top >= 20;
}
export function dragRegion(x1: number, y1: number, x2: number, y2: number): ScanRegion | undefined {
  const unit = (v: number) => Math.min(1000, Math.max(0, Math.round(v * 1000)));
  const region = { left: unit(Math.min(x1, x2)), top: unit(Math.min(y1, y2)), right: unit(Math.max(x1, x2)), bottom: unit(Math.max(y1, y2)) };
  return validRegion(region) ? region : undefined;
}
export function scanBounds(size: ScanSize, region?: ScanRegion) {
  if (!region || !validRegion(region)) return { x: 0, y: 0, width: size.width, height: size.height };
  const x = Math.min(size.width - 1, Math.round(region.left * size.width / 1000));
  const y = Math.min(size.height - 1, Math.round(region.top * size.height / 1000));
  return { x, y, width: Math.max(1, Math.round(region.right * size.width / 1000) - x),
    height: Math.max(1, Math.round(region.bottom * size.height / 1000) - y) };
}

// Review works only on the small, already sampled grids. Never decode a
// chapter of originals to populate badges or estimate a seam for the slider.
function regionGrid(grid: Uint8Array, region?: ScanRegion): Uint8Array {
  if (!region) return grid;
  const { x, y, width, height } = scanBounds({ width: SCAN_W, height: SCAN_H }, region);
  return Uint8Array.from(grid, (_, i) => {
    const row = y + Math.floor(Math.floor(i / SCAN_W) * height / SCAN_H);
    return grid[row * SCAN_W + x + Math.floor((i % SCAN_W) * width / SCAN_W)];
  });
}

// A deliberately looser test than capture deduplication. Never drop a frame
// on this evidence: a small dialogue change could be meaningful.
function similar(a: Uint8Array, b: Uint8Array): boolean {
  let error = 0, changed = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i] - b[i]);
    error += Math.min(64, d);
    if (d >= 22) changed++;
    if (changed > a.length * .08 || error > a.length * 8) return false;
  }
  return true;
}

function blankBand(grid: Uint8Array): boolean {
  // Ignore fixed side gutters. A long flat band can be a lazy-loaded panel
  // but also plain paper, so prompt for a visual check rather than rejecting it.
  let flat = 0;
  for (let y = 0; y < SCAN_H; y++) {
    const start = y * SCAN_W + 8;
    let min = 255, max = 0;
    for (let x = start; x < start + SCAN_W - 16; x++) {
      min = Math.min(min, grid[x]); max = Math.max(max, grid[x]);
    }
    flat = max - min < 10 ? flat + 1 : 0;
    if (flat >= SCAN_H * .32) return true;
  }
  return false;
}

export type ReviewFrame = ScanSize & { grid: Uint8Array; soft?: boolean; skippedBefore?: boolean; comic?: { region: ScanRegion } };
export function reviewScans(images: ReviewFrame[], mode: ScanMode, region?: ScanRegion, individual = false) {
  const box = (image: ReviewFrame) => individual ? image.comic?.region : region;
  const grids = images.map(image => regionGrid(image.grid, box(image)));
  const bounds = images.map(image => scanBounds(image, box(image)));
  const result = images.map((image, i) => {
    const grid = grids[i], prev = bounds[i - 1], size = bounds[i];
    const mismatch = !!prev && (prev.width !== size.width || prev.height !== size.height);
    const overlap = i && !mismatch && mode !== 'page' ? Math.round(scanOverlap(grids[i - 1], grid) * size.height / SCAN_H) : 0;
    const duplicate = grids.findIndex((other, j) => j < i && similar(other, grid));
    return { overlap, mismatch, duplicate, incomplete: blankBand(grid),
      blur: !!image.soft || scanSharpness(grid) < 95 || Math.min(size.width, size.height) < 320,
      skipped: !!image.skippedBefore, gap: false };
  });
  if (mode === 'scroll' || result.some(r => r.overlap > 0)) {
    result.forEach((r, i) => { r.gap = i > 0 && r.duplicate < 0 && !r.overlap; });
  }
  return result;
}

export type ScanProfile = { name: string; mode: ScanMode; lang: string; hd: boolean; crop: boolean; region?: ScanRegion };
const PROFILE_KEY = 'lilyzono.scan.profiles.v1';
export function profileName(input: string): string {
  const name = input.trim().replace(/\s+/g, ' ');
  // Only a manual label or hostname; don't store pasted URLs, queries or credentials.
  return name.length <= 64 && /^[\p{L}\p{M}\p{N} ._()-]+$/u.test(name) ? name : '';
}
function cleanProfile(p: ScanProfile): ScanProfile | undefined {
  if (!p || typeof p.name !== 'string' || !profileName(p.name) || !['page', 'auto', 'scroll'].includes(p.mode)
    || !['ja', 'ko', 'zh', 'auto'].includes(p.lang) || typeof p.hd !== 'boolean' || typeof p.crop !== 'boolean'
    || (p.region !== undefined && !validRegion(p.region))) return;
  const { name, mode, lang, hd, crop, region } = p;
  return { name: profileName(name), mode, lang, hd, crop,
    region: region && { left: region.left, right: region.right, top: region.top, bottom: region.bottom } };
}
export function readProfiles(): ScanProfile[] {
  try {
    const data = JSON.parse(globalThis.localStorage?.getItem(PROFILE_KEY) || '[]');
    if (Array.isArray(data)) return data.slice(0, 32).map(cleanProfile).filter((p): p is ScanProfile => !!p);
  } catch { /* private browsing, unavailable storage or an unreadable record */ }
  return [];
}
export function writeProfiles(profiles: ScanProfile[]): boolean {
  const data = profiles.map(cleanProfile);
  if (data.length > 32 || data.some(p => !p)) return false;
  try { globalThis.localStorage.setItem(PROFILE_KEY, JSON.stringify(data)); return true; } catch { return false; }
}
