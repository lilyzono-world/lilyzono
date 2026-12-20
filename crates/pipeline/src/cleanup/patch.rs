//! The pixels LaMa returns, made ready to paste over the page.

use super::{ink::match_page, tone::match_patch_tone};

/// Turns LaMa's planar RGB (0..1) into the window's pixels, with its tone
/// matched to the artwork around `mask`. `rgba` is the window LaMa was given;
/// its pixels outside the mask are kept. `None` when the output has the wrong
/// size or a value that is not a number, which some GPU drivers return.
pub fn finish(
    width: usize,
    height: usize,
    rgba: &[u8],
    mask: &[u8],
    output: &[f32],
) -> Option<Vec<u8>> {
    let area = width.checked_mul(height)?;
    let bytes = area.checked_mul(4)?;
    if area == 0
        || rgba.len() != bytes
        || mask.len() != bytes
        || output.len() != area * 3
        || !output.iter().all(|value| value.is_finite())
    {
        return None;
    }
    let mut drawn = rgba.to_vec();
    for (i, pixel) in drawn.as_chunks_mut::<4>().0.iter_mut().enumerate() {
        for (c, value) in pixel[..3].iter_mut().enumerate() {
            *value = (f64::from(output[c * area + i]) * 255.0).round_ties_even() as u8;
        }
    }
    match_patch_tone(width, height, rgba, &mut drawn, mask);
    match_page(width, height, rgba, &mut drawn, mask);
    bridge_strokes(width, height, rgba, mask, &mut drawn);
    Some(drawn)
}

/// A lone tread or railing need not be part of a field of parallel lines.
/// Only join short, uninterrupted mask runs between matching thin strokes.
/// Sample the original on both sides, never the fill or a previous bridge.
fn bridge_strokes(width: usize, height: usize, page: &[u8], mask: &[u8], drawn: &mut [u8]) {
    const MAX_GAP: i32 = 40;
    let page = page.as_chunks::<4>().0;
    let mask = mask.as_chunks::<4>().0;
    let drawn = drawn.as_chunks_mut::<4>().0;
    let gray =
        |[r, g, b, a]: [u8; 4]| (a == 255 && r.max(g).max(b) - r.min(g).min(b) <= 12).then_some(g);
    for (i, pixel) in mask.iter().enumerate() {
        if pixel[3] < 128 {
            continue;
        }
        let (x, y) = ((i % width) as i32, (i / width) as i32);
        for (dx, dy) in [(1, 0), (0, 1), (1, 1), (1, -1)] {
            // Coordinates along and across the candidate stroke.
            let at = |along: i32, across: i32| {
                let xx = (x + dx * along - dy * across) as usize;
                let yy = (y + dy * along + dx * across) as usize;
                (xx < width && yy < height).then(|| yy * width + xx)
            };
            let sample = |along, across| {
                let p = at(along, across)?;
                if mask[p][3] != 0 {
                    return None;
                }
                gray(page[p])
            };
            let Some(left @ 0..=112) = sample(-1, 0) else {
                continue;
            };
            let Some(gap) = (1..=MAX_GAP).find(|&d| at(d, 0).is_none_or(|p| mask[p][3] < 128))
            else {
                continue;
            };
            let Some(right @ 0..=112) = sample(gap, 0) else {
                continue;
            };
            if left.abs_diff(right) > 24 {
                continue;
            }
            // A longer gap needs proportionally more support. Require a
            // matching profile, not a solid area, a step between tones or
            // the overlapping edges of two offset strokes. Allow the first
            // two flank samples to fall inside an irregular mask.
            let support = (gap / 2).max(10);
            let paired = (0..support).all(|d| {
                let (a, b) = (-1 - d, gap + d);
                sample(a, 0).is_some_and(|v| v.abs_diff(left) <= 24)
                    && sample(b, 0).is_some_and(|v| v.abs_diff(right) <= 24)
                    && (d < 2
                        || [-2, -1, 1, 2].into_iter().all(|offset| {
                            let (Some(u), Some(v)) = (sample(a, offset), sample(b, offset)) else {
                                return false;
                            };
                            u.abs_diff(v) <= 40
                                && (offset.abs() == 1 || (u >= left + 80 && v >= right + 80))
                        }))
            });
            if !paired {
                continue;
            }
            // Both ends are on the page, so the whole run is in bounds.
            // Never overwrite colour, transparency or ink the model kept.
            let run = (0..gap).map(|d| (d, at(d, 0).unwrap()));
            if !run.clone().all(|(_, p)| gray(drawn[p]).is_some()) {
                continue;
            }
            for (d, p) in run {
                let ink =
                    ((i32::from(left) * (gap - d) + i32::from(right) * (d + 1)) / (gap + 1)) as u8;
                if drawn[p][1] > ink + 48 {
                    drawn[p][..3].fill(ink);
                }
            }
        }
    }
}

/// Makes a mask's alpha all or nothing, so the soft edge of a scaled mask does
/// not let the patch bleed over the artwork.
pub fn binary_alpha(rgba: &mut [u8]) {
    for pixel in rgba.as_chunks_mut::<4>().0 {
        pixel[3] = if pixel[3] >= 128 { 255 } else { 0 };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SIDE: usize = 32;

    /// A grey page with a square of mask, and a darker drawing of it.
    fn window() -> (Vec<u8>, Vec<u8>, Vec<f32>) {
        let rgba = [220, 220, 220, 255].repeat(SIDE * SIDE);
        let mut mask = vec![0; SIDE * SIDE * 4];
        for y in 10..22 {
            for x in 10..22 {
                mask[(y * SIDE + x) * 4 + 3] = 255;
            }
        }
        (rgba, mask, vec![200.0 / 255.0; SIDE * SIDE * 3])
    }

    #[test]
    fn the_drawing_takes_the_tone_around_it() {
        let (rgba, mask, output) = window();
        assert_eq!(finish(SIDE, SIDE, &rgba, &mask, &output).unwrap(), rgba);
    }

    #[test]
    fn stair_treads_cross_a_flat_repair_only_where_both_ends_agree() {
        let (w, h) = (80, 160);
        let mut page = [234, 234, 234, 255].repeat(w * h);
        let mut mask = vec![0; page.len()];
        for y in 5..155 {
            for x in 30..50 {
                let p = (y * w + x) * 4;
                mask[p + 3] = 255;
                page[p..p + 3].fill(0); // lettering is not evidence
            }
        }
        for y in [20, 40, 41, 60, 80, 100, 120, 140] {
            for x in 0..w {
                let p = (y * w + x) * 4;
                if x < 30 || (x >= 50 && y != 80 && y != 100) {
                    page[p..p + 3].fill(if x >= 50 && y == 120 { 100 } else { 24 });
                }
                if x >= 50 && y == 100 {
                    page[p + w * 4..p + w * 4 + 3].fill(24); // misaligned
                }
                if y == 140 {
                    page[p] = 168;
                } // coloured stroke
            }
        }
        let model = vec![234.0 / 255.0; w * h * 3];
        let repaired = finish(w, h, &page, &mask, &model).unwrap();
        for (i, pixel) in repaired.as_chunks::<4>().0.iter().enumerate() {
            if mask[i * 4 + 3] == 0 {
                assert_eq!(pixel, &page[i * 4..i * 4 + 4]);
            } else if matches!(i / w, 20 | 40 | 41 | 60) {
                assert!(pixel[0] < 80, "missing tread at {},{}", i % w, i / w);
            } else {
                assert!(pixel[0] > 200, "spurious ink at {},{}", i % w, i / w);
            }
            assert_eq!(pixel[3], 255);
        }
    }

    #[test]
    fn a_railing_can_run_vertically_or_diagonally_without_repainting_existing_ink() {
        let w = 64;
        for slope in [-1, 0, 1] {
            let mut page = [225, 225, 225, 255].repeat(w * w);
            let mut mask = vec![0; page.len()];
            let mut drawn = page.clone();
            let p = |y: usize| (y * w + (32 + slope * (y as i32 - 32)) as usize) * 4;
            for y in 5..60 {
                if (22..42).contains(&y) {
                    mask[y * w * 4..(y + 1) * w * 4].fill(255);
                } else {
                    page[p(y)..p(y) + 3].fill(if y < 22 { 28 } else { 40 });
                }
            }
            drawn[p(33)..p(33) + 3].fill(12);
            let mut expected = drawn.clone();
            for y in 22..42 {
                if y != 33 {
                    expected[p(y)..p(y) + 3].fill(28 + ((y - 21) * 12 / 21) as u8);
                }
            }
            bridge_strokes(w, w, &page, &mask, &mut drawn);
            assert!(drawn == expected, "slope {slope}");
        }
    }

    #[test]
    fn ambiguous_or_unsupported_gaps_are_untouched() {
        let (w, h) = (96, 16);
        let at = |x, y| (y * w + x) * 4;
        for case in [
            "wide",
            "short stub",
            "solid edge",
            "different width",
            "partial mask",
            "colour",
            "transparent",
            "edge",
        ] {
            let mut page = [225, 225, 225, 255].repeat(w * h);
            let mut drawn = page.clone();
            let mut mask = vec![0; page.len()];
            let start = if case == "edge" { 3 } else { 24 };
            let end = if case == "wide" { 70 } else { start + 20 };
            for x in 0..w {
                let p = at(x, 8);
                if (start..end).contains(&x) {
                    mask[p + 3] = 255;
                } else if case != "short stub" || x < end + 4 {
                    page[p..p + 3].fill(22);
                    if case == "solid edge" || (case == "different width" && x >= end) {
                        page[at(x, 9)..at(x, 9) + 3].fill(22);
                    }
                    if case == "solid edge" {
                        page[at(x, 10)..at(x, 10) + 3].fill(22);
                    }
                }
            }
            match case {
                "partial mask" => mask[at(36, 8) + 3] = 127,
                "colour" => drawn[at(36, 8)] = 30,
                "transparent" => drawn[at(36, 8) + 3] = 0,
                _ => (),
            }
            let before = drawn.clone();
            bridge_strokes(w, h, &page, &mask, &mut drawn);
            assert!(drawn == before, "{case}");
        }
    }

    #[test]
    fn one_invalid_value_rejects_the_window() {
        let (rgba, mask, output) = window();
        for bad in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
            let mut output = output.clone();
            output[1234] = bad;
            assert_eq!(finish(SIDE, SIDE, &rgba, &mask, &output), None);
        }
        assert_eq!(finish(SIDE, SIDE, &rgba, &mask, &output[1..]), None);
        assert_eq!(finish(SIDE, SIDE, &rgba, &mask[4..], &output), None);
        assert_eq!(finish(0, SIDE, &[], &[], &[]), None);
    }

    #[test]
    fn windows_too_small_for_tone_are_only_decoded() {
        // 127.5 goes to the even number, as in a canvas's pixels.
        let output = [0.0, 1.0, 2.0, -1.0, 0.5, 2.0 / 255.0];
        let decoded = finish(2, 1, &[9, 9, 9, 7, 9, 9, 9, 255], &[0; 8], &output).unwrap();
        assert_eq!(decoded, [0, 255, 128, 7, 255, 0, 2, 255]);
    }

    #[test]
    fn half_covered_pixels_belong_to_the_mask() {
        let mut mask = [1, 2, 3, 127, 4, 5, 6, 128];
        binary_alpha(&mut mask);
        assert_eq!(mask, [1, 2, 3, 0, 4, 5, 6, 255]);
    }
}
