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
  page_crop_scale(x: number, y: number, w: number, h: number, src_w: number, src_h: number, sample_w: number, sample_h: number): WasmPtr;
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

  live_luma_grid(width: number, height: number): number;
  live_dhash64(width: number, height: number): number;
  live_hamming64(): number;
  live_frame_diff(len: number): number;
  live_is_blank(len: number): number;
  live_auto_crop(width: number, height: number): WasmPtr;
  live_capture_crop(video_w: number, video_h: number, trim_margins: number, has_custom: number, has_auto: number): WasmPtr;
  live_strip_overlap(width: number): number;
  live_zoom_step(current: number, step: number, wrap: number, len: number): number;

  backup_b64url_encode(): number;
  backup_b64url_decode(): number;
  archive_parse_footer(archive_size: number): number;
  archive_parse_header(offset: number, directory: number): number;
  archive_rebase_tails(count: number): number;
}

export const ReaderJsonOp = {
  BUBBLE_TAP_REGION: 1,
  SEARCH_NORMALIZE: 2,
  SEARCH_SUGGESTIONS: 3,
  SEARCH_CORRECT_QUERY: 4,
  SEARCH_RELAXED_TERMS: 5,
  SEARCH_DAMERAU: 6,
  LIVE_PARSE_CROP: 7,
  LIVE_FILTER_CLIPPED: 8,
  QUEUE_NORMALIZE_PRICING: 9,
  QUEUE_ESTIMATE_COST: 10,
  QUEUE_VALIDATE_APPROVAL: 11,
  QUEUE_CHAPTER_ID: 12,
  QUEUE_IS_QUEUEABLE: 13,
  QUEUE_RESTORE: 14,
  LIBRARY_INDEX_CACHE: 15,
  LIBRARY_COLLECT: 16,
  LIBRARY_IN_SHELF: 17,
  LIBRARY_MATCHES_SEARCH: 18,
  PERSONAL_VALID_ID: 19,
  PERSONAL_CLEAN_LABEL: 20,
  PERSONAL_CHAPTER_NUMBER: 21,
  PERSONAL_PARSE_LABELS: 22,
  PERSONAL_SERIES_KEY: 23,
  PERSONAL_SEARCH_KEY: 24,
  PERSONAL_COLLECT: 25,
  PERSONAL_NEXT_NUMBER: 26,
  PERSONAL_INFERRED_NUMBER: 27,
  BACKUP_BUILD_HISTORY: 28,
  BACKUP_PARSE_PAYLOAD: 29,
  ARCHIVE_VALIDATE_FILENAME: 30,
} as const;

export type ReaderJsonOpCode = keyof ReaderJsonContract;

export interface ReaderJsonContract {
  1: { req: BubbleTapRegionRequest; res: RawBox | null };
  2: { req: string; res: string };
  3: { req: { query: string; limit: number }; res: unknown };
  4: { req: string; res: unknown };
  5: { req: string; res: string[] };
  6: { req: { a: string; b: string }; res: number };
  7: { req: string; res: { x: number; y: number; w: number; h: number } | null };
  8: { req: { regions: ReadonlyArray<{ kind: string; source: RawBox; balloon?: RawBox }>; sfxMode: string }; res: boolean[] };
  9: { req: unknown; res: unknown };
  10: { req: { pages: number; pricing: unknown }; res: number | null };
  11: { req: { settings: unknown; chapters: number; pages: number }; res: boolean };
  12: { req: { manga: string; chapter: string }; res: string };
  13: { req: unknown; res: boolean };
  14: { req: string | null; res: unknown[] };
  15: { req: { sources: unknown[]; pageKeys: unknown[] }; res: { sources: string[]; variants: Record<string, string[]>; translated: Record<string, number> } };
  16: { req: { history: readonly unknown[]; follows: readonly unknown[]; preferences: readonly unknown[]; cache?: unknown }; res: unknown[] };
  17: { req: { series: unknown; shelf: string; now: number }; res: boolean };
  18: { req: { series: unknown; query: string }; res: boolean };
  19: { req: string; res: boolean };
  20: { req: string; res: string | null };
  21: { req: string; res: string | null };
  22: { req: string | null; res: Record<string, unknown> };
  23: { req: string; res: string };
  24: { req: string; res: string };
  25: { req: { records: readonly unknown[]; labels: Record<string, unknown> }; res: unknown[] };
  26: { req: ReadonlyArray<number | null>; res: string };
  27: { req: string; res: number | null };
  28: { req: { records: readonly unknown[]; now: number }; res: unknown[] };
  29: { req: { raw: string; now: number }; res: { kind: 'ok'; payload: unknown } | { kind: 'err'; error: string } };
  30: { req: { number: number; filename: string }; res: string | null };
}
