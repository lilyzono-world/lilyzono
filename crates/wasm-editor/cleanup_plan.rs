//! WASM bindings for `lilyzono_pipeline::cleanup::plan`.

use super::imaging::with_mask;
use lilyzono_pipeline::cleanup::plan;
use lilyzono_pipeline::cleanup::windows::Rect;
use std::cell::RefCell;

#[derive(Default)]
struct State {
    input: Vec<f64>,
    output: Vec<f64>,
}

thread_local! {
    static STATE: RefCell<State> = RefCell::default();
}

#[unsafe(no_mangle)]
pub extern "C" fn prepare_plan_input(len: usize) -> *mut f64 {
    STATE.with_borrow_mut(|s| {
        s.input.clear();
        s.input.resize(len, 0.0);
        s.input.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn plan_output() -> *const f64 {
    STATE.with_borrow(|s| s.output.as_ptr())
}

fn write_rect(r: Rect) {
    STATE.with_borrow_mut(|s| {
        s.output.clear();
        s.output.extend([r.left, r.top, r.right, r.bottom]);
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn plan_ink_bounds_fits(left: f64, top: f64, right: f64, bottom: f64) -> bool {
    plan::ink_bounds_fits(Rect::new(left, top, right, bottom))
}

#[unsafe(no_mangle)]
pub extern "C" fn plan_separate_ink_fits(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    rectangular: bool,
) -> bool {
    plan::separate_ink_fits(Rect::new(left, top, right, bottom), rectangular)
}

/// Returns the sampling margin, or `-1.0` when the region exceeds `paperFill` caps.
#[unsafe(no_mangle)]
pub extern "C" fn plan_paper_fill_margin(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    enclosed: bool,
) -> f64 {
    plan::paper_fill_margin(Rect::new(left, top, right, bottom), enclosed).unwrap_or(-1.0)
}

#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn plan_screentone_sample_box(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    has_panel: bool,
    pl: f64,
    pt: f64,
    pr: f64,
    pb: f64,
    page_w: f64,
    page_h: f64,
) -> bool {
    let panel = has_panel.then(|| Rect::new(pl, pt, pr, pb));
    let Some(sample) =
        plan::screentone_sample_box(Rect::new(left, top, right, bottom), panel, page_w, page_h)
    else {
        return false;
    };
    write_rect(sample);
    true
}

#[unsafe(no_mangle)]
pub extern "C" fn plan_margin_fill_edges(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    page_w: f64,
    page_h: f64,
) -> u32 {
    plan::margin_fill_edges(Rect::new(left, top, right, bottom), page_w, page_h)
}

#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn plan_redraw_panel_cut(
    bl: f64,
    bt: f64,
    br: f64,
    bb: f64,
    pl: f64,
    pt: f64,
    pr: f64,
    pb: f64,
    sx: f64,
    sy: f64,
) -> *const f64 {
    let cut = plan::redraw_panel_cut(Rect::new(bl, bt, br, bb), Rect::new(pl, pt, pr, pb), sx, sy);
    STATE.with_borrow_mut(|s| {
        s.output.clear();
        s.output.extend(cut);
        s.output.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn plan_outline_redraw_fits(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    page_w: f64,
) -> bool {
    plan::outline_redraw_fits(Rect::new(left, top, right, bottom), page_w)
}

#[unsafe(no_mangle)]
pub extern "C" fn plan_seam_sample_box(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    page_w: f64,
    page_h: f64,
) -> *const f64 {
    write_rect(plan::seam_sample_box(
        Rect::new(left, top, right, bottom),
        page_w,
        page_h,
    ));
    plan_output()
}

#[unsafe(no_mangle)]
pub extern "C" fn plan_telea_sample_box(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    page_w: f64,
    page_h: f64,
) -> bool {
    let Some(sample) = plan::telea_sample_box(Rect::new(left, top, right, bottom), page_w, page_h)
    else {
        return false;
    };
    write_rect(sample);
    true
}

#[unsafe(no_mangle)]
pub extern "C" fn plan_has_guarded_alpha(area: usize) -> bool {
    let len = area.saturating_mul(4);
    with_mask(|mask| mask.len() >= len && plan::has_guarded_alpha(&mask[..len]))
}

#[unsafe(no_mangle)]
pub extern "C" fn plan_flat_paper_tolerance(keep_screentone: bool) -> f64 {
    plan::flat_paper_tolerance(keep_screentone)
}

#[unsafe(no_mangle)]
pub extern "C" fn plan_remaining_paper_tolerance(is_free_text: bool, keep_screentone: bool) -> f64 {
    plan::remaining_paper_tolerance(is_free_text, keep_screentone)
}

#[unsafe(no_mangle)]
pub extern "C" fn plan_window_inference_margin(win_count: usize, artwork_count: usize) -> f64 {
    STATE.with_borrow(|s| {
        let Some(total) = win_count
            .checked_add(artwork_count)
            .and_then(|n| n.checked_mul(4))
        else {
            return 0.0;
        };
        if s.input.len() < total {
            return 0.0;
        }
        let mut win_boxes = Vec::with_capacity(win_count);
        for c in s.input[..win_count * 4].chunks_exact(4) {
            win_boxes.push(Rect::new(c[0], c[1], c[2], c[3]));
        }
        let mut art_boxes = Vec::with_capacity(artwork_count);
        for c in s.input[win_count * 4..total].chunks_exact(4) {
            art_boxes.push(Rect::new(c[0], c[1], c[2], c[3]));
        }
        plan::window_inference_margin(&win_boxes, &art_boxes)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn plan_linework_recovery_fits(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
) -> bool {
    plan::linework_recovery_fits(Rect::new(left, top, right, bottom))
}

#[unsafe(no_mangle)]
pub extern "C" fn plan_unclipped_extras(
    extras_count: usize,
    existing_count: usize,
    page_w: f64,
    page_h: f64,
) -> usize {
    STATE.with_borrow_mut(|s| {
        let Some(total) = extras_count
            .checked_add(existing_count)
            .and_then(|n| n.checked_mul(4))
        else {
            return 0;
        };
        if s.input.len() < total {
            return 0;
        }
        let mut extras = Vec::with_capacity(extras_count);
        for c in s.input[..extras_count * 4].chunks_exact(4) {
            extras.push(Rect::new(c[0], c[1], c[2], c[3]));
        }
        let mut existing = Vec::with_capacity(existing_count);
        for c in s.input[extras_count * 4..total].chunks_exact(4) {
            existing.push(Rect::new(c[0], c[1], c[2], c[3]));
        }
        let selected = plan::unclipped_extra_indices(&extras, &existing, page_w, page_h);
        s.output.clear();
        s.output.extend(selected.iter().map(|&i| i as f64));
        selected.len()
    })
}

/// Matches a recovered scene box against `candidate_count` `(index, l, t, r, b)`
/// tuples packed in `plan_input`. Returns the matched index or `-1.0`.
#[unsafe(no_mangle)]
pub extern "C" fn plan_match_recovered_scene(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    candidate_count: usize,
) -> f64 {
    STATE.with_borrow(|s| {
        let Some(needed) = candidate_count.checked_mul(5) else {
            return -1.0;
        };
        if s.input.len() < needed {
            return -1.0;
        }
        let mut candidates = Vec::with_capacity(candidate_count);
        for c in s.input[..needed].chunks_exact(5) {
            candidates.push((c[0] as usize, Rect::new(c[1], c[2], c[3], c[4])));
        }
        plan::match_recovered_scene(Rect::new(left, top, right, bottom), &candidates)
            .map_or(-1.0, |i| i as f64)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn plan_white_search_box(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    page_w: f64,
    page_h: f64,
) -> *const f64 {
    write_rect(plan::white_search_box(
        Rect::new(left, top, right, bottom),
        page_w,
        page_h,
    ));
    plan_output()
}

#[unsafe(no_mangle)]
pub extern "C" fn plan_white_reading_box(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    page_w: f64,
    page_h: f64,
) -> *const f64 {
    write_rect(plan::white_reading_box(
        Rect::new(left, top, right, bottom),
        page_w,
        page_h,
    ));
    plan_output()
}

#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn plan_white_complete_box(
    sl: f64,
    st: f64,
    sr: f64,
    sb: f64,
    wl: f64,
    wt: f64,
    wr: f64,
    wb: f64,
    page_w: f64,
    page_h: f64,
) -> *const f64 {
    write_rect(plan::white_complete_box(
        Rect::new(sl, st, sr, sb),
        Rect::new(wl, wt, wr, wb),
        page_w,
        page_h,
    ));
    plan_output()
}

#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn plan_isolated_dialogue_region(
    sl: f64,
    st: f64,
    sr: f64,
    sb: f64,
    bl: f64,
    bt: f64,
    br: f64,
    bb: f64,
) -> bool {
    let Some(region) =
        plan::isolated_dialogue_region(Rect::new(sl, st, sr, sb), Rect::new(bl, bt, br, bb))
    else {
        return false;
    };
    write_rect(region);
    true
}

#[unsafe(no_mangle)]
pub extern "C" fn plan_koharu_source_pad(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    page_w: f64,
    page_h: f64,
) -> f64 {
    plan::koharu_source_pad(Rect::new(left, top, right, bottom), page_w, page_h)
}

#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn plan_fits_live_balloon(
    xl: f64,
    xt: f64,
    xr: f64,
    xb: f64,
    bl: f64,
    bt: f64,
    br: f64,
    bb: f64,
) -> bool {
    plan::fits_live_balloon(Rect::new(xl, xt, xr, xb), Rect::new(bl, bt, br, bb))
}

#[unsafe(no_mangle)]
pub extern "C" fn plan_printed_padding(is_dialogue: bool, automatic: bool) -> f64 {
    plan::printed_padding(is_dialogue, automatic)
}

/// Writes `[padding, glyph_rim]` to `plan_output`.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn plan_remaining_glyph_params(
    tl: f64,
    tt: f64,
    tr: f64,
    tb: f64,
    sx: f64,
    sy: f64,
    discover: bool,
    is_free_text: bool,
    is_polygon: bool,
    has_segmentation: bool,
) -> *const f64 {
    let (padding, rim) = plan::remaining_glyph_params(
        Rect::new(tl, tt, tr, tb),
        sx,
        sy,
        discover,
        is_free_text,
        is_polygon,
        has_segmentation,
    );
    STATE.with_borrow_mut(|s| {
        s.output.clear();
        s.output.extend([padding, rim]);
        s.output.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn plan_needs_contextual_window(item_count: usize) -> bool {
    STATE.with_borrow(|s| {
        let Some(needed) = item_count.checked_mul(5) else {
            return false;
        };
        if s.input.len() < needed {
            return false;
        }
        let mut items = Vec::with_capacity(item_count);
        for c in s.input[..needed].chunks_exact(5) {
            items.push((c[0] != 0.0, Rect::new(c[1], c[2], c[3], c[4])));
        }
        plan::needs_contextual_window(&items)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn plan_seam_review_window_fits(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
) -> bool {
    plan::seam_review_window_fits(Rect::new(left, top, right, bottom))
}

#[unsafe(no_mangle)]
pub extern "C" fn plan_seam_review_candidate(score: f64) -> bool {
    plan::seam_review_candidate(score)
}

#[unsafe(no_mangle)]
pub extern "C" fn plan_select_seam_reviews(count: usize) -> usize {
    STATE.with_borrow_mut(|s| {
        if s.input.len() < count {
            return 0;
        }
        let selected = plan::select_seam_reviews(&s.input[..count]);
        s.output.clear();
        s.output.extend(selected.iter().map(|&i| i as f64));
        selected.len()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn plan_seam_review_improved(alt_score: f64, score: f64) -> bool {
    plan::seam_review_improved(alt_score, score)
}

#[unsafe(no_mangle)]
pub extern "C" fn plan_residual_seam_ok(after_seam: f64, before_seam: f64) -> bool {
    plan::residual_seam_ok(after_seam, before_seam)
}

#[unsafe(no_mangle)]
pub extern "C" fn plan_sorted_unique_skipped(count: usize) -> usize {
    STATE.with_borrow_mut(|s| {
        if s.input.len() < count {
            return 0;
        }
        let indices: Vec<u32> = s.input[..count].iter().map(|&v| v as u32).collect();
        let out = plan::sorted_unique_skipped(&indices);
        s.output.clear();
        s.output.extend(out.iter().map(|&v| f64::from(v)));
        out.len()
    })
}
