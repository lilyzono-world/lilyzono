//! Finds the shifts that lay a pattern over itself, such as the dots of a
//! screentone.

/// Farthest shift tried, in pixels to either side and down.
const REACH: usize = 14;
/// Shorter ones match any soft drawing.
const NEAREST: i32 = 3;
/// Fewest pairs of pixels for a comparison.
const PAIRS: usize = 80;
/// Shifts summed together: neighbours in a row, whose pixels lie side by side.
const LANES: usize = 8;
/// Empty pixels at both ends of a row, so that no shift leaves it.
const PAD: usize = REACH + LANES;

/// `LANES` shifts by `dy` rows and `dx`, `dx + 1`, … pixels, with the
/// differences of the first `rows` rows summed.
struct Group {
    dx: i32,
    dy: usize,
    rows: usize,
    sums: [f64; LANES],
    /// Pairs of pixels the sums will hold in the end; 0 for a shift not tried.
    pairs: [usize; LANES],
}

/// Mean difference between an image and the same image moved, for every shift
/// down, or right in the same row, by at most [`REACH`] pixels each way.
///
/// Sums only grow, so a shift is given up as soon as it cannot be the best any
/// more. What was summed is kept for the next search.
pub struct Shifts {
    stride: usize,
    height: usize,
    /// Values in rows of `stride`, 0 where a pixel is not compared.
    values: Vec<f64>,
    /// 1 for the pixels that are compared and 0 for the others.
    on: Vec<f64>,
    /// Compared pixels that follow each other, as places in `values`, by row.
    runs: Vec<Vec<std::ops::Range<usize>>>,
    groups: Vec<Group>,
}

impl Shifts {
    /// Pixels that are `covered` are not compared.
    pub fn new(width: usize, height: usize, covered: &[bool], light: &[f64]) -> Self {
        let stride = width + 2 * PAD;
        let mut values = vec![0.0; stride * height];
        let mut on = vec![0.0; stride * height];
        let mut runs = Vec::with_capacity(height);
        let mut bits = Bits::new(width, height);
        for y in 0..height {
            let mut row: Vec<std::ops::Range<usize>> = Vec::new();
            for x in (0..width).filter(|x| !covered[y * width + x]) {
                let at = y * stride + PAD + x;
                values[at] = light[y * width + x];
                on[at] = 1.0;
                bits.set(x, y);
                match row.last_mut() {
                    Some(run) if run.end == at => run.end = at + 1,
                    _ => row.push(at..at + 1),
                }
            }
            runs.push(row);
        }
        let mut groups = Vec::new();
        for dy in 0..=REACH.min(height.saturating_sub(1)) {
            for dx in (-(REACH as i32)..=REACH as i32).step_by(LANES) {
                let pairs = std::array::from_fn(|lane| {
                    let (dx, dy) = (dx + lane as i32, dy as i32);
                    let tried = dx <= REACH as i32
                        && (dy > 0 || dx > 0)
                        && dx * dx + dy * dy >= NEAREST * NEAREST;
                    if tried {
                        bits.pairs(dx, dy as usize)
                    } else {
                        0
                    }
                });
                groups.push(Group {
                    dx,
                    dy,
                    rows: 0,
                    sums: [0.0; LANES],
                    pairs,
                });
            }
        }
        Self {
            stride,
            height,
            values,
            on,
            runs,
            groups,
        }
    }

    /// The shift with the smallest mean difference among those `wanted`, the
    /// first of equals by row and then by pixel, as `(dx, dy, difference)`.
    /// `None` if there is none of at most `limit`.
    pub fn best(
        &mut self,
        limit: f64,
        wanted: impl Fn(i32, i32) -> bool,
    ) -> Option<(i32, i32, f64)> {
        let mut best: Option<(i32, i32, f64)> = None;
        let mut groups = std::mem::take(&mut self.groups);
        for group in &mut groups {
            let dy = group.dy as i32;
            let lanes: [bool; LANES] = std::array::from_fn(|lane| {
                group.pairs[lane] >= PAIRS && wanted(group.dx + lane as i32, dy)
            });
            // A part of the sum over all the pairs is never above the mean.
            let open = |group: &Group, best: Option<(i32, i32, f64)>, lane: usize| {
                let mean = group.sums[lane] / group.pairs[lane] as f64;
                lanes[lane] && best.map_or(mean <= limit, |(_, _, least)| mean < least)
            };
            while group.rows + group.dy < self.height
                && (0..LANES).any(|lane| open(group, best, lane))
            {
                self.add_row(group);
            }
            if group.rows + group.dy == self.height {
                for lane in 0..LANES {
                    if open(group, best, lane) {
                        let mean = group.sums[lane] / group.pairs[lane] as f64;
                        best = Some((group.dx + lane as i32, dy, mean));
                    }
                }
            }
        }
        self.groups = groups;
        best
    }

    /// Adds the differences of one more row, pixel by pixel.
    fn add_row(&self, group: &mut Group) {
        let mut sums = group.sums;
        for run in &self.runs[group.rows] {
            let moved = (run.start + group.dy * self.stride).wrapping_add_signed(group.dx as isize);
            let moved = moved..moved + run.len() + LANES - 1;
            let others = self.values[moved.clone()].windows(LANES);
            let on = self.on[moved].windows(LANES);
            for ((value, others), on) in self.values[run.clone()].iter().zip(others).zip(on) {
                for ((sum, other), on) in sums.iter_mut().zip(others).zip(on) {
                    *sum += (value - other).abs() * on;
                }
            }
        }
        group.sums = sums;
        group.rows += 1;
    }
}

/// The compared pixels as bits, to count the pairs of a shift quickly.
struct Bits {
    words: usize,
    height: usize,
    rows: Vec<u64>,
}

impl Bits {
    fn new(width: usize, height: usize) -> Self {
        let words = width / 64 + 1;
        Self {
            words,
            height,
            rows: vec![0; words * height],
        }
    }

    fn set(&mut self, x: usize, y: usize) {
        self.rows[y * self.words + x / 64] |= 1 << (x % 64);
    }

    /// Pixels that are set together with the one `dx`, `dy` away.
    fn pairs(&self, dx: i32, dy: usize) -> usize {
        let by = dx.unsigned_abs();
        (0..self.height.saturating_sub(dy))
            .map(|y| {
                let here = &self.rows[y * self.words..][..self.words];
                let there = &self.rows[(y + dy) * self.words..][..self.words];
                let (still, moved) = if dx < 0 { (there, here) } else { (here, there) };
                (0..self.words)
                    .map(|i| {
                        let next = moved.get(i + 1).copied().unwrap_or(0);
                        let moved = (u128::from(next) << 64 | u128::from(moved[i])) >> by;
                        (still[i] & moved as u64).count_ones() as usize
                    })
                    .sum::<usize>()
            })
            .sum()
    }
}

#[cfg(test)]
mod tests {
    use super::Shifts;

    /// The same search, one shift after the other and every pixel of it.
    fn one_by_one(
        width: usize,
        height: usize,
        covered: &[bool],
        light: &[f64],
        wanted: impl Fn(i32, i32) -> bool,
    ) -> Option<(i32, i32, f64)> {
        let mut best: Option<(i32, i32, f64)> = None;
        for dy in 0i32..=14 {
            for dx in -14i32..=14 {
                if (dy == 0 && dx <= 0) || dx * dx + dy * dy < 9 || !wanted(dx, dy) {
                    continue;
                }
                let (mut sad, mut count) = (0.0, 0);
                for y in 0..height as i32 - dy {
                    for x in (-dx).max(0)..width as i32 - dx.max(0) {
                        let here = y as usize * width + x as usize;
                        let there = (y + dy) as usize * width + (x + dx) as usize;
                        if !covered[here] && !covered[there] {
                            sad += (light[here] - light[there]).abs();
                            count += 1;
                        }
                    }
                }
                let mean = sad / f64::from(count);
                if count >= 80 && best.is_none_or(|(_, _, least)| mean < least) {
                    best = Some((dx, dy, mean));
                }
            }
        }
        best
    }

    #[test]
    fn the_best_shift_is_the_one_found_by_trying_every_pixel() {
        let mut seed = 3_u32;
        let mut random = move |below: u32| {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (seed >> 16) % below
        };
        let mut found = 0;
        for (width, height) in [
            (20_usize, 20_usize),
            (9, 40),
            (40, 9),
            (64, 31),
            (65, 64),
            (130, 50),
        ] {
            for (noise, share) in [(0, 0), (0, 40), (12, 0), (12, 40), (90, 20), (12, 97)] {
                let covered: Vec<bool> = (0..width * height)
                    .map(|i| {
                        let hole = (i % width).abs_diff(width / 2) < 6;
                        hole && i / width > 8 || random(100) < share
                    })
                    .collect();
                let light: Vec<f64> = (0..width * height)
                    .map(|i| {
                        let dot = (i % width + 2 * (i / width)) % 7 < 3;
                        f64::from(u8::from(dot)) * 60.0 + f64::from(random(noise * 8 + 1)) / 8.3
                    })
                    .collect();
                // Two searches in a row, the second among fewer shifts.
                let mut shifts = Shifts::new(width, height, &covered, &light);
                let first = one_by_one(width, height, &covered, &light, |_, _| true);
                assert_eq!(shifts.best(f64::INFINITY, |_, _| true), first);
                let (a, b, _) = first.unwrap_or_default();
                let apart = |dx: i32, dy: i32| (9..=256).contains(&(a * dy - b * dx).abs());
                let second = one_by_one(width, height, &covered, &light, apart);
                for limit in [0.0, 5.0, 20.0, f64::INFINITY] {
                    let expected = second.filter(|(_, _, mean)| *mean <= limit);
                    assert_eq!(shifts.best(limit, apart), expected, "{width} x {height}");
                    let mut fresh = Shifts::new(width, height, &covered, &light);
                    assert_eq!(fresh.best(limit, apart), expected, "{width} x {height}");
                }
                found += usize::from(second.is_some());
            }
        }
        assert!(found > 20, "{found}");
    }
}
