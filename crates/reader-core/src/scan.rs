//! Pure chapter scan capture, sampler state decisions, assembly strip planning,
//! video recording extraction decisions, and live-tab frame trim geometry
//! (`chapter-scan-capture.ts`, `scan-video.ts`, and `trimLiveFrame` in
//! `live-tab-translator.ts`).

use std::cmp::Ordering;

use crate::live_tab::LIVE_STRIP_HEIGHT;
use crate::scan_matcher::{SCAN_H, SCAN_W, is_empty_scan, same_scan, scan_overlap, scan_sharpness};
use crate::scan_seams::{MAX_STRIP, row_costs, strip_break};
use lilyzono_js_text::js_round;

pub const SCAN_PATCH_H: usize = SCAN_H / 4;
const PATCH_X_FACTORS: [f64; 4] = [0.37, 0.63, 0.37, 0.63];
const PATCH_Y_FACTORS: [f64; 4] = [0.35, 0.35, 0.65, 0.65];

const SOFT_GRADIENT_PER_PIXEL: f64 = 3.0;
const SOFT_DETAIL_RATIO: f64 = 0.48;

const REPLACEMENT_MIN_SIDE: f64 = 16.0;
const REPLACEMENT_MAX_SIDE: f64 = 16_384.0;
const REPLACEMENT_MAX_PIXELS: f64 = 32_000_000.0;

const SAMPLER_SHARPNESS_GAIN: f64 = 1.06;
const SAMPLER_STABLE_DETAIL_MS: f64 = 200.0;
const SAMPLER_STABLE_FAST_MS: f64 = 110.0;
const SAMPLER_FLUSH_AGE_MS: f64 = 85.0;
const SAMPLER_MAX_OVERLAP_MARGIN: usize = 2;
const SAMPLER_KEYFRAME_OVERLAP_RATIO: f64 = 0.58;
const SAMPLER_TIMER_DETAIL_MS: i32 = 220;
const SAMPLER_TIMER_FAST_MS: i32 = 125;

const HD_DETAIL_OVERVIEW_WEIGHT: f64 = 0.1;
const TRACK_MIN_SIDE: f64 = 16.0;
const TRACK_SD_MAX_SIDE: f64 = 2160.0;

const AUTO_CROP_ASPECT_RATIO: f64 = 0.8;

const VIDEO_CACHE_LIMIT_BYTES: f64 = 32.0 * 1024.0 * 1024.0;
const VIDEO_CACHE_BUDGET_DIVISOR: f64 = 3.0;
const VIDEO_MIN_SLOTS: f64 = 1.0;
const VIDEO_MAX_FILE_BYTES: f64 = 512.0 * 1024.0 * 1024.0;
const VIDEO_MIN_SIDE: f64 = 16.0;
const VIDEO_MAX_SIDE: f64 = 8_192.0;
const VIDEO_MAX_PIXELS: f64 = 16_000_000.0;
const VIDEO_MAX_SECONDS: f64 = 600.0;
const VIDEO_MAX_SAMPLES: usize = 1800;
const VIDEO_SAMPLES_PER_SECOND: f64 = 5.0;
const VIDEO_INSET_MAX_SECONDS: f64 = 0.001;
const VIDEO_INSET_DURATION_DIVISOR: f64 = 4.0;
const VIDEO_READY_STATE_MIN: i32 = 2;
const VIDEO_KEYFRAME_OVERLAP_RATIO: f64 = 0.58;
const VIDEO_COMBINED_OVERLAP_RATIO: f64 = 1.2;
const VIDEO_PATCH_SHARPNESS_WEIGHT: f64 = 10.0;
const VIDEO_SHARPNESS_GAIN: f64 = 1.03;

/// Capture mode shared by tab scanning, assembly, and video extraction.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum ScanMode {
    Auto = 0,
    Page = 1,
    Scroll = 2,
}

impl ScanMode {
    pub fn from_u32(value: u32) -> Option<Self> {
        match value {
            0 => Some(Self::Auto),
            1 => Some(Self::Page),
            2 => Some(Self::Scroll),
            _ => None,
        }
    }
}

/// JS `Math.min(a, b)` with NaN propagation.
#[inline]
fn js_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a < b {
        a
    } else {
        b
    }
}

/// JS `Math.max(a, b)` with NaN propagation.
#[inline]
fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a > b {
        a
    } else {
        b
    }
}

// ---- Chapter Scan Capture ----

/// Computes the four native-pixel patch origins `(x, y)` inside `box` when the box
/// meets `SCAN_W` and `min_height` (`SCAN_PATCH_H` for `scanMetrics`, `SCAN_H` for
/// HD detail / video sharpness patches).
pub fn scan_patch_origins(
    box_x: f64,
    box_y: f64,
    box_w: f64,
    box_h: f64,
    min_height: f64,
) -> Option<[(f64, f64); 4]> {
    if !box_x.is_finite()
        || !box_y.is_finite()
        || !box_w.is_finite()
        || !box_h.is_finite()
        || !min_height.is_finite()
        || box_w < SCAN_W as f64
        || box_h < min_height
    {
        return None;
    }
    let h = SCAN_PATCH_H as f64;
    let mut out = [(0.0, 0.0); 4];
    for i in 0..4 {
        let x = box_x + js_round((box_w - SCAN_W as f64) * PATCH_X_FACTORS[i]);
        let y = box_y + js_round((box_h - h) * PATCH_Y_FACTORS[i]);
        out[i] = (x, y);
    }
    Some(out)
}

/// Evaluates whether the four native-pixel patches look soft/blurred based on
/// horizontal first- and second-difference energies (`scanMetrics`).
pub fn is_soft_scan_patch(patch: &[u8]) -> bool {
    if patch.len() < 3 {
        return false;
    }
    let mut gradient = 0.0f64;
    let mut detail = 0.0f64;
    for i in 1..(patch.len() - 1) {
        let col = i % SCAN_W;
        if col == 0 || col == SCAN_W - 1 {
            continue;
        }
        let cur = patch[i] as f64;
        let prev = patch[i - 1] as f64;
        let next = patch[i + 1] as f64;
        let g = cur - prev;
        let d = 2.0 * cur - prev - next;
        gradient += g * g;
        detail += d * d;
    }
    gradient > (patch.len() as f64) * SOFT_GRADIENT_PER_PIXEL
        && detail < gradient * SOFT_DETAIL_RATIO
}

/// Validates replacement scan file size and MIME type (`readScanReplacement`).
pub fn is_supported_scan_replacement_file(size: f64, mime_type: &str) -> bool {
    size.is_finite() && size > 0.0 && matches!(mime_type, "image/png" | "image/jpeg" | "image/webp")
}

/// Validates decoded replacement frame dimensions (`readScanReplacement`).
pub fn is_valid_replacement_frame_size(width: f64, height: f64) -> bool {
    if !width.is_finite() || !height.is_finite() {
        return false;
    }
    js_min(width, height) >= REPLACEMENT_MIN_SIDE
        && js_max(width, height) <= REPLACEMENT_MAX_SIDE
        && width * height <= REPLACEMENT_MAX_PIXELS
}

/// Action to take for an existing pending candidate when a new frame arrives in `createScanSampler`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum SamplerPendingAction {
    /// Incoming frame matches pending and `!has_detail`, so sharpness & flush are already resolved.
    SameResolved {
        replace: bool,
        sharpness: f64,
        flush: bool,
    },
    /// Incoming frame matches pending and `has_detail` is true; caller must evaluate `detail()`.
    SameNeedsDetail,
    /// Incoming frame differs from pending; flush pending before evaluating the new frame.
    FlushPending,
    /// Incoming frame differs from pending; discard pending and report skipped if `skipped` is true.
    DropPending { skipped: bool },
}

/// Evaluates whether a sharper duplicate replaces pending and whether stability timeout elapsed.
pub fn sampler_same_frame_decision(
    sharpness: f64,
    pending_sharpness: f64,
    pending_since: f64,
    now: f64,
    has_detail: bool,
) -> (bool, bool) {
    let replace = sharpness > pending_sharpness * SAMPLER_SHARPNESS_GAIN;
    let wait_ms = if has_detail {
        SAMPLER_STABLE_DETAIL_MS
    } else {
        SAMPLER_STABLE_FAST_MS
    };
    let flush = now - pending_since >= wait_ms;
    (replace, flush)
}

/// Phase 1 of `createScanSampler.observe`: resolves an existing pending frame against the incoming grid.
#[allow(clippy::too_many_arguments)]
pub fn sampler_evaluate_pending(
    pending_grid: &[u8],
    grid: &[u8],
    mode: ScanMode,
    has_previous: bool,
    pending_since: f64,
    pending_sharpness: f64,
    pending_overlaps: bool,
    pending_keyframe: bool,
    now: f64,
    has_detail: bool,
) -> SamplerPendingAction {
    if same_scan(pending_grid, grid) {
        if has_detail {
            return SamplerPendingAction::SameNeedsDetail;
        }
        let sharpness = scan_sharpness(grid);
        let (replace, flush) =
            sampler_same_frame_decision(sharpness, pending_sharpness, pending_since, now, false);
        return SamplerPendingAction::SameResolved {
            replace,
            sharpness,
            flush,
        };
    }
    let should_flush = pending_keyframe
        || now - pending_since >= SAMPLER_FLUSH_AGE_MS
        || (mode != ScanMode::Page && !has_previous && scan_overlap(pending_grid, grid) > 0);
    if should_flush {
        SamplerPendingAction::FlushPending
    } else {
        SamplerPendingAction::DropPending {
            skipped: !pending_overlaps && mode != ScanMode::Scroll,
        }
    }
}

/// Accepted new pending candidate from `createScanSampler.observe`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SamplerCandidate {
    pub overlaps: bool,
    pub keyframe: bool,
    pub sharpness: f64,
    pub flush_now: bool,
    pub delay_ms: i32,
}

/// Phase 2 of `createScanSampler.observe`: accepts or rejects a new incoming grid against `previous`.
pub fn sampler_evaluate_candidate(
    grid: &[u8],
    previous_grid: Option<&[u8]>,
    mode: ScanMode,
    has_detail: bool,
) -> Option<SamplerCandidate> {
    if is_empty_scan(grid) {
        return None;
    }
    if let Some(last) = previous_grid
        && same_scan(last, grid)
    {
        return None;
    }
    let overlap = match previous_grid {
        Some(last) if mode != ScanMode::Page => scan_overlap(last, grid),
        _ => 0,
    };
    if overlap >= SCAN_H - SAMPLER_MAX_OVERLAP_MARGIN {
        return None;
    }
    let keyframe =
        overlap > 0 && (overlap as f64) <= (SCAN_H as f64) * SAMPLER_KEYFRAME_OVERLAP_RATIO;
    let sharpness = if has_detail {
        0.0
    } else {
        scan_sharpness(grid)
    };
    let flush_now = keyframe && !has_detail;
    let delay_ms = if has_detail {
        SAMPLER_TIMER_DETAIL_MS
    } else {
        SAMPLER_TIMER_FAST_MS
    };
    Some(SamplerCandidate {
        overlaps: overlap > 0,
        keyframe,
        sharpness,
        flush_now,
        delay_ms,
    })
}

/// Combined HD detail sharpness from native patches and overview grid (`watchScanTrack`).
pub fn hd_detail_sharpness(patches: &[u8], grid: &[u8]) -> f64 {
    scan_sharpness(patches) + HD_DETAIL_OVERVIEW_WEIGHT * scan_sharpness(grid)
}

/// Minimum incoming track frame dimensions check (`watchScanTrack`).
pub fn is_valid_track_frame_size(width: f64, height: f64) -> bool {
    width.is_finite() && height.is_finite() && width >= TRACK_MIN_SIDE && height >= TRACK_MIN_SIDE
}

/// Target snapshot canvas dimensions for HD or SD capture (`watchScanTrack`).
pub fn scan_capture_size(width: f64, height: f64, hd: bool) -> Option<(f64, f64)> {
    if !is_valid_track_frame_size(width, height) {
        return None;
    }
    let scale = if hd {
        1.0
    } else {
        js_min(1.0, TRACK_SD_MAX_SIDE / js_max(width, height))
    };
    Some((js_round(width * scale), js_round(height * scale)))
}

/// Returns whether two scan views are eligible for coarse overlap matching (`overlapRows`).
pub fn overlap_applicable(
    a_width: f64,
    a_height: f64,
    b_width: f64,
    b_height: f64,
    mode: ScanMode,
) -> bool {
    mode != ScanMode::Page && a_width == b_width && a_height == b_height
}

/// Estimates overlapping pixel rows between two adjacent scan views (`overlapRows`).
pub fn overlap_rows(
    a_grid: Option<&[u8]>,
    a_width: f64,
    a_height: f64,
    b_grid: &[u8],
    b_width: f64,
    b_height: f64,
    mode: ScanMode,
) -> f64 {
    let Some(a) = a_grid else {
        return 0.0;
    };
    if !overlap_applicable(a_width, a_height, b_width, b_height, mode) {
        return 0.0;
    }
    js_round((scan_overlap(a, b_grid) as f64) * b_height / (SCAN_H as f64))
}

/// Formats an ordered scan output filename such as `"001.png"`, `"002.webp"`, `"003.jpg"` (`scanFile`).
pub fn scan_filename(mime_type: &str, index: i32) -> String {
    let ext = match mime_type {
        "image/png" => "png",
        "image/webp" => "webp",
        _ => "jpg",
    };
    let digits = (index as i64 + 1).to_string();
    if digits.len() >= 3 {
        format!("{digits}.{ext}")
    } else {
        format!("{}{digits}.{ext}", "0".repeat(3 - digits.len()))
    }
}

/// Returns whether `prepareCrop` should decode and crop a frame (skips portrait pages when auto-cropping).
pub fn should_prepare_crop(width: f64, height: f64, has_region: bool) -> bool {
    has_region || width.partial_cmp(&(height * AUTO_CROP_ASPECT_RATIO)) != Some(Ordering::Less)
}

/// Validates a manual seam overlap override for `assembleScans`.
#[allow(clippy::too_many_arguments)]
pub fn validate_manual_overlap(
    mode: ScanMode,
    img_w: f64,
    img_h: f64,
    has_next: bool,
    next_w: f64,
    next_h: f64,
    has_requested: bool,
    requested: f64,
) -> Option<usize> {
    if mode == ScanMode::Page
        || !has_next
        || img_w != next_w
        || !has_requested
        || !requested.is_finite()
        || requested.fract() != 0.0
        || requested < 0.0
        || requested.partial_cmp(&js_min(img_h, next_h)) != Some(Ordering::Less)
    {
        return None;
    }
    Some(requested as usize)
}

/// One canvas operation in an assembled vertical strip.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StripOp {
    /// Draw `rows` rows from source `src_y` onto the working strip at `dst_y`.
    Copy {
        src_y: usize,
        dst_y: usize,
        rows: usize,
    },
    /// Emit the top `count` rows of the strip, then shift `remaining` trailing rows to `0`.
    Emit { count: usize, remaining: usize },
}

/// Strip update plan for one frame in `assembleScans`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StripFramePlan {
    pub ops: Vec<StripOp>,
    pub next_used: usize,
    pub next_top: usize,
}

/// Plans strip copy and break/emit operations for one frame and updates `strip_costs` in place.
pub fn plan_frame_strip_ops(
    strip_costs: &mut [f32],
    mut used: usize,
    rows: &[u8],
    mut top: usize,
    img_height: usize,
    overlap: usize,
    connected: bool,
) -> Result<StripFramePlan, &'static str> {
    if strip_costs.len() != MAX_STRIP || used > MAX_STRIP {
        return Err("Invalid strip cost buffer or used row count");
    }
    let bottom = img_height.saturating_sub(overlap / 2);
    let ink = row_costs(rows);
    let mut ops = Vec::new();
    while top < bottom {
        if used == MAX_STRIP {
            let cut = strip_break(strip_costs);
            used -= cut;
            ops.push(StripOp::Emit {
                count: cut,
                remaining: used,
            });
            if used > 0 {
                strip_costs.copy_within(cut..cut + used, 0);
            }
        }
        let n = (bottom - top).min(MAX_STRIP - used);
        ops.push(StripOp::Copy {
            src_y: top,
            dst_y: used,
            rows: n,
        });
        if top < ink.len() {
            let avail = (ink.len() - top).min(n);
            strip_costs[used..used + avail].copy_from_slice(&ink[top..top + avail]);
        }
        used += n;
        top += n;
    }
    if !connected {
        ops.push(StripOp::Emit {
            count: used,
            remaining: 0,
        });
        used = 0;
    }
    let next_top = overlap.div_ceil(2);
    Ok(StripFramePlan {
        ops,
        next_used: used,
        next_top,
    })
}

// ---- Scan Video Extraction ----

/// Result of pre-decode budget and video file validation (`extractScanVideo`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum VideoImportCheck {
    Ok { cache_limit: f64 },
    Limit,
    Unsupported,
    TooLarge,
}

fn is_supported_video_mime(mime: &str) -> bool {
    let Some(prefix) = mime.get(..6) else {
        return false;
    };
    if !prefix.eq_ignore_ascii_case("video/") {
        return false;
    }
    let sub = &mime[6..];
    sub.eq_ignore_ascii_case("mp4")
        || sub.eq_ignore_ascii_case("quicktime")
        || sub.eq_ignore_ascii_case("webm")
        || sub.eq_ignore_ascii_case("mov")
        || sub.eq_ignore_ascii_case("x-m4v")
}

fn has_supported_video_ext(name: &str) -> bool {
    let Some((_, ext)) = name.rsplit_once('.') else {
        return false;
    };
    ext.eq_ignore_ascii_case("mp4")
        || ext.eq_ignore_ascii_case("mov")
        || ext.eq_ignore_ascii_case("webm")
        || ext.eq_ignore_ascii_case("m4v")
}

/// Validates initial slot/byte budgets, file size, and video MIME/extension (`extractScanVideo`).
pub fn validate_video_import(
    slots: f64,
    bytes: f64,
    file_size: f64,
    file_type: &str,
    file_name: &str,
) -> VideoImportCheck {
    if !(slots >= VIDEO_MIN_SLOTS && bytes > 0.0) {
        return VideoImportCheck::Limit;
    }
    if file_size.is_nan()
        || file_size <= 0.0
        || !(is_supported_video_mime(file_type) || has_supported_video_ext(file_name))
    {
        return VideoImportCheck::Unsupported;
    }
    if file_size > VIDEO_MAX_FILE_BYTES {
        return VideoImportCheck::TooLarge;
    }
    let cache_limit = js_min(VIDEO_CACHE_LIMIT_BYTES, bytes / VIDEO_CACHE_BUDGET_DIVISOR);
    VideoImportCheck::Ok { cache_limit }
}

/// Validates video picture dimensions (`validSize` in `scan-video.ts`).
pub fn is_valid_video_size(width: f64, height: f64) -> bool {
    js_min(width, height) >= VIDEO_MIN_SIDE
        && js_max(width, height) <= VIDEO_MAX_SIDE
        && width * height <= VIDEO_MAX_PIXELS
}

/// Duration validation and seek schedule parameters (`extractScanVideo`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum VideoScheduleResult {
    Ok {
        intervals: usize,
        inset: f64,
        end: f64,
    },
    Unsupported,
    TooLong,
}

/// Computes sample intervals, initial inset, and final seek timestamp from video duration.
pub fn plan_video_schedule(duration: f64) -> VideoScheduleResult {
    if !duration.is_finite() || duration <= 0.0 {
        return VideoScheduleResult::Unsupported;
    }
    if duration > VIDEO_MAX_SECONDS {
        return VideoScheduleResult::TooLong;
    }
    let intervals =
        ((VIDEO_MAX_SAMPLES - 1) as f64).min((duration * VIDEO_SAMPLES_PER_SECOND).ceil()) as usize;
    let inset = VIDEO_INSET_MAX_SECONDS.min(duration / VIDEO_INSET_DURATION_DIVISOR);
    let end = duration - inset;
    VideoScheduleResult::Ok {
        intervals,
        inset,
        end,
    }
}

/// Progress percentage and optional seek timestamp for sample step `index` (`extractScanVideo`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct VideoSampleStep {
    pub percent: i32,
    pub seek_time: Option<f64>,
}

/// Computes progress percentage and seek timestamp for iteration `index` of `0..=intervals`.
pub fn video_sample_step(
    index: usize,
    intervals: usize,
    inset: f64,
    end: f64,
    ready_state: i32,
    current_time: f64,
) -> Option<VideoSampleStep> {
    if intervals == 0 {
        return None;
    }
    let percent = ((100.0 * index as f64) / (intervals as f64)).floor() as i32;
    let seek_time = if index == 0 && ready_state < VIDEO_READY_STATE_MIN {
        Some(inset)
    } else if index != 0 || (current_time != 0.0 && !current_time.is_nan()) {
        Some(end * (index as f64) / (intervals as f64))
    } else {
        None
    };
    Some(VideoSampleStep { percent, seek_time })
}

/// Whether `extractScanVideo` should attempt encoding a cached cropped comic preview.
pub fn video_can_cache_preview(
    has_region: bool,
    cached: f64,
    remaining: f64,
    cache_limit: f64,
) -> bool {
    !has_region && cached < js_min(remaining, cache_limit)
}

/// Whether an encoded cropped preview fits within the preview cache budget.
pub fn video_should_keep_preview(
    cached: f64,
    page_size: f64,
    remaining: f64,
    cache_limit: f64,
) -> bool {
    cached + page_size <= js_min(remaining, cache_limit)
}

/// Evicts most-recent cached preview blobs until `cached <= remaining`.
/// Entries without a cached blob are represented by a negative size (e.g. `-1.0`).
pub fn video_evict_preview_cache(
    mut cached: f64,
    remaining: f64,
    blob_sizes: &[f64],
) -> (f64, Vec<usize>) {
    let mut evicted = Vec::new();
    let mut j = blob_sizes.len();
    while cached > remaining && j > 0 {
        j -= 1;
        let size = blob_sizes[j];
        if size < 0.0 || size.is_nan() {
            continue;
        }
        cached -= size;
        evicted.push(j);
    }
    (cached, evicted)
}

/// Step A of video frame selection (`extractScanVideo`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VideoFrameTransition {
    SkipEmpty,
    NoPending,
    RepeatPending,
    SavePending,
    DropPending { fast: bool },
}

/// Evaluates whether the incoming video grid is blank, repeats pending, saves pending, or drops pending.
pub fn video_frame_transition(
    grid: &[u8],
    pending_grid: Option<&[u8]>,
    pending_stable: bool,
    pending_overlap: usize,
    mode: ScanMode,
) -> VideoFrameTransition {
    if is_empty_scan(grid) {
        return VideoFrameTransition::SkipEmpty;
    }
    let Some(p_grid) = pending_grid else {
        return VideoFrameTransition::NoPending;
    };
    if same_scan(p_grid, grid) {
        return VideoFrameTransition::RepeatPending;
    }
    let next = if mode == ScanMode::Page {
        0
    } else {
        scan_overlap(p_grid, grid)
    };
    let keep = if pending_overlap > 0 {
        (pending_overlap as f64) <= (SCAN_H as f64) * VIDEO_KEYFRAME_OVERLAP_RATIO
            || ((pending_overlap + next) as f64) < (SCAN_H as f64) * VIDEO_COMBINED_OVERLAP_RATIO
    } else {
        pending_stable || next > 0
    };
    if keep {
        VideoFrameTransition::SavePending
    } else {
        VideoFrameTransition::DropPending {
            fast: pending_overlap == 0 && mode != ScanMode::Scroll,
        }
    }
}

/// Step B of video frame selection (`extractScanVideo`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct VideoFrameCandidate {
    pub overlap: usize,
    pub base_sharpness: f64,
}

/// Checks whether the incoming video grid duplicates `previous`, otherwise computes overlap and base sharpness.
pub fn video_frame_candidate(
    grid: &[u8],
    previous_grid: Option<&[u8]>,
    has_pending: bool,
    pending_overlap: usize,
    mode: ScanMode,
) -> Option<VideoFrameCandidate> {
    if let Some(prev) = previous_grid
        && same_scan(prev, grid)
    {
        return None;
    }
    let overlap = if has_pending {
        pending_overlap
    } else if let Some(prev) = previous_grid
        && mode != ScanMode::Page
    {
        scan_overlap(prev, grid)
    } else {
        0
    };
    Some(VideoFrameCandidate {
        overlap,
        base_sharpness: scan_sharpness(grid),
    })
}

/// Step C of video frame selection (`extractScanVideo`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct VideoFrameAccept {
    pub sharpness: f64,
    pub replace: bool,
}

/// Combines overview and native-patch sharpness and decides whether to replace `pending`.
pub fn video_frame_accept(
    base_sharpness: f64,
    patches: Option<&[u8]>,
    has_pending: bool,
    pending_sharpness: f64,
) -> VideoFrameAccept {
    let sharpness = match patches {
        Some(p) => base_sharpness + VIDEO_PATCH_SHARPNESS_WEIGHT * scan_sharpness(p),
        None => base_sharpness,
    };
    let replace = if has_pending {
        !matches!(
            sharpness.partial_cmp(&(pending_sharpness * VIDEO_SHARPNESS_GAIN)),
            Some(Ordering::Less | Ordering::Equal)
        )
    } else {
        true
    };
    VideoFrameAccept { sharpness, replace }
}

// ---- Live Tab Frame Trim ----

/// Source Y crop offset and destination canvas dimensions for `trimLiveFrame`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LiveFrameTrimRect {
    pub crop_y: f64,
    pub width: f64,
    pub height: f64,
}

/// Computes source Y offset and destination dimensions for trimming an
/// overlapping top band from a live-tab frame (`trimLiveFrame`).
pub fn trim_live_frame_rect(
    bitmap_width: f64,
    bitmap_height: f64,
    rows: f64,
) -> Option<LiveFrameTrimRect> {
    if !bitmap_width.is_finite()
        || !bitmap_height.is_finite()
        || !rows.is_finite()
        || bitmap_width <= 0.0
        || bitmap_height <= 0.0
        || rows < 0.0
    {
        return None;
    }
    let crop_y = js_round(rows * bitmap_height / (LIVE_STRIP_HEIGHT as f64));
    let height = bitmap_height - crop_y;
    if height <= 0.0 {
        return None;
    }
    Some(LiveFrameTrimRect {
        crop_y,
        width: bitmap_width,
        height,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scan_matcher::SCAN_SIZE;
    use crate::scan_seams::ROW_WIDTH;

    fn make_grid(pixel: impl Fn(usize, usize) -> u8) -> Vec<u8> {
        (0..SCAN_SIZE)
            .map(|i| pixel(i % SCAN_W, i / SCAN_W))
            .collect()
    }

    fn comic(x: usize, y: usize, seed: usize) -> u8 {
        if !(5..SCAN_W - 5).contains(&x) {
            return 25;
        }
        let row = y % 31;
        if !(7..SCAN_W - 7).contains(&x) || row >= 28 {
            return 248;
        }
        if x == 7 || x == SCAN_W - 8 || row == 0 || row == 27 {
            return 12;
        }
        let panel = y / 31 + seed;
        let dx = x as isize - 17;
        let dy = row as isize - 9;
        let balloon = dx * dx + 2 * dy * dy;
        if balloon < 52 {
            return if balloon >= 40 || (row.is_multiple_of(3) && !x.is_multiple_of(5)) {
                35
            } else {
                253
            };
        }
        let ink = (((x * 29 + panel * 97) * (y * 53 + panel * 13)) ^ ((x + panel) * 331)) & 255;
        if ink < 46 { 18 } else { (150 + ink % 90) as u8 }
    }

    fn viewport(top: usize, seed: usize) -> Vec<u8> {
        make_grid(|x, y| comic(x, y + top, seed))
    }

    struct PendingState {
        grid: Vec<u8>,
        since: f64,
        sharpness: f64,
        overlaps: bool,
        keyframe: bool,
        snapshot_id: usize,
    }

    struct TestSampler {
        mode: ScanMode,
        pending: Option<PendingState>,
        captured: Vec<(Vec<u8>, usize)>,
        skipped: usize,
        current_snapshot: usize,
    }

    impl TestSampler {
        fn new(mode: ScanMode) -> Self {
            Self {
                mode,
                pending: None,
                captured: Vec::new(),
                skipped: 0,
                current_snapshot: 0,
            }
        }

        fn clear(&mut self) {
            self.pending = None;
        }

        fn flush(&mut self) {
            if let Some(ready) = self.pending.take() {
                assert_eq!(ready.snapshot_id, self.current_snapshot);
                self.captured.push((ready.grid, ready.snapshot_id));
            }
        }

        fn observe(&mut self, grid: Vec<u8>, snap_id: usize, now: f64, detail: Option<f64>) {
            let has_detail = detail.is_some();
            if let Some(p) = &self.pending {
                let action = sampler_evaluate_pending(
                    &p.grid,
                    &grid,
                    self.mode,
                    !self.captured.is_empty(),
                    p.since,
                    p.sharpness,
                    p.overlaps,
                    p.keyframe,
                    now,
                    has_detail,
                );
                match action {
                    SamplerPendingAction::SameResolved {
                        replace,
                        sharpness,
                        flush,
                    } => {
                        if replace {
                            self.current_snapshot = snap_id;
                            let p = self.pending.as_mut().unwrap();
                            p.sharpness = sharpness;
                            p.grid = grid;
                            p.snapshot_id = snap_id;
                        }
                        if flush {
                            self.flush();
                        }
                        return;
                    }
                    SamplerPendingAction::SameNeedsDetail => {
                        let sharpness = detail.unwrap();
                        let p = self.pending.as_mut().unwrap();
                        let (replace, flush) =
                            sampler_same_frame_decision(sharpness, p.sharpness, p.since, now, true);
                        if replace {
                            self.current_snapshot = snap_id;
                            p.sharpness = sharpness;
                            p.grid = grid;
                            p.snapshot_id = snap_id;
                        }
                        if flush {
                            self.flush();
                        }
                        return;
                    }
                    SamplerPendingAction::FlushPending => self.flush(),
                    SamplerPendingAction::DropPending { skipped } => {
                        if skipped {
                            self.skipped += 1;
                        }
                        self.clear();
                    }
                }
            }
            let last = self.captured.last().map(|(g, _)| g.as_slice());
            let Some(cand) = sampler_evaluate_candidate(&grid, last, self.mode, has_detail) else {
                return;
            };
            self.current_snapshot = snap_id;
            let sharpness = detail.unwrap_or(cand.sharpness);
            self.pending = Some(PendingState {
                grid,
                since: now,
                sharpness,
                overlaps: cand.overlaps,
                keyframe: cand.keyframe,
                snapshot_id: snap_id,
            });
            if cand.flush_now {
                self.flush();
            }
        }
    }

    #[test]
    fn sampler_page_turns_blanks_and_brief_animation() {
        let mut s = TestSampler::new(ScanMode::Page);
        let pages: Vec<Vec<u8>> = (0..30).map(|i| viewport(0, i + 1)).collect();
        for (i, page) in pages.iter().enumerate() {
            let at = (i * 333) as f64;
            s.observe(page.clone(), i * 4, at, None);
            s.observe(page.clone(), i * 4 + 1, at + 152.0, None);
            s.observe(vec![255u8; SCAN_SIZE], i * 4 + 2, at + 230.0, None);
            s.observe(viewport(0, i + 100), i * 4 + 3, at + 295.0, None);
        }
        s.clear();
        assert_eq!(s.skipped, 29);
        assert_eq!(
            s.captured.iter().map(|(g, _)| g).collect::<Vec<_>>(),
            pages.iter().collect::<Vec<_>>()
        );
    }

    #[test]
    fn sampler_flush_clear_and_hd_detail_selection() {
        let mut s = TestSampler::new(ScanMode::Auto);
        s.observe(viewport(0, 1), 1, 0.0, None);
        s.observe(viewport(0, 15), 2, 220.0, None);
        s.flush();
        s.flush();
        assert_eq!(s.captured.len(), 2);
        s.observe(viewport(0, 25), 3, 430.0, None);
        s.clear();
        s.flush();
        assert_eq!(s.captured.len(), 2);

        let mut hd = TestSampler::new(ScanMode::Scroll);
        hd.observe(viewport(0, 1), 10, 0.0, Some(10.0));
        hd.observe(viewport(0, 1), 60, 154.0, Some(60.0));
        hd.observe(viewport(0, 1), 30, 210.0, Some(30.0));
        assert_eq!(hd.captured.len(), 1);
        hd.observe(viewport(64, 1), 12, 240.0, Some(12.0));
        hd.observe(viewport(64, 1), 54, 298.0, Some(54.0));
        hd.observe(viewport(64, 1), 15, 315.0, Some(15.0));
        hd.flush();
        assert_eq!(
            hd.captured.iter().map(|(_, id)| *id).collect::<Vec<_>>(),
            vec![60, 54]
        );

        let mut fast_hd = TestSampler::new(ScanMode::Scroll);
        for n in 0..=20 {
            fast_hd.observe(viewport(n * 10, 1), n, (22 * n) as f64, Some(10.0));
        }
        fast_hd.flush();
        assert_eq!(
            fast_hd
                .captured
                .iter()
                .map(|(g, _)| g.clone())
                .collect::<Vec<_>>(),
            [0, 60, 120, 180, 200]
                .into_iter()
                .map(|top| viewport(top, 1))
                .collect::<Vec<_>>()
        );
    }

    #[test]
    fn sampler_continuous_scroll_and_overlap_rows() {
        let mut s = TestSampler::new(ScanMode::Auto);
        s.observe(viewport(0, 1), 0, 0.0, None);
        s.observe(viewport(0, 1), 0, 140.0, None);
        for n in 1..=20 {
            s.observe(viewport(n * 10, 1), n, (140 + 22 * n) as f64, None);
        }
        s.flush();
        assert_eq!(s.captured.len(), 5);
        assert_eq!(s.skipped, 0);
        let seams: Vec<f64> = (0..s.captured.len())
            .map(|i| {
                let prev = i.checked_sub(1).map(|j| s.captured[j].0.as_slice());
                overlap_rows(
                    prev,
                    960.0,
                    1280.0,
                    &s.captured[i].0,
                    960.0,
                    1280.0,
                    ScanMode::Auto,
                )
            })
            .collect();
        assert_eq!(seams, vec![0.0, 680.0, 680.0, 680.0, 1080.0]);
        assert_eq!(
            overlap_rows(
                Some(&s.captured[0].0),
                960.0,
                1280.0,
                &s.captured[1].0,
                960.0,
                1280.0,
                ScanMode::Page,
            ),
            0.0
        );
        assert_eq!(
            overlap_rows(
                Some(&s.captured[0].0),
                960.0,
                1280.0,
                &s.captured[1].0,
                800.0,
                1280.0,
                ScanMode::Scroll,
            ),
            0.0
        );

        let mut immediate = TestSampler::new(ScanMode::Scroll);
        immediate.observe(viewport(0, 1), 0, 0.0, None);
        immediate.observe(viewport(8, 1), 1, 22.0, None);
        immediate.observe(viewport(60, 1), 2, 55.0, None);
        immediate.flush();
        assert_eq!(
            immediate
                .captured
                .iter()
                .map(|(g, _)| g.clone())
                .collect::<Vec<_>>(),
            vec![viewport(0, 1), viewport(60, 1)]
        );
    }

    #[test]
    fn patch_origins_soft_detection_sizes_and_filenames() {
        assert_eq!(scan_patch_origins(0.0, 0.0, 47.0, 128.0, 32.0), None);
        assert_eq!(scan_patch_origins(0.0, 0.0, 48.0, 31.0, 32.0), None);
        assert_eq!(
            scan_patch_origins(10.0, 20.0, 448.0, 432.0, 32.0),
            Some([
                (158.0, 160.0),
                (262.0, 160.0),
                (158.0, 280.0),
                (262.0, 280.0),
            ])
        );

        // Flat grid is not soft (gradient == 0 <= len * 3)
        assert!(!is_soft_scan_patch(&vec![128u8; SCAN_SIZE]));
        // Smooth linear ramp has positive gradient and zero second difference -> soft
        let ramp: Vec<u8> = (0..SCAN_SIZE).map(|i| ((i % SCAN_W) * 5) as u8).collect();
        assert!(is_soft_scan_patch(&ramp));
        // Alternating checkerboard has high second difference (4x gradient) -> sharp
        let sharp: Vec<u8> = (0..SCAN_SIZE)
            .map(|i| {
                if (i % SCAN_W).is_multiple_of(2) {
                    0
                } else {
                    200
                }
            })
            .collect();
        assert!(!is_soft_scan_patch(&sharp));

        assert!(is_supported_scan_replacement_file(100.0, "image/png"));
        assert!(is_supported_scan_replacement_file(1.0, "image/jpeg"));
        assert!(is_supported_scan_replacement_file(1.0, "image/webp"));
        assert!(!is_supported_scan_replacement_file(0.0, "image/png"));
        assert!(!is_supported_scan_replacement_file(100.0, "image/svg+xml"));

        assert!(is_valid_replacement_frame_size(16.0, 16.0));
        assert!(!is_valid_replacement_frame_size(15.0, 100.0));
        assert!(!is_valid_replacement_frame_size(16385.0, 100.0));
        assert!(!is_valid_replacement_frame_size(8000.0, 4001.0));
        assert!(is_valid_replacement_frame_size(8000.0, 4000.0));

        assert_eq!(
            scan_capture_size(3840.0, 2160.0, true),
            Some((3840.0, 2160.0))
        );
        assert_eq!(
            scan_capture_size(3840.0, 2160.0, false),
            Some((2160.0, 1215.0))
        );
        assert_eq!(scan_capture_size(700.0, 999.0, false), Some((700.0, 999.0)));
        assert_eq!(scan_capture_size(15.0, 100.0, true), None);

        assert_eq!(scan_filename("image/png", 0), "001.png");
        assert_eq!(scan_filename("image/webp", 9), "010.webp");
        assert_eq!(scan_filename("image/jpeg", 999), "1000.jpg");
        assert_eq!(scan_filename("", 2), "003.jpg");

        assert!(!should_prepare_crop(799.0, 1000.0, false));
        assert!(should_prepare_crop(800.0, 1000.0, false));
        assert!(should_prepare_crop(400.0, 1000.0, true));
    }

    #[test]
    fn manual_overlap_validation_and_strip_planning() {
        assert_eq!(
            validate_manual_overlap(
                ScanMode::Scroll,
                600.0,
                800.0,
                true,
                600.0,
                800.0,
                true,
                0.0
            ),
            Some(0)
        );
        assert_eq!(
            validate_manual_overlap(
                ScanMode::Scroll,
                600.0,
                800.0,
                true,
                600.0,
                800.0,
                true,
                799.0
            ),
            Some(799)
        );
        for bad in [-1.0, 800.0, 5000.0, 20.5, f64::NAN] {
            assert_eq!(
                validate_manual_overlap(
                    ScanMode::Scroll,
                    600.0,
                    800.0,
                    true,
                    600.0,
                    800.0,
                    true,
                    bad
                ),
                None
            );
        }
        assert_eq!(
            validate_manual_overlap(ScanMode::Page, 600.0, 800.0, true, 600.0, 800.0, true, 30.0),
            None
        );

        // Odd seam split across 3 frames matching scan_assembly.test.cts
        let mut costs = vec![0.0f32; MAX_STRIP];
        let rows = vec![128u8; 256 * ROW_WIDTH];
        let p0 = plan_frame_strip_ops(&mut costs, 0, &rows, 0, 256, 161, true).unwrap();
        assert_eq!(
            p0.ops,
            vec![StripOp::Copy {
                src_y: 0,
                dst_y: 0,
                rows: 176
            }]
        );
        assert_eq!((p0.next_used, p0.next_top), (176, 81));

        let p1 = plan_frame_strip_ops(&mut costs, p0.next_used, &rows, p0.next_top, 256, 161, true)
            .unwrap();
        assert_eq!(
            p1.ops,
            vec![StripOp::Copy {
                src_y: 81,
                dst_y: 176,
                rows: 95
            }]
        );
        assert_eq!((p1.next_used, p1.next_top), (271, 81));

        let p2 = plan_frame_strip_ops(&mut costs, p1.next_used, &rows, p1.next_top, 256, 0, false)
            .unwrap();
        assert_eq!(
            p2.ops,
            vec![
                StripOp::Copy {
                    src_y: 81,
                    dst_y: 271,
                    rows: 175
                },
                StripOp::Emit {
                    count: 446,
                    remaining: 0
                }
            ]
        );
        assert_eq!((p2.next_used, p2.next_top), (0, 0));

        // Multi-strip overflow cuts in a quiet gutter
        let mut big_costs = vec![0.0f32; MAX_STRIP];
        let mut used = 0usize;
        let mut top = 0usize;
        let mut emitted = Vec::new();
        let make_frame_rows = |origin: usize, height: usize| -> Vec<u8> {
            (0..height * ROW_WIDTH)
                .map(|i| {
                    let line = origin + i / ROW_WIDTH;
                    let col = i % ROW_WIDTH;
                    if (2780..=2830).contains(&line) {
                        255
                    } else {
                        (((line * 171 + col * 163) ^ (col * line * 33)) & 255) as u8
                    }
                })
                .collect()
        };
        for frame_idx in 0..6usize {
            let origin = frame_idx * 900;
            let connected = frame_idx < 5;
            let overlap = if connected { 60 } else { 0 };
            let r = make_frame_rows(origin, 960);
            let plan = plan_frame_strip_ops(&mut big_costs, used, &r, top, 960, overlap, connected)
                .unwrap();
            for op in plan.ops {
                if let StripOp::Emit { count, .. } = op {
                    emitted.push(count);
                }
            }
            used = plan.next_used;
            top = plan.next_top;
        }
        assert!(emitted.len() >= 2);
        assert!((2780..2830).contains(&emitted[0]));
        assert_eq!(emitted.iter().sum::<usize>(), 5 * 900 + 960);
        assert!(plan_frame_strip_ops(&mut [0.0f32; 10], 0, &rows, 0, 256, 0, false).is_err());
    }

    #[test]
    fn video_validation_schedule_cache_and_frame_selection() {
        assert_eq!(
            validate_video_import(1.0, 300.0, 100.0, "", "clip.M4V"),
            VideoImportCheck::Ok { cache_limit: 100.0 }
        );
        assert_eq!(
            validate_video_import(1.0, 120.0 * 1024.0 * 1024.0, 100.0, "video/x-m4v", "clip"),
            VideoImportCheck::Ok {
                cache_limit: 32.0 * 1024.0 * 1024.0
            }
        );
        assert_eq!(
            validate_video_import(0.0, 100.0, 10.0, "video/mp4", "a.mp4"),
            VideoImportCheck::Limit
        );
        assert_eq!(
            validate_video_import(1.0, 100.0, 0.0, "video/mp4", "a.mp4"),
            VideoImportCheck::Unsupported
        );
        assert_eq!(
            validate_video_import(
                1.0,
                100.0,
                512.0 * 1024.0 * 1024.0 + 1.0,
                "video/mp4",
                "a.mp4"
            ),
            VideoImportCheck::TooLarge
        );

        assert!(is_valid_video_size(16.0, 16.0));
        assert!(!is_valid_video_size(15.0, 100.0));
        assert!(!is_valid_video_size(8193.0, 100.0));
        assert!(!is_valid_video_size(4001.0, 4000.0));
        assert!(is_valid_video_size(4000.0, 4000.0));

        assert_eq!(plan_video_schedule(0.0), VideoScheduleResult::Unsupported);
        assert_eq!(plan_video_schedule(601.0), VideoScheduleResult::TooLong);
        assert_eq!(
            plan_video_schedule(600.0),
            VideoScheduleResult::Ok {
                intervals: 1799,
                inset: 0.001,
                end: 599.999
            }
        );
        assert_eq!(
            video_sample_step(0, 10, 0.001, 1.999, 1, 0.0),
            Some(VideoSampleStep {
                percent: 0,
                seek_time: Some(0.001)
            })
        );
        assert_eq!(
            video_sample_step(0, 10, 0.001, 1.999, 2, 0.0),
            Some(VideoSampleStep {
                percent: 0,
                seek_time: None
            })
        );
        assert_eq!(
            video_sample_step(0, 10, 0.001, 1.999, 2, 2.0),
            Some(VideoSampleStep {
                percent: 0,
                seek_time: Some(0.0)
            })
        );

        assert!(video_can_cache_preview(false, 10.0, 50.0, 40.0));
        assert!(!video_can_cache_preview(true, 10.0, 50.0, 40.0));
        assert!(video_should_keep_preview(10.0, 30.0, 50.0, 40.0));
        assert!(!video_should_keep_preview(10.0, 31.0, 50.0, 40.0));
        assert_eq!(
            video_evict_preview_cache(100.0, 40.0, &[30.0, -1.0, 40.0, 30.0]),
            (30.0, vec![3, 2])
        );

        // Video frame selection ported from scan_video.test.cts
        let mut seed = 17u64;
        let strip: Vec<u8> = (0..2048 * SCAN_W)
            .map(|_| {
                seed = (seed * 16807) % 2_147_483_647;
                (seed % 256) as u8
            })
            .collect();
        let art = |row: usize| -> Vec<u8> { strip[row * SCAN_W..(row + SCAN_H) * SCAN_W].to_vec() };
        let blank = vec![240u8; SCAN_SIZE];

        let run_video = |rows: &[Option<usize>], mode: ScanMode, soft_idx: Option<usize>| {
            let mut previous: Option<Vec<u8>> = None;
            let mut pending: Option<(Vec<u8>, bool, f64, usize, usize)> = None;
            let mut saved = Vec::new();
            let mut fast = false;
            for (idx, &row) in rows.iter().enumerate() {
                let grid = match row {
                    Some(r) => art(r),
                    None => blank.clone(),
                };
                let tr = video_frame_transition(
                    &grid,
                    pending.as_ref().map(|p| p.0.as_slice()),
                    pending.as_ref().is_some_and(|p| p.1),
                    pending.as_ref().map_or(0, |p| p.3),
                    mode,
                );
                if tr == VideoFrameTransition::SkipEmpty {
                    continue;
                }
                let repeat = tr == VideoFrameTransition::RepeatPending;
                match tr {
                    VideoFrameTransition::SavePending => {
                        let p = pending.take().unwrap();
                        saved.push(p.4);
                        previous = Some(p.0);
                    }
                    VideoFrameTransition::DropPending { fast: f } => {
                        if f {
                            fast = true;
                        }
                        pending = None;
                    }
                    _ => {}
                }
                let Some(cand) = video_frame_candidate(
                    &grid,
                    previous.as_deref(),
                    pending.is_some(),
                    pending.as_ref().map_or(0, |p| p.3),
                    mode,
                ) else {
                    continue;
                };
                let patches = if soft_idx == Some(idx) {
                    blank.as_slice()
                } else {
                    grid.as_slice()
                };
                let accept = video_frame_accept(
                    cand.base_sharpness,
                    Some(patches),
                    pending.is_some(),
                    pending.as_ref().map_or(0.0, |p| p.2),
                );
                if let Some(p) = pending.as_mut() {
                    p.1 = true;
                    if !accept.replace {
                        continue;
                    }
                }
                pending = Some((grid, repeat, accept.sharpness, cand.overlap, idx));
            }
            if let Some(p) = pending {
                saved.push(p.4);
            }
            (saved, fast)
        };

        let (page_saved, page_fast) = run_video(
            &[
                None,
                Some(0),
                Some(0),
                Some(0),
                None,
                Some(0),
                Some(900),
                Some(300),
                Some(300),
                Some(600),
            ],
            ScanMode::Page,
            Some(1),
        );
        assert_eq!(page_saved, vec![2, 7, 9]);
        assert!(page_fast);

        for mode in [ScanMode::Auto, ScanMode::Scroll] {
            let (scroll_saved, scroll_fast) = run_video(
                &[
                    Some(0),
                    Some(20),
                    Some(40),
                    Some(60),
                    Some(80),
                    Some(100),
                    Some(120),
                    Some(130),
                ],
                mode,
                None,
            );
            assert_eq!(scroll_saved, vec![0, 3, 6, 7]);
            assert!(!scroll_fast);
        }

        let (jump_saved, _) = run_video(&[Some(0), Some(50), Some(125)], ScanMode::Auto, None);
        assert_eq!(jump_saved, vec![0, 1, 2]);
    }

    #[test]
    fn live_frame_trim_rect_geometry_and_validation() {
        assert_eq!(
            trim_live_frame_rect(800.0, 1200.0, 0.0),
            Some(LiveFrameTrimRect {
                crop_y: 0.0,
                width: 800.0,
                height: 1200.0
            })
        );
        assert_eq!(
            trim_live_frame_rect(800.0, 1200.0, 60.0),
            Some(LiveFrameTrimRect {
                crop_y: 300.0,
                width: 800.0,
                height: 900.0
            })
        );
        // Half-up rounding: 1 * 120 / 240 = 0.5 -> 1
        assert_eq!(
            trim_live_frame_rect(500.0, 120.0, 1.0),
            Some(LiveFrameTrimRect {
                crop_y: 1.0,
                width: 500.0,
                height: 119.0
            })
        );
        assert_eq!(trim_live_frame_rect(800.0, 1200.0, 240.0), None);
        assert_eq!(trim_live_frame_rect(800.0, 1200.0, -1.0), None);
        assert_eq!(trim_live_frame_rect(0.0, 1200.0, 10.0), None);
        assert_eq!(trim_live_frame_rect(800.0, f64::NAN, 10.0), None);
    }
}
