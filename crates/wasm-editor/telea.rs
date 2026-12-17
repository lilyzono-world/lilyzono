//! Telea's fast-marching inpainting ported from Koharu / OpenCV (`INPAINT_TELEA`)
//! to work directly on packed RGBA `u8` slices in WebAssembly with zero image crate overhead.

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
                if i <= 0 || j <= 0 || i >= self.rows as isize - 1 || j >= self.cols as isize - 1 {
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
                            / ((jx[color] * jx[color] + jy[color] * jy[color]).sqrt() + 1.0e-20);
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

fn gradient(next_known: bool, previous_known: bool, next: f32, here: f32, previous: f32) -> f32 {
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

/// Fills pixels where `mask[4 * i + 3] >= 128` using Telea fast-marching inpainting.
/// Unmasked pixels are left completely untouched.
pub(crate) fn inpaint(
    width: usize,
    height: usize,
    rgba: &mut [u8],
    mask: &[u8],
    radius: usize,
) {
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
