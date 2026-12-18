//! Coarse 48x128 scan duplicate detection, sharpness, and scroll overlap (`chapter-scan-matcher.ts`).

pub const SCAN_W: usize = 48;
pub const SCAN_H: usize = 128;
pub const SCAN_SIZE: usize = SCAN_W * SCAN_H;
const STRIDE: usize = SCAN_W - 3;
const MIN_ROWS: usize = 12;

/// Limits the contribution of each seam: a white loading page can have dark gutters on all sides.
pub fn is_empty_scan(grid: &[u8]) -> bool {
    if grid.len() != SCAN_SIZE {
        return true;
    }
    let mut columns = [0u8; SCAN_W];
    let mut above = [0u8; SCAN_W];
    above.copy_from_slice(&grid[..SCAN_W]);
    let mut edges = 0usize;
    for y in 0..SCAN_H {
        let mut row_edges = 0usize;
        let mut left = grid[y * SCAN_W];
        for x in 0..SCAN_W {
            let value = grid[y * SCAN_W + x];
            if (value as i16 - above[x] as i16).abs() >= 16 {
                above[x] = value;
                row_edges += 1;
            }
            if (value as i16 - left as i16).abs() >= 16 {
                left = value;
                if columns[x] < 16 {
                    edges += 1;
                }
                columns[x] = columns[x].saturating_add(1);
            }
        }
        edges += row_edges.min(12);
        if edges > 112 {
            return false;
        }
    }
    true
}

/// Allows capture noise and a small local overlay, not scattered edits across a page.
pub fn same_scan(a: &[u8], b: &[u8]) -> bool {
    if a.len() != SCAN_SIZE || b.len() != SCAN_SIZE {
        return false;
    }
    let mut error = 0usize;
    let mut changed = 0usize;
    let mut changed_rows = 0usize;
    for y in 0..SCAN_H {
        let before = changed;
        for x in 0..SCAN_W {
            let i = y * SCAN_W + x;
            let delta = (a[i] as i16 - b[i] as i16).unsigned_abs() as usize;
            error += delta.min(64);
            if delta >= 16 {
                changed += 1;
            }
        }
        if changed > before {
            changed_rows += 1;
        }
        if error > SCAN_SIZE * 6
            || (changed as f64) > (SCAN_SIZE as f64) * 0.03
            || (changed_rows as f64) > (SCAN_H as f64) / 5.0
        {
            return false;
        }
    }
    true
}

/// Mean squared edge strength, for choosing between captures of the same artwork.
pub fn scan_sharpness(grid: &[u8]) -> f64 {
    if grid.len() != SCAN_SIZE {
        return 0.0;
    }
    let mut energy = 0.0f64;
    for i in 0..SCAN_SIZE {
        if i % SCAN_W != 0 {
            let d = grid[i] as f64 - grid[i - 1] as f64;
            energy += d * d;
        }
        if i >= SCAN_W {
            let d = grid[i] as f64 - grid[i - SCAN_W] as f64;
            energy += d * d;
        }
    }
    energy / (SCAN_SIZE as f64)
}

fn detail(grid: &[u8]) -> Vec<i16> {
    let mut out = vec![0i16; (SCAN_H - 4) * STRIDE];
    let mut row = [0i16; SCAN_W];
    let mut k = 0usize;
    for y in 2..(SCAN_H - 2) {
        for x in 0..SCAN_W {
            let i = y * SCAN_W + x;
            row[x] = grid[i + SCAN_W] as i16 + grid[i + 2 * SCAN_W] as i16
                - grid[i - SCAN_W] as i16
                - grid[i - 2 * SCAN_W] as i16;
            if x >= 3 {
                out[k] = (row[x] - row[x - 3]).clamp(-160, 160);
                k += 1;
            }
        }
    }
    out
}

/// Number of leading rows already seen at the bottom of the previous viewport.
pub fn scan_overlap(previous: &[u8], current: &[u8]) -> usize {
    if previous.len() != SCAN_SIZE || current.len() != SCAN_SIZE || same_scan(previous, current) {
        return 0;
    }
    let a = detail(previous);
    let b = detail(current);
    let limit = (SCAN_H - MIN_ROWS) as isize;
    let mut scores = vec![0.0f32; (2 * limit + 1) as usize];
    let mut best = 0isize;
    for shift in -limit..=limit {
        let rows = (SCAN_H as isize - 4 - shift.abs()) as usize;
        let mut i = shift.max(0) as usize * STRIDE;
        let mut j = (-shift).max(0) as usize * STRIDE;
        let mut dot = 0.0f64;
        let mut energy = 0.0f64;
        let mut support = 0usize;
        for _ in 0..rows {
            let mut row_dot = 0.0f64;
            for _ in 0..STRIDE {
                let u = a[i] as f64;
                let v = b[j] as f64;
                i += 1;
                j += 1;
                row_dot += u * v;
                energy += u * u + v * v;
            }
            dot += row_dot;
            if row_dot > (STRIDE * 400) as f64 {
                support += 1;
            }
        }
        if (support as f64) < (6.0f64).max((rows as f64) / 5.0) {
            continue;
        }
        let idx = (limit + shift) as usize;
        scores[idx] = (2.0 * dot / energy) as f32;
        if scores[idx] > scores[(limit + best) as usize] {
            best = shift;
        }
    }
    let peak = scores[(limit + best) as usize];
    if best <= 0 || (peak as f64) < 0.68 {
        return 0;
    }
    for shift in -limit..=limit {
        if (shift - best).abs() > 1
            && (scores[(limit + shift) as usize] as f64) > (peak as f64) - 0.08
        {
            return 0;
        }
    }
    let rows = SCAN_H - best as usize;
    let samples = (rows - 3) * SCAN_W;
    let mut error = 0i64;
    for i in 0..samples {
        let mut delta = 0i32;
        let mut j = i;
        while j < i + 4 * SCAN_W {
            delta += previous[j + best as usize * SCAN_W] as i32 - current[j] as i32;
            j += SCAN_W;
        }
        error += delta.abs() as i64;
    }
    if error <= (4 * 16 * samples) as i64 {
        rows
    } else {
        0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_grid(pixel: impl Fn(usize, usize) -> u8) -> Vec<u8> {
        (0..SCAN_SIZE)
            .map(|i| pixel(i % SCAN_W, i / SCAN_W))
            .collect()
    }

    fn comic(x: usize, y: usize, seed: usize) -> u8 {
        if !(5..SCAN_W - 5).contains(&x) {
            return 25;
        }
        let row = y % 31;
        if !(7..SCAN_W - 7).contains(&x) || row >= 28 {
            return 248;
        }
        if x == 7 || x == SCAN_W - 8 || row == 0 || row == 27 {
            return 12;
        }
        let panel = y / 31 + seed;
        let dx = x as isize - 17;
        let dy = row as isize - 9;
        let balloon = dx * dx + 2 * dy * dy;
        if balloon < 52 {
            return if balloon >= 40 || (row.is_multiple_of(3) && !x.is_multiple_of(5)) {
                35
            } else {
                253
            };
        }
        let ink = (((x * 29 + panel * 97) * (y * 53 + panel * 13)) ^ ((x + panel) * 331)) & 255;
        if ink < 46 { 18 } else { (150 + ink % 90) as u8 }
    }

    #[test]
    fn empty_same_sharpness_and_overlap() {
        for luma in [0u8, 123, 255] {
            assert!(is_empty_scan(&make_grid(|_, _| luma)));
        }
        let a = make_grid(|x, y| comic(x, y, 1));
        assert!(!is_empty_scan(&a));
        assert!(same_scan(&a, &a));
        assert_eq!(scan_overlap(&a, &a), 0);
        for shift in [3usize, 31, 74, 109] {
            let b = make_grid(|x, y| comic(x, y + shift, 1));
            assert_eq!(scan_overlap(&a, &b), SCAN_H - shift);
            assert_eq!(scan_overlap(&b, &a), 0);
        }
        assert!(scan_sharpness(&a) > 0.0);
    }
}
