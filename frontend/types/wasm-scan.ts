export interface ReaderScanExports {
  scan_patch_origins(box_x: number, box_y: number, box_w: number, box_h: number, min_height: number): number;
  scan_is_soft_patch(): number;
  scan_is_supported_replacement_file(size: number): number;
  scan_is_valid_replacement_size(width: number, height: number): number;
  scan_sampler_pending(
    mode: number,
    has_previous: number,
    pending_since: number,
    pending_sharpness: number,
    pending_overlaps: number,
    pending_keyframe: number,
    now: number,
    has_detail: number,
  ): number;
  scan_sampler_same_decision(
    sharpness: number,
    pending_sharpness: number,
    pending_since: number,
    now: number,
    has_detail: number,
  ): number;
  scan_sampler_candidate(mode: number, has_previous: number, has_detail: number): number;
  scan_hd_detail_sharpness(): number;
  scan_is_valid_track_size(width: number, height: number): number;
  scan_capture_size(width: number, height: number, hd: number): number;
  scan_overlap_applicable(
    a_width: number,
    a_height: number,
    b_width: number,
    b_height: number,
    mode: number,
  ): number;
  scan_overlap_rows(
    has_a: number,
    a_width: number,
    a_height: number,
    b_width: number,
    b_height: number,
    mode: number,
  ): number;
  scan_format_filename(index: number): number;
  scan_should_prepare_crop(width: number, height: number, has_region: number): number;
  scan_validate_manual_overlap(
    mode: number,
    img_w: number,
    img_h: number,
    has_next: number,
    next_w: number,
    next_h: number,
    has_requested: number,
    requested: number,
  ): number;
  scan_plan_frame_strip(
    used: number,
    top: number,
    img_height: number,
    overlap: number,
    connected: number,
  ): number;
  scan_video_validate_import(slots: number, bytes: number, file_size: number): number;
  scan_video_valid_size(width: number, height: number): number;
  scan_video_plan_schedule(duration: number): number;
  scan_video_sample_step(
    index: number,
    intervals: number,
    inset: number,
    end: number,
    ready_state: number,
    current_time: number,
  ): number;
  scan_video_can_cache_preview(has_region: number, cached: number, remaining: number, cache_limit: number): number;
  scan_video_should_keep_preview(cached: number, page_size: number, remaining: number, cache_limit: number): number;
  scan_video_evict_preview_cache(cached: number, remaining: number, count: number): number;
  scan_video_frame_transition(
    has_pending: number,
    pending_stable: number,
    pending_overlap: number,
    mode: number,
  ): number;
  scan_video_frame_candidate(
    has_previous: number,
    has_pending: number,
    pending_overlap: number,
    mode: number,
  ): number;
  scan_video_frame_accept(
    base_sharpness: number,
    has_patches: number,
    has_pending: number,
    pending_sharpness: number,
  ): number;
  scan_live_trim_rect(bitmap_width: number, bitmap_height: number, rows: number): number;
}

let scanTextEncoder: TextEncoder | undefined;

export function scanModeCode(mode: string): number {
  if (mode === 'auto') return 0;
  if (mode === 'page') return 1;
  if (mode === 'scroll') return 2;
  throw new Error(`Invalid scan mode: ${String(mode)}`);
}

export function encodeScanText(text: string): Uint8Array {
  if (typeof TextEncoder === 'function') {
    return (scanTextEncoder ??= new TextEncoder()).encode(text);
  }
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i++) {
    let code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = ((code - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
        i++;
      } else {
        code = 0xfffd;
      }
    } else if (code >= 0xd800 && code <= 0xdfff) {
      code = 0xfffd;
    }
    if (code < 0x80) bytes.push(code);
    else if (code < 0x800) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    else if (code < 0x10000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return Uint8Array.from(bytes);
}

export function decodeScanAscii(bytes: Uint8Array): string {
  return String.fromCharCode(...bytes);
}
