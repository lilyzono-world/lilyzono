import { type TargetLanguage } from './domain.js';
import { type WasmCore, type WasmPtr, wasmMemory, wasmU8 } from './wasm.js';

export interface EditorRulesExports {
  native_ocr_f64_input(len: number): WasmPtr;
  native_ocr_lens_input(len: number): WasmPtr;
  native_ocr_u16_input(len: number): WasmPtr;
  native_ocr_assign(nDetected: number, nRegions: number, rtl: number, lang: number): number;
  native_ocr_lens_output(): WasmPtr;
  native_ocr_u16_output(): WasmPtr;
}

export interface FontNamesExports {
  font_names_u8_input(len: number): WasmPtr;
  font_names_u16_input(len: number): WasmPtr;
  font_names_u16_output(): WasmPtr;
  font_names(fontLen: number, fileUnits: number): number;
}

export interface ScanReviewExports {
  scan_review_f64_input(len: number): WasmPtr;
  scan_review_u8_input(len: number): WasmPtr;
  scan_review_u32_input(len: number): WasmPtr;
  scan_review_u16_input(len: number): WasmPtr;
  scan_review_f64_output(): WasmPtr;
  scan_review_u16_output(): WasmPtr;
  scan_valid_region(left: number, top: number, right: number, bottom: number): number;
  scan_drag_region(x1: number, y1: number, x2: number, y2: number): number;
  scan_bounds_calc(
    width: number,
    height: number,
    hasRegion: number,
    left: number,
    top: number,
    right: number,
    bottom: number,
  ): void;
  scan_review_run(
    nFrames: number,
    modeCode: number,
    hasRegion: number,
    rl: number,
    rt: number,
    rr: number,
    rb: number,
    individual: number,
  ): number;
  scan_profile_name(len: number): number;
  scan_clean_profiles(len: number, writeMode: number): number;
}

export const wasmU16 = (core: WasmCore, ptr: number, len: number): Uint16Array<ArrayBuffer> =>
  new Uint16Array(wasmMemory(core), ptr, len);

export function writeWasmU16(target: Uint16Array, offset: number, text: string): number {
  for (let i = 0; i < text.length; i++) {
    target[offset + i] = text.charCodeAt(i);
  }
  return offset + text.length;
}

export function decodeWasmU16(units: Uint16Array): string {
  if (!units.length) return '';
  let out = '';
  for (let i = 0; i < units.length; i += 8192) {
    out += String.fromCharCode(...units.subarray(i, Math.min(units.length, i + 8192)));
  }
  return out;
}

export function fontNames(
  core: WasmCore & FontNamesExports,
  bytes: ArrayBuffer,
  filename: string,
): { postscript: string; family: string } {
  const src = new Uint8Array(bytes);
  const u8Ptr = core.font_names_u8_input(src.byteLength);
  const u16Ptr = core.font_names_u16_input(filename.length);
  wasmU8(core, u8Ptr, src.byteLength).set(src);
  writeWasmU16(wasmU16(core, u16Ptr, filename.length), 0, filename);
  const total = core.font_names(src.byteLength, filename.length);
  if (total < 0 || total === 0xffff_ffff || total < 1) {
    throw new Error('WASM font_names failed');
  }
  const out = wasmU16(core, core.font_names_u16_output(), total);
  const psLen = out[0];
  if (1 + psLen > total) {
    throw new Error('WASM font_names returned invalid layout');
  }
  return {
    postscript: decodeWasmU16(out.subarray(1, 1 + psLen)),
    family: decodeWasmU16(out.subarray(1 + psLen)),
  };
}
