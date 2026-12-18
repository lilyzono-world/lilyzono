//! Geometry, threshold, and selection rules for `cleanPage` and `inpaintMask`.

use super::boundaries::overlaps;
use super::glyphs;
use super::js_round;
use super::windows::{MODEL_SIDE, Rect};
use crate::scene;
use std::cmp::Ordering;

const INK_BOUNDS_MAX_PIXELS: f64 = 4_000_000.0;
const SEPARATE_INK_MAX_PIXELS: f64 = 512.0 * 512.0;
const PAPER_FILL_MAX_PIXELS: f64 = 1_200_000.0;
const PAPER_FILL_MAX_SIDE: f64 = 4096.0;
const PAPER_FILL_ENCLOSED_MAX_PIXELS: f64 = 1_600_000.0;
const SCREENTONE_MARGIN: f64 = 20.0;
const SCREENTONE_MIN_SIDE: f64 = 20.0;
const SCREENTONE_MAX_PIXELS: f64 = 512.0 * 512.0;
const MARGIN_FILL_DISTANCE: f64 = 12.0;
const SEAM_SAMPLE_PAD: f64 = 3.0;
const TELEA_MAX_SHORT_SIDE: f64 = 210.0;
const TELEA_MAX_AREA: f64 = 45_000.0;
const TELEA_PAD: f64 = 4.0;
const TELEA_MIN_SIDE: f64 = 6.0;
const TELEA_MAX_PADDED_SHORT: f64 = 220.0;
const MAX_UNCLIPPED_EXTRAS: usize = 24;
const UNCLIPPED_EXTRA_MIN_SIDE: f64 = 12.0;
const RECOVERED_SCENE_MIN_OVERLAP: f64 = 0.72;
const ISOLATED_DIALOGUE_MAX_PIXELS: f64 = 160_000.0;
const CONTEXTUAL_WINDOW_MIN_SIDE: f64 = 160.0;
const LINEWORK_RECOVERY_MIN_SIDE: f64 = 56.0;
const SEAM_REVIEW_MIN_SCORE: f64 = 6.0;
const SEAM_REVIEW_MAX_CANDIDATES: usize = 3;
const SEAM_REVIEW_IMPROVE_RATIO: f64 = 0.88;
const RESIDUAL_SEAM_TOLERANCE: f64 = 1.5;

pub fn ink_bounds_fits(box_: Rect) -> bool {
    let w = box_.right - box_.left;
    let h = box_.bottom - box_.top;
    w > 0.0 && h > 0.0 && w * h <= INK_BOUNDS_MAX_PIXELS
}

pub fn separate_ink_fits(box_: Rect, rectangular: bool) -> bool {
    !rectangular && (box_.right - box_.left) * (box_.bottom - box_.top) <= SEPARATE_INK_MAX_PIXELS
}

/// Computes the sampling margin around `box_` for `paperFill`, or `None` when
/// the box exceeds the size caps.
pub fn paper_fill_margin(box_: Rect, enclosed: bool) -> Option<f64> {
    let w = box_.right - box_.left;
    let h = box_.bottom - box_.top;
    if w <= 0.0 || h <= 0.0 || w * h > PAPER_FILL_MAX_PIXELS || w.max(h) > PAPER_FILL_MAX_SIDE {
        return None;
    }
    let mut margin = if enclosed {
        (w.max(h) * 1.5).ceil().min(256.0)
    } else {
        4.0
    };
    while enclosed
        && margin > 12.0
        && (w + 2.0 * margin) * (h + 2.0 * margin) > PAPER_FILL_ENCLOSED_MAX_PIXELS
    {
        margin = (margin * 0.75).floor().max(12.0);
    }
    Some(margin)
}

/// Computes the screentone sampling rectangle clipped to the page and optional
/// panel, or `None` when the region is outside screentone fill bounds.
pub fn screentone_sample_box(
    box_: Rect,
    panel: Option<Rect>,
    page_w: f64,
    page_h: f64,
) -> Option<Rect> {
    if box_.right - box_.left > MODEL_SIDE || box_.bottom - box_.top > MODEL_SIDE {
        return None;
    }
    let mut x = (box_.left - SCREENTONE_MARGIN).max(0.0);
    let mut y = (box_.top - SCREENTONE_MARGIN).max(0.0);
    let mut end_x = (box_.right + SCREENTONE_MARGIN).min(page_w);
    let mut end_y = (box_.bottom + SCREENTONE_MARGIN).min(page_h);
    if let Some(panel) = panel {
        let inset_left = panel.left + 2.0;
        let inset_top = panel.top + 2.0;
        let inset_right = panel.right - 2.0;
        let inset_bottom = panel.bottom - 2.0;
        let use_inset = inset_left <= box_.left
            && inset_top <= box_.top
            && inset_right >= box_.right
            && inset_bottom >= box_.bottom;
        x = x.max(if use_inset { inset_left } else { panel.left });
        y = y.max(if use_inset { inset_top } else { panel.top });
        end_x = end_x.min(if use_inset { inset_right } else { panel.right });
        end_y = end_y.min(if use_inset {
            inset_bottom
        } else {
            panel.bottom
        });
    }
    let width = end_x - x;
    let height = end_y - y;
    if width < SCREENTONE_MIN_SIDE
        || height < SCREENTONE_MIN_SIDE
        || width * height > SCREENTONE_MAX_PIXELS
    {
        return None;
    }
    Some(Rect::new(x, y, end_x, end_y))
}

/// Returns a 4-bit mask of page edges (0=left, 1=right, 2=top, 3=bottom) within
/// 12 px of `source` when `source` fits the margin-fill caps.
pub fn margin_fill_edges(source: Rect, page_w: f64, page_h: f64) -> u32 {
    let box_w = source.right - source.left;
    let box_h = source.bottom - source.top;
    let distances = [
        source.left,
        page_w - source.right,
        source.top,
        page_h - source.bottom,
    ];
    let min_dist = distances[0]
        .min(distances[1])
        .min(distances[2])
        .min(distances[3]);
    if min_dist > MARGIN_FILL_DISTANCE
        || box_w * box_h > PAPER_FILL_MAX_PIXELS
        || box_w.max(box_h) > PAPER_FILL_MAX_SIDE
    {
        return 0;
    }
    let mut mask = 0u32;
    for (edge, &distance) in distances.iter().enumerate() {
        if distance <= MARGIN_FILL_DISTANCE {
            mask |= 1u32 << edge;
        }
    }
    mask
}

/// Source and destination crop parameters when drawing a panel-clipped redraw
/// tile `[sx_pos, sy_pos, sw, sh, dx, dy, dw, dh]`.
pub fn redraw_panel_cut(box_: Rect, panel: Rect, sx: f64, sy: f64) -> [f64; 8] {
    let x = box_.left.max(panel.left);
    let y = box_.top.max(panel.top);
    let w = box_.right.min(panel.right) - x;
    let h = box_.bottom.min(panel.bottom) - y;
    [
        x,
        y,
        w,
        h,
        (x - box_.left) * sx,
        (y - box_.top) * sy,
        w * sx,
        h * sy,
    ]
}

pub fn outline_redraw_fits(box_: Rect, page_w: f64) -> bool {
    let limit = (page_w * 0.15).clamp(MODEL_SIDE / 4.0, MODEL_SIDE / 2.0);
    (box_.right - box_.left) <= limit && (box_.bottom - box_.top) <= limit
}

pub fn seam_sample_box(box_: Rect, page_w: f64, page_h: f64) -> Rect {
    Rect::new(
        (box_.left - SEAM_SAMPLE_PAD).max(0.0),
        (box_.top - SEAM_SAMPLE_PAD).max(0.0),
        (box_.right + SEAM_SAMPLE_PAD).min(page_w),
        (box_.bottom + SEAM_SAMPLE_PAD).min(page_h),
    )
}

pub fn telea_sample_box(box_: Rect, page_w: f64, page_h: f64) -> Option<Rect> {
    let cw = box_.right - box_.left;
    let ch = box_.bottom - box_.top;
    if cw <= 0.0 || ch <= 0.0 || cw.min(ch) > TELEA_MAX_SHORT_SIDE || cw * ch > TELEA_MAX_AREA {
        return None;
    }
    let left = (box_.left - TELEA_PAD).max(0.0);
    let top = (box_.top - TELEA_PAD).max(0.0);
    let right = (box_.right + TELEA_PAD).min(page_w);
    let bottom = (box_.bottom + TELEA_PAD).min(page_h);
    let w = right - left;
    let h = bottom - top;
    if w < TELEA_MIN_SIDE || h < TELEA_MIN_SIDE || w.min(h) > TELEA_MAX_PADDED_SHORT {
        return None;
    }
    Some(Rect::new(left, top, right, bottom))
}

pub fn has_guarded_alpha(rgba: &[u8]) -> bool {
    rgba.as_chunks::<4>().0.iter().any(|px| px[3] >= 16)
}

pub fn flat_paper_tolerance(keep_screentone: bool) -> f64 {
    if keep_screentone { 14.0 } else { 24.0 }
}

pub fn remaining_paper_tolerance(is_free_text: bool, keep_screentone: bool) -> f64 {
    if is_free_text {
        4.0
    } else if keep_screentone {
        14.0
    } else {
        26.0
    }
}

pub fn window_inference_margin(win_boxes: &[Rect], artwork_regions: &[Rect]) -> f64 {
    if artwork_regions
        .iter()
        .any(|region| win_boxes.iter().any(|piece| overlaps(*region, *piece)))
    {
        10.0
    } else {
        0.0
    }
}

pub fn linework_recovery_fits(box_: Rect) -> bool {
    (box_.right - box_.left).max(box_.bottom - box_.top) >= LINEWORK_RECOVERY_MIN_SIDE
}

/// Selects up to 24 non-overlapping unclipped Koharu mask boxes (at least 12×12
/// px) that do not overlap existing normalized entries or earlier additions.
pub fn unclipped_extra_indices(
    extras: &[Rect],
    existing_norm: &[Rect],
    page_w: f64,
    page_h: f64,
) -> Vec<usize> {
    let mut active = existing_norm.to_vec();
    let mut selected = Vec::new();
    for (index, box_) in extras.iter().enumerate() {
        if selected.len() >= MAX_UNCLIPPED_EXTRAS {
            break;
        }
        if box_.right - box_.left < UNCLIPPED_EXTRA_MIN_SIDE
            || box_.bottom - box_.top < UNCLIPPED_EXTRA_MIN_SIDE
        {
            continue;
        }
        let norm = Rect::new(
            box_.left / page_w,
            box_.top / page_h,
            box_.right / page_w,
            box_.bottom / page_h,
        );
        if !active.iter().any(|entry| overlaps(*entry, norm)) {
            active.push(norm);
            selected.push(index);
        }
    }
    selected
}

/// Finds the best rejected `free_text` entry matching a recovered scene box
/// (overlap >= 0.72, breaking ties in favour of the latest candidate).
pub fn match_recovered_scene(region_source: Rect, candidates: &[(usize, Rect)]) -> Option<usize> {
    let mut best_overlap = RECOVERED_SCENE_MIN_OVERLAP;
    let mut target = None;
    for &(candidate_index, candidate_box) in candidates {
        let ov = scene::overlap(candidate_box, region_source);
        if ov >= best_overlap {
            best_overlap = ov;
            target = Some(candidate_index);
        }
    }
    target
}

pub fn white_search_box(source: Rect, page_w: f64, page_h: f64) -> Rect {
    let sw = source.right - source.left;
    let sh = source.bottom - source.top;
    let pad_x = if sh > sw * 1.25 {
        (sw * 0.25).ceil().min(16.0)
    } else if sw > sh * 1.25 {
        (sw * 0.15).ceil().clamp(12.0, 48.0)
    } else {
        (sw.max(sh) * 0.35).ceil().clamp(12.0, 32.0)
    };
    let pad_y = if sh > sw * 1.25 {
        (sh * 0.15).ceil().clamp(12.0, 48.0)
    } else if sw > sh * 1.25 {
        (sh * 0.25).ceil().min(16.0)
    } else {
        pad_x
    };
    Rect::new(
        (source.left - pad_x).max(0.0),
        (source.top - pad_y).max(0.0),
        (source.right + pad_x).min(page_w),
        (source.bottom + pad_y).min(page_h),
    )
}

pub fn white_reading_box(white_bounds: Rect, page_w: f64, page_h: f64) -> Rect {
    Rect::new(
        (white_bounds.left - 12.0).max(0.0),
        (white_bounds.top - 12.0).max(0.0),
        (white_bounds.right + 12.0).min(page_w),
        (white_bounds.bottom + 12.0).min(page_h),
    )
}

pub fn white_complete_box(source: Rect, wider: Rect, page_w: f64, page_h: f64) -> Rect {
    let sw = source.right - source.left;
    let sh = source.bottom - source.top;
    let pad_y = if sh > sw * 1.25 {
        (sh * 0.15).ceil().min(24.0)
    } else {
        0.0
    };
    let pad_x = if sh > sw * 1.25 {
        0.0
    } else {
        (sw * 0.30).ceil().min(20.0)
    };
    Rect::new(
        (wider.left - pad_x).max(0.0),
        (wider.top - pad_y).max(0.0),
        (wider.right + pad_x).min(page_w),
        (wider.bottom + pad_y).min(page_h),
    )
}

pub fn isolated_dialogue_region(source: Rect, balloon: Rect) -> Option<Rect> {
    let region = Rect::new(
        source.left.min(balloon.left),
        source.top.min(balloon.top),
        source.right.max(balloon.right),
        source.bottom.max(balloon.bottom),
    );
    if (region.right - region.left + 8.0) * (region.bottom - region.top + 8.0)
        > ISOLATED_DIALOGUE_MAX_PIXELS
    {
        return None;
    }
    Some(region)
}

pub fn koharu_source_pad(source_norm: Rect, page_w: f64, page_h: f64) -> f64 {
    let span_w = js_round((source_norm.right - source_norm.left) * page_w);
    let span_h = js_round((source_norm.bottom - source_norm.top) * page_h);
    js_round(span_w.max(span_h) * 0.04).clamp(4.0, 12.0)
}

pub fn fits_live_balloon(box_: Rect, balloon: Rect) -> bool {
    box_.left >= balloon.left + 2.0
        && box_.top >= balloon.top + 2.0
        && box_.right <= balloon.right - 2.0
        && box_.bottom <= balloon.bottom - 2.0
}

pub fn printed_padding(is_dialogue: bool, automatic: bool) -> f64 {
    if is_dialogue {
        0.0
    } else if automatic {
        2.0
    } else {
        24.0
    }
}

/// Returns `(box_padding, glyph_rim)` for an entry in the remaining-regions pass.
pub fn remaining_glyph_params(
    tight: Rect,
    sx: f64,
    sy: f64,
    discover: bool,
    is_free_text: bool,
    is_polygon: bool,
    has_segmentation: bool,
) -> (f64, f64) {
    let scale = sx.min(sy);
    let span = (tight.right - tight.left).min(tight.bottom - tight.top);
    let rim = glyphs::rim(span * scale);
    let padding = if is_polygon {
        0.0
    } else if !has_segmentation {
        2.0
    } else if discover && is_free_text {
        ((rim + 1.0) / scale).ceil()
    } else {
        6.0
    };
    let glyph_rim = if discover { rim } else { 4.0 };
    (padding, glyph_rim)
}

pub fn needs_contextual_window(items: &[(bool, Rect)]) -> bool {
    items.iter().any(|&(outlined, b)| {
        outlined && (b.right - b.left).max(b.bottom - b.top) >= CONTEXTUAL_WINDOW_MIN_SIDE
    })
}

pub fn seam_review_window_fits(win_box: Rect) -> bool {
    (win_box.right - win_box.left).max(win_box.bottom - win_box.top) <= MODEL_SIDE
}

pub fn seam_review_candidate(score: f64) -> bool {
    score >= SEAM_REVIEW_MIN_SCORE
}

/// Selects up to 3 indices with the highest scores (stable on ties).
pub fn select_seam_reviews(scores: &[f64]) -> Vec<usize> {
    let mut ranked: Vec<(usize, f64)> = scores.iter().copied().enumerate().collect();
    ranked.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(Ordering::Equal));
    ranked
        .into_iter()
        .take(SEAM_REVIEW_MAX_CANDIDATES)
        .map(|(i, _)| i)
        .collect()
}

pub fn seam_review_improved(alt_score: f64, score: f64) -> bool {
    alt_score < score * SEAM_REVIEW_IMPROVE_RATIO
}

pub fn residual_seam_ok(after_seam: f64, before_seam: f64) -> bool {
    after_seam <= before_seam + RESIDUAL_SEAM_TOLERANCE
}

pub fn sorted_unique_skipped(indices: &[u32]) -> Vec<u32> {
    let mut out = indices.to_vec();
    out.sort_unstable();
    out.dedup();
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paper_fill_margin_shrinks_large_enclosed_balloons() {
        assert_eq!(
            paper_fill_margin(Rect::new(0.0, 0.0, 100.0, 100.0), false),
            Some(4.0)
        );
        assert_eq!(
            paper_fill_margin(Rect::new(0.0, 0.0, 100.0, 100.0), true),
            Some(150.0)
        );
        assert_eq!(
            paper_fill_margin(Rect::new(0.0, 0.0, 1000.0, 1000.0), true),
            Some(108.0)
        );
        assert_eq!(
            paper_fill_margin(Rect::new(0.0, 0.0, 2000.0, 1000.0), true),
            None
        );
    }

    #[test]
    fn screentone_and_telea_sample_boxes_enforce_panel_and_size_caps() {
        let box_ = Rect::new(50.0, 50.0, 110.0, 110.0);
        let panel = Rect::new(40.0, 40.0, 120.0, 120.0);
        assert_eq!(
            screentone_sample_box(box_, Some(panel), 500.0, 500.0),
            Some(Rect::new(42.0, 42.0, 118.0, 118.0))
        );
        assert_eq!(
            screentone_sample_box(Rect::new(0.0, 0.0, 520.0, 50.0), None, 600.0, 600.0),
            None
        );

        assert_eq!(
            telea_sample_box(Rect::new(10.0, 10.0, 40.0, 40.0), 200.0, 200.0),
            Some(Rect::new(6.0, 6.0, 44.0, 44.0))
        );
        assert_eq!(
            telea_sample_box(Rect::new(0.0, 0.0, 215.0, 215.0), 400.0, 400.0),
            None
        );
    }

    #[test]
    fn white_boxes_and_scene_matching_respect_orientation_and_overlap_floor() {
        let tall = Rect::new(100.0, 100.0, 140.0, 260.0);
        let wider = white_search_box(tall, 500.0, 500.0);
        assert_eq!(wider, Rect::new(90.0, 76.0, 150.0, 284.0));
        assert_eq!(
            white_complete_box(tall, wider, 500.0, 500.0),
            Rect::new(90.0, 52.0, 150.0, 308.0)
        );
        assert_eq!(
            white_reading_box(Rect::new(5.0, 5.0, 20.0, 20.0), 100.0, 100.0),
            Rect::new(0.0, 0.0, 32.0, 32.0)
        );

        let region = Rect::new(10.0, 10.0, 110.0, 110.0);
        assert_eq!(
            match_recovered_scene(
                region,
                &[
                    (1, Rect::new(10.0, 10.0, 60.0, 60.0)),
                    (2, Rect::new(10.0, 10.0, 100.0, 100.0)),
                    (3, Rect::new(10.0, 10.0, 100.0, 100.0)),
                ]
            ),
            Some(3)
        );
    }

    #[test]
    fn unclipped_extras_seam_ranking_and_skipped_dedup_hold() {
        let extras = [
            Rect::new(0.0, 0.0, 10.0, 10.0),   // too small
            Rect::new(20.0, 20.0, 40.0, 40.0), // overlaps existing
            Rect::new(100.0, 100.0, 140.0, 140.0),
            Rect::new(120.0, 120.0, 160.0, 160.0), // overlaps previous extra
            Rect::new(200.0, 200.0, 240.0, 240.0),
        ];
        let existing = [Rect::new(0.02, 0.02, 0.08, 0.08)];
        assert_eq!(
            unclipped_extra_indices(&extras, &existing, 1000.0, 1000.0),
            vec![2, 4]
        );
        assert_eq!(
            select_seam_reviews(&[6.0, 12.0, 8.5, 12.0, 7.0]),
            vec![1, 3, 2]
        );
        assert!(seam_review_improved(8.7, 10.0));
        assert!(!seam_review_improved(8.8, 10.0));
        assert_eq!(sorted_unique_skipped(&[5, 2, 5, 0, 2]), vec![0, 2, 5]);
    }
}
