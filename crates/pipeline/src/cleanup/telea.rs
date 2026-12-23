//! Telea (2004) fast-marching fill for small holes on smooth backgrounds:
//! gradients and flat shading that need no model. Pixels outside the mask
//! are never changed.
//!
//! This is Studio's own variant, not OpenCV's `INPAINT_TELEA` (which
//! crates/wasm-editor/src/telea.rs ports for paper fills): distances are stored
//! as f32 but computed in f64, and the queue is a plain binary heap whose
//! tie order decides which of two equal-time pixels is filled first.

use super::js_round;

const KNOWN: u8 = 0;
const BAND: u8 = 1;
const INSIDE: u8 = 2;
const FAR: f64 = 1e6;

/// Whether the unmasked ring around a mask is smooth enough for [`inpaint`]
/// rather than screentone fill or LaMa: at least 85 % of neighbouring pairs
/// differ by at most `max_grad` per channel and none by more than
/// 3.2 × `max_grad`. Large regions and masks over 45 000 pixels are refused.
pub fn smooth_boundary(
    rgba: &[u8],
    mask: &[u8],
    width: usize,
    height: usize,
    max_grad: f64,
) -> bool {
    if width == 0 || height == 0 || width.min(height) > 220 {
        return false;
    }
    let area = width * height;
    if rgba.len() < area * 4 || mask.len() < area * 4 {
        return false;
    }
    let inside = |i: usize| mask[i * 4 + 3] >= 128;
    let interior = (0..area).filter(|&i| inside(i)).count();
    if interior == 0 || interior > 45_000 {
        return false;
    }
    let (mut pairs, mut smooth, mut worst) = (0usize, 0usize, 0i32);
    for y in 0..height {
        for x in 0..width {
            let idx = y * width + x;
            if inside(idx) {
                continue;
            }
            let near = (y.saturating_sub(2)..=(y + 2).min(height - 1)).any(|ny| {
                (x.saturating_sub(2)..=(x + 2).min(width - 1)).any(|nx| inside(ny * width + nx))
            });
            if !near {
                continue;
            }
            for (nx, ny) in [(x + 1, y), (x, y + 1)] {
                if nx >= width || ny >= height {
                    continue;
                }
                let n = ny * width + nx;
                if inside(n) {
                    continue;
                }
                let diff = (0..3)
                    .map(|c| (i32::from(rgba[idx * 4 + c]) - i32::from(rgba[n * 4 + c])).abs())
                    .max()
                    .unwrap_or(0);
                pairs += 1;
                if f64::from(diff) <= max_grad {
                    smooth += 1;
                }
                worst = worst.max(diff);
            }
        }
    }
    pairs >= 8 && smooth as f64 / pairs as f64 >= 0.85 && f64::from(worst) <= max_grad * 3.2
}

/// [`inpaint`], unless it runs away. The fill follows the slope at the edge of
/// the mask, and on a screen of dots that slope is noise: it ends in dark and
/// bright streaks that are nowhere around it. `None` then, for LaMa to redraw.
pub fn fill(rgba: &[u8], mask: &[u8], width: usize, height: usize, radius: f64) -> Option<Vec<u8>> {
    /// Beyond the darkest and lightest pixel of the ring.
    const OVERSHOOT: f64 = 12.0;
    const RING: usize = 3;
    let out = inpaint(rgba, mask, width, height, radius);
    let inside = |x: usize, y: usize| mask[(y * width + x) * 4 + 3] >= 128;
    let (mut darkest, mut lightest) = (255.0_f64, 0.0_f64);
    for y in 0..height {
        for x in (0..width).filter(|&x| !inside(x, y)) {
            let near = (y.saturating_sub(RING)..=(y + RING).min(height - 1)).any(|yy| {
                (x.saturating_sub(RING)..=(x + RING).min(width - 1)).any(|xx| inside(xx, yy))
            });
            if near {
                let light = super::luma(rgba, (y * width + x) * 4);
                darkest = darkest.min(light);
                lightest = lightest.max(light);
            }
        }
    }
    let stays = (0..width * height)
        .filter(|&i| inside(i % width, i / width))
        .all(|i| {
            let light = super::luma(&out, i * 4);
            light >= darkest - OVERSHOOT && light <= lightest + OVERSHOOT
        });
    stays.then_some(out)
}

/// Binary min-heap with the same sift rules as the TypeScript it replaces,
/// so pixels with equal arrival times come out in the same order.
#[derive(Default)]
struct Heap(Vec<(usize, f64)>);

impl Heap {
    fn push(&mut self, idx: usize, t: f64) {
        let items = &mut self.0;
        items.push((idx, t));
        let mut i = items.len() - 1;
        while i > 0 {
            let parent = (i - 1) >> 1;
            if items[parent].1 <= items[i].1 {
                break;
            }
            items.swap(parent, i);
            i = parent;
        }
    }

    fn pop(&mut self) -> Option<usize> {
        let items = &mut self.0;
        let last = items.pop()?;
        if items.is_empty() {
            return Some(last.0);
        }
        let top = std::mem::replace(&mut items[0], last).0;
        let (mut i, n) = (0, items.len());
        loop {
            let mut best = i;
            let (left, right) = (i * 2 + 1, i * 2 + 2);
            if left < n && items[left].1 < items[best].1 {
                best = left;
            }
            if right < n && items[right].1 < items[best].1 {
                best = right;
            }
            if best == i {
                break;
            }
            items.swap(i, best);
            i = best;
        }
        Some(top)
    }
}

struct Field<'a> {
    width: usize,
    height: usize,
    flags: &'a [u8],
    dist: &'a [f32],
}

impl Field<'_> {
    fn known(&self, x: isize, y: isize) -> Option<usize> {
        let inside = x >= 0 && y >= 0 && (x as usize) < self.width && (y as usize) < self.height;
        let idx = inside.then(|| y as usize * self.width + x as usize)?;
        (self.flags[idx] == KNOWN).then_some(idx)
    }

    fn solve(&self, x1: isize, y1: isize, x2: isize, y2: isize) -> f64 {
        if x1 < 0 || y1 < 0 || x1 as usize >= self.width || y1 as usize >= self.height {
            return FAR;
        }
        match (self.known(x1, y1), self.known(x2, y2)) {
            (Some(a), Some(b)) => {
                let (t1, t2) = (f64::from(self.dist[a]), f64::from(self.dist[b]));
                let d = 2.0 - (t1 - t2) * (t1 - t2);
                if d > 0.0 {
                    let r = d.sqrt();
                    let s = (t1 + t2 + r) * 0.5;
                    if s >= t1 && s >= t2 {
                        return s;
                    }
                    let s = (t1 + t2 - r) * 0.5;
                    if s >= t1 && s >= t2 {
                        return s;
                    }
                }
                1.0 + t1.min(t2)
            }
            (Some(a), None) | (None, Some(a)) => 1.0 + f64::from(self.dist[a]),
            (None, None) => FAR,
        }
    }
}

const STEPS: [(isize, isize); 4] = [(-1, 0), (1, 0), (0, -1), (0, 1)];

/// Fills every pixel whose mask alpha is at least 128, marching inward from
/// the mask edge. `radius` (rounded, kept to 2..=8) is the neighbourhood
/// each filled pixel averages over. Filled pixels become opaque.
pub fn inpaint(rgba: &[u8], mask: &[u8], width: usize, height: usize, radius: f64) -> Vec<u8> {
    let mut out = rgba.to_vec();
    let total = width * height;
    if total == 0 {
        return out;
    }
    let mut flags = vec![KNOWN; total];
    let mut dist = vec![FAR as f32; total];
    for i in 0..total {
        if mask[i * 4 + 3] >= 128 {
            flags[i] = INSIDE;
        } else {
            dist[i] = 0.0;
        }
    }
    let mut heap = Heap::default();
    for y in 0..height {
        for x in 0..width {
            let idx = y * width + x;
            if flags[idx] != INSIDE {
                continue;
            }
            let touches = STEPS.iter().any(|&(dx, dy)| {
                let (nx, ny) = (x as isize + dx, y as isize + dy);
                nx >= 0
                    && ny >= 0
                    && (nx as usize) < width
                    && (ny as usize) < height
                    && flags[ny as usize * width + nx as usize] == KNOWN
            });
            if touches {
                flags[idx] = BAND;
                dist[idx] = 1.0;
                heap.push(idx, 1.0);
            }
        }
    }

    let r = js_round(radius).clamp(2.0, 8.0) as i64;
    let rr = r * r;
    let d = |dist: &[f32], i: usize| f64::from(dist[i]);

    while let Some(idx) = heap.pop() {
        if flags[idx] == KNOWN {
            continue;
        }
        let (x, y) = (idx % width, idx / width);

        let mut grad_tx = 0.0;
        if x > 0 && x + 1 < width && flags[idx - 1] != INSIDE && flags[idx + 1] != INSIDE {
            grad_tx = (d(&dist, idx + 1) - d(&dist, idx - 1)) * 0.5;
        } else if x + 1 < width && flags[idx + 1] == KNOWN {
            grad_tx = d(&dist, idx + 1) - d(&dist, idx);
        } else if x > 0 && flags[idx - 1] == KNOWN {
            grad_tx = d(&dist, idx) - d(&dist, idx - 1);
        }
        let mut grad_ty = 0.0;
        if y > 0 && y + 1 < height && flags[idx - width] != INSIDE && flags[idx + width] != INSIDE {
            grad_ty = (d(&dist, idx + width) - d(&dist, idx - width)) * 0.5;
        } else if y + 1 < height && flags[idx + width] == KNOWN {
            grad_ty = d(&dist, idx + width) - d(&dist, idx);
        } else if y > 0 && flags[idx - width] == KNOWN {
            grad_ty = d(&dist, idx) - d(&dist, idx - width);
        }

        let (mut sum, mut sum_w) = ([0.0f64; 3], 0.0f64);
        let ru = r as usize;
        for qy in y.saturating_sub(ru)..=(y + ru).min(height - 1) {
            for qx in x.saturating_sub(ru)..=(x + ru).min(width - 1) {
                let (rx, ry) = (x as i64 - qx as i64, y as i64 - qy as i64);
                let d2 = rx * rx + ry * ry;
                if d2 == 0 || d2 > rr {
                    continue;
                }
                let q = qy * width + qx;
                if flags[q] != KNOWN {
                    continue;
                }
                let (rx, ry, d2) = (rx as f64, ry as f64, d2 as f64);
                let len = d2.sqrt();
                let w_dir = ((rx * grad_tx + ry * grad_ty).abs() / len).max(1e-3);
                let w_dst = 1.0 / (d2 * len);
                let w_lev = 1.0 / (1.0 + (d(&dist, q) - d(&dist, idx)).abs());
                let w = w_dir * w_dst * w_lev;

                let px = |i: usize, c: usize| f64::from(out[i * 4 + c]);
                for (c, total) in sum.iter_mut().enumerate() {
                    let gx = if qx > 0
                        && qx + 1 < width
                        && flags[q - 1] == KNOWN
                        && flags[q + 1] == KNOWN
                    {
                        (px(q + 1, c) - px(q - 1, c)) * 0.5
                    } else if qx + 1 < width && flags[q + 1] == KNOWN {
                        px(q + 1, c) - px(q, c)
                    } else if qx > 0 && flags[q - 1] == KNOWN {
                        px(q, c) - px(q - 1, c)
                    } else {
                        0.0
                    };
                    let gy = if qy > 0
                        && qy + 1 < height
                        && flags[q - width] == KNOWN
                        && flags[q + width] == KNOWN
                    {
                        (px(q + width, c) - px(q - width, c)) * 0.5
                    } else if qy + 1 < height && flags[q + width] == KNOWN {
                        px(q + width, c) - px(q, c)
                    } else if qy > 0 && flags[q - width] == KNOWN {
                        px(q, c) - px(q - width, c)
                    } else {
                        0.0
                    };
                    *total += w * (px(q, c) + gx * rx + gy * ry);
                }
                sum_w += w;
            }
        }
        if sum_w > 0.0 {
            for (c, total) in sum.iter().enumerate() {
                out[idx * 4 + c] = js_round(total / sum_w).clamp(0.0, 255.0) as u8;
            }
            out[idx * 4 + 3] = 255;
        }
        flags[idx] = KNOWN;

        for (dx, dy) in STEPS {
            let (nx, ny) = (x as isize + dx, y as isize + dy);
            if nx < 0 || ny < 0 || nx as usize >= width || ny as usize >= height {
                continue;
            }
            let n = ny as usize * width + nx as usize;
            if flags[n] == KNOWN {
                continue;
            }
            let field = Field {
                width,
                height,
                flags: &flags,
                dist: &dist,
            };
            let t = field
                .solve(nx - 1, ny, nx, ny - 1)
                .min(field.solve(nx + 1, ny, nx, ny - 1))
                .min(field.solve(nx - 1, ny, nx, ny + 1))
                .min(field.solve(nx + 1, ny, nx, ny + 1));
            if t < d(&dist, n) || flags[n] == INSIDE {
                dist[n] = d(&dist, n).min(t) as f32;
                flags[n] = BAND;
                heap.push(n, f64::from(dist[n]));
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::{fill, inpaint, smooth_boundary};

    fn square_mask(w: usize, h: usize) -> Vec<u8> {
        let mut mask = vec![0u8; w * h * 4];
        for y in 9..=14 {
            for x in 9..=14 {
                mask[(y * w + x) * 4 + 3] = 255;
            }
        }
        mask
    }

    #[test]
    fn smooth_gradients_pass_and_sharp_linework_does_not() {
        let (w, h) = (24, 24);
        let mut grad = vec![0u8; w * h * 4];
        for y in 0..h {
            for x in 0..w {
                let v = (60.0 + x as f64 / (w - 1) as f64 * 140.0).round() as u8;
                grad[(y * w + x) * 4..(y * w + x) * 4 + 4].copy_from_slice(&[v, v, 220, 255]);
            }
        }
        let mask = square_mask(w, h);
        assert!(smooth_boundary(&grad, &mask, w, h, 26.0));
        let mut sharp = grad.clone();
        for y in 0..h {
            for x in 0..w {
                let c = if (x ^ y) & 1 == 1 { 0 } else { 255 };
                sharp[(y * w + x) * 4..(y * w + x) * 4 + 3].fill(c);
            }
        }
        assert!(!smooth_boundary(&sharp, &mask, w, h, 26.0));
    }

    #[test]
    fn a_single_pixel_takes_the_white_around_it() {
        let mut page = vec![255u8; 16 * 16 * 4];
        let mut mask = vec![0u8; page.len()];
        let p = (8 * 16 + 8) * 4;
        page[p..p + 3].fill(0);
        mask[p + 3] = 255;
        assert!(smooth_boundary(&page, &mask, 16, 16, 26.0));
        let fixed = inpaint(&page, &mask, 16, 16, 5.0);
        assert!(fixed.iter().all(|&value| value == 255));
        page[p + 4..p + 7].fill(0);
        assert!(!smooth_boundary(&page, &mask, 16, 16, 26.0));
    }

    #[test]
    fn a_fill_that_runs_away_is_refused() {
        // Dashes of a screen that end at the mask, whose slope leads the fill
        // down to half their tone.
        let (w, h) = (24, 24);
        let page = |dashes: bool| -> Vec<u8> {
            (0..w * h)
                .flat_map(|i| {
                    let v = if dashes && i / w == 5 && i % w % 4 < 2 {
                        195
                    } else {
                        255
                    };
                    [v, v, v, 255]
                })
                .collect()
        };
        let mask: Vec<u8> = (0..w * h)
            .flat_map(|i| {
                let on = (6..18).contains(&(i % w)) && (6..18).contains(&(i / w));
                [0, 0, 0, if on { 255 } else { 0 }]
            })
            .collect();
        assert!(smooth_boundary(&page(true), &mask, w, h, 26.0));
        assert!(fill(&page(true), &mask, w, h, 4.0).is_none());
        assert!(fill(&page(false), &mask, w, h, 4.0).is_some());
    }

    #[test]
    fn a_gradient_hole_is_rebuilt_and_the_rest_is_untouched() {
        let (w, h) = (24, 24);
        let mut clean = vec![0u8; w * h * 4];
        for y in 0..h {
            for x in 0..w {
                let v = (40.0 + x as f64 / (w - 1) as f64 * 180.0).round() as u8;
                clean[(y * w + x) * 4..(y * w + x) * 4 + 4].copy_from_slice(&[v, 120, 200, 255]);
            }
        }
        let mask = square_mask(w, h);
        let mut damaged = clean.clone();
        for i in 0..w * h {
            if mask[i * 4 + 3] == 255 {
                damaged[i * 4..i * 4 + 3].fill(0);
            }
        }
        let out = inpaint(&damaged, &mask, w, h, 4.0);
        for i in 0..w * h {
            if mask[i * 4 + 3] < 128 {
                assert_eq!(&out[i * 4..i * 4 + 4], &damaged[i * 4..i * 4 + 4]);
            } else {
                let diff = (i32::from(out[i * 4]) - i32::from(clean[i * 4])).abs();
                assert!(diff <= 20, "pixel {i}: {} vs {}", out[i * 4], clean[i * 4]);
            }
        }
    }
}
