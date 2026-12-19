//! Adjusting a cleanup mask against the page under it: keep it off balloon
//! outlines and panel borders, and grow it over the halos around lettering.

use super::{alpha, luma};

/// Unmasks dark pixels in the outer 3 px rim of the mask when they connect
/// to a dark line outside it, so a mask that overhangs a balloon outline or
/// panel border does not erase it. `page` and `mask` are RGBA; only the
/// mask's alpha changes.
pub fn guard(page: &[u8], mask: &[u8], width: usize, height: usize) -> Vec<u8> {
    let mut out = mask.to_vec();
    let total = width * height;
    if total == 0 || page.len() < total * 4 || mask.len() < total * 4 {
        return out;
    }
    let (w, h) = (width as isize, height as isize);
    let at = |x: isize, y: isize| (y * w + x) as usize * 4;
    let dark_outside = |ux: isize, uy: isize| {
        let mut count = 0;
        for yy in (uy - 2..=uy + 2).filter(|&yy| yy >= 0 && yy < h) {
            for xx in (ux - 2..=ux + 2).filter(|&xx| xx >= 0 && xx < w) {
                let n = at(xx, yy);
                if mask[n + 3] < 16 && luma(page, n) < 75.0 {
                    count += 1;
                    if count >= 3 {
                        return true;
                    }
                }
            }
        }
        false
    };
    for y in 0..h {
        for x in 0..w {
            let i = at(x, y);
            if mask[i + 3] < 16 || luma(page, i) >= 65.0 {
                continue;
            }
            let rim = (y - 3..=y + 3).any(|yy| {
                yy < 0
                    || yy >= h
                    || (x - 3..=x + 3).any(|xx| xx < 0 || xx >= w || mask[at(xx, yy) + 3] < 16)
            });
            if !rim {
                continue;
            }
            let connected = (y - 3..=y + 3).filter(|&yy| yy >= 0 && yy < h).any(|yy| {
                (x - 3..=x + 3).filter(|&xx| xx >= 0 && xx < w).any(|xx| {
                    let n = at(xx, yy);
                    mask[n + 3] < 16 && luma(page, n) < 65.0 && dark_outside(xx, yy)
                })
            });
            if connected {
                out[i + 3] = 0;
            }
        }
    }
    out
}

/// Dilates the mask by `base_radius`, then for up to `max_extra` passes adds
/// unmasked pixels next to it that look like a halo: bright (luma ≥ 215)
/// within 3 px of dark masked ink, or dark (luma ≤ 70) within 3 px of bright
/// masked ink. Dark pixels with five or more dark unmasked neighbours are
/// left alone, since they are more likely a border. Added pixels are the
/// mask colour (239, 68, 68).
pub fn halo_dilation(
    page: &[u8],
    mask: &[u8],
    width: usize,
    height: usize,
    base_radius: f64,
    max_extra: f64,
) -> Vec<u8> {
    let mut cur = alpha::dilate(mask, width, height, base_radius);
    if max_extra <= 0.0 || page.len() < width * height * 4 {
        return cur;
    }
    let (w, h) = (width as isize, height as isize);
    let at = |x: isize, y: isize| (y * w + x) as usize * 4;
    let mut pass = 0.0;
    while pass < max_extra {
        pass += 1.0;
        let mut next = cur.clone();
        let mut grew = false;
        for y in 1..h - 1 {
            for x in 1..w - 1 {
                let i = at(x, y);
                if cur[i + 3] >= 16 {
                    continue;
                }
                let lum = luma(page, i);
                let (white, dark) = (lum >= 215.0, lum <= 70.0);
                if !white && !dark {
                    continue;
                }
                if ![(-1, 0), (1, 0), (0, -1), (0, 1)]
                    .iter()
                    .any(|&(dx, dy)| cur[at(x + dx, y + dy) + 3] >= 16)
                {
                    continue;
                }
                let core = (y - 3..=y + 3).filter(|&yy| yy >= 0 && yy < h).any(|yy| {
                    (x - 3..=x + 3).filter(|&xx| xx >= 0 && xx < w).any(|xx| {
                        let n = at(xx, yy);
                        if cur[n + 3] < 16 {
                            return false;
                        }
                        let near = luma(page, n);
                        (white && near <= 115.0) || (dark && near >= 175.0)
                    })
                });
                if !core {
                    continue;
                }
                if dark {
                    let mut outside = 0;
                    for yy in (y - 2..=y + 2).filter(|&yy| yy >= 0 && yy < h) {
                        for xx in (x - 2..=x + 2).filter(|&xx| xx >= 0 && xx < w) {
                            let o = at(xx, yy);
                            if cur[o + 3] < 16 && luma(page, o) <= 70.0 {
                                outside += 1;
                            }
                        }
                    }
                    if outside >= 5 {
                        continue;
                    }
                }
                next[i..i + 4].copy_from_slice(&[239, 68, 68, 255]);
                grew = true;
            }
        }
        cur = next;
        if !grew {
            break;
        }
    }
    cur
}

/// Grows a mask over the white outline printed around lettering on a dark or
/// toned picture. What is left of such an outline is copied into the repaired
/// background as a white blot. `reach` is the widest outline in pixels.
///
/// White that goes on further than that is paper and is left alone, as is
/// everything within `reach` of it.
pub fn cover_outline(
    page: &[u8],
    mask: &[u8],
    width: usize,
    height: usize,
    reach: usize,
) -> Vec<u8> {
    let mut out = mask.to_vec();
    let total = width * height;
    if total == 0 || page.len() < total * 4 || mask.len() < total * 4 {
        return out;
    }
    let white: Vec<bool> = (0..total)
        .map(|i| mask[i * 4 + 3] < 16 && luma(page, i * 4) >= 200.0)
        .collect();
    let around = |i: usize| {
        let (x, y) = (i % width, i / width);
        (y.saturating_sub(1)..=(y + 1).min(height - 1)).flat_map(move |yy| {
            (x.saturating_sub(1)..=(x + 1).min(width - 1)).map(move |xx| yy * width + xx)
        })
    };
    // Steps through white pixels from the mask, then back from where they go on.
    let spread = |start: Vec<usize>, steps: usize| {
        let mut seen = vec![false; total];
        let mut front = start;
        for &i in &front {
            seen[i] = true;
        }
        for _ in 0..steps {
            let mut next = Vec::new();
            for i in front {
                for n in around(i) {
                    if white[n] && !seen[n] {
                        seen[n] = true;
                        next.push(n);
                    }
                }
            }
            front = next;
        }
        (seen, front)
    };
    let masked = (0..total).filter(|&i| mask[i * 4 + 3] >= 16).collect();
    let (near, further) = spread(masked, reach + 1);
    let (paper, _) = spread(further, reach);
    let outline: Vec<usize> = (0..total)
        .filter(|&i| white[i] && near[i] && !paper[i])
        .collect();
    for i in outline {
        // Its soft edge is neither white nor background, and image compression
        // leaves a dark line beyond that.
        for n in around(i).flat_map(around).filter(|&n| !paper[n]) {
            out[n * 4..][..4].copy_from_slice(&[239, 68, 68, 255]);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::{cover_outline, guard, halo_dilation};

    fn page(w: usize, h: usize, value: u8) -> Vec<u8> {
        let mut page = vec![255u8; w * h * 4];
        for p in page.as_chunks_mut::<4>().0 {
            p[..3].fill(value);
        }
        page
    }

    fn paint(page: &mut [u8], w: usize, x: usize, y: usize, value: u8) {
        page[(y * w + x) * 4..(y * w + x) * 4 + 3].fill(value);
    }

    #[test]
    fn mask_overhanging_a_panel_border_leaves_the_border() {
        let (w, h) = (20, 20);
        let mut page = page(w, h, 255);
        for y in 2..=17 {
            paint(&mut page, w, 5, y, 10);
        }
        paint(&mut page, w, 9, 10, 15);
        let mut mask = vec![0u8; w * h * 4];
        for y in 8..=12 {
            for x in 5..=12 {
                mask[(y * w + x) * 4 + 3] = 255;
            }
        }
        let guarded = guard(&page, &mask, w, h);
        assert_eq!(guarded[(10 * w + 5) * 4 + 3], 0, "border pixel is unmasked");
        assert_eq!(
            guarded[(10 * w + 9) * 4 + 3],
            255,
            "ink inside the mask stays masked"
        );
    }

    #[test]
    fn a_white_outline_is_covered_but_paper_is_not() {
        let (w, h) = (60, 40);
        // White paper on the left half, dark picture on the right. A stroke
        // with a 4 px outline on the picture, another stroke on the paper.
        let page: Vec<u8> = (0..w * h)
            .flat_map(|i| {
                let (x, y) = (i % w, i / w);
                let v = match x {
                    12..16 if (10..30).contains(&y) => 20,
                    44..48 if (10..30).contains(&y) => 20,
                    40..52 if (6..34).contains(&y) => 250,
                    0..25 => 250,
                    _ => 60,
                };
                [v, v, v, 255]
            })
            .collect();
        let mut mask = vec![0u8; w * h * 4];
        for y in 9..31 {
            for x in (11..17).chain(43..49) {
                mask[(y * w + x) * 4 + 3] = 255;
            }
        }
        let grown = cover_outline(&page, &mask, w, h, 6);
        let on = |x: usize, y: usize| grown[(y * w + x) * 4 + 3] >= 16;
        for y in 6..34 {
            for x in 40..52 {
                assert!(on(x, y), "outline left at {x}, {y}");
            }
        }
        assert!(on(38, 20) && on(53, 20), "compression line left");
        assert!(!on(37, 20) && !on(46, 2), "the picture itself is kept");
        for y in 0..h {
            for x in 0..25 {
                assert_eq!(
                    on(x, y),
                    mask[(y * w + x) * 4 + 3] >= 16,
                    "paper at {x}, {y}"
                );
            }
        }
    }

    #[test]
    fn white_halo_around_dark_ink_is_added() {
        let (w, h) = (20, 20);
        let mut page = page(w, h, 120);
        paint(&mut page, w, 10, 10, 15);
        paint(&mut page, w, 11, 10, 248);
        paint(&mut page, w, 12, 10, 248);
        let mut mask = vec![0u8; w * h * 4];
        mask[(10 * w + 10) * 4 + 3] = 255;
        let grown = halo_dilation(&page, &mask, w, h, 1.0, 2.0);
        assert_eq!(grown[(10 * w + 12) * 4 + 3], 255);
        assert_eq!(
            &grown[(10 * w + 12) * 4..(10 * w + 12) * 4 + 3],
            &[239, 68, 68]
        );
        assert_eq!(grown[(10 * w + 15) * 4 + 3], 0);
    }
}
