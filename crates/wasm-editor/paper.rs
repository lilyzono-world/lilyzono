const RING: usize = 4;

struct Sample {
    x: f64,
    y: f64,
    rgb: [u8; 3],
}

fn samples(width: usize, height: usize, rgba: &[u8], mask: &[u8]) -> Vec<Sample> {
    let covered = |x, y| mask[4 * (y * width + x) + 3] > 0;
    let mut across = vec![false; width * height];
    for y in 0..height {
        for x in 0..width {
            across[y * width + x] =
                (x.saturating_sub(RING)..=(x + RING).min(width - 1)).any(|xx| covered(xx, y));
        }
    }
    let mut result = Vec::new();
    for y in 0..height {
        for x in 0..width {
            if covered(x, y) {
                continue;
            }
            if (y.saturating_sub(RING)..=(y + RING).min(height - 1))
                .any(|yy| across[yy * width + x])
            {
                let at = 4 * (y * width + x);
                result.push(Sample {
                    x: x as f64,
                    y: y as f64,
                    rgb: [rgba[at], rgba[at + 1], rgba[at + 2]],
                });
            }
        }
    }
    result
}

fn medians(ring: &[Sample]) -> [f64; 3] {
    let mut counts = [[0usize; 256]; 3];
    for pixel in ring {
        for (h, value) in counts.iter_mut().zip(pixel.rgb) {
            h[value as usize] += 1;
        }
    }
    counts.map(|channel| {
        let mut count = 0;
        channel
            .iter()
            .position(|frequency| {
                count += frequency;
                count > ring.len() / 2
            })
            .unwrap() as f64
    })
}

/// A colour plane represents the paper only when the entire ring agrees with
/// it. Large residuals usually belong to line art or screentone.
fn gradient(ring: &[Sample]) -> Option<[[f64; 3]; 3]> {
    let n = ring.len() as f64;
    let mean_x = ring.iter().map(|p| p.x).sum::<f64>() / n;
    let mean_y = ring.iter().map(|p| p.y).sum::<f64>() / n;
    let (mut xx, mut xy, mut yy) = (0.0, 0.0, 0.0);
    let mut rgb = [[0.0; 3]; 3];
    for p in ring {
        let (x, y) = (p.x - mean_x, p.y - mean_y);
        xx += x * x;
        xy += x * y;
        yy += y * y;
        for (acc, value) in rgb.iter_mut().zip(p.rgb.map(f64::from)) {
            acc[0] += value;
            acc[1] += x * value;
            acc[2] += y * value;
        }
    }
    let det = xx * yy - xy * xy;
    if det <= 1.0 {
        return None;
    }
    Some(rgb.map(|[sum, xrgb, yrgb]| {
        let dx = (yy * xrgb - xy * yrgb) / det;
        let dy = (xx * yrgb - xy * xrgb) / det;
        [sum / n - dx * mean_x - dy * mean_y, dx, dy]
    }))
}

fn at(plane: [[f64; 3]; 3], x: f64, y: f64) -> [f64; 3] {
    plane.map(|[base, dx, dy]| base + dx * x + dy * y)
}

pub(crate) fn fill(
    width: usize,
    height: usize,
    rgba: &mut [u8],
    mask: &[u8],
    tolerance: f64,
) -> bool {
    let ring = samples(width, height, rgba, mask);
    if ring.len() < 16 {
        return false;
    }
    let median = medians(&ring);
    let [r, g, b] = median;
    let neutral = r.max(g).max(b) - r.min(g).min(b) < 16.0;
    // Light screens can fit the usual 14-level paper tolerance. With coloured
    // lettering, leave them to the lattice fit rather than flattening a strip.
    let tolerance =
        if neutral && lilyzono_pipeline::cleanup::borders::coloured_lettering(rgba, mask) {
            tolerance.min(4.0)
        } else {
            tolerance
        };
    let flat = ring.iter().all(|p| {
        p.rgb
            .iter()
            .zip(median)
            .all(|(&value, color)| (f64::from(value) - color).abs() <= tolerance)
    });
    let plane = if flat {
        median.map(|color| [color, 0.0, 0.0])
    } else {
        let Some(plane) = gradient(&ring) else {
            return false;
        };
        let mut total = 0.0;
        let mut max_error = 0.0_f64;
        for p in &ring {
            for (expected, value) in at(plane, p.x, p.y).into_iter().zip(p.rgb) {
                let error = (expected - f64::from(value)).abs();
                if error > tolerance * 1.6 {
                    return false;
                }
                max_error = max_error.max(error);
                total += error;
            }
        }
        if total > ring.len() as f64 * 3.0 * (tolerance / 3.0) {
            return false;
        }
        if max_error > 4.0 || total > ring.len() as f64 * 4.5 {
            crate::telea::inpaint(width, height, rgba, mask, 5);
            return true;
        }
        plane
    };
    for (i, (pixel, selected)) in rgba
        .chunks_exact_mut(4)
        .zip(mask.chunks_exact(4))
        .enumerate()
    {
        if selected[3] > 0 {
            let rgb = at(plane, (i % width) as f64, (i / width) as f64);
            for (channel, value) in pixel[..3].iter_mut().zip(rgb) {
                *channel = value.round() as u8;
            }
        }
    }
    true
}

/// Some detection boxes contain several disconnected letters beside a line.
/// Resolve only the individual masks surrounded by one proven paper colour.
/// All other pixels stay in the original mask for LaMa.
pub(crate) fn separate_flat_ink(
    width: usize,
    height: usize,
    rgba: &mut [u8],
    mask: &mut [u8],
) -> bool {
    let selected: Vec<_> = mask.chunks_exact(4).map(|pixel| pixel[3] != 0).collect();
    let mut visited = vec![false; selected.len()];
    let mut sampled = vec![0; selected.len()];
    let mut repairs = Vec::new();
    let mut component = Vec::new();
    for seed in 0..selected.len() {
        if !selected[seed] || visited[seed] {
            continue;
        }
        component.clear();
        component.push(seed);
        visited[seed] = true;
        let mut next = 0;
        let (mut left, mut right, mut top, mut bottom) = (width, 0, height, 0);
        while next < component.len() {
            let at = component[next];
            next += 1;
            let (x, y) = (at % width, at / width);
            left = left.min(x);
            right = right.max(x);
            top = top.min(y);
            bottom = bottom.max(y);
            for row in y.saturating_sub(1)..=(y + 1).min(height - 1) {
                for col in x.saturating_sub(1)..=(x + 1).min(width - 1) {
                    let i = row * width + col;
                    if selected[i] && !visited[i] {
                        visited[i] = true;
                        component.push(i);
                    }
                }
            }
        }
        if !(4..=16384).contains(&component.len())
            || left < 2
            || top < 2
            || right + 2 >= width
            || bottom + 2 >= height
        {
            continue;
        }
        let epoch = seed + 1;
        let mut min = [u8::MAX; 3];
        let mut max = [0u8; 3];
        let mut sum = [0u32; 3];
        let mut count = 0;
        let mut sides = [0; 4];
        let mut ring = Vec::new();
        let mut ring_max_diff = 0u8;
        let mut has_dark_line = false;
        'ink: for &at in &component {
            let (x, y) = (at % width, at / width);
            for row in y.saturating_sub(3)..=(y + 3).min(height - 1) {
                for col in x.saturating_sub(3)..=(x + 3).min(width - 1) {
                    let i = row * width + col;
                    if selected[i] || sampled[i] == epoch {
                        continue;
                    }
                    sampled[i] = epoch;
                    let rgb = [rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]];
                    for channel in 0..3 {
                        let value = rgb[channel];
                        min[channel] = min[channel].min(value);
                        max[channel] = max[channel].max(value);
                        ring_max_diff = ring_max_diff.max(max[channel] - min[channel]);
                        sum[channel] += u32::from(value);
                    }
                    ring.push(Sample {
                        x: col as f64,
                        y: row as f64,
                        rgb,
                    });
                    sides[0] += usize::from(col < left);
                    sides[1] += usize::from(col > right);
                    sides[2] += usize::from(row < top);
                    sides[3] += usize::from(row > bottom);
                    count += 1;
                    if count > 12288 {
                        count = 0;
                        break 'ink;
                    }
                }
            }
        }
        if count < 16 || sides.iter().any(|&side| side < 2) {
            continue;
        }
        if ring_max_diff <= 8 {
            let colour = sum.map(|channel| channel.div_ceil(count) as u8);
            repairs.extend(component.iter().map(|&at| (at, colour)));
            continue;
        }
        // Tier 2 (Koharu-style): smooth background without dark line art -> local Telea fill.
        let ring_median = medians(&ring);
        for p in &ring {
            if p.rgb
                .iter()
                .zip(ring_median)
                .any(|(&v, m)| (f64::from(v) - m).abs() > 48.0)
            {
                has_dark_line = true;
                break;
            }
        }
        if has_dark_line {
            continue;
        }
        let Some(plane) = gradient(&ring) else {
            continue;
        };
        let mut total = 0.0;
        let mut max_err = 0.0_f64;
        for p in &ring {
            for (expected, value) in at(plane, p.x, p.y).into_iter().zip(p.rgb) {
                let err = (expected - f64::from(value)).abs();
                max_err = max_err.max(err);
                total += err;
            }
        }
        if max_err <= 28.0 && total <= ring.len() as f64 * 3.0 * 8.0 {
            let bx0 = left.saturating_sub(6);
            let by0 = top.saturating_sub(6);
            let bx1 = (right + 6).min(width - 1);
            let by1 = (bottom + 6).min(height - 1);
            let bw = bx1 - bx0 + 1;
            let bh = by1 - by0 + 1;
            let mut local_rgba = vec![0u8; bw * bh * 4];
            let mut local_mask = vec![0u8; bw * bh * 4];
            for ly in 0..bh {
                let src_row = (by0 + ly) * width + bx0;
                local_rgba[ly * bw * 4..(ly + 1) * bw * 4]
                    .copy_from_slice(&rgba[src_row * 4..(src_row + bw) * 4]);
                for lx in 0..bw {
                    let gi = src_row + lx;
                    if selected[gi] {
                        local_mask[(ly * bw + lx) * 4 + 3] = 255;
                    }
                }
            }
            crate::telea::inpaint(bw, bh, &mut local_rgba, &local_mask, 5);
            for &at in &component {
                let lx = (at % width) - bx0;
                let ly = (at / width) - by0;
                let p = (ly * bw + lx) * 4;
                repairs.push((at, [local_rgba[p], local_rgba[p + 1], local_rgba[p + 2]]));
            }
        }
    }
    if repairs.is_empty() {
        return false;
    }
    for pixel in rgba.chunks_exact_mut(4) {
        pixel[3] = 0;
    }
    for (p, colour) in repairs {
        let i = p * 4;
        rgba[i..i + 3].copy_from_slice(&colour);
        rgba[i + 3] = mask[i + 3];
        mask[i + 3] = 0;
    }
    true
}
