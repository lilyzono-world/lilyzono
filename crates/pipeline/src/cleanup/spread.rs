//! Spreads values known at some pixels of a mask over the rest of it.

/// Cells of the grid worked on together: masked pixels of one diagonal, with
/// at most [`GAP`] others between two of them.
struct Run {
    start: usize,
    len: usize,
}

/// Stepping over a few cells that keep their value costs less than a new run.
const GAP: usize = 6;

/// Repeats `rounds` times, forward and then backward over the `masked` pixels:
/// each that is not `known` becomes the mean of its masked neighbours, divided
/// by `fade`. `values` is `width` pixels wide and 0 outside the mask.
///
/// A pixel needs the new values to its left and above and the old ones to its
/// right and below, so in reading order every pixel waits for the one before.
/// Pixels on one diagonal do not need each other. The grid therefore holds a
/// diagonal (`x + y`) in each of its rows, and a processor works on several
/// pixels of a row at a time. Every pixel sees the same neighbours, added in
/// the same order, as it does in reading order.
pub fn spread(
    values: &mut [f64],
    known: &[bool],
    masked: &[bool],
    width: usize,
    fade: f64,
    rounds: usize,
) {
    if width == 0 || !values.len().is_multiple_of(width) {
        return;
    }
    let height = values.len() / width;
    // One empty cell on every side stands for the pixels outside the image.
    let columns = height + 2;
    let mut grid = vec![0.0; (width + height + 1) * columns];
    // How many neighbours are masked; 0 where a value stays as it is.
    let mut counts = vec![0.0; grid.len()];
    let cell = |x: usize, y: usize| (x + y + 1) * columns + y + 1;
    for (i, _) in masked.iter().enumerate().filter(|(_, masked)| **masked) {
        let (x, y) = (i % width, i / width);
        grid[cell(x, y)] = values[i];
        if !known[i] {
            let beside = [
                x > 0 && masked[i - 1],
                x + 1 < width && masked[i + 1],
                y > 0 && masked[i - width],
                y + 1 < height && masked[i + width],
            ];
            counts[cell(x, y)] = beside.into_iter().filter(|on| *on).count() as f64;
        }
    }
    let mut runs: Vec<Run> = Vec::new();
    for (row, counts) in counts.chunks(columns).enumerate() {
        let mut last: Option<Run> = None;
        for (column, _) in counts.iter().enumerate().filter(|(_, count)| **count > 0.0) {
            let at = row * columns + column;
            match &mut last {
                Some(run) if at - (run.start + run.len) <= GAP => run.len = at + 1 - run.start,
                _ => runs.extend(last.replace(Run { start: at, len: 1 })),
            }
        }
        runs.extend(last);
    }
    for _ in 0..rounds {
        for run in &runs {
            step(&mut grid, &counts, columns, run, fade);
        }
        let mut changed = false;
        for run in runs.iter().rev() {
            changed |= step(&mut grid, &counts, columns, run, fade);
        }
        // Nothing moved, so no later round moves anything either.
        if !changed {
            break;
        }
    }
    for (i, _) in masked.iter().enumerate().filter(|(_, masked)| **masked) {
        values[i] = grid[cell(i % width, i / width)];
    }
}

/// Works out the cells of one run from the diagonals before and after it, and
/// tells whether any of them changed.
fn step(grid: &mut [f64], counts: &[f64], columns: usize, run: &Run, fade: f64) -> bool {
    let &Run { start, len } = run;
    let (before, rest) = grid.split_at_mut(start);
    let (own, after) = rest.split_at_mut(len);
    let cells = Cells {
        left: &before[start - columns..][..len],
        right: &after[columns - len..][..len],
        up: &before[start - columns - 1..][..len],
        down: &after[columns - len + 1..][..len],
        counts: &counts[start..][..len],
    };
    if fade == 1.0 {
        cells.mean(own, |mean| mean)
    } else {
        cells.mean(own, |mean| mean / fade)
    }
}

/// The neighbours of the cells of a run.
struct Cells<'a> {
    left: &'a [f64],
    right: &'a [f64],
    up: &'a [f64],
    down: &'a [f64],
    counts: &'a [f64],
}

impl Cells<'_> {
    #[inline(always)]
    fn mean(&self, own: &mut [f64], faded: impl Fn(f64) -> f64) -> bool {
        let len = own.len();
        let (left, right) = (&self.left[..len], &self.right[..len]);
        let (up, down) = (&self.up[..len], &self.down[..len]);
        let counts = &self.counts[..len];
        let mut changed = 0;
        for i in 0..len {
            // The order of the sum is part of the result.
            let sum = 0.0 + left[i] + right[i] + up[i] + down[i];
            let mean = faded(sum / counts[i]);
            let value = if counts[i] > 0.0 { mean } else { own[i] };
            changed |= value.to_bits() ^ own[i].to_bits();
            own[i] = value;
        }
        changed != 0
    }
}

#[cfg(test)]
mod tests {
    use super::spread;

    /// The same in reading order, one pixel after the other.
    fn in_reading_order(
        values: &mut [f64],
        known: &[bool],
        masked: &[bool],
        width: usize,
        fade: f64,
        rounds: usize,
    ) {
        let height = values.len() / width;
        let mut step = |i: usize| {
            let (x, y) = (i % width, i / width);
            let beside = [
                (x > 0).then(|| i - 1),
                (x + 1 < width).then_some(i + 1),
                (y > 0).then(|| i - width),
                (y + 1 < height).then_some(i + width),
            ];
            let (sum, count) = beside
                .into_iter()
                .flatten()
                .filter(|&n| masked[n])
                .fold((0.0, 0.0), |(sum, count), n| (sum + values[n], count + 1.0));
            if masked[i] && !known[i] && count > 0.0 {
                values[i] = sum / count / fade;
            }
        };
        for _ in 0..rounds {
            (0..masked.len()).for_each(&mut step);
            (0..masked.len()).rev().for_each(&mut step);
        }
    }

    #[test]
    fn every_bit_is_the_same_as_in_reading_order() {
        let mut seed = 7_u32;
        let mut random = move |below: u32| {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (seed >> 16) % below
        };
        for (width, height) in [(1, 1), (1, 9), (9, 1), (2, 2), (40, 17), (17, 40), (33, 33)] {
            // From scattered pixels to a mask that covers everything.
            for share in [30, 60, 90, 100] {
                for fade in [1.0, 1.0 + 4.0 / 900.0] {
                    let masked: Vec<bool> =
                        (0..width * height).map(|_| random(100) < share).collect();
                    let known: Vec<bool> = masked.iter().map(|&m| m && random(12) == 0).collect();
                    let start: Vec<f64> = known
                        .iter()
                        .map(|&k| f64::from(u8::from(k)) * (f64::from(random(8000)) / 97.0 - 40.0))
                        .collect();
                    let (mut old, mut new) = (start.clone(), start);
                    in_reading_order(&mut old, &known, &masked, width, fade, 25);
                    spread(&mut new, &known, &masked, width, fade, 25);
                    assert!(
                        old.iter()
                            .zip(&new)
                            .all(|(a, b)| a.to_bits() == b.to_bits()),
                        "{width} x {height}, {share} %, {fade}"
                    );
                }
            }
        }
    }

    #[test]
    fn a_settled_mask_stays_as_it_is() {
        // Ten pixels settle long before the last round.
        let mut old = vec![0.0; 10];
        old[0] = 3.0;
        let mut new = old.clone();
        let known: Vec<bool> = (0..10).map(|i| i == 0).collect();
        in_reading_order(&mut old, &known, &[true; 10], 10, 1.0, 5_000);
        spread(&mut new, &known, &[true; 10], 10, 1.0, 5_000);
        assert_eq!(old, new);
    }
}
