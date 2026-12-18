//! Telea (2004) fast-marching fill for small holes on smooth backgrounds:
//! gradients and flat shading that need no model. Pixels outside the mask
//! are never changed.
//!
//! Two variants live here because their outputs differ on boundary/tie cases:
//! - [`inpaint`]: Studio's own variant (`crates/wasm-editor/imaging.rs::telea_fill`),
//!   computing distances in `f64` stored as `f32`, with a plain binary heap
//!   whose tie order decides which equal-time pixel is filled first.
//! - [`inpaint_opencv`]: OpenCV `INPAINT_TELEA` port (originally `crates/wasm-editor/telea.rs`),
//!   using a padded grid, an initial outward band march, and OpenCV's gradient
//!   and rounding formulas; used by `crates/wasm-editor/paper.rs` for paper fills
//!   and Tier 2 isolated flat-ink repair.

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

pub use opencv::inpaint as inpaint_opencv;

mod opencv {
    //! OpenCV `INPAINT_TELEA` port used by `crates/wasm-editor/paper.rs`
    //! (`paper_fill` and Tier 2 `separate_flat_ink`). Kept distinct from
    //! `super::inpaint` because the two differ in padded-grid outward marching,
    //! tie-breaking order, and rounding (e.g. 35/576, 63/1024, 69/784 differing
    //! pixels across 3 synthetic 24x24–32x32 cases).

    use std::{cmp::Ordering, collections::BinaryHeap};

    const KNOWN: u8 = 0;
    const BAND: u8 = 1;
    const INSIDE: u8 = 2;
    const CHANGE: u8 = 3;

    #[derive(Clone, Copy, Debug)]
    struct Element {
        time: f32,
        i: usize,
        j: usize,
        order: u64,
    }

    impl PartialEq for Element {
        fn eq(&self, other: &Self) -> bool {
            self.cmp(other) == Ordering::Equal
        }
    }

    impl Eq for Element {}

    impl PartialOrd for Element {
        fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
            Some(self.cmp(other))
        }
    }

    impl Ord for Element {
        fn cmp(&self, other: &Self) -> Ordering {
            if self.time < other.time {
                Ordering::Greater
            } else if self.time > other.time {
                Ordering::Less
            } else {
                other.order.cmp(&self.order)
            }
        }
    }

    #[derive(Default)]
    struct Queue {
        heap: BinaryHeap<Element>,
        next: u64,
    }

    impl Queue {
        fn add(&mut self, pixels: &[u8], cols: usize) {
            for (index, &pixel) in pixels.iter().enumerate() {
                if pixel != 0 {
                    self.push(index / cols, index % cols, 0.0);
                }
            }
        }

        fn push(&mut self, i: usize, j: usize, time: f32) {
            self.heap.push(Element {
                time,
                i,
                j,
                order: self.next,
            });
            self.next += 1;
        }

        fn pop(&mut self) -> Option<(usize, usize)> {
            self.heap.pop().map(|element| (element.i, element.j))
        }
    }

    #[derive(Clone, Copy)]
    struct Grid {
        rows: usize,
        cols: usize,
    }

    impl Grid {
        fn len(self) -> usize {
            self.rows * self.cols
        }

        fn at(self, i: usize, j: usize) -> usize {
            i * self.cols + j
        }

        fn set_border(self, pixels: &mut [u8], value: u8) {
            for j in 0..self.cols {
                pixels[self.at(0, j)] = value;
                pixels[self.at(self.rows - 1, j)] = value;
            }
            for i in 1..self.rows - 1 {
                pixels[self.at(i, 0)] = value;
                pixels[self.at(i, self.cols - 1)] = value;
            }
        }

        fn dilate_cross(self, pixels: &[u8]) -> Vec<u8> {
            let mut output = pixels.to_vec();
            for i in 0..self.rows {
                for j in 0..self.cols {
                    let mut value = pixels[self.at(i, j)];
                    if i > 0 {
                        value = value.max(pixels[self.at(i - 1, j)]);
                    }
                    if i + 1 < self.rows {
                        value = value.max(pixels[self.at(i + 1, j)]);
                    }
                    if j > 0 {
                        value = value.max(pixels[self.at(i, j - 1)]);
                    }
                    if j + 1 < self.cols {
                        value = value.max(pixels[self.at(i, j + 1)]);
                    }
                    output[self.at(i, j)] = value;
                }
            }
            output
        }

        fn dilate_square(self, pixels: &[u8], range: isize) -> Vec<u8> {
            let window = |center: usize, length: usize| {
                let low = (center as isize - range).max(0) as usize;
                let high = ((center as isize + range) as usize).min(length - 1);
                low..=high
            };
            let mut rows = vec![0; self.len()];
            for i in 0..self.rows {
                for j in 0..self.cols {
                    rows[self.at(i, j)] = window(j, self.cols)
                        .map(|l| pixels[self.at(i, l)])
                        .max()
                        .unwrap_or(0);
                }
            }
            let mut output = vec![0; self.len()];
            for i in 0..self.rows {
                for j in 0..self.cols {
                    output[self.at(i, j)] = window(i, self.rows)
                        .map(|k| rows[self.at(k, j)])
                        .max()
                        .unwrap_or(0);
                }
            }
            output
        }

        fn solve(
            self,
            (i1, j1): (usize, usize),
            (i2, j2): (usize, usize),
            flags: &[u8],
            times: &[f32],
        ) -> f32 {
            let a11 = f64::from(times[self.at(i1, j1)]);
            let a22 = f64::from(times[self.at(i2, j2)]);
            let m12 = a11.min(a22);
            let solution = if flags[self.at(i1, j1)] != INSIDE {
                if flags[self.at(i2, j2)] != INSIDE {
                    if (a11 - a22).abs() >= 1.0 {
                        1.0 + m12
                    } else {
                        (a11 + a22 + (2.0 - (a11 - a22) * (a11 - a22)).sqrt()) * 0.5
                    }
                } else {
                    1.0 + a11
                }
            } else if flags[self.at(i2, j2)] != INSIDE {
                1.0 + a22
            } else {
                1.0 + m12
            };
            solution as f32
        }

        fn arrival(self, i: usize, j: usize, flags: &[u8], times: &[f32]) -> f32 {
            let a = self.solve((i - 1, j), (i, j - 1), flags, times);
            let b = self.solve((i + 1, j), (i, j - 1), flags, times);
            let c = self.solve((i - 1, j), (i, j + 1), flags, times);
            let d = self.solve((i + 1, j), (i, j + 1), flags, times);
            min(min(a, b), min(c, d))
        }

        fn neighbour(ii: usize, jj: usize, q: usize) -> (isize, isize) {
            let (ii, jj) = (ii as isize, jj as isize);
            match q {
                0 => (ii - 1, jj),
                1 => (ii, jj - 1),
                2 => (ii + 1, jj),
                _ => (ii, jj + 1),
            }
        }

        fn march(self, flags: &mut [u8], times: &mut [f32], heap: &mut Queue, negate: bool) {
            let known = if negate { CHANGE } else { KNOWN };
            while let Some((ii, jj)) = heap.pop() {
                flags[self.at(ii, jj)] = known;
                for q in 0..4 {
                    let (i, j) = Self::neighbour(ii, jj, q);
                    if i <= 0
                        || j <= 0
                        || i >= self.rows as isize - 1
                        || j >= self.cols as isize - 1
                    {
                        continue;
                    }
                    let (i, j) = (i as usize, j as usize);
                    if flags[self.at(i, j)] == INSIDE {
                        let time = self.arrival(i, j, flags, times);
                        times[self.at(i, j)] = time;
                        flags[self.at(i, j)] = BAND;
                        heap.push(i, j, time);
                    }
                }
            }
            if negate {
                for index in 0..self.len() {
                    if flags[index] == CHANGE {
                        flags[index] = KNOWN;
                        times[index] = -times[index];
                    }
                }
            }
        }

        fn fill(
            self,
            flags: &mut [u8],
            times: &mut [f32],
            rgba: &mut [u8],
            img_cols: usize,
            range: isize,
            heap: &mut Queue,
        ) {
            let (rows, cols) = (self.rows as isize, self.cols as isize);
            while let Some((ii, jj)) = heap.pop() {
                flags[self.at(ii, jj)] = KNOWN;
                for q in 0..4 {
                    let (i, j) = Self::neighbour(ii, jj, q);
                    if i <= 0 || j <= 0 || i > rows - 1 || j > cols - 1 {
                        continue;
                    }
                    let (iu, ju) = (i as usize, j as usize);
                    if flags[self.at(iu, ju)] != INSIDE {
                        continue;
                    }
                    let time = self.arrival(iu, ju, flags, times);
                    times[self.at(iu, ju)] = time;

                    let not_inside =
                        |r: isize, c: isize| flags[self.at(r as usize, c as usize)] != INSIDE;
                    let t = |r: isize, c: isize| times[self.at(r as usize, c as usize)];
                    let grad_t = (
                        gradient(
                            not_inside(i, j + 1),
                            not_inside(i, j - 1),
                            t(i, j + 1),
                            t(i, j),
                            t(i, j - 1),
                        ),
                        gradient(
                            not_inside(i + 1, j),
                            not_inside(i - 1, j),
                            t(i + 1, j),
                            t(i, j),
                            t(i - 1, j),
                        ),
                    );

                    let mut jx = [0.0_f32; 3];
                    let mut jy = [0.0_f32; 3];
                    let mut ia = [0.0_f32; 3];
                    let mut s = [1.0e-20_f32; 3];
                    let pixel = |row: isize, col: isize, color: usize| -> f32 {
                        f32::from(rgba[4 * (row as usize * img_cols + col as usize) + color])
                    };
                    let value = |row: isize, col: isize, color: usize| -> i32 {
                        i32::from(rgba[4 * (row as usize * img_cols + col as usize) + color])
                    };

                    for k in i - range..=i + range {
                        let km = k - 1 + isize::from(k == 1);
                        let kp = k - 1 - isize::from(k == rows - 2);
                        for l in j - range..=j + range {
                            let lm = l - 1 + isize::from(l == 1);
                            let lp = l - 1 - isize::from(l == cols - 2);
                            if !(k > 0 && l > 0 && k < rows - 1 && l < cols - 1) {
                                continue;
                            }
                            if !(not_inside(k, l)
                                && (l - j) * (l - j) + (k - i) * (k - i) <= range * range)
                            {
                                continue;
                            }
                            let r = ((j - l) as f32, (i - k) as f32);
                            let length = r.0 * r.0 + r.1 * r.1;
                            let dst = (1.0 / (f64::from(length) * f64::from(length).sqrt())) as f32;
                            let lev = (1.0 / f64::from(1.0 + (t(k, l) - t(i, j)).abs())) as f32;
                            let mut dir = r.0 * grad_t.0 + r.1 * grad_t.1;
                            if f64::from(dir.abs()) <= 0.01 {
                                dir = 0.000_001;
                            }
                            let w = (dst * lev * dir).abs();
                            for color in 0..3 {
                                let grad_x = if not_inside(k, l + 1) {
                                    if not_inside(k, l - 1) {
                                        (value(km, lp + 1, color) - value(km, lm - 1, color)) as f32
                                            * 2.0
                                    } else {
                                        (value(km, lp + 1, color) - value(km, lm, color)) as f32
                                    }
                                } else if not_inside(k, l - 1) {
                                    (value(km, lp, color) - value(km, lm - 1, color)) as f32
                                } else {
                                    0.0
                                };
                                let grad_y = if not_inside(k + 1, l) {
                                    if not_inside(k - 1, l) {
                                        (value(kp + 1, lm, color) - value(km - 1, lm, color)) as f32
                                            * 2.0
                                    } else {
                                        (value(kp + 1, lm, color) - value(km, lm, color)) as f32
                                    }
                                } else if not_inside(k - 1, l) {
                                    (value(kp, lm, color) - value(km - 1, lm, color)) as f32
                                } else {
                                    0.0
                                };
                                ia[color] += w * pixel(k - 1, l - 1, color);
                                jx[color] -= w * (grad_x * r.0);
                                jy[color] -= w * (grad_y * r.1);
                                s[color] += w;
                            }
                        }
                    }

                    let target = 4 * ((iu - 1) * img_cols + (ju - 1));
                    for color in 0..3 {
                        let sat = ia[color] / s[color]
                            + (jx[color] + jy[color])
                                / ((jx[color] * jx[color] + jy[color] * jy[color]).sqrt()
                                    + 1.0e-20);
                        rgba[target + color] = round_cast(sat);
                    }

                    flags[self.at(iu, ju)] = BAND;
                    heap.push(iu, ju, time);
                }
            }
        }
    }

    fn subtract(a: &[u8], b: &[u8]) -> Vec<u8> {
        a.iter().zip(b).map(|(a, b)| a.saturating_sub(*b)).collect()
    }

    fn gradient(
        next_known: bool,
        previous_known: bool,
        next: f32,
        here: f32,
        previous: f32,
    ) -> f32 {
        match (next_known, previous_known) {
            (true, true) => (next - previous) * 0.5,
            (true, false) => next - here,
            (false, true) => here - previous,
            (false, false) => 0.0,
        }
    }

    fn min(a: f32, b: f32) -> f32 {
        if a < b { a } else { b }
    }

    fn round_cast(value: f32) -> u8 {
        (f64::from(value) + 0.5).round_ties_even().clamp(0.0, 255.0) as u8
    }

    /// Fills pixels where `mask[4 * i + 3] >= 128` using OpenCV `INPAINT_TELEA`.
    /// Unmasked pixels are left completely untouched.
    pub fn inpaint(width: usize, height: usize, rgba: &mut [u8], mask: &[u8], radius: usize) {
        if width == 0 || height == 0 {
            return;
        }
        let len = width * height * 4;
        if rgba.len() != len || mask.len() != len {
            return;
        }
        let range = radius.clamp(1, 100) as isize;
        let grid = Grid {
            rows: height + 2,
            cols: width + 2,
        };

        let mut unknown = vec![KNOWN; grid.len()];
        let mut any_unknown = false;
        for y in 0..height {
            for x in 0..width {
                if mask[4 * (y * width + x) + 3] >= 128 {
                    unknown[grid.at(y + 1, x + 1)] = INSIDE;
                    any_unknown = true;
                }
            }
        }
        if !any_unknown {
            return;
        }
        grid.set_border(&mut unknown, 0);

        let mut flags = vec![KNOWN; grid.len()];
        let mut times = vec![1.0e6_f32; grid.len()];
        let mut band = subtract(&grid.dilate_cross(&unknown), &unknown);
        grid.set_border(&mut band, 0);
        let mut heap = Queue::default();
        heap.add(&band, grid.cols);
        for index in 0..grid.len() {
            if band[index] != 0 {
                flags[index] = BAND;
                times[index] = 0.0;
            }
            if unknown[index] != 0 {
                flags[index] = INSIDE;
            }
        }

        let mut outside = subtract(&grid.dilate_square(&unknown, range), &unknown);
        let mut outer = Queue::default();
        outer.add(&band, grid.cols);
        outside = subtract(&outside, &band);
        grid.set_border(&mut outside, 0);
        grid.march(&mut outside, &mut times, &mut outer, true);

        grid.fill(&mut flags, &mut times, rgba, width, range, &mut heap);
    }
}

#[cfg(test)]
mod tests {
    use super::{inpaint, inpaint_opencv, smooth_boundary};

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

    #[test]
    fn opencv_variant_rebuilds_gradient_and_leaves_unmasked_untouched() {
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
        let mut out = damaged.clone();
        inpaint_opencv(w, h, &mut out, &mask, 5);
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
