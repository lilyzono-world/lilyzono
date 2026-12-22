//! Mask and pixel work around text removal: growing and shrinking masks,
//! keeping masks off panel borders, catching glyph halos, filling smooth
//! backgrounds without a model, splitting tall pages for the glyph model,
//! turning masks into the boxes and windows LaMa redraws, matching what it
//! draws to the page, and reading the glyph model's mask.
//!
//! These were TypeScript (`cleanup-pro.ts`, `cleanup.ts`, `redraw-windows.ts`,
//! `automatic-mask.ts` and the mask buffers in `mask-editor.ts`) and keep their f64 arithmetic
//! and JavaScript rounding, so a page cleans up the same as before.

pub mod alpha;
pub mod automatic_mask;
pub mod balloon_outline;
pub mod balloon_paper;
pub mod borders;
pub mod boundaries;
pub mod glyphs;
pub mod ink;
pub mod paper_sample;
pub mod patch;
pub mod plan;
pub mod probes;
pub mod regions;
pub mod review;
pub mod shifts;
pub mod speed_lines;
pub mod spread;
pub mod telea;
pub mod tiles;
pub mod tone;
pub mod windows;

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
