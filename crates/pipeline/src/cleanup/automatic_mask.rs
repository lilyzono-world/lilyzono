//! Remaining pure geometry and size rules from `frontend/local-typeset/automatic-mask.ts`
//! that complement [`super::glyphs`]: isolated scene ink bounds, glyph canvas/tile sizing,
//! unclaimed mask clearing rectangles, and page-scale mask tightening patch planning.

use super::js_round;
use super::windows::Rect;

const ISOLATED_SCENE_INK_MIN_SIDE: f64 = 20.0;
const ISOLATED_SCENE_INK_MAX_SIDE: f64 = 512.0;

const GLYPH_MODEL_SIDE: f64 = 1024.0;
const GLYPH_MAX_SCALE: f64 = 1.0;
const GLYPH_MIN_DIM: f64 = 1.0;

const UNCLAIMED_CLEAR_PAD: f64 = 2.0;

const TIGHTEN_ARTWORK_PAD: f64 = 6.0;
const TIGHTEN_MAX_AREA: f64 = 1_000_000.0;
const TIGHTEN_MIN_SIDE: f64 = 6.0;

#[inline]
fn js_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a < b || (a == 0.0 && b == 0.0 && a.is_sign_negative()) {
        a
    } else {
        b
    }
}

#[inline]
fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a > b || (a == 0.0 && b == 0.0 && a.is_sign_positive()) {
        a
    } else {
        b
    }
}

/// Whether a crop fits the `[20, 512] × [20, 512]` limits of `isolatedSceneInk`.
pub fn isolated_scene_ink_fits(width: f64, height: f64) -> bool {
    width >= ISOLATED_SCENE_INK_MIN_SIDE
        && height >= ISOLATED_SCENE_INK_MIN_SIDE
        && width <= ISOLATED_SCENE_INK_MAX_SIDE
        && height <= ISOLATED_SCENE_INK_MAX_SIDE
}

/// Model-scale dimensions `[width, height]` for a single page or vertical band
/// fit inside the 1024 × 1024 glyph model input.
pub fn glyph_scaled_size(width: f64, height: f64) -> [f64; 2] {
    let scale = js_min(GLYPH_MAX_SCALE, GLYPH_MODEL_SIDE / js_max(width, height));
    [
        js_max(GLYPH_MIN_DIM, js_round(width * scale)),
        js_max(GLYPH_MIN_DIM, js_round(height * scale)),
    ]
}

/// Merged output dimensions `[width, height]` for a tall multi-band page scaled
/// only by its width so bands stitch vertically without downscaling height twice.
pub fn glyph_merged_size(width: f64, height: f64) -> [f64; 2] {
    let scale = js_min(
        GLYPH_MAX_SCALE,
        GLYPH_MODEL_SIDE / js_max(GLYPH_MIN_DIM, width),
    );
    [
        js_max(GLYPH_MIN_DIM, js_round(width * scale)),
        js_max(GLYPH_MIN_DIM, js_round(height * scale)),
    ]
}

/// Clear rectangle `[left, top, width, height]` in glyph-mask coordinates for
/// erasing a claimed group's source box with a 2 px margin.
pub fn unclaimed_clear_rect(source: Rect, sx: f64, sy: f64) -> [f64; 4] {
    let left = (source.left * sx).floor() - UNCLAIMED_CLEAR_PAD;
    let top = (source.top * sy).floor() - UNCLAIMED_CLEAR_PAD;
    let width = (source.right * sx).ceil() + UNCLAIMED_CLEAR_PAD - left;
    let height = (source.bottom * sy).ceil() + UNCLAIMED_CLEAR_PAD - top;
    [left, top, width, height]
}

/// Batch version of [`unclaimed_clear_rect`].
pub fn unclaimed_clear_rects(groups: &[Rect], sx: f64, sy: f64) -> Vec<[f64; 4]> {
    groups
        .iter()
        .map(|&source| unclaimed_clear_rect(source, sx, sy))
        .collect()
}

/// Page-scale patch bounds and artwork-carving decision for `tightenMaskAtPageScale`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TightenPatchPlan {
    pub px: f64,
    pub py: f64,
    pub width: f64,
    pub height: f64,
    pub tighten: bool,
}

/// Computes the padded page patch for `tightenMaskAtPageScale`, or `None` when
/// the patch is empty or exceeds the 1,000,000 px limit.
pub fn tighten_patch_plan(
    box_rect: Rect,
    canvas_width: f64,
    canvas_height: f64,
    tighten_artwork: bool,
) -> Option<TightenPatchPlan> {
    let pad = if tighten_artwork {
        TIGHTEN_ARTWORK_PAD
    } else {
        0.0
    };
    let px = js_max(0.0, box_rect.left - pad);
    let py = js_max(0.0, box_rect.top - pad);
    let right = js_min(canvas_width, box_rect.right + pad);
    let bottom = js_min(canvas_height, box_rect.bottom + pad);
    let width = right - px;
    let height = bottom - py;
    if !(width > 0.0
        && height > 0.0
        && width.is_finite()
        && height.is_finite()
        && width * height <= TIGHTEN_MAX_AREA)
    {
        return None;
    }
    let tighten = tighten_artwork && width >= TIGHTEN_MIN_SIDE && height >= TIGHTEN_MIN_SIDE;
    Some(TightenPatchPlan {
        px,
        py,
        width,
        height,
        tighten,
    })
}

#[cfg(test)]
mod tests {
    use super::{
        TightenPatchPlan, glyph_merged_size, glyph_scaled_size, isolated_scene_ink_fits,
        tighten_patch_plan, unclaimed_clear_rect,
    };
    use crate::cleanup::windows::Rect;

    #[test]
    fn isolated_scene_ink_checks_inclusive_bounds() {
        assert!(!isolated_scene_ink_fits(19.0, 20.0));
        assert!(isolated_scene_ink_fits(20.0, 20.0));
        assert!(isolated_scene_ink_fits(512.0, 512.0));
        assert!(!isolated_scene_ink_fits(513.0, 512.0));
        assert!(!isolated_scene_ink_fits(f64::NAN, 100.0));
    }

    #[test]
    fn glyph_sizes_scale_within_model_side_and_keep_min_one() {
        assert_eq!(glyph_scaled_size(800.0, 600.0), [800.0, 600.0]);
        assert_eq!(glyph_scaled_size(2048.0, 1024.0), [1024.0, 512.0]);
        assert_eq!(glyph_scaled_size(1.0, 5000.0), [1.0, 1024.0]);
        assert_eq!(glyph_merged_size(800.0, 4000.0), [800.0, 4000.0]);
        assert_eq!(glyph_merged_size(2048.0, 4000.0), [1024.0, 2000.0]);
    }

    #[test]
    fn unclaimed_clear_rect_expands_by_two_mask_pixels() {
        assert_eq!(
            unclaimed_clear_rect(Rect::new(10.0, 20.0, 55.0, 81.0), 0.5, 0.5),
            [3.0, 8.0, 27.0, 35.0]
        );
    }

    #[test]
    fn tighten_patch_plan_pads_clamps_and_enforces_limits() {
        assert_eq!(
            tighten_patch_plan(Rect::new(2.0, 3.0, 40.0, 50.0), 100.0, 100.0, true),
            Some(TightenPatchPlan {
                px: 0.0,
                py: 0.0,
                width: 46.0,
                height: 56.0,
                tighten: true,
            })
        );
        assert_eq!(
            tighten_patch_plan(Rect::new(2.0, 3.0, 6.0, 7.0), 100.0, 100.0, false),
            Some(TightenPatchPlan {
                px: 2.0,
                py: 3.0,
                width: 4.0,
                height: 4.0,
                tighten: false,
            })
        );
        assert_eq!(
            tighten_patch_plan(Rect::new(0.0, 0.0, 5.0, 10.0), 5.0, 10.0, true),
            Some(TightenPatchPlan {
                px: 0.0,
                py: 0.0,
                width: 5.0,
                height: 10.0,
                tighten: false,
            })
        );
        assert!(
            tighten_patch_plan(Rect::new(0.0, 0.0, 1001.0, 1000.0), 2000.0, 2000.0, false)
                .is_none()
        );
    }
}
