import type { RawBox } from './domain.js';
import type { WasmBool, WasmPtr } from './wasm.js';
import type { QualityPage, QualityReport } from '../local-typeset/quality-check.js';

export interface CleanupCoreExports {
  cleanup_prepare_rgba(pixels: number): WasmPtr;
  cleanup_rgba_ptr(): WasmPtr;
  cleanup_prepare_alt_rgba(pixels: number): WasmPtr;
  cleanup_prepare_mask(pixels: number): WasmPtr;
  cleanup_mask_ptr(): WasmPtr;
  cleanup_prepare_extra_mask(pixels: number): WasmPtr;
  cleanup_extra_mask_ptr(): WasmPtr;
  cleanup_prepare_f32(len: number): WasmPtr;
  cleanup_prepare_f32_alt(len: number): WasmPtr;
  cleanup_prepare_f64(len: number): WasmPtr;
  cleanup_u32_ptr(): WasmPtr;
  cleanup_f32_ptr(): WasmPtr;
  cleanup_f64_ptr(): WasmPtr;
  cleanup_restore_parallel_lines(
    width: number,
    height: number,
    box_left: number,
    box_top: number,
    box_right: number,
    box_bottom: number,
  ): WasmPtr;
  cleanup_flat_live_balloon_color(pixels: number): number;
  cleanup_white_dialogue_ink_mask(
    width: number,
    height: number,
    left: number,
    top: number,
    right: number,
    bottom: number,
  ): WasmPtr;
  cleanup_boxes_overlap(
    a_left: number,
    a_top: number,
    a_right: number,
    a_bottom: number,
    b_left: number,
    b_top: number,
    b_right: number,
    b_bottom: number,
    margin: number,
  ): WasmBool;
  cleanup_split_glyph_columns(
    stride: number,
    left: number,
    top: number,
    right: number,
    bottom: number,
  ): number;
  cleanup_detected_glyph_blocks(
    blocks_len: number,
    sx: number,
    sy: number,
    claimed_count: number,
    image_width: number,
    image_height: number,
    limit: number,
  ): number;
  cleanup_matching_glyph_block(
    blocks_count: number,
    left: number,
    top: number,
    right: number,
    bottom: number,
  ): number;
  cleanup_horizontal_glyph_lines(
    canvas_width: number,
    canvas_height: number,
    sx: number,
    sy: number,
    left: number,
    top: number,
    right: number,
    bottom: number,
  ): number;
  cleanup_merge_glyph_tile(
    t_w: number,
    t_h: number,
    out_w: number,
    out_h: number,
    tile_top: number,
    tile_height: number,
    image_height: number,
  ): WasmBool;
  cleanup_scene_coverage(
    a_left: number,
    a_top: number,
    a_right: number,
    a_bottom: number,
    b_left: number,
    b_top: number,
    b_right: number,
    b_bottom: number,
  ): number;
  cleanup_scene_overlap(
    a_left: number,
    a_top: number,
    a_right: number,
    a_bottom: number,
    b_left: number,
    b_top: number,
    b_right: number,
    b_bottom: number,
  ): number;
  cleanup_directional_mask_bounds(
    left: number,
    top: number,
    right: number,
    bottom: number,
    image_width: number,
    image_height: number,
    grow: number,
  ): WasmPtr;
  cleanup_decode_scene_proposals(
    anchors: number,
    view_x: number,
    view_y: number,
    view_left: number,
    view_top: number,
    sx: number,
    sy: number,
    width: number,
    height: number,
  ): number;
  cleanup_project_prototype_samples(
    width: number,
    height: number,
    weights_len: number,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
  ): WasmPtr;
  cleanup_build_scene_seed(
    bw: number,
    bh: number,
    box_left: number,
    box_top: number,
    seed_left: number,
    seed_top: number,
    seed_right: number,
    seed_bottom: number,
  ): WasmPtr;
  cleanup_prepare_bytes(len: number): WasmPtr;
  cleanup_masks_agree(pixels: number): WasmBool;
  cleanup_residual_improved(pixels: number, confirmed: number): WasmBool;
  cleanup_white_paper_covered(pixels: number): WasmBool;
}

export const CleanupJsonOp = {
  REDRAW_INPUT_SIZE: 40,
  REDRAW_WINDOWS: 41,
  COMPACT_REDRAW_WINDOWS: 42,
  WIDE_CONTEXT_REDRAW_WINDOWS: 43,
  WIDER_REDRAW_WINDOW: 44,
  FULL_REDRAW_WINDOW: 45,
  CONTEXTUAL_REDRAW_WINDOW: 46,
  MERGE_SCENE_CANDIDATES: 47,
  OVERLAPS_EXISTING_TEXT: 48,
  FRAGMENT_OF_UNVERIFIED_CAPTION: 49,
  RECOVERED_ENTRY_INDEX: 50,
  CHECK_PROJECT_QUALITY: 51,
  EDITOR_ISSUE_POSITIONS: 52,
  HAS_VISIBLE_TRANSLATION: 53,
} as const;

export type CleanupJsonOpCode = (typeof CleanupJsonOp)[keyof typeof CleanupJsonOp];

interface RedrawRegionPayload {
  box: RawBox;
  panel?: RawBox | null;
}

interface RedrawWindowPlanPayload {
  box: RawBox;
  panelIndex: number | null;
  regions: Array<{ regionIndex: number; box: RawBox }>;
}

interface WindowUpdatePayload {
  box: RawBox;
  panel?: RawBox | null;
  regions: RawBox[];
  width: number;
  height: number;
}

interface ExistingEntryPayload {
  index: number;
  source: RawBox;
  kind?: string;
  preserveCaption?: boolean;
}

export interface CleanupJsonContract {
  40: {
    req: { box: RawBox; fixed: boolean };
    res: { width: number; height: number };
  };
  41: {
    req: { regions: RedrawRegionPayload[]; width: number; height: number; pack: boolean };
    res: RedrawWindowPlanPayload[];
  };
  42: {
    req: { regions: RedrawRegionPayload[]; width: number; height: number };
    res: RedrawWindowPlanPayload[];
  };
  43: {
    req: { regions: RedrawRegionPayload[]; width: number; height: number; context: number };
    res: RedrawWindowPlanPayload[];
  };
  44: {
    req: WindowUpdatePayload;
    res: RawBox | null;
  };
  45: {
    req: WindowUpdatePayload;
    res: RawBox | null;
  };
  46: {
    req: WindowUpdatePayload;
    res: RawBox;
  };
  47: {
    req: {
      candidates: Array<{
        source: RawBox;
        score: number;
        cellSpan: number;
        stretch: boolean;
        protoId: number;
        inverse?: boolean;
      }>;
    };
    res: Array<{
      weightIndex: number;
      score: number;
      corroborated: boolean;
      inverse: boolean;
    }>;
  };
  48: {
    req: { source: RawBox; existing: ReadonlyArray<ExistingEntryPayload>; rejected: number[] };
    res: boolean;
  };
  49: {
    req: { source: RawBox; sfx?: boolean; existing: ReadonlyArray<ExistingEntryPayload>; rejected: number[] };
    res: boolean;
  };
  50: {
    req: { source: RawBox; nearest?: { index: number; source: RawBox } | null };
    res: number | null;
  };
  51: {
    req: { pages: readonly QualityPage[]; glossary: string };
    res: QualityReport;
  };
  52: {
    req: {
      entries: ReadonlyArray<{
        id?: string;
        kind: string;
        ja: string;
        translation: string;
        source: RawBox;
      }>;
      rendered: ReadonlyArray<{
        id?: string;
        kind: string;
        ja: string;
        translation: string;
        source: RawBox;
      }>;
      refMatches: number[];
      oneBased: readonly number[];
    };
    res: number[];
  };
  53: {
    req: {
      entries: ReadonlyArray<{
        visible?: boolean;
        translation?: string;
      }>;
    };
    res: boolean;
  };
}
