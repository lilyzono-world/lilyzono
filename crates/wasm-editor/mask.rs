//! WebAssembly boundary for `paper-sample.ts`, `line-continuation.ts`, and
//! remaining pure helpers from `automatic-mask.ts`.

use lilyzono_pipeline::cleanup::automatic_mask;
use lilyzono_pipeline::cleanup::line_continuation::{self, LineContinuationPlan};
use lilyzono_pipeline::cleanup::paper_sample;
use lilyzono_pipeline::cleanup::windows::Rect;
use std::cell::RefCell;

#[derive(Default)]
struct MaskState {
    rgba: Vec<u8>,
    alt_rgba: Vec<u8>,
    alpha: Vec<u8>,
    out_rgba: Vec<u8>,
    f64_in: Vec<f64>,
    f64_out: Vec<f64>,
    line_plan: Option<LineContinuationPlan>,
}

thread_local! {
    static STATE: RefCell<MaskState> = RefCell::default();
}

#[unsafe(no_mangle)]
pub extern "C" fn mask_prepare_rgba(pixels: usize) -> *mut u8 {
    let Some(len) = pixels.checked_mul(4) else {
        return std::ptr::null_mut();
    };
    STATE.with_borrow_mut(|s| {
        s.rgba.resize(len, 0);
        s.rgba.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn mask_prepare_alt_rgba(pixels: usize) -> *mut u8 {
    let Some(len) = pixels.checked_mul(4) else {
        return std::ptr::null_mut();
    };
    STATE.with_borrow_mut(|s| {
        s.alt_rgba.resize(len, 0);
        s.alt_rgba.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn mask_prepare_alpha(pixels: usize) -> *mut u8 {
    let Some(len) = pixels.checked_mul(4) else {
        return std::ptr::null_mut();
    };
    STATE.with_borrow_mut(|s| {
        s.alpha.resize(len, 0);
        s.alpha.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn mask_prepare_f64(len: usize) -> *mut f64 {
    STATE.with_borrow_mut(|s| {
        s.f64_in.resize(len, 0.0);
        s.f64_in.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn mask_f64_output() -> *const f64 {
    STATE.with_borrow(|s| s.f64_out.as_ptr())
}

// --- paper_sample ---

#[unsafe(no_mangle)]
pub extern "C" fn mask_flat_live_balloon_rects(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    canvas_width: f64,
    canvas_height: f64,
) -> bool {
    let Some(rects) = paper_sample::flat_live_balloon_ring_rects(
        left,
        top,
        right,
        bottom,
        canvas_width,
        canvas_height,
    ) else {
        return false;
    };
    STATE.with_borrow_mut(|s| {
        s.f64_out.clear();
        for rect in rects {
            s.f64_out.extend(rect);
        }
    });
    true
}

#[unsafe(no_mangle)]
pub extern "C" fn mask_flat_live_balloon_color(pixels: usize) -> i32 {
    let Some(len) = pixels.checked_mul(4) else {
        return -1;
    };
    STATE.with_borrow(|s| {
        if s.rgba.len() != len {
            return -1;
        }
        match paper_sample::flat_live_balloon_color(&s.rgba) {
            Some([r, g, b]) => (i32::from(r) << 16) | (i32::from(g) << 8) | i32::from(b),
            None => -1,
        }
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn mask_white_dialogue_bounds_ok(
    byte_len: usize,
    width: f64,
    height: f64,
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
) -> bool {
    paper_sample::parse_white_dialogue_bounds(byte_len, width, height, left, top, right, bottom)
        .is_some()
}

#[unsafe(no_mangle)]
pub extern "C" fn mask_white_dialogue_ink_mask(
    width: f64,
    height: f64,
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
) -> *const u8 {
    STATE.with_borrow_mut(|s| {
        let Some((w, h, source)) = paper_sample::parse_white_dialogue_bounds(
            s.rgba.len(),
            width,
            height,
            left,
            top,
            right,
            bottom,
        ) else {
            return std::ptr::null();
        };
        let Some(mask) = paper_sample::white_dialogue_ink_mask(&s.rgba, w, h, source) else {
            return std::ptr::null();
        };
        s.out_rgba = mask;
        s.out_rgba.as_ptr()
    })
}

// --- line_continuation ---

#[unsafe(no_mangle)]
pub extern "C" fn mask_line_continuation_bounds(
    canvas_width: f64,
    canvas_height: f64,
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
) -> bool {
    let Some(bounds) = line_continuation::patch_bounds(
        canvas_width,
        canvas_height,
        Rect::new(left, top, right, bottom),
    ) else {
        return false;
    };
    STATE.with_borrow_mut(|s| {
        s.f64_out.clear();
        s.f64_out.extend([
            bounds.left,
            bounds.top,
            bounds.width,
            bounds.height,
            bounds.box_left,
            bounds.box_top,
            bounds.box_right,
            bounds.box_bottom,
        ]);
    });
    true
}

/// Prepares speed-line continuation from `mask_prepare_rgba` (original) and
/// `mask_prepare_alpha` (mask). Writes `[2*xy, xx-yy]` pairs for each active
/// cell into `mask_f64_output` and returns the cell count.
#[unsafe(no_mangle)]
pub extern "C" fn mask_line_continuation_prepare(
    width: usize,
    height: usize,
    box_left: usize,
    box_top: usize,
    box_right: usize,
    box_bottom: usize,
) -> usize {
    STATE.with_borrow_mut(|s| {
        s.line_plan = None;
        s.f64_out.clear();
        let Some(plan) = line_continuation::prepare_line_continuation(
            &s.rgba,
            &s.alpha,
            width,
            height,
            [box_left, box_top, box_right, box_bottom],
        ) else {
            return 0;
        };
        let count = plan.cells.len();
        if count == 0 {
            return 0;
        }
        s.f64_out.reserve(count * 2);
        for cell in &plan.cells {
            s.f64_out.push(cell.atan2_y);
            s.f64_out.push(cell.atan2_x);
        }
        s.line_plan = Some(plan);
        count
    })
}

/// Applies the prepared speed-line continuation using `[ax, ay]` unit axes
/// written into `mask_prepare_f64`, updating `mask_prepare_alt_rgba` in place.
#[unsafe(no_mangle)]
pub extern "C" fn mask_line_continuation_apply() -> *const u8 {
    STATE.with_borrow_mut(|s| {
        let Some(plan) = s.line_plan.take() else {
            return std::ptr::null();
        };
        let expected = plan.cells.len().saturating_mul(2);
        if s.f64_in.len() < expected {
            return std::ptr::null();
        }
        let axes: Vec<(f64, f64)> = s.f64_in[..expected]
            .chunks_exact(2)
            .map(|pair| (pair[0], pair[1]))
            .collect();
        if line_continuation::apply_line_continuation(&plan, &s.alpha, &axes, &mut s.alt_rgba) {
            s.alt_rgba.as_ptr()
        } else {
            std::ptr::null()
        }
    })
}

// --- automatic_mask ---

#[unsafe(no_mangle)]
pub extern "C" fn mask_isolated_scene_ink_fits(width: f64, height: f64) -> bool {
    automatic_mask::isolated_scene_ink_fits(width, height)
}

#[unsafe(no_mangle)]
pub extern "C" fn mask_glyph_scaled_size(width: f64, height: f64) -> *const f64 {
    let size = automatic_mask::glyph_scaled_size(width, height);
    STATE.with_borrow_mut(|s| {
        s.f64_out.clear();
        s.f64_out.extend(size);
        s.f64_out.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn mask_glyph_merged_size(width: f64, height: f64) -> *const f64 {
    let size = automatic_mask::glyph_merged_size(width, height);
    STATE.with_borrow_mut(|s| {
        s.f64_out.clear();
        s.f64_out.extend(size);
        s.f64_out.as_ptr()
    })
}

/// Computes `[left, top, width, height]` clear rects for `count` source boxes
/// prepared in `mask_prepare_f64(count * 4)`. Writes `count * 4` numbers to
/// `mask_f64_output` and returns `count`.
#[unsafe(no_mangle)]
pub extern "C" fn mask_unclaimed_clear_rects(count: usize, sx: f64, sy: f64) -> usize {
    STATE.with_borrow_mut(|s| {
        s.f64_out.clear();
        let needed = count.saturating_mul(4);
        if count == 0 || s.f64_in.len() < needed {
            return 0;
        }
        let groups: Vec<Rect> = s.f64_in[..needed]
            .chunks_exact(4)
            .map(|b| Rect::new(b[0], b[1], b[2], b[3]))
            .collect();
        let rects = automatic_mask::unclaimed_clear_rects(&groups, sx, sy);
        s.f64_out.reserve(rects.len() * 4);
        for rect in &rects {
            s.f64_out.extend(*rect);
        }
        rects.len()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn mask_tighten_patch_plan(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    canvas_width: f64,
    canvas_height: f64,
    tighten_artwork: bool,
) -> bool {
    let Some(plan) = automatic_mask::tighten_patch_plan(
        Rect::new(left, top, right, bottom),
        canvas_width,
        canvas_height,
        tighten_artwork,
    ) else {
        return false;
    };
    STATE.with_borrow_mut(|s| {
        s.f64_out.clear();
        s.f64_out.extend([
            plan.px,
            plan.py,
            plan.width,
            plan.height,
            if plan.tighten { 1.0 } else { 0.0 },
        ]);
    });
    true
}
