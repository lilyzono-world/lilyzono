/// Fits a smooth base plane (x - mx, y - my) -> [R, G, B] over unmasked pixels.
fn fit_plane(
    width: usize,
    height: usize,
    rgba: &[u8],
    covered: &[bool],
) -> (f64, f64, [[f64; 3]; 3]) {
    let mut sum_x = 0.0;
    let mut sum_y = 0.0;
    let mut count = 0usize;
    for y in 0..height {
        for x in 0..width {
            if !covered[y * width + x] {
                sum_x += x as f64;
                sum_y += y as f64;
                count += 1;
            }
        }
    }
    let n = count as f64;
    let mx = sum_x / n;
    let my = sum_y / n;

    let mut xx = 0.0;
    let mut xy = 0.0;
    let mut yy = 0.0;
    let mut acc = [[0.0; 3]; 3];
    let mut chan_samples = [
        Vec::with_capacity(count),
        Vec::with_capacity(count),
        Vec::with_capacity(count),
    ];

    for y in 0..height {
        for x in 0..width {
            let i = y * width + x;
            if covered[i] {
                continue;
            }
            let dx = x as f64 - mx;
            let dy = y as f64 - my;
            xx += dx * dx;
            xy += dx * dy;
            yy += dy * dy;
            for c in 0..3 {
                let v = f64::from(rgba[4 * i + c]);
                acc[c][0] += v;
                acc[c][1] += dx * v;
                acc[c][2] += dy * v;
                chan_samples[c].push(rgba[4 * i + c]);
            }
        }
    }

    let det = xx * yy - xy * xy;
    if det <= 1.0 {
        let mut medians = [[0.0; 3]; 3];
        for c in 0..3 {
            chan_samples[c].sort_unstable();
            medians[c][0] = f64::from(chan_samples[c][chan_samples[c].len() / 2]);
        }
        return (mx, my, medians);
    }

    let plane = acc.map(|[sum, sx, sy]| {
        let gx = (yy * sx - xy * sy) / det;
        let gy = (xx * sy - xy * sx) / det;
        [sum / n, gx, gy]
    });
    (mx, my, plane)
}

fn eval_plane(mx: f64, my: f64, plane: &[[f64; 3]; 3], x: usize, y: usize) -> [f64; 3] {
    let dx = x as f64 - mx;
    let dy = y as f64 - my;
    plane.map(|[base, gx, gy]| base + gx * dx + gy * dy)
}

fn median_f64(values: &mut [f64]) -> f64 {
    let mid = values.len() / 2;
    values.select_nth_unstable_by(mid, f64::total_cmp);
    values[mid]
}

fn best_shift(
    width: usize,
    height: usize,
    covered: &[bool],
    lum: &[f64],
    filter: impl Fn(i32, i32) -> bool,
) -> Option<(i32, i32, f64)> {
    let mut best: Option<(i32, i32, f64)> = None;
    for dy in 0i32..=14 {
        for dx in -14i32..=14 {
            if (dy == 0 && dx <= 0) || dx * dx + dy * dy < 9 || !filter(dx, dy) {
                continue;
            }
            let x_start = (-dx).max(0) as usize;
            let x_end = (width as i32 - dx.max(0)).max(0) as usize;
            let y_end = (height as i32 - dy).max(0) as usize;
            if x_start >= x_end || y_end == 0 {
                continue;
            }
            let mut sad = 0.0;
            let mut count = 0usize;
            for y in 0..y_end {
                let y2 = (y as i32 + dy) as usize;
                for x in x_start..x_end {
                    let x2 = (x as i32 + dx) as usize;
                    let i1 = y * width + x;
                    let i2 = y2 * width + x2;
                    if !covered[i1] && !covered[i2] {
                        sad += (lum[i1] - lum[i2]).abs();
                        count += 1;
                    }
                }
            }
            if count < 80 {
                continue;
            }
            let mad = sad / count as f64;
            if best.is_none_or(|(_, _, best_mad)| mad < best_mad) {
                best = Some((dx, dy, mad));
            }
        }
    }
    best
}

fn percentile_f64(values: &[f64], pct: usize) -> f64 {
    let mut copy = values.to_vec();
    let idx = ((copy.len() - 1) * pct) / 100;
    copy.select_nth_unstable_by(idx, f64::total_cmp);
    copy[idx]
}

fn inner_ring_mask(width: usize, height: usize, covered: &[bool], radius: usize) -> Vec<bool> {
    let area = width * height;
    let mut horiz = vec![false; area];
    for y in 0..height {
        let row = y * width;
        let mut active = 0usize;
        for x in 0..radius.min(width) {
            if covered[row + x] {
                active += 1;
            }
        }
        for x in 0..width {
            if x + radius < width && covered[row + x + radius] {
                active += 1;
            }
            if active > 0 {
                horiz[row + x] = true;
            }
            if x >= radius && covered[row + x - radius] {
                active -= 1;
            }
        }
    }

    let mut near = vec![false; area];
    for x in 0..width {
        let mut active = 0usize;
        for y in 0..radius.min(height) {
            if horiz[y * width + x] {
                active += 1;
            }
        }
        for y in 0..height {
            if y + radius < height && horiz[(y + radius) * width + x] {
                active += 1;
            }
            if active > 0 && !covered[y * width + x] {
                near[y * width + x] = true;
            }
            if y >= radius && horiz[(y - radius) * width + x] {
                active -= 1;
            }
        }
    }
    near
}

/// Share of the texture around the mask that the pattern found has to explain.
/// Dots explain 0.89 and more of it on the pages tried. A few speed lines on
/// white paper give a blank pattern (0.17 at most), which would cut them off.
const EXPLAINED: f64 = 0.5;

/// Darker than this is ink, with or without image compression.
const INK: f64 = 60.0;

/// Reconstructs periodic halftone screentone inside masked regions using an exact 2D integer
/// lattice quotient over the surrounding unmasked paper. Returns `false` if no periodic
/// pattern is verified so caller can safely defer to LaMa.
pub(crate) fn fill(width: usize, height: usize, rgba: &mut [u8], mask: &[u8]) -> bool {
    let area = width.saturating_mul(height);
    if width < 20 || height < 20 || rgba.len() != area * 4 || mask.len() != area * 4 {
        return false;
    }

    let covered: Vec<bool> = mask.chunks_exact(4).map(|p| p[3] >= 128).collect();
    let covered_count = covered.iter().filter(|&&c| c).count();
    let unmasked_count = area - covered_count;
    if covered_count < 16 || unmasked_count < 200 {
        return false;
    }

    // Guard 1: Verify the immediate ring bordering the glyphs actually has halftone texture
    // and matches the outer sample's tone (rejects flat white boxes with outer borders/art).
    let in_inner_ring = inner_ring_mask(width, height, &covered, 5);
    let mut inner_lums = Vec::new();
    let mut outer_sum = 0.0;
    let mut outer_count = 0usize;
    for i in 0..area {
        if covered[i] {
            continue;
        }
        let l = (2.0 * f64::from(rgba[4 * i])
            + 5.0 * f64::from(rgba[4 * i + 1])
            + f64::from(rgba[4 * i + 2]))
            / 8.0;
        if in_inner_ring[i] {
            inner_lums.push(l);
        } else {
            outer_sum += l;
            outer_count += 1;
        }
    }
    if inner_lums.len() < 24 {
        return false;
    }
    let inner_mean = inner_lums.iter().sum::<f64>() / inner_lums.len() as f64;
    let inner_mad = inner_lums
        .iter()
        .map(|&v| (v - inner_mean).abs())
        .sum::<f64>()
        / inner_lums.len() as f64;
    if inner_mad < 2.2 {
        return false;
    }
    if outer_count >= 24 {
        let outer_mean = outer_sum / outer_count as f64;
        if (inner_mean - outer_mean).abs() > 12.0 {
            return false;
        }
    }
    let inner_min_lum = percentile_f64(&inner_lums, 2);
    let inner_max_lum = percentile_f64(&inner_lums, 98);
    // Solid ink has no screen; what varies in it is image compression.
    if inner_max_lum < INK {
        return false;
    }

    let (mx, my, plane) = fit_plane(width, height, rgba, &covered);
    let mut res = vec![[0.0; 3]; area];
    let mut lum = vec![0.0; area];
    let mut baseline_sum = 0.0;
    let mut active_count = 0usize;
    let mut row_energy = vec![0.0; height];
    let mut col_energy = vec![0.0; width];

    for y in 0..height {
        for x in 0..width {
            let i = y * width + x;
            if covered[i] {
                continue;
            }
            let base = eval_plane(mx, my, &plane, x, y);
            let r = [
                f64::from(rgba[4 * i]) - base[0],
                f64::from(rgba[4 * i + 1]) - base[1],
                f64::from(rgba[4 * i + 2]) - base[2],
            ];
            let l = (2.0 * r[0] + 5.0 * r[1] + r[2]) / 8.0;
            let mag = l.abs();
            res[i] = r;
            lum[i] = l;
            baseline_sum += mag;
            if mag >= 1.8 {
                active_count += 1;
            }
            row_energy[y] += mag;
            col_energy[x] += mag;
        }
    }

    let baseline_mad = baseline_sum / unmasked_count as f64;
    if baseline_mad < 1.5 || active_count * 100 < unmasked_count * 8 {
        return false;
    }

    // Guard 2: Reject energy concentrated in a few straight frame rows or columns.
    row_energy.sort_unstable_by(|a, b| b.total_cmp(a));
    col_energy.sort_unstable_by(|a, b| b.total_cmp(a));
    let top3_rows: f64 = row_energy.iter().take(3).sum();
    let top3_cols: f64 = col_energy.iter().take(3).sum();
    if top3_rows > baseline_sum * 0.45 || top3_cols > baseline_sum * 0.45 {
        return false;
    }

    let Some((a, b, mad1)) = best_shift(width, height, &covered, &lum, |_, _| true) else {
        return false;
    };
    if mad1 > (baseline_mad * 0.65).max(3.5) || mad1 > 24.0 {
        return false;
    }

    let Some((c, d, mad2)) = best_shift(width, height, &covered, &lum, |dx, dy| {
        let det = (a * dy - b * dx).abs();
        (9..=256).contains(&det)
    }) else {
        return false;
    };
    if mad2 > (mad1 * 1.6).max(6.0) || mad2 > (baseline_mad * 0.72).max(4.5) {
        return false;
    }

    let det = (a * d - b * c).abs();
    let key_for = |x: usize, y: usize| -> (i32, i32) {
        let xi = x as i32;
        let yi = y as i32;
        (
            (xi * d - yi * c).rem_euclid(det),
            (a * yi - b * xi).rem_euclid(det),
        )
    };

    let mut keys: Vec<(i32, i32)> = Vec::with_capacity(det as usize);
    let mut buckets: Vec<[Vec<f64>; 3]> = Vec::new();
    let mut bucket_of = vec![usize::MAX; area];

    for y in 0..height {
        for x in 0..width {
            let i = y * width + x;
            if covered[i] {
                continue;
            }
            let key = key_for(x, y);
            let slot = if let Some(pos) = keys.iter().position(|&k| k == key) {
                pos
            } else {
                let pos = keys.len();
                if pos >= det as usize {
                    return false;
                }
                keys.push(key);
                buckets.push([Vec::new(), Vec::new(), Vec::new()]);
                pos
            };
            bucket_of[i] = slot;
            for ch in 0..3 {
                buckets[slot][ch].push(res[i][ch]);
            }
        }
    }

    let populated = buckets.iter().filter(|b| b[0].len() >= 2).count();
    if populated * 100 < (det as usize) * 85 {
        return false;
    }

    let mut medians: Vec<[f64; 3]> = Vec::with_capacity(buckets.len());
    for bucket in &mut buckets {
        medians.push([
            median_f64(&mut bucket[0]),
            median_f64(&mut bucket[1]),
            median_f64(&mut bucket[2]),
        ]);
    }

    // How far the pattern strays from its own mean, over the pixels it was read from.
    let shades: Vec<(f64, f64)> = medians
        .iter()
        .zip(&buckets)
        .map(|(m, bucket)| {
            let shade = (2.0 * m[0] + 5.0 * m[1] + m[2]) / 8.0;
            (shade, bucket[0].len() as f64)
        })
        .collect();
    let level = shades.iter().map(|(shade, n)| shade * n).sum::<f64>() / unmasked_count as f64;
    let pattern_sum: f64 = shades
        .iter()
        .map(|(shade, n)| (shade - level).abs() * n)
        .sum();

    let outlier_limit = (baseline_mad * 1.5).max(24.0);
    let mut errors = Vec::with_capacity(unmasked_count);
    let mut err_sum = 0.0;
    let mut inner_err_sum = 0.0;
    let mut outlier_count = 0usize;
    for i in 0..area {
        if covered[i] {
            continue;
        }
        let m = medians[bucket_of[i]];
        let err = (res[i][0] - m[0])
            .abs()
            .max((res[i][1] - m[1]).abs())
            .max((res[i][2] - m[2]).abs());
        err_sum += err;
        if in_inner_ring[i] {
            inner_err_sum += err;
        }
        if err > outlier_limit {
            outlier_count += 1;
        }
        errors.push(err);
    }

    let mean_err = err_sum / unmasked_count as f64;
    let inner_mean_err = inner_err_sum / inner_lums.len() as f64;
    let p95_idx = ((unmasked_count - 1) * 95) / 100;
    errors.select_nth_unstable_by(p95_idx, f64::total_cmp);
    let p95_err = errors[p95_idx];

    let max_mean = (baseline_mad * 0.45).clamp(7.5, 22.0);
    let max_p95 = (baseline_mad * 1.15).clamp(18.0, 48.0);
    if mean_err > max_mean
        || inner_mean_err > max_mean
        || p95_err > max_p95
        || outlier_count * 100 > unmasked_count * 2
        || pattern_sum < baseline_sum * EXPLAINED
    {
        return false;
    }

    let lookup = |x: usize, y: usize| -> Option<[f64; 3]> {
        let key = key_for(x, y);
        keys.iter()
            .position(|&k| k == key)
            .map(|slot| medians[slot])
    };

    let mut synthesized: Vec<(usize, [u8; 3])> = Vec::with_capacity(covered_count);
    let mut out_of_range = 0usize;
    for y in 0..height {
        for x in 0..width {
            let i = y * width + x;
            if !covered[i] {
                continue;
            }
            let res_fill = if let Some(exact) = lookup(x, y) {
                exact
            } else {
                let mut sum = [0.0; 3];
                let mut hits = 0.0;
                for (nx, ny) in [
                    (x.checked_sub(1), Some(y)),
                    ((x + 1 < width).then_some(x + 1), Some(y)),
                    (Some(x), y.checked_sub(1)),
                    (Some(x), (y + 1 < height).then_some(y + 1)),
                ] {
                    if let (Some(xx), Some(yy)) = (nx, ny)
                        && let Some(neighbor) = lookup(xx, yy)
                    {
                        for ch in 0..3 {
                            sum[ch] += neighbor[ch];
                        }
                        hits += 1.0;
                    }
                }
                if hits > 0.0 {
                    sum.map(|v| v / hits)
                } else {
                    [0.0; 3]
                }
            };
            let base = eval_plane(mx, my, &plane, x, y);
            let rgb = [0, 1, 2].map(|ch| (base[ch] + res_fill[ch]).round().clamp(0.0, 255.0) as u8);
            let synth_lum =
                (2.0 * f64::from(rgb[0]) + 5.0 * f64::from(rgb[1]) + f64::from(rgb[2])) / 8.0;
            if synth_lum < inner_min_lum - 18.0 || synth_lum > inner_max_lum + 18.0 {
                out_of_range += 1;
            }
            synthesized.push((i, rgb));
        }
    }

    if out_of_range * 100 > covered_count * 2 {
        return false;
    }
    for (i, rgb) in synthesized {
        rgba[4 * i..4 * i + 3].copy_from_slice(&rgb);
    }

    true
}

#[cfg(test)]
mod tests {
    use super::fill;

    /// A 96 px page of dots every 4 px, with the middle masked.
    fn dots(paper: u8, dot: u8) -> (Vec<u8>, Vec<u8>) {
        let (mut page, mut mask) = (Vec::new(), Vec::new());
        for y in 0..96 {
            for x in 0..96 {
                let v = if x % 4 < 2 && y % 4 < 2 { dot } else { paper };
                page.extend([v, v, v, 255]);
                let on = (36..60).contains(&x) && (36..60).contains(&y);
                mask.extend([255, 255, 255, if on { 255 } else { 0 }]);
            }
        }
        (page, mask)
    }

    /// White paper crossed by two thin lines, with a square between their ends masked.
    fn lines() -> (Vec<u8>, Vec<u8>) {
        let (mut page, mut mask) = (Vec::new(), Vec::new());
        for y in 0..88 {
            for x in 0..88 {
                let on = (20..68).contains(&x) && (20..68).contains(&y);
                let line = y == 28 + x / 40 || y == 58 - x / 16;
                let v = if line { 90 } else { 255 };
                page.extend([v, v, v, 255]);
                mask.extend([255, 255, 255, if on { 255 } else { 0 }]);
            }
        }
        (page, mask)
    }

    #[test]
    fn a_few_lines_on_white_paper_are_no_screen() {
        let (mut page, mask) = lines();
        assert!(!fill(88, 88, &mut page, &mask));
    }

    #[test]
    fn solid_ink_is_not_taken_for_a_screen() {
        let (mut page, mask) = dots(240, 90);
        assert!(fill(96, 96, &mut page, &mask), "a screen is continued");
        let (mut page, mask) = dots(24, 34);
        assert!(!fill(96, 96, &mut page, &mask));
    }
}
