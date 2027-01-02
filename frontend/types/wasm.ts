import type {
  DetectedLayoutEntry,
  DialogueEntry,
  FontRole,
  NormalizedBox,
  PsdExportLayer,
  PsdTextData,
  TargetLanguage,
  TextAlign,
} from './domain.js';
import type { LetteringCoreExports, LetteringJsonContract, LetteringJsonOpCode } from './wasm-lettering.js';
import type { MaskWasmExports } from './wasm-mask.js';
import type { PdfWasmExports } from './wasm-pdf.js';
import type { ProjectCoreExports, ProjectJsonContract, ProjectJsonOpCode } from './wasm-project.js';
import type { QualityJsonContract, QualityJsonOpCode } from './wasm-quality.js';
import type { RequestJsonContract, RequestJsonOp } from './wasm-request.js';
import type {
  EditorRulesExports,
  FontNamesExports,
} from './wasm-rules.js';
import type { TranslationJsonContract, TranslationJsonOpCode } from './wasm-translation.js';

export type WasmPtr = number;
export type WasmBool = number;

export interface EditorCoreExports
  extends PdfWasmExports,
    MaskWasmExports,
    LetteringCoreExports,
    ProjectCoreExports,
    EditorRulesExports,
    FontNamesExports {
  readonly memory: WebAssembly.Memory;
  highres_page_input(pixels: number): WasmPtr;
  highres_page_rgb(): WasmPtr;
  highres_input_band(width: number, height: number, side: number, first: number, count: number): WasmPtr;
  highres_layout_input(): WasmPtr;
  highres_layout_plan(width: number, height: number): number;
  highres_layout_queries(): WasmPtr;
  highres_layout_mask_input(): WasmPtr;
  highres_layout_project(query: number): WasmBool;
  highres_layout_finish(rtl: boolean): number;
  highres_layout_meta(): WasmPtr;
  highres_layout_masks(): WasmPtr;
  highres_release(): void;

  // JSON & script parsing
  prepare_json(len: number): WasmPtr;
  json_pointer(): WasmPtr;
  page_json(operation: number): number;
  parse_script(format: number): number;

  // Cleanup & imaging
  cleanup_balloon(w: number, h: number, l: number, t: number, r: number, b: number): WasmPtr;
  white_balloon_fill(
    width: number,
    height: number,
    left: number,
    top: number,
    right: number,
    bottom: number,
    enclosed: boolean | number,
  ): WasmPtr;
  dark_balloon_fill(
    width: number,
    height: number,
    left: number,
    top: number,
    right: number,
    bottom: number,
  ): WasmPtr;
  white_margin_fill(
    width: number,
    height: number,
    left: number,
    top: number,
    right: number,
    bottom: number,
    edge: number,
  ): WasmPtr;
  scene_outline(
    width: number,
    height: number,
    left: number,
    top: number,
    right: number,
    bottom: number,
  ): WasmBool;
  prepare_rgba(pixels: number): WasmPtr;
  image_tensor(width: number, left: number, top: number, right: number, bottom: number): WasmPtr;
  prepare_image_mask(pixels: number): WasmPtr;
  live_displacement(w: number, h: number): number;
  live_columns(): number;
  live_changes(w: number, h: number): number;
  live_changes_output(): WasmPtr;
  picture_header(w: number, h: number): WasmPtr;
  picture_header_length(): number;
  live_paper(w: number, h: number, l: number, t: number, r: number, b: number): WasmBool;
  paper_patch(w: number, h: number, l: number, t: number, r: number, b: number): number;
  paper_patch_output(): WasmPtr;
  masked_image_tensor(): WasmPtr;
  mask_dilate(width: number, height: number, radius: number): WasmPtr;
  mask_resize_selection(width: number, height: number, radius: number, grow: boolean): WasmPtr;
  mask_guard_borders(width: number, height: number): WasmPtr;
  mask_halo_dilation(width: number, height: number, base: number, extra: number): WasmPtr;
  studio_printed_cell(width: number, height: number, left: number, top: number, right: number, bottom: number): number;
  mask_for_repair(width: number, height: number, radius: number): WasmPtr;
  balloon_paper(width: number, height: number, balloon: boolean | number): WasmPtr;
  balloon_paper_covers(): WasmBool;
  balloon_outline(width: number, height: number): WasmPtr;
  mask_cover_outline(width: number, height: number, reach: number): WasmPtr;
  telea_smooth_boundary(width: number, height: number, maxGrad: number): WasmBool;
  telea_fill(width: number, height: number, radius: number): WasmPtr;
  strip_begin(width: number, height: number): WasmBool;
  strip_rows(): WasmBool;
  strip_cuts(): number;
  vertical_bands(width: number, height: number, maxSide: number): number;
  vertical_bands_ptr(): WasmPtr;
  mask_regions(width: number, height: number, cellSize: number): number;
  prepare_mask_boxes(count: number): WasmPtr;
  split_mask_boxes(maxSpan: number, overlap: number): number;
  mask_boxes_ptr(): WasmPtr;
  mask_feather(width: number, height: number, radius: number): WasmPtr;
  prepare_numbers(len: number): WasmPtr;
  numbers_ptr(): WasmPtr;
  mask_ink_bounds(width: number, height: number, left: number, top: number): WasmBool;
  mask_selection(width: number, height: number): WasmPtr;
  mask_tone_probes(width: number, height: number, pieces: number): number;
  trim_free_text(index: number, left: number, top: number, right: number, bottom: number): WasmBool;
  glyph_output(): WasmPtr;
  prepare_glyph_mask(width: number, height: number): WasmPtr;
  prepare_glyph_boxes(count: number): WasmPtr;
  prepare_glyph_blocks(count: number): WasmPtr;
  glyph_window(left: number, top: number, right: number, bottom: number, sx: number, sy: number, freeText: boolean): WasmBool;
  glyph_lines(left: number, top: number, right: number, bottom: number, sx: number, sy: number): number;
  glyph_columns(left: number, top: number, right: number, bottom: number): number;
  glyph_candidate(left: number, top: number, right: number, bottom: number, split: boolean, sx: number, sy: number, pageWidth: number, pageHeight: number): void;
  glyph_region_box(left: number, top: number, right: number, bottom: number, sx: number, sy: number, pageWidth: number, pageHeight: number, rim: number): void;
  glyph_block_proposals(sx: number, sy: number, pageWidth: number, pageHeight: number, limit: number): number;
  glyph_matching_block(left: number, top: number, right: number, bottom: number): number;
  glyph_atlas_slots(): number;
  glyph_caption_crops(left: number, top: number, right: number, bottom: number, pageWidth: number, pageHeight: number): number;
  glyph_merge_begin(width: number, height: number): void;
  prepare_glyph_band(width: number, height: number): WasmPtr;
  glyph_band_seeds(): WasmPtr;
  glyph_merge_band(top: number, span: number, pageHeight: number): WasmBool;
  glyph_merged(): WasmPtr;
  glyph_merged_seeds(): WasmPtr;
  trim_mask(width: number, height: number, coreRadius: number, tighten: boolean): WasmPtr;
  trim_bounds_ptr(): WasmPtr;
  scene_output(): WasmPtr;
  prepare_scene_input(len: number): WasmPtr;
  prepare_scene_model_output(len: number): WasmPtr;
  prepare_scene_prototype(width: number, height: number): WasmPtr;
  prepare_scene_weights(): WasmPtr;
  scene_spread(width: number, height: number, overlapRatio: number, minOverlap: number): number;
  scene_view(cropWidth: number, cropHeight: number, side: number, stretch: boolean): void;
  scene_proposals(channels: number, anchors: number, x: number, y: number, left: number, top: number, side: number, sx: number, sy: number, pageWidth: number, pageHeight: number): number;
  scene_clear_of_seam(sliceLeft: number, sliceWidth: number, pageWidth: number): number;
  scene_join(): number;
  scene_zoom_crop(left: number, top: number, right: number, bottom: number, pageWidth: number, pageHeight: number): void;
  scene_zoom_match(left: number, top: number, right: number, bottom: number): number;
  scene_mask(left: number, top: number, right: number, bottom: number, pageWidth: number, pageHeight: number, x: number, y: number, originLeft: number, originTop: number, side: number, sx: number, sy: number): WasmPtr;
  prepare_scene_seed(): WasmPtr;
  scene_seed(grow: number): WasmPtr;
  scene_expanded(): WasmPtr;
  scene_covered_by_existing(left: number, top: number, right: number, bottom: number): WasmBool;
  scene_fragment_of_rejected(left: number, top: number, right: number, bottom: number, sfx: boolean): WasmBool;
  scene_nearest_existing(left: number, top: number, right: number, bottom: number): number;
  scene_recovered_entry(left: number, top: number, right: number, bottom: number, nearest: number): number;
  scene_any_overlap(left: number, top: number, right: number, bottom: number, threshold: number): WasmBool;
  scene_worth_reading(score: number, inverse: boolean): WasmBool;
  scene_wants_closer_look(left: number, top: number, right: number, bottom: number, score: number, sfx: boolean, inverse: boolean, pageWidth: number, pageHeight: number): WasmBool;
  /** Writes four flags: worth reading, dark and white ink together, isolated ink, padded ink. */
  scene_readings(left: number, top: number, right: number, bottom: number, support: number, matched: boolean, sfx: boolean): void;
  /** Boxes in through prepare_scene_input, the window out through scene_output. */
  text_marks_probe(pageWidth: number, pageHeight: number): WasmBool;
  keylines_probe(pageWidth: number, pageHeight: number): WasmBool;
  background_bands_probe(pageWidth: number, pageHeight: number): WasmBool;
  outline_probe(left: number, top: number, right: number, bottom: number, pageWidth: number, pageHeight: number): number;
  strip_chunks(left: number, top: number, right: number, bottom: number): number;
  scene_strokes_fit(width: number, height: number): WasmBool;
  white_letters_fit(width: number, height: number): WasmBool;
  line_probes(left: number, top: number, right: number, bottom: number, pageWidth: number, pageHeight: number): number;
  line_probe_matches(index: number): WasmBool;
  reading_order_insert(kept: number, rtl: boolean): void;
  /** The scan's boxes, then the user's own; writes which of the latter it did not find. */
  boxes_not_found(found: number): number;
  prepare_scene_masks(len: number): WasmPtr;
  scene_masks_agree(len: number): WasmBool;
  scene_widened(left: number, top: number, right: number, bottom: number, pageWidth: number, pageHeight: number): void;
  scene_caption_crop(left: number, top: number, right: number, bottom: number, pageWidth: number, pageHeight: number): WasmBool;
  scene_within(il: number, it: number, ir: number, ib: number, ol: number, ot: number, or: number, ob: number): void;
  scene_effect_probe(left: number, top: number, right: number, bottom: number, boxLeft: number, boxTop: number, boxRight: number, boxBottom: number, pageWidth: number, pageHeight: number): void;
  scene_effect_tail(left: number, top: number, right: number, bottom: number, pageWidth: number, pageHeight: number): WasmBool;
  scene_union(al: number, at: number, ar: number, ab: number, bl: number, bt: number, br: number, bb: number): void;
  prepare_redraw_regions(count: number): WasmPtr;
  redraw_output(): WasmPtr;
  redraw_windows(kind: number, width: number, height: number, option: number): number;
  redraw_full_window(width: number, height: number, left: number, top: number, right: number, bottom: number): WasmBool;
  redraw_context_window(width: number, height: number): WasmBool;
  redraw_input_size(left: number, top: number, right: number, bottom: number, fixed: boolean): WasmPtr;
  paper_fill(width: number, height: number, tolerance: number): WasmPtr;
  separate_flat_ink(width: number, height: number): WasmPtr;
  screentone_fill(width: number, height: number): WasmPtr;
  balloon_fill(
    width: number,
    height: number,
    left: number,
    top: number,
    right: number,
    bottom: number,
    smooth_paper: boolean | number,
  ): WasmPtr;
  isolated_balloon_fill(
    width: number,
    height: number,
    l: number,
    t: number,
    r: number,
    b: number,
  ): WasmPtr;
  isolated_scene_ink(width: number, height: number): WasmPtr;
  tight_scene_mask(width: number, height: number, core_radius: number, halo_radius: number): WasmPtr;
  finish_inpaint(width: number, height: number): WasmPtr;
  binary_alpha(): WasmPtr;
  complete_outlined_glyphs(width: number, height: number): WasmPtr;
  prepare_model_output(pixels: number): WasmPtr;
  glyph_mask(width: number, height: number, stride: number): WasmPtr;
  project_cleanup(pixels: number): WasmPtr;
  printed_ink_mask(width: number, height: number, kind: number): WasmPtr;
  supported_caption_alpha(pixels: number): WasmPtr;
  include_caption_ellipses(
    width: number,
    height: number,
    left: number,
    top: number,
    right: number,
    bottom: number,
  ): WasmPtr;
  include_isolated_text_marks(
    width: number,
    height: number,
    src_x0: number,
    src_y0: number,
    src_x1: number,
    src_y1: number,
    light_ink: boolean | number,
  ): WasmPtr;
  complete_scene_strokes(
    width: number,
    height: number,
    rel_left: number,
    rel_top: number,
    rel_right: number,
    rel_bottom: number,
    minimum_coverage: number,
  ): WasmPtr;
  white_letter_mask(width: number, height: number, has_anchor: boolean | number): WasmPtr;
  complete_letter_keylines(
    width: number,
    height: number,
    rel_left: number,
    rel_top: number,
    rel_right: number,
    rel_bottom: number,
  ): WasmPtr;
  continue_background_bands(width: number, height: number): WasmPtr;
  seam_error(width: number, height: number): number;
  image_rgba_ptr(): WasmPtr;
  image_mask_ptr(): WasmPtr;
  prepare_mask_bytes(len: number): WasmPtr;
  retained_ink(width: number, height: number, skipped: boolean | number): number;
  white_ink_threshold(pixels: number): WasmPtr;
  confirmed_mask(width: number, height: number, has_support: boolean | number): number;
  residual_improved(area: number, confirmed: number): WasmBool;
  review_white_paper_covered(area: number): WasmBool;
  has_painted_alpha(area: number): WasmBool;
  review_budget_allows(startedAt: number, now: number, milliseconds: number): WasmBool;
  review_budget_redraw_time(area: number, perPixel: number): number;
  review_budget_record(perPixel: number, area: number, ms: number): number;
  review_crop_box(
    left: number,
    top: number,
    right: number,
    bottom: number,
    pageW: number,
    pageH: number,
  ): WasmBool;
  prepare_review_counts(len: number): WasmPtr;
  review_select_residuals(): number;
  review_output(): WasmPtr;
  prepare_boundaries_input(len: number): WasmPtr;
  boundaries_output(): WasmPtr;
  cleanup_mask_bounds(pointCount: number): WasmBool;
  cleanup_box_contains(
    al: number,
    at: number,
    ar: number,
    ab: number,
    bl: number,
    bt: number,
    br: number,
    bb: number,
  ): WasmBool;
  cleanup_panel_probe_size(width: number, height: number): WasmPtr;
  cleanup_detect_panel(
    probeW: number,
    probeH: number,
    pageW: number,
    pageH: number,
    left: number,
    top: number,
    right: number,
    bottom: number,
  ): WasmBool;
  cleanup_balloon_patch(
    sl: number,
    st: number,
    sr: number,
    sb: number,
    bl: number,
    bt: number,
    br: number,
    bb: number,
    pageW: number,
    pageH: number,
  ): WasmBool;
  cleanup_group_clip_plan(
    groupCount: number,
    index: number,
    boxL: number,
    boxT: number,
    boxR: number,
    boxB: number,
    hasInterior: boolean | number,
  ): number;
  prepare_plan_input(len: number): WasmPtr;
  plan_output(): WasmPtr;
  plan_ink_bounds_fits(left: number, top: number, right: number, bottom: number): WasmBool;
  plan_separate_ink_fits(
    left: number,
    top: number,
    right: number,
    bottom: number,
    rectangular: boolean | number,
  ): WasmBool;
  plan_paper_fill_margin(
    left: number,
    top: number,
    right: number,
    bottom: number,
    enclosed: boolean | number,
  ): number;
  plan_screentone_sample_box(
    left: number,
    top: number,
    right: number,
    bottom: number,
    hasPanel: boolean | number,
    pl: number,
    pt: number,
    pr: number,
    pb: number,
    pageW: number,
    pageH: number,
  ): WasmBool;
  plan_margin_fill_edges(
    left: number,
    top: number,
    right: number,
    bottom: number,
    pageW: number,
    pageH: number,
  ): number;
  plan_redraw_panel_cut(
    bl: number,
    bt: number,
    br: number,
    bb: number,
    pl: number,
    pt: number,
    pr: number,
    pb: number,
    sx: number,
    sy: number,
  ): WasmPtr;
  plan_outline_redraw_fits(
    left: number,
    top: number,
    right: number,
    bottom: number,
    pageW: number,
  ): WasmBool;
  plan_seam_sample_box(
    left: number,
    top: number,
    right: number,
    bottom: number,
    pageW: number,
    pageH: number,
  ): WasmPtr;
  plan_telea_sample_box(
    left: number,
    top: number,
    right: number,
    bottom: number,
    pageW: number,
    pageH: number,
  ): WasmBool;
  plan_has_guarded_alpha(area: number): WasmBool;
  plan_flat_paper_tolerance(keepScreentone: boolean | number): number;
  plan_remaining_paper_tolerance(isFreeText: boolean | number, keepScreentone: boolean | number): number;
  plan_window_inference_margin(winCount: number, artworkCount: number): number;
  plan_unclipped_extras(extrasCount: number, existingCount: number, pageW: number, pageH: number): number;
  plan_match_recovered_scene(
    left: number,
    top: number,
    right: number,
    bottom: number,
    candidateCount: number,
  ): number;
  plan_white_search_box(
    left: number,
    top: number,
    right: number,
    bottom: number,
    pageW: number,
    pageH: number,
  ): WasmPtr;
  plan_white_reading_box(
    left: number,
    top: number,
    right: number,
    bottom: number,
    pageW: number,
    pageH: number,
  ): WasmPtr;
  plan_white_complete_box(
    sl: number,
    st: number,
    sr: number,
    sb: number,
    wl: number,
    wt: number,
    wr: number,
    wb: number,
    pageW: number,
    pageH: number,
  ): WasmPtr;
  plan_isolated_dialogue_region(
    sl: number,
    st: number,
    sr: number,
    sb: number,
    bl: number,
    bt: number,
    br: number,
    bb: number,
  ): WasmBool;
  plan_koharu_source_pad(
    left: number,
    top: number,
    right: number,
    bottom: number,
    pageW: number,
    pageH: number,
  ): number;
  plan_printed_padding(isDialogue: boolean | number, automatic: boolean | number): number;
  plan_remaining_glyph_params(
    tl: number,
    tt: number,
    tr: number,
    tb: number,
    sx: number,
    sy: number,
    discover: boolean | number,
    isFreeText: boolean | number,
    isPolygon: boolean | number,
    hasSegmentation: boolean | number,
  ): WasmPtr;
  plan_needs_contextual_window(itemCount: number): WasmBool;
  plan_seam_review_window_fits(left: number, top: number, right: number, bottom: number): WasmBool;
  plan_seam_review_candidate(score: number): WasmBool;
  plan_select_seam_reviews(count: number): number;
  plan_seam_review_improved(altScore: number, score: number): WasmBool;
  plan_residual_seam_ok(afterSeam: number, beforeSeam: number): WasmBool;
  plan_sorted_unique_skipped(count: number): number;
  prepare_studio_input(len: number): WasmPtr;
  prepare_studio_text(len: number): WasmPtr;
  studio_output(): WasmPtr;
  studio_rows_output(): WasmPtr;
  studio_balloon_contour_patch(
    sl: number,
    st: number,
    sr: number,
    sb: number,
    bl: number,
    bt: number,
    br: number,
    bb: number,
    pageW: number,
    pageH: number,
  ): WasmBool;
  studio_balloon_contour(
    w: number,
    h: number,
    l: number,
    t: number,
    r: number,
    b: number,
    x: number,
    y: number,
    pageW: number,
    pageH: number,
  ): number;
  studio_sfx_occupied_box(
    left: number,
    width: number,
    y: number,
    leading: number,
    lineCount: number,
    stroke: number,
  ): WasmPtr;
  studio_sfx_room_lane(
    bl: number,
    bt: number,
    br: number,
    bb: number,
    pageW: number,
    pageH: number,
    scale: number,
    leading: number,
  ): WasmBool;
  studio_sfx_room_bounds(
    span: number,
    left: number,
    top: number,
    laneH: number,
    anchor: number,
    origW: number,
    scale: number,
    stroke: number,
  ): WasmBool;
  studio_region_contrast(
    width: number,
    height: number,
    left: number,
    top: number,
    right: number,
    bottom: number,
  ): number;
  studio_psd_layer_font_size(height: number, lines: number): number;
  studio_paint_segment_bounds(
    fromX: number,
    fromY: number,
    toX: number,
    toY: number,
    radius: number,
    inkW: number,
    inkH: number,
  ): WasmBool;
  studio_paint_selection_bounds(pointCount: number, inkW: number, inkH: number): WasmBool;
  studio_transformed_layer_bounds(
    a: number,
    b: number,
    c: number,
    d: number,
    e: number,
    f: number,
    inkW: number,
    inkH: number,
    pageW: number,
    pageH: number,
  ): WasmPtr;
  studio_alpha_crop_bounds(width: number, height: number): WasmBool;
  studio_capture_init(width: number, height: number): void;
  studio_capture_record(index: number, boxLeft: number, boxTop: number, patchW: number, patchH: number): void;
  studio_capture_finish_bounds(): number;
  studio_capture_extract_block(index: number, left: number, top: number, right: number, bottom: number): number;
  studio_capture_output(): WasmPtr;
  studio_capture_reset(): void;
  studio_highres_best_match(el: number, et: number, er: number, eb: number, candidateCount: number): number;
  studio_scene_artwork_region_fits(left: number, top: number, right: number, bottom: number): WasmBool;
  studio_scene_context_neighbor(
    left: number,
    top: number,
    right: number,
    bottom: number,
    selectedCount: number,
  ): WasmBool;
  studio_scene_dimensions_valid(version: number, width: number, height: number): WasmBool;
  studio_scene_asset_path_valid(pathLen: number, prefixLen: number): WasmBool;
  studio_scene_raster_box_valid(
    left: number,
    top: number,
    right: number,
    bottom: number,
    pageW: number,
    pageH: number,
  ): WasmBool;
  studio_scene_block_meta_valid(
    idLen: number,
    statusLen: number,
    geomLen: number,
    hasMask: boolean | number,
    hasCleanup: boolean | number,
    hasPaper: boolean | number,
    p0: number,
    p1: number,
    p2: number,
  ): WasmBool;

  // Detection, glyphs, layout & OCR
  prepare_detections(n: number): WasmPtr;
  order_detections_in_direction(
    width: number,
    height: number,
    include_balloons: boolean | number,
    rtl: boolean | number,
  ): number;
  unclaimed_glyph_groups(width: number, height: number): WasmPtr;
  room_drag_editor(): number;
  room_drag_peers(count: number): WasmPtr;
  room_drag_press(
    editor: number,
    grip: number,
    index: number,
    left: number,
    top: number,
    right: number,
    bottom: number,
    x: number,
    y: number,
    pageWidth: number,
    pageHeight: number,
    fontSize: number,
  ): void;
  room_drag_move(editor: number, x: number, y: number, snap: boolean, lockAspect: boolean): WasmPtr;
  room_drag_release(editor: number, x: number, y: number, snap: boolean, lockAspect: boolean): WasmPtr;
  room_drag_cancel(editor: number): void;
  room_drag_rest(
    editor: number,
    redrawn: boolean,
    hasRoom: boolean,
    left: number,
    top: number,
    right: number,
    bottom: number,
  ): WasmPtr;
  prepare_rooms(regions: number, balloons: number): WasmPtr;
  assign_rooms(count: number): void;
  ocr_token_input(length: number): WasmPtr;
  ocr_best_token(): number;
  ocr_before_loop(): number;
  ocr_text_input(len: number): WasmPtr;
  ocr_clean_text(): number;
  ocr_text_output(): WasmPtr;
  ocr_crop_layout(left: number, top: number, right: number, bottom: number, view: number): WasmBool;
  ocr_layout(): WasmPtr;
  ocr_darken_light_ink(width: number, height: number, padX: number, padY: number): WasmPtr;
  ocr_outlined_margin(): number;
  ocr_outlined(width: number, height: number): WasmPtr;
  ocr_masked_margin(width: number, height: number): number;
  ocr_ink_on_paper(width: number, height: number, margin: number, lightInk: boolean): WasmPtr;
  ocr_effect_fits(width: number, height: number): WasmBool;
  ocr_masked_square(width: number, height: number): WasmPtr;
  ocr_plain_padding(width: number, height: number): number;
  ocr_line_dictionary(language: number): number;
  ocr_line_decode(language: number, classes: number): number;
  ocr_line_kept_count(): number;
  ocr_line_kept(): WasmPtr;
  ocr_line_split(width: number, height: number, language: number): number;
  ocr_line_images(): WasmPtr;
  ocr_line_height(): number;
  ocr_line_tensor(width: number, height: number, invert: boolean): number;
  ocr_line_input(): WasmPtr;
  ocr_sample_input(count: number): WasmPtr;
  ocr_language_sample(): number;
  ocr_is_korean(confidence: number): WasmBool;
  ocr_has_script(language: number): WasmBool;
  scene_ocr_side(): number;
  scene_ocr_input(masked: boolean, inverse: boolean): WasmPtr;
  scene_ocr_vocabulary(): number;
  scene_ocr_start(): number;
  scene_ocr_next(text: number): number;
  scene_ocr_finish(text: number): number;
  comic_boxes(count: number): WasmPtr;
  comic_result(): WasmPtr;
  comic_effect_views(width: number, height: number): number;
  comic_whole(left: number, top: number, viewWidth: number, viewHeight: number, width: number, height: number): number;
  comic_supplemental_effects(cleanup: boolean): number;
  comic_next_faint_effect(start: number, width: number, height: number): number;
  comic_uncertain_effects(): number;
  comic_zoom_view(width: number, height: number): number;
  comic_confirmed_effect(): number;
  comic_regions(): number;
  prepare_evidence_text(len: number): WasmPtr;
  prepare_evidence_reads(count: number): WasmPtr;
  japanese_page(afterJapanese: boolean): WasmBool;
  english_page(): WasmBool;
  readable_english(): WasmBool;
  spoken_english(): WasmBool;
  stray_english_line(): WasmBool;
  language_of_lines(): number;
  language_of_japanese_reads(): number;
  join_text_lines(language: number): number;
  spoken_outside_balloon(): WasmBool;
  corroborated_japanese_phrase(): WasmBool;
  corroborated_japanese_block(score: number): WasmBool;
  confirmed_scene_japanese(
    japanesePage: boolean,
    support: number,
    matched: boolean,
    isolatedEffect: boolean,
    sfx: boolean,
  ): WasmBool;
  confirmed_japanese(
    kind: number,
    separated: boolean,
    japanesePage: boolean,
    detected: boolean,
    inBalloon: boolean,
  ): WasmBool;
  confirmed_white_reading(japanesePage: boolean, matched: boolean, sfx: boolean): WasmBool;
  latin_readings(): WasmBool;
  corroborated_outlined_japanese(): WasmBool;
  confirmed_white_japanese(): WasmBool;
  numeric_caption_evidence(): WasmBool;
  sfx_panel_span(width: number, height: number, anchor: number): number;

  // Paint, LZP project, PSD & ZIP
  paint_input(length: number): WasmPtr;
  paint_selection(length: number, color: number, erase: boolean | number): WasmBool;
  paint_segment(
    width: number,
    height: number,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    radius: number,
    color: number,
    tool: number,
  ): WasmBool;
  project_reset(): void;
  project_input(length: number): WasmPtr;
  project_open(): WasmBool;
  project_list(): number;
  project_entry(): number;
  project_output(): WasmPtr;
  psd_begin(width: number, height: number): WasmBool;
  psd_prepare(length: number): WasmPtr;
  psd_operation(operation: number, metadata_len: number): WasmBool;
  psd_output_len(): number;
  psd_output_ptr(): WasmPtr;
  psd_clear(): void;
  psd_read_input(length: number): WasmPtr;
  psd_read_open(): WasmBool;
  psd_read_layer(index: number, type_data: boolean | number): WasmBool;
  psd_read_length(): number;
  psd_read_pointer(): WasmPtr;
  psd_read_clear(): void;
  zip_reset(): void;
  zip_input(len: number): WasmPtr;
  zip_chunk?(): number;
  zip_append(name_len: number): number;
  zip_finish(): number;
  zip_output(): WasmPtr;
}

export const PageJsonOp = {
  LAYOUT: 2,
  OCR_ASSIGN: 6,
  BERGAMOT_MODELS: 7,
  FONT_PROFILE_APPLY: 8,
  FONT_PROFILE_DEFS: 9,
  COMPOUND_GAPS: 11,
} as const;

export type PageJsonOpCode =
  | (typeof PageJsonOp)[keyof typeof PageJsonOp]
  | TranslationJsonOpCode
  | QualityJsonOpCode
  | (typeof RequestJsonOp)[keyof typeof RequestJsonOp]
  | LetteringJsonOpCode
  | ProjectJsonOpCode;

export interface LayoutPosition {
  index: number;
  dialogue: boolean;
  size: number;
  lines: string[];
  rowWidths?: number[];
  leading: number;
  box: { left: number; top: number; width: number; height: number };
  x: number;
  y: number;
  stroke: number | null;
  font: string;
  align: TextAlign;
  visible: boolean;
  fill: [number, number, number];
  strokeFill: [number, number, number];
  bold: boolean;
  italic: boolean;
  rotate?: number;
  shadow?: boolean;
  letterSpacing?: number;
  vertical?: boolean;
  fillEnd?: [number, number, number];
  curve?: number;
}

export interface LayoutLayerSpec extends PsdExportLayer {
  name: string;
  visible: boolean;
  top: number;
  left: number;
  right: number;
  bottom: number;
  text: PsdTextData;
}

export interface LayoutResult {
  positions: LayoutPosition[];
  layers: LayoutLayerSpec[];
  overflow: number[];
  dialogueRooms?: Array<NormalizedBox | null>;
}

export interface BalloonContour {
  top: number;
  rows: Array<[number, number]>;
  /** The line's own part of the balloon in page pixels; the text goes in its middle. */
  room?: { left: number; top: number; right: number; bottom: number };
}

export interface FontDefinition {
  /** `display` is large text outside balloons; no entry has it as its role. */
  role: FontRole | 'display';
  family: string;
  postscript: string;
  /** Plain dialogue and display only: the font of `families` that is this one, under the name it has there. */
  installed?: string;
}

export interface NativeOcrDetectedBox {
  text: string;
  bounds: { left: number; top: number; right: number; bottom: number };
}

export interface NativeOcrAssignResult {
  native?: DetectedLayoutEntry[];
  texts?: string[];
}

export interface PageJsonContract
  extends TranslationJsonContract,
    QualityJsonContract,
    RequestJsonContract,
    LetteringJsonContract,
    ProjectJsonContract {
  0: {
    req: { texts: string[]; language: TargetLanguage; instructions?: string };
    res: { from: string; to: string; texts: string[]; rows: Array<Array<string | number>> };
  };
  1: {
    req: { rows: Array<Array<string | number>>; translated: string[] };
    res: string[];
  };
  2: {
    req: {
      entries: DialogueEntry[];
      width: number;
      height: number;
      uniform?: boolean;
      language?: TargetLanguage;
      font?: string;
      psdFont?: string | null;
      sfxSizeLimits?: Array<number | null>;
      balloonContours?: Array<BalloonContour | null>;
      glyphMetrics?: Array<{ above: number; below: number; side: number; pitch: number }>;
    };
    res: LayoutResult;
  };
  6: {
    req: {
      detected: NativeOcrDetectedBox[];
      regions: DetectedLayoutEntry[];
      rtl: boolean;
    };
    res: NativeOcrAssignResult;
  };
  7: {
    req: Record<string, never>;
    res: BergamotModelEntry[];
  };
  8: {
    req: { width: number; height: number; inkOnly?: boolean; dialogueFont?: string; entries: DialogueEntry[] };
    res: DialogueEntry[];
  };
  9: {
    req: { families: string[] };
    res: FontDefinition[];
  };
  10: {
    req: {
      text: string;
      lines: string[];
      available: number;
      rowWidths?: number[];
    };
    res: string[];
  };
  11: {
    req: { text: string };
    res: number[];
  };
}

/** Any of the WASM cores: the helpers below only touch its memory. */
export type WasmCore = { readonly memory: WebAssembly.Memory };

export const wasmMemory = (core: WasmCore): ArrayBuffer =>
  core.memory.buffer as ArrayBuffer;

export const wasmU8 = (core: WasmCore, ptr: number, len: number): Uint8Array<ArrayBuffer> =>
  new Uint8Array(wasmMemory(core), ptr, len);

export const wasmU8Copy = (core: WasmCore, ptr: number, len: number): Uint8Array<ArrayBuffer> =>
  wasmU8(core, ptr, len).slice();

export const wasmClampedCopy = (
  core: WasmCore,
  ptr: number,
  len: number,
): Uint8ClampedArray<ArrayBuffer> => new Uint8ClampedArray(wasmMemory(core), ptr, len).slice();

export const wasmF32 = (core: WasmCore, ptr: number, len: number): Float32Array<ArrayBuffer> =>
  new Float32Array(wasmMemory(core), ptr, len);

export const wasmF64 = (core: WasmCore, ptr: number, len: number): Float64Array<ArrayBuffer> =>
  new Float64Array(wasmMemory(core), ptr, len);

export const wasmU32 = (core: WasmCore, ptr: number, len: number): Uint32Array<ArrayBuffer> =>
  new Uint32Array(wasmMemory(core), ptr, len);

export const wasmI32 = (core: WasmCore, ptr: number, len: number): Int32Array<ArrayBuffer> =>
  new Int32Array(wasmMemory(core), ptr, len);
