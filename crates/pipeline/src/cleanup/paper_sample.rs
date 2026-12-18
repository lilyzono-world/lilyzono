//! Paper ring sampling and isolated white-dialogue ink extraction.

use super::js_round;

/// Checks whether a sampled ring around a dialogue box is uniform white/black paper
/// (`max - min <= 12` per channel, mean `min >= 210` or `max <= 40`).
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
            if max[c] - min[c] > 12 {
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
    if !(min_rgb >= 210 || max_rgb <= 40) {
        return None;
    }
    Some(rgb)
}

/// Finds complete ink islands inside `source = [left, top, right, bottom]` on white paper
/// without chaining into rim lines or colored artwork. Returns an RGBA alpha mask or `None`.
pub fn white_dialogue_ink_mask(
    rgba: &[u8],
    width: usize,
    height: usize,
    source: [usize; 4],
) -> Option<Vec<u8>> {
    let [left, top, right, bottom] = source;
    let area = width.checked_mul(height)?;
    let byte_len = area.checked_mul(4)?;
    if area > 160_000
        || width < 4
        || height < 4
        || rgba.len() != byte_len
        || left < 2
        || top < 2
        || right > width - 2
        || bottom > height - 2
        || right < left + 4
        || bottom < top + 4
    {
        return None;
    }

    let mut ink = vec![0u8; area];
    let mut paper = 0usize;
    for y in 0..height {
        for x in 0..width {
            let i = y * width + x;
            let p = i * 4;
            let light = rgba[p].min(rgba[p + 1]).min(rgba[p + 2]) >= 247;
            if light {
                if x >= left && x < right && y >= top && y < bottom {
                    paper += 1;
                }
            } else {
                ink[i] = 1;
            }
        }
    }
    if paper * 5 < (right - left) * (bottom - top) * 3 {
        return None;
    }

    let padding = 4usize;
    let l = 2.max(left.saturating_sub(padding));
    let t = 2.max(top.saturating_sub(padding));
    let r = (width - 2).min(right + padding);
    let b = (height - 2).min(bottom + padding);
    let inset_x = (right - left) / 5;
    let inset_y = (bottom - top) / 5;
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
                colored |= max - min > 18;
                if max < 190 {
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
            if dark < 3 {
                if component.len() <= 4 {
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
    if confirmed < 6 {
        return None;
    }

    // Include antialiased rim dots adjacent to confirmed glyph ink while keeping distant screentone out.
    let near_ink: Vec<Vec<usize>> = fringe
        .into_iter()
        .filter(|group| {
            group.iter().any(|&i| {
                let x = (i % width) as isize;
                let y = (i / width) as isize;
                for dy in -2..=2 {
                    for dx in -2..=2 {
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
    use super::{flat_live_balloon_color, white_dialogue_ink_mask};

    #[test]
    fn flat_balloon_accepts_uniform_white_and_black_and_rejects_midtones_or_ink() {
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
    }

    #[test]
    fn white_dialogue_ink_keeps_grazing_outline_out_and_defers_on_center_crossing_line() {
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
        draw(22, 27, 235);
        draw(35, 61, 225);
        draw(42, 45, 0);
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

        let w2 = 56usize;
        let h2 = 44usize;
        let mut crossing = vec![255u8; w2 * h2 * 4];
        for x in 0..w2 {
            let p = (24 * w2 + x) * 4;
            crossing[p] = 0;
            crossing[p + 1] = 0;
            crossing[p + 2] = 0;
        }
        assert!(white_dialogue_ink_mask(&crossing, w2, h2, [16, 8, 39, 38]).is_none());
    }
}
