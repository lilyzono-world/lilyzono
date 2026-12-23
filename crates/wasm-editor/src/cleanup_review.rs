//! WASM bindings for `lilyzono_pipeline::cleanup::review`.

use lilyzono_pipeline::cleanup::review;
use lilyzono_pipeline::cleanup::windows::Rect;
use std::cell::RefCell;

#[derive(Default)]
struct State {
    counts: Vec<u32>,
    output: Vec<f64>,
}

thread_local! {
    static STATE: RefCell<State> = RefCell::default();
}

#[unsafe(no_mangle)]
pub extern "C" fn review_budget_allows(started_at: f64, now: f64, milliseconds: f64) -> bool {
    review::budget_allows(started_at, now, milliseconds)
}

#[unsafe(no_mangle)]
pub extern "C" fn review_budget_redraw_time(area: f64, per_pixel: f64) -> f64 {
    review::budget_redraw_time(area, per_pixel)
}

#[unsafe(no_mangle)]
pub extern "C" fn review_budget_record(per_pixel: f64, area: f64, ms: f64) -> f64 {
    review::budget_record(per_pixel, area, ms)
}

#[unsafe(no_mangle)]
pub extern "C" fn review_crop_box(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    page_w: f64,
    page_h: f64,
) -> bool {
    let Some(box_) = review::residual_crop_box(Rect::new(left, top, right, bottom), page_w, page_h)
    else {
        return false;
    };
    STATE.with_borrow_mut(|s| {
        s.output.clear();
        s.output
            .extend([box_.left, box_.top, box_.right, box_.bottom]);
    });
    true
}

#[unsafe(no_mangle)]
pub extern "C" fn prepare_review_counts(len: usize) -> *mut u32 {
    STATE.with_borrow_mut(|s| {
        s.counts.clear();
        s.counts.resize(len, 0);
        s.counts.as_mut_ptr()
    })
}

/// Selects up to `MAX_CROPS` indices in descending count order; writes them to
/// `review_output` and returns how many were kept.
#[unsafe(no_mangle)]
pub extern "C" fn review_select_residuals() -> usize {
    STATE.with_borrow_mut(|s| {
        let counts: Vec<usize> = s.counts.iter().map(|&n| n as usize).collect();
        let selected = review::select_top_residuals(&counts);
        s.output.clear();
        s.output.extend(selected.iter().map(|&i| i as f64));
        selected.len()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn review_output() -> *const f64 {
    STATE.with_borrow(|s| s.output.as_ptr())
}
