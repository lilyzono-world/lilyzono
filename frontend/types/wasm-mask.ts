import type { WasmBool, WasmPtr } from './wasm.js';

export interface MaskWasmExports {
  mask_prepare_rgba(pixels: number): WasmPtr;
  mask_prepare_alt_rgba(pixels: number): WasmPtr;
  mask_prepare_alpha(pixels: number): WasmPtr;
  mask_prepare_f64(len: number): WasmPtr;
  mask_f64_output(): WasmPtr;
  mask_flat_live_balloon_rects(
    left: number,
    top: number,
    right: number,
    bottom: number,
    canvasWidth: number,
    canvasHeight: number,
  ): WasmBool;
  mask_flat_live_balloon_color(pixels: number): number;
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
  mask_line_continuation_bounds(
    canvasWidth: number,
    canvasHeight: number,
    left: number,
    top: number,
    right: number,
    bottom: number,
  ): WasmBool;
  mask_line_continuation_prepare(
    width: number,
    height: number,
    boxLeft: number,
    boxTop: number,
    boxRight: number,
    boxBottom: number,
  ): number;
  mask_line_continuation_apply(): WasmPtr;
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
