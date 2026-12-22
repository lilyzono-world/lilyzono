import type { WasmBool, WasmPtr } from './wasm.js';

export interface MaskWasmExports {
  mask_prepare_rgba(pixels: number): WasmPtr;
  mask_prepare_alpha(pixels: number): WasmPtr;
  mask_prepare_f64(len: number): WasmPtr;
  mask_f64_output(): WasmPtr;
  mask_white_dialogue_bounds_ok(
    byteLen: number,
    width: number,
    height: number,
    left: number,
    top: number,
    right: number,
    bottom: number,
  ): WasmBool;
  mask_white_dialogue_ink_mask(
    width: number,
    height: number,
    left: number,
    top: number,
    right: number,
    bottom: number,
  ): WasmPtr;
  mask_stroke_patches(count: number, width: number, height: number): number;
  mask_redraw_strokes(
    width: number,
    height: number,
    left: number,
    top: number,
    right: number,
    bottom: number,
  ): WasmPtr;
  mask_strokes_cover(left: number, top: number, right: number, bottom: number): WasmBool;
  mask_isolated_scene_ink_fits(width: number, height: number): WasmBool;
  mask_glyph_scaled_size(width: number, height: number): WasmPtr;
  mask_glyph_merged_size(width: number, height: number): WasmPtr;
  mask_unclaimed_clear_rects(count: number, sx: number, sy: number): number;
  mask_tighten_patch_plan(
    left: number,
    top: number,
    right: number,
    bottom: number,
    canvasWidth: number,
    canvasHeight: number,
    tightenArtwork: boolean | number,
  ): WasmBool;
}
