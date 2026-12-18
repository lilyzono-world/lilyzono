//! Quality and residual ink review after cleanup.
//!
//! Ported from `frontend/local-typeset/cleanup-review.ts` and the review
//! kernels previously in `crates/wasm-editor/cleanup_ops.rs`. Arithmetic stays
//! in `f64` to match the original JavaScript and WASM implementations.

use super::windows::Rect;

/// Time budget for optional cleanup refinements (milliseconds).
pub const CLEANUP_REVIEW_LIMIT: f64 = 30_000.0;
/// Maximum residual crop side in pixels.
pub const MAX_CROP: f64 = 384.0;
/// Maximum residual crops segmented per page.
pub const MAX_CROPS: usize = 4;
/// Minimum confirmed residual seed pixels required to keep a mask.
pub const MIN_CONFIRMED_SEEDS: usize = 12;
/// Initial time-per-pixel estimate (ms/px) before any redraw is recorded.
pub const INITIAL_PER_PIXEL_MS: f64 = 0.03;

const MIN_PER_PIXEL_MS: f64 = 0.007;
const BUDGET_RESERVE_MS: f64 = 650.0;

fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else {
        a.max(b)
    }
}

#[inline]
pub fn review_gray(rgba: &[u8], pixel: usize) -> f64 {
    let p = pixel * 4;
    (f64::from(rgba[p]) * 2.0 + f64::from(rgba[p + 1]) * 5.0 + f64::from(rgba[p + 2])) / 8.0
}

/// Whether `milliseconds` of work fits inside the review deadline from `started_at`.
pub fn budget_allows(started_at: f64, now: f64, milliseconds: f64) -> bool {
    now + milliseconds + BUDGET_RESERVE_MS < started_at + CLEANUP_REVIEW_LIMIT
}

/// Estimated redraw duration in milliseconds for `area` pixels.
pub fn budget_redraw_time(area: f64, per_pixel: f64) -> f64 {
    js_max(BUDGET_RESERVE_MS, area * per_pixel * 1.35)
}

/// Exponentially smoothed ms/px estimate after a redraw of `area` pixels in `ms`.
pub fn budget_record(per_pixel: f64, area: f64, ms: f64) -> f64 {
    js_max(MIN_PER_PIXEL_MS, per_pixel * 0.55 + (0.45 * ms) / area)
}

/// Whether there is enough time left in the review budget to run glyph crops.
pub fn can_segment_residuals(started_at: f64, now: f64, estimate_ms: f64) -> bool {
    estimate_ms.is_finite() && budget_allows(started_at, now, estimate_ms * 1.35 + 2_500.0)
}

/// Scores a proposed reconstruction against visible smooth neighboring pixels.
pub fn seam_error(
    original: &[u8],
    painted: &[u8],
    mask: &[u8],
    width: usize,
    height: usize,
) -> f64 {
    if width < 5 || height < 5 {
        return 0.0;
    }
    let Some(len) = width.checked_mul(height).and_then(|a| a.checked_mul(4)) else {
        return 0.0;
    };
    if original.len() != len || painted.len() != len || mask.len() != len {
        return 0.0;
    }
    let mut error = 0.0f64;
    let mut samples = 0usize;
    let selected = |i: usize| -> bool { mask[4 * i + 3] >= 128 };
    let w = width as isize;
    let steps = [-1isize, 1, -w, w];
    for y in 2..(height - 2) {
        for x in 2..(width - 2) {
            let i = (y * width + x) as isize;
            if !selected(i as usize) {
                continue;
            }
            for step in steps {
                let near_i = (i + step) as usize;
                let far_i = (i + 2 * step) as usize;
                if selected(near_i) || selected(far_i) {
                    continue;
                }
                let near = review_gray(original, near_i);
                let far = review_gray(original, far_i);
                if (near - far).abs() > 20.0 {
                    continue;
                }
                let continued = (near + (near - far)).clamp(0.0, 255.0);
                error += 80.0f64.min((review_gray(painted, i as usize) - continued).abs());
                samples += 1;
            }
        }
    }
    if samples >= 24 {
        error / samples as f64
    } else {
        0.0
    }
}

/// Finds retained high-contrast strokes close to a first-pass mask (or anywhere
/// in the crop when `skipped` is true).
pub fn retained_ink(
    original: &[u8],
    current: &[u8],
    previous_alpha: &[u8],
    out_map: &mut [u8],
    width: usize,
    height: usize,
    skipped: bool,
) -> usize {
    out_map.fill(0);
    if width <= 10 || height <= 10 {
        return 0;
    }
    let Some(area) = width.checked_mul(height) else {
        return 0;
    };
    let Some(len) = area.checked_mul(4) else {
        return 0;
    };
    if original.len() != len
        || current.len() != len
        || previous_alpha.len() != area
        || out_map.len() != area
    {
        return 0;
    }
    let repaired_near = |x: usize, y: usize| -> bool {
        for row in (y.saturating_sub(7)..=(y + 7).min(height - 1)).step_by(2) {
            for col in (x.saturating_sub(7)..=(x + 7).min(width - 1)).step_by(2) {
                if previous_alpha[row * width + col] != 0 {
                    return true;
                }
            }
        }
        false
    };
    let steps = [3usize, 5, 3 * width, 5 * width];
    let mut count = 0usize;
    for y in 5..(height - 5) {
        for x in 5..(width - 5) {
            let i = y * width + x;
            let value = review_gray(current, i);
            if (value > 152.0 && value < 220.0) || (value - review_gray(original, i)).abs() > 14.0 {
                continue;
            }
            let direction = if value <= 152.0 { 1.0 } else { -1.0 };
            let ridge = steps.iter().any(|&step| {
                direction * (review_gray(current, i - step) - value) >= 28.0
                    && direction * (review_gray(current, i + step) - value) >= 28.0
            });
            if !ridge || (!skipped && !repaired_near(x, y)) {
                continue;
            }
            out_map[i] = 1;
            count += 1;
        }
    }
    count
}

/// Fast separable Chebyshev (square) dilation on a binary `w` × `h` seed map.
pub fn separable_box_dilate(seed: &[u8], w: usize, h: usize, radius: usize) -> Vec<u8> {
    if w == 0 || h == 0 {
        return Vec::new();
    }
    let area = w * h;
    let mut horiz = vec![0u8; area];
    let h_init = radius.min(w - 1);
    for row in 0..h {
        let base = row * w;
        let mut active = 0usize;
        for col in 0..=h_init {
            if seed[base + col] != 0 {
                active += 1;
            }
        }
        for col in 0..w {
            horiz[base + col] = u8::from(active > 0);
            if let Some(enter) = col.checked_add(radius + 1)
                && enter < w
                && seed[base + enter] != 0
            {
                active += 1;
            }
            if col >= radius && seed[base + col - radius] != 0 {
                active -= 1;
            }
        }
    }
    let mut dilated = vec![0u8; area];
    let v_init = radius.min(h - 1);
    for col in 0..w {
        let mut active = 0usize;
        for row in 0..=v_init {
            if horiz[row * w + col] != 0 {
                active += 1;
            }
        }
        for row in 0..h {
            dilated[row * w + col] = u8::from(active > 0);
            if let Some(enter) = row.checked_add(radius + 1)
                && enter < h
                && horiz[enter * w + col] != 0
            {
                active += 1;
            }
            if row >= radius && horiz[(row - radius) * w + col] != 0 {
                active -= 1;
            }
        }
    }
    dilated
}

/// Confirms a second-pass glyph mask against retained-ink `evidence` and
/// optional independent `support`, keeping only pixels within 3 px of seeds.
pub fn confirmed_mask(
    image: &mut [u8],
    evidence: &[u8],
    support: Option<&[u8]>,
    out_seeds: &mut [u8],
    width: usize,
    height: usize,
) -> usize {
    let area = width * height;
    out_seeds.fill(0);
    let mut confirmed = 0usize;
    for i in 0..area {
        if evidence[i] != 0
            && image[4 * i + 3] >= 128
            && support.is_none_or(|s| s[4 * i + 3] >= 128)
        {
            out_seeds[i] = 1;
            confirmed += 1;
        }
    }
    if confirmed < MIN_CONFIRMED_SEEDS {
        return confirmed;
    }
    let dilated = separable_box_dilate(out_seeds, width, height, 3);
    for (i, &near) in dilated.iter().enumerate() {
        if image[4 * i + 3] != 0 {
            image[4 * i + 3] = if near != 0 { 255 } else { 0 };
        }
    }
    confirmed
}

/// Whether a residual repair moved at least 60% of confirmed seed pixels by 23+
/// gray levels away from their ink polarity.
pub fn residual_improved(before: &[u8], after: &[u8], seeds: &[u8], confirmed: f64) -> bool {
    let Some(needed) = seeds.len().checked_mul(4) else {
        return false;
    };
    if before.len() < needed || after.len() < needed {
        return false;
    }
    let mut changed = 0usize;
    for (i, &seed) in seeds.iter().enumerate() {
        if seed == 0 {
            continue;
        }
        let from = review_gray(before, i);
        let to = review_gray(after, i);
        let moved = if from < 152.0 {
            to >= from + 23.0
        } else {
            to <= from - 23.0
        };
        if moved {
            changed += 1;
        }
    }
    (changed as f64) >= 0.6 * confirmed
}

/// Whether a white-paper patch covers at least 8 dark retained-ink pixels and
/// 65% of all dark retained-ink pixels in the crop.
pub fn white_paper_covered(before: &[u8], raster: &[u8], evidence: &[u8]) -> bool {
    let Some(needed) = evidence.len().checked_mul(4) else {
        return false;
    };
    if before.len() < needed || raster.len() < needed {
        return false;
    }
    let mut dark = 0usize;
    let mut covered = 0usize;
    for (i, &ev) in evidence.iter().enumerate() {
        if ev == 0 || review_gray(before, i) >= 152.0 {
            continue;
        }
        dark += 1;
        if raster[4 * i + 3] >= 128 {
            covered += 1;
        }
    }
    covered >= 8 && (covered as f64) >= 0.65 * (dark as f64)
}

/// Expands a group's source box by 9 px inside the page for residual review;
/// returns `None` when too small (< 20 px) or too large (> 384 px).
pub fn residual_crop_box(source: Rect, page_w: f64, page_h: f64) -> Option<Rect> {
    let left = 0.0f64.max(source.left - 9.0);
    let top = 0.0f64.max(source.top - 9.0);
    let right = page_w.min(source.right + 9.0);
    let bottom = page_h.min(source.bottom + 9.0);
    let w = right - left;
    let h = bottom - top;
    if w.is_nan() || h.is_nan() || w.min(h) < 20.0 || w.max(h) > MAX_CROP {
        return None;
    }
    Some(Rect::new(left, top, right, bottom))
}

/// True when any RGBA pixel has alpha >= 128.
pub fn has_painted_alpha(rgba: &[u8]) -> bool {
    rgba.as_chunks::<4>().0.iter().any(|px| px[3] >= 128)
}

/// Returns up to [`MAX_CROPS`] candidate indices ordered by descending retained
/// ink count, preserving input order on ties.
pub fn select_top_residuals(counts: &[usize]) -> Vec<usize> {
    let mut indices: Vec<usize> = (0..counts.len()).collect();
    indices.sort_by(|&a, &b| counts[b].cmp(&counts[a]));
    indices.truncate(MAX_CROPS);
    indices
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quality_review_distinguishes_retained_strokes_from_cleaned_paper() {
        let (width, height) = (32usize, 32usize);
        let mut raw = vec![255u8; width * height * 4];
        let filled = raw.clone();
        let mut previous = vec![0u8; raw.len()];
        let idx = |x: usize, y: usize| 4 * (y * width + x);
        for y in 7..=24 {
            let p = idx(13, y);
            raw[p..p + 3].fill(15);
            previous[idx(12, y) + 3] = 255;
        }
        let prev_alpha: Vec<u8> = previous
            .as_chunks::<4>()
            .0
            .iter()
            .map(|px| u8::from(px[3] >= 128))
            .collect();
        let mut first_map = vec![0u8; width * height];
        let count = retained_ink(
            &raw,
            &raw,
            &prev_alpha,
            &mut first_map,
            width,
            height,
            false,
        );
        assert_eq!(count, 18);
        let mut after_map = vec![0u8; width * height];
        assert_eq!(
            retained_ink(
                &raw,
                &filled,
                &prev_alpha,
                &mut after_map,
                width,
                height,
                false
            ),
            0
        );
        assert!(residual_improved(&raw, &filled, &first_map, count as f64));
        assert!(!residual_improved(&raw, &raw, &first_map, count as f64));
        for y in 7..=24 {
            previous[idx(13, y) + 3] = 255;
        }
        assert!(
            seam_error(&raw, &raw, &previous, width, height)
                > seam_error(&raw, &filled, &previous, width, height)
        );
    }

    #[test]
    fn confirmed_mask_requires_twelve_supported_seeds() {
        let (w, h) = (16usize, 16usize);
        let mut image = vec![0u8; w * h * 4];
        let mut evidence = vec![0u8; w * h];
        let mut seeds = vec![0u8; w * h];
        for i in 0..w * h {
            image[i * 4 + 3] = 200;
        }
        for x in 2..12 {
            evidence[4 * w + x] = 1;
        }
        assert_eq!(
            confirmed_mask(&mut image, &evidence, None, &mut seeds, w, h),
            10
        );
        assert_eq!(image[3], 200);
        evidence[4 * w + 12] = 1;
        evidence[4 * w + 13] = 1;
        let mut support = vec![255u8; w * h * 4];
        support[(4 * w + 13) * 4 + 3] = 0;
        assert_eq!(
            confirmed_mask(&mut image, &evidence, Some(&support), &mut seeds, w, h),
            11
        );
        assert_eq!(image[3], 200);
        assert_eq!(
            confirmed_mask(&mut image, &evidence, None, &mut seeds, w, h),
            12
        );
        assert_eq!(image[(6 * w + 6) * 4 + 3], 255);
        assert_eq!(image[(12 * w + 6) * 4 + 3], 0);
        assert_eq!(image[(15 * w + 15) * 4 + 3], 0);
    }

    #[test]
    fn budget_crop_box_paper_coverage_and_ranking_hold() {
        assert!(budget_allows(1_000.0, 29_000.0, 1_300.0));
        assert!(!budget_allows(1_000.0, 29_000.0, 1_350.0));
        assert_eq!(budget_redraw_time(10_000.0, INITIAL_PER_PIXEL_MS), 650.0);
        assert!((budget_redraw_time(40_000.0, 0.03) - 1620.0).abs() < 1e-9);
        assert_eq!(budget_record(0.01, 100_000.0, 10.0), 0.007);
        assert!(can_segment_residuals(0.0, 10_000.0, 2_000.0));
        assert!(!can_segment_residuals(0.0, 10_000.0, f64::NAN));

        assert_eq!(
            residual_crop_box(Rect::new(4.0, 5.0, 30.0, 30.0), 100.0, 100.0),
            Some(Rect::new(0.0, 0.0, 39.0, 39.0))
        );
        assert!(residual_crop_box(Rect::new(0.0, 0.0, 10.0, 10.0), 100.0, 100.0).is_none());
        assert!(residual_crop_box(Rect::new(0.0, 0.0, 390.0, 40.0), 500.0, 500.0).is_none());

        let before = vec![20u8; 20 * 4];
        let mut raster = vec![0u8; 20 * 4];
        let evidence = vec![1u8; 20];
        for i in 0..13 {
            raster[4 * i + 3] = 200;
        }
        assert!(white_paper_covered(&before, &raster, &evidence));
        raster[4 * 12 + 3] = 0;
        assert!(!white_paper_covered(&before, &raster, &evidence));

        assert_eq!(
            select_top_residuals(&[15, 40, 40, 20, 99, 5]),
            vec![4, 1, 2, 3]
        );
    }
}
