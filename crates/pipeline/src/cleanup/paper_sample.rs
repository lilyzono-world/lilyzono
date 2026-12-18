//! Paper ring sampling and isolated white-dialogue ink extraction.
//!
//! Ported from `frontend/local-typeset/paper-sample.ts` (`flatLiveBalloonColor`
//! and `whiteDialogueInkMask`). Keeps JavaScript f64 arithmetic and `Math.round`
//! half-up rounding so cleaned pages match byte-for-byte.

use super::js_round;

const LIVE_BALLOON_MARGIN: f64 = 2.0;
const LIVE_BALLOON_MIN_SIDE: f64 = 6.0;
const LIVE_BALLOON_MAX_SPREAD: u8 = 12;
const LIVE_BALLOON_LIGHT_MIN: u8 = 210;
const LIVE_BALLOON_DARK_MAX: u8 = 40;

const WHITE_DIALOGUE_MAX_AREA: usize = 160_000;
const WHITE_DIALOGUE_SOURCE_MARGIN: usize = 2;
const WHITE_DIALOGUE_MIN_SOURCE_SIDE: usize = 4;
const WHITE_DIALOGUE_PAPER_MIN: u8 = 247;
const WHITE_DIALOGUE_PAPER_NUM: usize = 3;
const WHITE_DIALOGUE_PAPER_DEN: usize = 5;
const WHITE_DIALOGUE_COMPONENT_PADDING: usize = 4;
const WHITE_DIALOGUE_FIT_MARGIN: usize = 2;
const WHITE_DIALOGUE_CENTER_INSET_DIV: usize = 5;
const WHITE_DIALOGUE_MAX_CHROMA: u8 = 18;
const WHITE_DIALOGUE_DARK_MAX: u8 = 190;
const WHITE_DIALOGUE_MIN_COMPONENT_DARK: usize = 3;
const WHITE_DIALOGUE_MAX_FRINGE_LEN: usize = 4;
const WHITE_DIALOGUE_MIN_CONFIRMED_DARK: usize = 6;
const WHITE_DIALOGUE_FRINGE_RADIUS: isize = 2;

/// Computes the four 2 px ring rectangles `[x, y, width, height]` around a
/// live dialogue box (top, bottom, left, right), or `None` when the box does
/// not have enough room or is smaller than 6 × 6 px.
pub fn flat_live_balloon_ring_rects(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    canvas_width: f64,
    canvas_height: f64,
) -> Option<[[f64; 4]; 4]> {
    let w = right - left;
    let h = bottom - top;
    let margin = LIVE_BALLOON_MARGIN;
    if !(left >= margin
        && top >= margin
        && right + margin <= canvas_width
        && bottom + margin <= canvas_height
        && w >= LIVE_BALLOON_MIN_SIDE
        && h >= LIVE_BALLOON_MIN_SIDE)
    {
        return None;
    }
    Some([
        [left - margin, top - margin, w + 2.0 * margin, margin],
        [left - margin, bottom, w + 2.0 * margin, margin],
        [left - margin, top, margin, h],
        [right, top, margin, h],
    ])
}

/// Checks whether a sampled ring around a dialogue box is uniform pale or dark
/// paper (`max - min <= 12` per RGB channel, rounded mean `min >= 210` or
/// `max <= 40`). Returns the rounded `[r, g, b]` fill color or `None`.
pub fn flat_live_balloon_color(ring_rgba: &[u8]) -> Option<[u8; 3]> {
    if ring_rgba.is_empty() || !ring_rgba.len().is_multiple_of(4) {
        return None;
    }
    let mut min = [255u8; 3];
    let mut max = [0u8; 3];
    let mut sum = [0u64; 3];
    let mut count = 0usize;
    for px in ring_rgba.as_chunks::<4>().0 {
        for c in 0..3 {
            let value = px[c];
            min[c] = min[c].min(value);
            max[c] = max[c].max(value);
            if max[c] - min[c] > LIVE_BALLOON_MAX_SPREAD {
                return None;
            }
            sum[c] += u64::from(value);
        }
        count += 1;
    }
    let rgb = [
        js_round(sum[0] as f64 / count as f64) as u8,
        js_round(sum[1] as f64 / count as f64) as u8,
        js_round(sum[2] as f64 / count as f64) as u8,
    ];
    let min_rgb = rgb[0].min(rgb[1]).min(rgb[2]);
    let max_rgb = rgb[0].max(rgb[1]).max(rgb[2]);
    if !(min_rgb >= LIVE_BALLOON_LIGHT_MIN || max_rgb <= LIVE_BALLOON_DARK_MAX) {
        return None;
    }
    Some(rgb)
}

/// Validates and converts JavaScript floating-point dimensions and source box
/// bounds for [`white_dialogue_ink_mask`] before copying the RGBA buffer.
pub fn parse_white_dialogue_bounds(
    byte_len: usize,
    width: f64,
    height: f64,
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
) -> Option<(usize, usize, [usize; 4])> {
    if !width.is_finite()
        || !height.is_finite()
        || !left.is_finite()
        || !top.is_finite()
        || !right.is_finite()
        || !bottom.is_finite()
        || width.fract() != 0.0
        || height.fract() != 0.0
        || left.fract() != 0.0
        || top.fract() != 0.0
        || right.fract() != 0.0
        || bottom.fract() != 0.0
    {
        return None;
    }
    let area = width * height;
    let margin = WHITE_DIALOGUE_SOURCE_MARGIN as f64;
    let min_side = WHITE_DIALOGUE_MIN_SOURCE_SIDE as f64;
    if !area.is_finite()
        || width < 0.0
        || height < 0.0
        || area > WHITE_DIALOGUE_MAX_AREA as f64
        || (byte_len as f64) != area * 4.0
        || left < margin
        || top < margin
        || right > width - margin
        || bottom > height - margin
        || right - left < min_side
        || bottom - top < min_side
    {
        return None;
    }
    Some((
        width as usize,
        height as usize,
        [left as usize, top as usize, right as usize, bottom as usize],
    ))
}

/// Finds complete ink islands inside `source = [left, top, right, bottom]` on
/// white paper, excluding strokes connected to balloon rims or colored artwork.
/// Returns an RGBA buffer whose alpha channel marks the ink mask, or `None`.
pub fn white_dialogue_ink_mask(
    rgba: &[u8],
    width: usize,
    height: usize,
    source: [usize; 4],
) -> Option<Vec<u8>> {
    let [left, top, right, bottom] = source;
    let area = width.checked_mul(height)?;
    let byte_len = area.checked_mul(4)?;
    if area > WHITE_DIALOGUE_MAX_AREA
        || rgba.len() != byte_len
        || width < WHITE_DIALOGUE_SOURCE_MARGIN
        || height < WHITE_DIALOGUE_SOURCE_MARGIN
        || left < WHITE_DIALOGUE_SOURCE_MARGIN
        || top < WHITE_DIALOGUE_SOURCE_MARGIN
        || right > width - WHITE_DIALOGUE_SOURCE_MARGIN
        || bottom > height - WHITE_DIALOGUE_SOURCE_MARGIN
        || right < left + WHITE_DIALOGUE_MIN_SOURCE_SIDE
        || bottom < top + WHITE_DIALOGUE_MIN_SOURCE_SIDE
    {
        return None;
    }

    let mut ink = vec![0u8; area];
    let mut paper = 0usize;
    for y in 0..height {
        for x in 0..width {
            let i = y * width + x;
            let p = i * 4;
            let light = rgba[p].min(rgba[p + 1]).min(rgba[p + 2]) >= WHITE_DIALOGUE_PAPER_MIN;
            if light {
                if x >= left && x < right && y >= top && y < bottom {
                    paper += 1;
                }
            } else {
                ink[i] = 1;
            }
        }
    }
    if paper * WHITE_DIALOGUE_PAPER_DEN < (right - left) * (bottom - top) * WHITE_DIALOGUE_PAPER_NUM
    {
        return None;
    }

    let padding = WHITE_DIALOGUE_COMPONENT_PADDING;
    let l = WHITE_DIALOGUE_FIT_MARGIN.max(left.saturating_sub(padding));
    let t = WHITE_DIALOGUE_FIT_MARGIN.max(top.saturating_sub(padding));
    let r = (width.saturating_sub(WHITE_DIALOGUE_FIT_MARGIN)).min(right + padding);
    let b = (height.saturating_sub(WHITE_DIALOGUE_FIT_MARGIN)).min(bottom + padding);
    let inset_x = (right - left) / WHITE_DIALOGUE_CENTER_INSET_DIV;
    let inset_y = (bottom - top) / WHITE_DIALOGUE_CENTER_INSET_DIV;
    let mut alpha = vec![0u8; byte_len];
    let mut component: Vec<usize> = Vec::new();
    let mut fringe: Vec<Vec<usize>> = Vec::new();
    let mut confirmed = 0usize;

    for sy in top..bottom {
        for sx in left..right {
            let seed = sy * width + sx;
            if ink[seed] == 0 {
                continue;
            }
            component.clear();
            component.push(seed);
            ink[seed] = 0;
            let mut fits = true;
            let mut colored = false;
            let mut dark = 0usize;
            let mut crosses_center = false;
            let mut cursor = 0usize;
            while cursor < component.len() {
                let i = component[cursor];
                cursor += 1;
                let x = i % width;
                let y = i / width;
                let p = i * 4;
                let min = rgba[p].min(rgba[p + 1]).min(rgba[p + 2]);
                let max = rgba[p].max(rgba[p + 1]).max(rgba[p + 2]);
                fits &= x >= l && x < r && y >= t && y < b;
                colored |= max - min > WHITE_DIALOGUE_MAX_CHROMA;
                if max < WHITE_DIALOGUE_DARK_MAX {
                    dark += 1;
                    crosses_center |= x >= left + inset_x
                        && x < right - inset_x
                        && y >= top + inset_y
                        && y < bottom - inset_y;
                }
                for ny in y.saturating_sub(1)..=(height - 1).min(y + 1) {
                    for nx in x.saturating_sub(1)..=(width - 1).min(x + 1) {
                        let neighbor = ny * width + nx;
                        if ink[neighbor] == 0 {
                            continue;
                        }
                        ink[neighbor] = 0;
                        component.push(neighbor);
                    }
                }
            }
            if !fits || colored {
                if crosses_center {
                    return None;
                }
                continue;
            }
            if dark < WHITE_DIALOGUE_MIN_COMPONENT_DARK {
                if component.len() <= WHITE_DIALOGUE_MAX_FRINGE_LEN {
                    fringe.push(component.clone());
                }
                continue;
            }
            for &i in &component {
                alpha[i * 4 + 3] = 255;
            }
            confirmed += dark;
        }
    }
    if confirmed < WHITE_DIALOGUE_MIN_CONFIRMED_DARK {
        return None;
    }

    // A separated pixel can be part of the antialiased rim of a glyph. Keep
    // distant dots, including screentone, and avoid chaining across the paper.
    let near_ink: Vec<Vec<usize>> = fringe
        .into_iter()
        .filter(|group| {
            group.iter().any(|&i| {
                let x = (i % width) as isize;
                let y = (i / width) as isize;
                for dy in -WHITE_DIALOGUE_FRINGE_RADIUS..=WHITE_DIALOGUE_FRINGE_RADIUS {
                    for dx in -WHITE_DIALOGUE_FRINGE_RADIUS..=WHITE_DIALOGUE_FRINGE_RADIUS {
                        let yy = y + dy;
                        let xx = x + dx;
                        if yy >= 0
                            && yy < height as isize
                            && xx >= 0
                            && xx < width as isize
                            && alpha[(yy as usize * width + xx as usize) * 4 + 3] != 0
                        {
                            return true;
                        }
                    }
                }
                false
            })
        })
        .collect();
    for group in near_ink {
        for i in group {
            alpha[i * 4 + 3] = 255;
        }
    }
    Some(alpha)
}

#[cfg(test)]
mod tests {
    use super::{
        flat_live_balloon_color, flat_live_balloon_ring_rects, parse_white_dialogue_bounds,
        white_dialogue_ink_mask,
    };

    #[test]
    fn flat_live_balloon_ring_rects_checks_margin_and_min_size() {
        assert_eq!(
            flat_live_balloon_ring_rects(30.0, 25.0, 65.0, 80.0, 200.0, 200.0),
            Some([
                [28.0, 23.0, 39.0, 2.0],
                [28.0, 80.0, 39.0, 2.0],
                [28.0, 25.0, 2.0, 55.0],
                [65.0, 25.0, 2.0, 55.0],
            ])
        );
        assert!(flat_live_balloon_ring_rects(1.0, 25.0, 65.0, 80.0, 200.0, 200.0).is_none());
        assert!(flat_live_balloon_ring_rects(30.0, 25.0, 35.0, 80.0, 200.0, 200.0).is_none());
        assert!(flat_live_balloon_ring_rects(30.0, 25.0, 199.0, 80.0, 200.0, 200.0).is_none());
    }

    #[test]
    fn flat_balloon_accepts_pale_cream_or_black_and_rejects_midtone_or_texture() {
        let uniform = |rgb: [u8; 3]| -> Vec<u8> { [rgb[0], rgb[1], rgb[2], 255].repeat(20) };
        assert_eq!(
            flat_live_balloon_color(&uniform([255, 255, 255])),
            Some([255, 255, 255])
        );
        assert_eq!(
            flat_live_balloon_color(&uniform([251, 240, 220])),
            Some([251, 240, 220])
        );
        assert_eq!(
            flat_live_balloon_color(&uniform([17, 19, 20])),
            Some([17, 19, 20])
        );
        assert_eq!(flat_live_balloon_color(&uniform([160, 160, 160])), None);
        let mut textured = uniform([245, 245, 245]);
        textured[4] = 65;
        assert_eq!(flat_live_balloon_color(&textured), None);
        // Exact boundary: spread 12 accepted, spread 13 rejected.
        let mut edge = uniform([210, 210, 210]);
        edge[0] = 222;
        assert!(flat_live_balloon_color(&edge).is_some());
        edge[0] = 223;
        assert_eq!(flat_live_balloon_color(&edge), None);
    }

    #[test]
    fn white_dialogue_ink_keeps_grazing_outline_out_and_keeps_nearby_fringe() {
        let width = 48usize;
        let height = 80usize;
        let mut pixels = vec![255u8; width * height * 4];
        let mut draw = |x: usize, y: usize, gray: u8| {
            let p = (y * width + x) * 4;
            pixels[p] = gray;
            pixels[p + 1] = gray;
            pixels[p + 2] = gray;
        };
        let mut border = Vec::new();
        for y in 0..38 {
            let x = y.min(38 - y).min(14);
            draw(x, y, 20);
            border.push((x, y));
        }
        let mut text = Vec::new();
        for top in [18usize, 34, 50] {
            for y in top..top + 8 {
                for x in [23usize, 24, 27, 28] {
                    draw(x, y, 60);
                    text.push((x, y));
                }
                draw(22, y, 237);
                text.push((22, y));
            }
        }
        draw(22, 27, 235); // faint detached edge next to a glyph
        draw(35, 61, 225); // distant texture inside the detection
        draw(42, 45, 0); // outside the detection
        let mask = white_dialogue_ink_mask(&pixels, width, height, [12, 10, 36, 66]).unwrap();
        for (x, y) in text {
            assert_eq!(mask[(y * width + x) * 4 + 3], 255);
        }
        for (x, y) in border {
            assert_eq!(mask[(y * width + x) * 4 + 3], 0);
        }
        assert_eq!(mask[(27 * width + 22) * 4 + 3], 255);
        assert_eq!(mask[(61 * width + 35) * 4 + 3], 0);
        assert_eq!(mask[(45 * width + 42) * 4 + 3], 0);
    }

    #[test]
    fn white_dialogue_ink_defers_when_outside_stroke_crosses_center() {
        let width = 56usize;
        let height = 44usize;
        let mut pixels = vec![255u8; width * height * 4];
        let mut draw = |x: usize, y: usize| {
            let p = (y * width + x) * 4;
            pixels[p] = 0;
            pixels[p + 1] = 0;
            pixels[p + 2] = 0;
        };
        for x in 0..width {
            draw(x, 24);
        }
        for y in 10..=17 {
            draw(27, y);
        }
        assert!(white_dialogue_ink_mask(&pixels, width, height, [16, 8, 39, 38]).is_none());
        assert!(
            parse_white_dialogue_bounds(400 * 401 * 4, 400.0, 401.0, 2.0, 2.0, 10.0, 10.0)
                .is_none()
        );
        assert!(
            parse_white_dialogue_bounds(400 * 400 * 4, 400.0, 400.0, 2.0, 2.0, 10.0, 10.0)
                .is_some()
        );
    }
}
