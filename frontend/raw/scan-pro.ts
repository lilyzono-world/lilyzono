import { type ScanMode } from './chapter-scan-matcher.js';
import { requireReaderCore } from './reader-wasm.js';
import { decodeWasmU16, wasmU16, writeWasmU16 } from '../types/wasm-rules.js';
import { wasmF64, wasmU32, wasmU8 } from '../types/wasm.js';

// Coordinates are thousandths of the original viewport, not CSS pixels. The
// same selection survives resizing the preview or sharing a different-size tab.
export type ScanRegion = { left: number; top: number; right: number; bottom: number };
export type ScanSize = { width: number; height: number };
export const fullRegion = (): ScanRegion => ({ left: 0, top: 0, right: 1000, bottom: 1000 });

const numOrNaN = (value: unknown): number => (typeof value === 'number' ? value : Number.NaN);

function isSentinel(value: number): boolean {
  return value < 0 || value === 0xffff_ffff;
}

export function validRegion(box: ScanRegion): boolean {
  if (!box) return false;
  return requireReaderCore().scan_valid_region(
    numOrNaN(box.left),
    numOrNaN(box.top),
    numOrNaN(box.right),
    numOrNaN(box.bottom),
  ) !== 0;
}

export function dragRegion(x1: number, y1: number, x2: number, y2: number): ScanRegion | undefined {
  const core = requireReaderCore();
  if (core.scan_drag_region(numOrNaN(x1), numOrNaN(y1), numOrNaN(x2), numOrNaN(y2)) === 0) {
    return undefined;
  }
  const out = wasmF64(core, core.scan_review_f64_output(), 4);
  return { left: out[0], top: out[1], right: out[2], bottom: out[3] };
}

export function scanBounds(size: ScanSize, region?: ScanRegion) {
  const core = requireReaderCore();
  const hasRegion = region ? 1 : 0;
  core.scan_bounds_calc(
    numOrNaN(size.width),
    numOrNaN(size.height),
    hasRegion,
    hasRegion ? numOrNaN(region!.left) : Number.NaN,
    hasRegion ? numOrNaN(region!.top) : Number.NaN,
    hasRegion ? numOrNaN(region!.right) : Number.NaN,
    hasRegion ? numOrNaN(region!.bottom) : Number.NaN,
  );
  const out = wasmF64(core, core.scan_review_f64_output(), 4);
  return { x: out[0], y: out[1], width: out[2], height: out[3] };
}

export type ReviewFrame = ScanSize & { grid: Uint8Array; soft?: boolean; skippedBefore?: boolean; comic?: { region: ScanRegion } };
export function reviewScans(images: ReviewFrame[], mode: ScanMode, region?: ScanRegion, individual = false) {
  const core = requireReaderCore();
  const n = images.length;
  let totalGrid = 0;
  for (let i = 0; i < n; i++) {
    totalGrid += images[i].grid.length;
  }

  // Allocate all input buffers before building TypedArray views so a later
  // memory.grow cannot detach earlier views.
  const f64Ptr = core.scan_review_f64_input(n * 9);
  const u32Ptr = core.scan_review_u32_input(n);
  const u8Ptr = core.scan_review_u8_input(totalGrid);

  const f64In = wasmF64(core, f64Ptr, n * 9);
  const u32In = wasmU32(core, u32Ptr, n);
  const u8In = wasmU8(core, u8Ptr, totalGrid);

  let gridOffset = 0;
  for (let i = 0; i < n; i++) {
    const img = images[i];
    const base = i * 9;
    f64In[base] = numOrNaN(img.width);
    f64In[base + 1] = numOrNaN(img.height);
    f64In[base + 2] = img.soft ? 1 : 0;
    f64In[base + 3] = img.skippedBefore ? 1 : 0;
    const comicRegion = img.comic?.region;
    if (comicRegion) {
      f64In[base + 4] = 1;
      f64In[base + 5] = numOrNaN(comicRegion.left);
      f64In[base + 6] = numOrNaN(comicRegion.top);
      f64In[base + 7] = numOrNaN(comicRegion.right);
      f64In[base + 8] = numOrNaN(comicRegion.bottom);
    } else {
      f64In[base + 4] = 0;
      f64In[base + 5] = Number.NaN;
      f64In[base + 6] = Number.NaN;
      f64In[base + 7] = Number.NaN;
      f64In[base + 8] = Number.NaN;
    }
    u32In[i] = img.grid.length;
    u8In.set(img.grid, gridOffset);
    gridOffset += img.grid.length;
  }

  const modeCode = mode === 'page' ? 0 : mode === 'scroll' ? 2 : 1;
  const hasRegion = region ? 1 : 0;
  const count = core.scan_review_run(
    n,
    modeCode,
    hasRegion,
    hasRegion ? numOrNaN(region!.left) : Number.NaN,
    hasRegion ? numOrNaN(region!.top) : Number.NaN,
    hasRegion ? numOrNaN(region!.right) : Number.NaN,
    hasRegion ? numOrNaN(region!.bottom) : Number.NaN,
    individual ? 1 : 0,
  );
  if (isSentinel(count)) {
    throw new Error('Dữ liệu kiểm tra ảnh quét không hợp lệ.');
  }

  const out = wasmF64(core, core.scan_review_f64_output(), count * 7);
  const result = [];
  for (let i = 0; i < count; i++) {
    const base = i * 7;
    result.push({
      overlap: out[base],
      mismatch: out[base + 1] !== 0,
      duplicate: out[base + 2],
      incomplete: out[base + 3] !== 0,
      blur: out[base + 4] !== 0,
      skipped: out[base + 5] !== 0,
      gap: out[base + 6] !== 0,
    });
  }
  return result;
}

export type ScanProfile = { name: string; mode: ScanMode; lang: string; hd: boolean; crop: boolean; region?: ScanRegion };
const PROFILE_KEY = 'lilyzono.scan.profiles.v1';

export function profileName(input: string): string {
  const core = requireReaderCore();
  const ptr = core.scan_review_u16_input(input.length);
  const u16In = wasmU16(core, ptr, input.length);
  writeWasmU16(u16In, 0, input);
  const outLen = core.scan_profile_name(input.length);
  if (isSentinel(outLen)) {
    throw new Error('Tên hồ sơ không hợp lệ.');
  }
  const u16Out = wasmU16(core, core.scan_review_u16_output(), outLen);
  return decodeWasmU16(u16Out);
}

function numOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function marshalProfile(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  let regionField: unknown;
  if (record.region !== undefined) {
    if (record.region && typeof record.region === 'object' && !Array.isArray(record.region)) {
      const box = record.region as Record<string, unknown>;
      regionField = {
        left: numOrNull(box.left),
        top: numOrNull(box.top),
        right: numOrNull(box.right),
        bottom: numOrNull(box.bottom),
      };
    } else {
      regionField = false;
    }
  }
  return {
    name: typeof record.name === 'string' ? record.name : null,
    mode: typeof record.mode === 'string' ? record.mode : null,
    lang: typeof record.lang === 'string' ? record.lang : null,
    hd: typeof record.hd === 'boolean' ? record.hd : null,
    crop: typeof record.crop === 'boolean' ? record.crop : null,
    ...(record.region !== undefined ? { region: regionField } : {}),
  };
}

function runCleanProfiles(items: readonly unknown[], writeMode: boolean): string | null {
  const core = requireReaderCore();
  const payload = JSON.stringify(items.map(marshalProfile));
  const ptr = core.scan_review_u16_input(payload.length);
  writeWasmU16(wasmU16(core, ptr, payload.length), 0, payload);
  const outLen = core.scan_clean_profiles(payload.length, writeMode ? 1 : 0);
  if (isSentinel(outLen)) {
    throw new Error('Dữ liệu hồ sơ quét không hợp lệ.');
  }
  if (writeMode && outLen === 0) return null;
  return decodeWasmU16(wasmU16(core, core.scan_review_u16_output(), outLen));
}

export function readProfiles(): ScanProfile[] {
  try {
    const data = JSON.parse(globalThis.localStorage?.getItem(PROFILE_KEY) || '[]');
    if (Array.isArray(data)) {
      const cleaned = runCleanProfiles(data.slice(0, 32), false);
      return cleaned ? (JSON.parse(cleaned) as ScanProfile[]) : [];
    }
  } catch { /* private browsing, unavailable storage or an unreadable record */ }
  return [];
}

export function writeProfiles(profiles: ScanProfile[]): boolean {
  const cleaned = runCleanProfiles(profiles, true);
  if (cleaned === null) return false;
  try {
    globalThis.localStorage.setItem(PROFILE_KEY, cleaned);
    return true;
  } catch {
    return false;
  }
}
