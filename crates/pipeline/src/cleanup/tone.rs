//! Local tone alignment for LaMa window outputs, inspired by Koharu `inpaint/tone.rs`.
//! Measures brightness/channel drift on unmasked context pixels near the mask, then adjusts
//! only masked pixels while restoring unmasked pixels bit-for-bit to `original`.

const MIN_RING_DIST: u8 = 2;
const MAX_RING_DIST: u8 = 12;
const DRIFT_LIMIT: i32 = 32;
const EDGE_GRADIENT_LIMIT: i32 = 48;
const MIN_SAMPLES: usize = 32;
const MAX_DELTA: f32 = 24.0;
const MIN_APPLY_DELTA: f32 = 1.5;

fn median_i16(mut values: Vec<i16>) -> f32 {
    let mid = values.len() / 2;
    let upper = *values.select_nth_unstable(mid).1;
    if !values.len().is_multiple_of(2) {
        f32::from(upper)
    } else {
        let lower = *values[..mid].iter().max().unwrap_or(&upper);
        (f32::from(lower) + f32::from(upper)) * 0.5
    }
}

/// Aligns `drawn` pixels inside `mask` (`alpha >= 128`) to match the tone of `original`
/// in the `2..=12` px surrounding context ring. Unmasked pixels are copied from `original`.
pub fn match_patch_tone(
    width: usize,
    height: usize,
    original: &[u8],
    drawn: &mut [u8],
    mask: &[u8],
) {
    let area = width * height;
    let bytes = area * 4;
    if width < 3
        || height < 3
        || original.len() != bytes
        || drawn.len() != bytes
        || mask.len() != bytes
    {
        return;
    }

    let far = MAX_RING_DIST + 1;
    let mut dist: Vec<u8> = mask
        .as_chunks::<4>()
        .0
        .iter()
        .map(|p| if p[3] >= 128 { 0 } else { far })
        .collect();

    for y in 0..height {
        for x in 0..width {
            let i = y * width + x;
            if dist[i] == 0 {
                continue;
            }
            let mut d = dist[i];
            if x > 0 {
                d = d.min(dist[i - 1].saturating_add(1));
            }
            if y > 0 {
                d = d.min(dist[i - width].saturating_add(1));
                if x > 0 {
                    d = d.min(dist[i - width - 1].saturating_add(1));
                }
                if x + 1 < width {
                    d = d.min(dist[i - width + 1].saturating_add(1));
                }
            }
            dist[i] = d.min(far);
        }
    }
    for y in (0..height).rev() {
        for x in (0..width).rev() {
            let i = y * width + x;
            if dist[i] == 0 {
                continue;
            }
            let mut d = dist[i];
            if x + 1 < width {
                d = d.min(dist[i + 1].saturating_add(1));
            }
            if y + 1 < height {
                d = d.min(dist[i + width].saturating_add(1));
                if x > 0 {
                    d = d.min(dist[i + width - 1].saturating_add(1));
                }
                if x + 1 < width {
                    d = d.min(dist[i + width + 1].saturating_add(1));
                }
            }
            dist[i] = d.min(far);
        }
    }

    let mut diffs: [Vec<i16>; 3] = [Vec::new(), Vec::new(), Vec::new()];
    for y in 1..height - 1 {
        for x in 1..width - 1 {
            let i = y * width + x;
            if dist[i] < MIN_RING_DIST || dist[i] > MAX_RING_DIST {
                continue;
            }
            let p = i * 4;
            let agreement = (0..3).all(|c| {
                (i32::from(original[p + c]) - i32::from(drawn[p + c])).abs() <= DRIFT_LIMIT
            });
            if !agreement {
                continue;
            }
            let lum = |idx: usize| -> i32 {
                let q = idx * 4;
                (i32::from(original[q]) * 2
                    + i32::from(original[q + 1]) * 5
                    + i32::from(original[q + 2]))
                    / 8
            };
            let center = lum(i);
            let high_grad = [i - 1, i + 1, i - width, i + width]
                .into_iter()
                .any(|n| (lum(n) - center).abs() > EDGE_GRADIENT_LIMIT);
            if high_grad {
                continue;
            }
            for (c, diff_vec) in diffs.iter_mut().enumerate() {
                diff_vec.push(i16::from(original[p + c]) - i16::from(drawn[p + c]));
            }
        }
    }

    let delta = if diffs[0].len() >= MIN_SAMPLES {
        let shift =
            diffs.map(|channel_diffs| median_i16(channel_diffs).clamp(-MAX_DELTA, MAX_DELTA));
        let peak = shift.iter().fold(0.0_f32, |acc, &v| acc.max(v.abs()));
        if peak >= MIN_APPLY_DELTA {
            shift
        } else {
            [0.0; 3]
        }
    } else {
        [0.0; 3]
    };

    for i in 0..area {
        let p = i * 4;
        if mask[p + 3] >= 128 {
            for (c, &d) in delta.iter().enumerate() {
                let adjusted = f32::from(drawn[p + c]) + d;
                drawn[p + c] = adjusted.round().clamp(0.0, 255.0) as u8;
            }
            drawn[p + 3] = 255;
        } else {
            drawn[p..p + 4].copy_from_slice(&original[p..p + 4]);
        }
    }
}
