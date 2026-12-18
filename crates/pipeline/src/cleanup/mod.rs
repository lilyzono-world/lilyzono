//! Mask and pixel work around text removal: growing and shrinking masks,
//! keeping masks off panel borders, catching glyph halos, filling smooth
//! backgrounds without a model, and splitting tall pages for the glyph model.
//!
//! These were TypeScript (`cleanup-pro.ts` and the mask buffers in
//! `mask-editor.ts`) and keep their f64 arithmetic and JavaScript rounding,
//! so a page cleans up the same as before.

pub mod alpha;
pub mod automatic_mask;
pub mod balloon;
pub mod borders;
pub mod enclosed_paper;
pub mod glyph_groups;
pub mod glyph_protection;
pub mod line_continuation;
pub mod ops;
pub mod outlined;
pub mod panel;
pub mod paper;
pub mod paper_sample;
pub mod planner;
pub mod printed_ink;
pub mod redraw_windows;
pub mod review;
pub mod scene_ink;
pub mod scene_recovery;
pub mod scene_regions;
pub mod screentone;
pub mod telea;
pub mod tiles;
pub mod tone;

/// `Math.round`: halves go up, including negative ones (-2.5 → -2).
pub(crate) fn js_round(value: f64) -> f64 {
    let floor = value.floor();
    if value - floor >= 0.5 {
        floor + 1.0
    } else {
        floor
    }
}

/// Luma used by the border and halo checks.
pub(crate) fn luma(rgba: &[u8], at: usize) -> f64 {
    0.299 * f64::from(rgba[at]) + 0.587 * f64::from(rgba[at + 1]) + 0.114 * f64::from(rgba[at + 2])
}

#[cfg(test)]
mod tests {
    use super::js_round;

    #[test]
    fn rounding_matches_javascript() {
        assert_eq!(js_round(2.5), 3.0);
        assert_eq!(js_round(-2.5), -2.0);
        assert_eq!(js_round(0.499_999_999_999_999_94), 0.0);
        assert_eq!(js_round(254.4), 254.0);
    }
}
