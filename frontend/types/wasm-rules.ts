import { type WasmCore, type WasmPtr, wasmMemory } from './wasm.js';

export interface EditorRulesExports {
  native_ocr_f64_input(len: number): WasmPtr;
  native_ocr_lens_input(len: number): WasmPtr;
  native_ocr_u16_input(len: number): WasmPtr;
  native_ocr_assign(nDetected: number, nRegions: number, rtl: number, lang: number): number;
  native_ocr_lens_output(): WasmPtr;
  native_ocr_u16_output(): WasmPtr;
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
