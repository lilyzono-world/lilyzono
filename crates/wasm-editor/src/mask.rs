//! WebAssembly boundary for `paper-sample.ts`, `speed-lines.ts`, and
//! remaining pure helpers from `automatic-mask.ts`.

use lilyzono_pipeline::cleanup::automatic_mask;
use lilyzono_pipeline::cleanup::paper_sample;
use lilyzono_pipeline::cleanup::speed_lines;
use lilyzono_pipeline::cleanup::windows::Rect;
use std::cell::RefCell;

#[derive(Default)]
struct MaskState {
    rgba: Vec<u8>,
    alpha: Vec<u8>,
    out_rgba: Vec<u8>,
    f64_in: Vec<f64>,
    f64_out: Vec<f64>,
    /// The strokes last drawn, and the width of that picture.
    strokes: (Vec<u8>, usize),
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

// --- speed_lines ---

/// Splits the `count` boxes in `mask_prepare_f64` into patches to redraw strokes in. Writes eight
/// numbers for each to `mask_f64_output`: the patch on the page, then the boxes' part of it.
#[unsafe(no_mangle)]
pub extern "C" fn mask_stroke_patches(count: usize, width: usize, height: usize) -> usize {
    STATE.with_borrow_mut(|s| {
        let boxes: Vec<[usize; 4]> = (s.f64_in.chunks_exact(4).take(count))
            .map(|b| [b[0] as usize, b[1] as usize, b[2] as usize, b[3] as usize])
            .collect();
        let patches = speed_lines::patches(&boxes, width, height);
        s.f64_out.clear();
        for patch in &patches {
            s.f64_out
                .extend(patch.page.iter().chain(&patch.inner).map(|&v| v as f64));
        }
        patches.len()
    })
}

/// Draws the ruled strokes under the mask from `mask_prepare_rgba` and `mask_prepare_alpha`, for
/// the letters inside the box. Returns the layer to put over the patch, or null.
#[unsafe(no_mangle)]
pub extern "C" fn mask_redraw_strokes(
    width: usize,
    height: usize,
    left: usize,
    top: usize,
    right: usize,
    bottom: usize,
) -> *const u8 {
    STATE.with_borrow_mut(|s| {
        let inner = [left, top, right, bottom];
        match speed_lines::redraw(&s.rgba, &s.alpha, width, height, inner) {
            Some(layer) => {
                s.strokes = (layer, width);
                s.strokes.0.as_ptr()
            }
            None => {
                s.strokes = Default::default();
                std::ptr::null()
            }
        }
    })
}

/// Whether the strokes drawn last leave nothing of the mask open inside the box.
#[unsafe(no_mangle)]
pub extern "C" fn mask_strokes_cover(left: usize, top: usize, right: usize, bottom: usize) -> bool {
    STATE.with_borrow(|s| {
        let (layer, width) = &s.strokes;
        speed_lines::covers(layer, &s.alpha, *width, [left, top, right, bottom])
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
