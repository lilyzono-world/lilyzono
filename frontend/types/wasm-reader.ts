import type { RawBox } from './domain.js';
import type { WasmPtr } from './wasm.js';

export interface BubbleTapRegionRequest {
  around: RawBox;
  point: { x: number; y: number };
  regions: ReadonlyArray<{ source: RawBox; balloon?: RawBox }>;
}

export interface ReaderCoreExports {
  readonly memory: WebAssembly.Memory;
  prepare_json(len: number): WasmPtr;
  json_pointer(): WasmPtr;
  reader_json(operation: number): number;
  reader_abi_version(): number;

  reader_u8_input(len: number): WasmPtr;
  reader_u8_input_b(len: number): WasmPtr;
  reader_u8_output(): WasmPtr;
  reader_i32_input(len: number): WasmPtr;
  reader_i32_output(): WasmPtr;
  reader_f32_input(len: number): WasmPtr;
  reader_f32_output(): WasmPtr;
  reader_f64_input(len: number): WasmPtr;
  reader_f64_output(): WasmPtr;

  qr_encode(): number;
  page_crop_detect(w: number, h: number): number;
  video_crop_measure(w: number, h: number): WasmPtr;
  video_crop_vote(count: number): number;

  enhance_fits(w: number, h: number, scale: number): number;
  enhance_check_header(total_size: number): number;
  enhance_strips(w: number, h: number, scale: number): number;
  enhance_recover(w: number, h: number, scale: number, denoise: number, sharpen: number, tones: number): number;
  enhance_predict(): WasmPtr;

  scan_is_empty(): number;
  scan_same(): number;
  scan_sharpness(): number;
  scan_overlap(): number;
  seam_precise_overlap(estimate: number): number;
  seam_row_costs(): number;
  seam_strip_break(): number;

  bubble_image_rect_calc(bl: number, bt: number, bw: number, bh: number, nw: number, nh: number): number;
  bubble_point_calc(rl: number, rt: number, rw: number, rh: number, x: number, y: number, clamp: number): number;
  bubble_rect_between_calc(ax: number, ay: number, bx: number, by: number): WasmPtr;
  bubble_tap_window_calc(px: number, py: number, rw: number, rh: number): WasmPtr;
  bubble_is_crop(left: number, top: number, right: number, bottom: number, width: number, height: number): number;

  layer_placement_calc(angle: number, width: number, height: number, ink_w: number, ink_h: number, left: number, top: number): WasmPtr;
  layer_bounds_calc(a: number, b: number, c: number, d: number, e: number, f: number, ink_w: number, ink_h: number, page_w: number, page_h: number): WasmPtr;
  layer_type_matrix_calc(orig_left: number, orig_top: number): WasmPtr;
  layer_font_size(height: number, has_text: number): number;
  layer_hex_rgb(): number;
  layer_paint_segment_bounds(fx: number, fy: number, tx: number, ty: number, radius: number, w: number, h: number): number;
  layer_paint_selection_bounds(w: number, h: number): number;
}

export const ReaderJsonOp = {
  BUBBLE_TAP_REGION: 1,
} as const;

export type ReaderJsonOpCode = keyof ReaderJsonContract;

export interface ReaderJsonContract {
  1: {
    req: BubbleTapRegionRequest;
    res: RawBox | null;
  };
}
