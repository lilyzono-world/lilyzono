//! Pixel-accurate vertical seam refinement and quiet strip-break selection (`chapter-scan-seams.ts`).

use crate::scan_matcher::SCAN_H;

pub const ROW_WIDTH: usize = 128;
pub const MAX_STRIP: usize = 3600;

/// Verifies a coarse overlap in actual image rows.
pub fn precise_overlap(a: &[u8], b: &[u8], estimate: usize) -> usize {
    if estimate == 0 || a.len() != b.len() || !a.len().is_multiple_of(ROW_WIDTH) {
        return 0;
    }
    let height = a.len() / ROW_WIDTH;
    if estimate >= height {
        return 0;
    }
    let radius = ((height as f64 / SCAN_H as f64 * 1.5).ceil() as usize) + 1;
    let margin = 2usize.max(((estimate as f64) * 0.15).floor() as usize);
    if estimate <= margin + radius {
        return 0;
    }
    let end = estimate - margin - radius;
    if end <= margin || end - margin < 8 {
        return 0;
    }
    let mut scores = vec![f64::NAN; height];
    let mut best = 0usize;
    let mut peak = 0.0f64;
    let lo = 1usize.max(estimate.saturating_sub(radius));
    let hi = (height - 1).min(estimate + radius);
    for (overlap, score_slot) in scores.iter_mut().enumerate().take(hi + 1).skip(lo) {
        let shift = (height - overlap) * ROW_WIDTH;
        let mut error = 0.0f64;
        let mut signal = 0.0f64;
        let mut support = 0usize;
        for y in margin..end {
            let mut texture = 0.0f64;
            let mut mismatch = 0.0f64;
            for x in 4..(ROW_WIDTH - 4) {
                let j = y * ROW_WIDTH + x;
                let i = j + shift;
                let u = a[i] as f64 - a[i - ROW_WIDTH] as f64;
                let v = b[j] as f64 - b[j - ROW_WIDTH] as f64;
                let strength = u.abs() + v.abs();
                let delta = (a[i] as f64 - b[j] as f64).abs();
                if strength < 12.0 && delta < 12.0 {
                    continue;
                }
                texture += strength;
                mismatch += (u - v).abs() + delta.min(64.0);
            }
            if texture > 80.0 && mismatch < 0.65 * texture {
                support += 1;
            }
            signal += texture;
            error += mismatch;
        }
        if (support as f64) < (6.0f64).max(((end - margin) as f64) * 0.12) {
            continue;
        }
        let score = 1.0 - error / signal;
        *score_slot = score;
        if score > peak {
            peak = score;
            best = overlap;
        }
    }
    if peak < 0.54 {
        return 0;
    }
    for (i, &score) in scores.iter().enumerate() {
        if i != best && score > peak - 0.06 {
            return 0;
        }
    }
    best
}

/// Ink/edge cost per row (in `f32`, matching JS `Float32Array` accumulation).
pub fn row_costs(rows: &[u8]) -> Vec<f32> {
    let height = rows.len() / ROW_WIDTH;
    let mut cost = vec![0.0f32; height];
    for (y, slot) in cost.iter_mut().enumerate() {
        for x in 4..(ROW_WIDTH - 4) {
            let i = y * ROW_WIDTH + x;
            let dx = (rows[i] as i32 - rows[i - 1] as i32).abs();
            let dy = if y > 0 {
                (rows[i] as i32 - rows[i - ROW_WIDTH] as i32).abs()
            } else {
                0
            };
            let inc = (dx.max(dy) - 6).clamp(0, 32) as f32;
            *slot += inc;
        }
    }
    cost
}

/// Prefers a quiet band between panels; returns the exact break row.
pub fn strip_break(cost: &[f32]) -> usize {
    let limit = cost.len();
    let target = ((limit as f64) * 0.84).floor() as usize;
    if limit < 8 {
        return target;
    }
    let start = ((limit as f64) * 0.6).floor() as usize;
    let mut best = target;
    let mut score = f64::INFINITY;
    for y in start..=(limit - 8) {
        let mut sum = 0.0f64;
        for k in -7isize..=7 {
            let idx = (y as isize + k) as usize;
            sum += (cost[idx] as f64) * ((8 - k.abs()) as f64);
        }
        let candidate = sum / 64.0 + 8.0 * (y.abs_diff(target) as f64) / (limit as f64);
        if candidate < score {
            best = y;
            score = candidate;
        }
    }
    best
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fine_alignment_and_strip_break() {
        let height = 960usize;
        let rows: Vec<u8> = (0..(height * 2 * ROW_WIDTH))
            .map(|i| (((i * 37) ^ ((i / ROW_WIDTH) * 53)) & 255) as u8)
            .collect();
        let mut a = rows[..height * ROW_WIDTH].to_vec();
        let mut b: Vec<u8> = rows[407 * ROW_WIDTH..(407 + height) * ROW_WIDTH]
            .iter()
            .enumerate()
            .map(|(i, &v)| {
                ((v as f64 + 3.0 * (i as f64).sin())
                    .round()
                    .clamp(0.0, 255.0)) as u8
            })
            .collect();
        a[(height - 36) * ROW_WIDTH..].fill(40);
        b[..48 * ROW_WIDTH].fill(240);
        assert_eq!(precise_overlap(&a, &b, 555), 553);

        for period in [1usize, 4] {
            let sample: Vec<u8> = (0..height * ROW_WIDTH)
                .map(|i| (((i / ROW_WIDTH) % period) * 60) as u8)
                .collect();
            assert_eq!(precise_overlap(&sample, &sample, 400), 0);
        }

        let mut costs = vec![100.0f32; 1000];
        costs[750..780].fill(0.0);
        let br = strip_break(&costs);
        assert!((750..780).contains(&br));
    }
}
