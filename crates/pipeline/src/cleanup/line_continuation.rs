//! Parallel speed-line continuation across large glyph masks when visible
//! strokes agree on both sides of the mask.

use super::js_round;

const CELL: usize = 24;
const BLEND_MARGIN: usize = 6;
const MAX_GAP: usize = 144;

/// ECMAScript `ToUint8Clamp`: round half to even, clamped to `0..=255`.
fn to_uint8_clamp(value: f64) -> u8 {
    if value <= 0.0 || value.is_nan() {
        return 0;
    }
    if value >= 255.0 {
        return 255;
    }
    let floor = value.floor();
    let frac = value - floor;
    let rounded = if frac > 0.5 {
        floor + 1.0
    } else if frac < 0.5 {
        floor
    } else if (floor as u64) % 2 == 1 {
        floor + 1.0
    } else {
        floor
    };
    rounded as u8
}

#[derive(Clone, Copy)]
struct Axis {
    x: f64,
    y: f64,
}

#[derive(Clone, Copy)]
struct Sample {
    value: f64,
    distance: f64,
}

struct Field<'a> {
    gray: &'a [f32],
    known: &'a [u8],
    w: usize,
    h: usize,
}

impl<'a> Field<'a> {
    fn line_axis(&self, x: usize, y: usize, radius: usize) -> Option<Axis> {
        let mut xx = 0.0_f64;
        let mut yy = 0.0_f64;
        let mut xy = 0.0_f64;
        let mut n = 0usize;
        let y0 = 2.max(y.saturating_sub(radius));
        let y1 = self.h.saturating_sub(2).min(y + radius);
        let x0 = 2.max(x.saturating_sub(radius));
        let x1 = self.w.saturating_sub(2).min(x + radius);
        let mut j = y0;
        while j < y1 {
            let mut i = x0;
            while i < x1 {
                let p = j * self.w + i;
                if self.known[p - 1] != 0
                    && self.known[p + 1] != 0
                    && self.known[p - self.w] != 0
                    && self.known[p + self.w] != 0
                {
                    let dx = f64::from(self.gray[p + 1]) - f64::from(self.gray[p - 1]);
                    let dy = f64::from(self.gray[p + self.w]) - f64::from(self.gray[p - self.w]);
                    let strength = dx.hypot(dy);
                    if strength >= 15.0 {
                        // Cap the influence of a single heavy panel border.
                        let weight = 1.0 / strength.max(24.0);
                        xx += dx * dx * weight;
                        yy += dy * dy * weight;
                        xy += dx * dy * weight;
                        n += 1;
                    }
                }
                i += 2;
            }
            j += 2;
        }
        if n < 52 || (xx - yy).hypot(2.0 * xy) < (xx + yy) * 0.74 {
            return None;
        }
        let angle = 0.5 * (2.0 * xy).atan2(xx - yy);
        Some(Axis {
            x: -angle.sin(),
            y: angle.cos(),
        })
    }

    fn trace(&self, x: usize, y: usize, axis: Axis, sign: f64) -> Option<Sample> {
        let mut distance = 2usize;
        while distance <= MAX_GAP {
            let d = distance as f64;
            let xx = x as f64 + axis.x * sign * d;
            let yy = y as f64 + axis.y * sign * d;
            let left = xx.floor() as isize;
            let top = yy.floor() as isize;
            if left < 1 || top < 1 || left + 2 >= self.w as isize || top + 2 >= self.h as isize {
                return None;
            }
            let next_x = js_round(xx + axis.x * sign * 2.0) as isize;
            let next_y = js_round(yy + axis.y * sign * 2.0) as isize;
            if next_x < 0 || next_y < 0 || next_x >= self.w as isize || next_y >= self.h as isize {
                return None;
            }
            let i = top as usize * self.w + left as usize;
            let next_idx = next_y as usize * self.w + next_x as usize;
            if self.known[i] != 0
                && self.known[i + 1] != 0
                && self.known[i + self.w] != 0
                && self.known[i + self.w + 1] != 0
                && self.known[next_idx] != 0
            {
                let u = xx - left as f64;
                let v = yy - top as f64;
                let g00 = f64::from(self.gray[i]);
                let g01 = f64::from(self.gray[i + 1]);
                let g10 = f64::from(self.gray[i + self.w]);
                let g11 = f64::from(self.gray[i + self.w + 1]);
                let value =
                    (1.0 - v) * ((1.0 - u) * g00 + u * g01) + v * ((1.0 - u) * g10 + u * g11);
                return Some(Sample { value, distance: d });
            }
            distance += 2;
        }
        None
    }
}

/// Continues parallel speed lines across `mask` inside `box_bounds = [left, top, right, bottom]`
/// (coordinates local to the `width x height` patch), updating `output` in place.
pub fn restore_parallel_lines(
    original: &[u8],
    output: &mut [u8],
    mask: &[u8],
    width: usize,
    height: usize,
    box_bounds: [usize; 4],
) -> bool {
    let Some(area) = width.checked_mul(height) else {
        return false;
    };
    let Some(byte_len) = area.checked_mul(4) else {
        return false;
    };
    if width == 0
        || height == 0
        || original.len() != byte_len
        || output.len() != byte_len
        || mask.len() != byte_len
    {
        return false;
    }
    let [box_left, box_top, box_right, box_bottom] = box_bounds;
    if box_left >= box_right || box_top >= box_bottom || box_right > width || box_bottom > height {
        return false;
    }

    let mut gray = vec![0.0_f32; area];
    let mut known = vec![0u8; area];
    for i in 0..area {
        let p = i * 4;
        let r = original[p];
        let g = original[p + 1];
        let b = original[p + 2];
        gray[i] =
            ((77 * u32::from(r) + 150 * u32::from(g) + 29 * u32::from(b)) as f64 / 256.0) as f32;
        let chroma = r.max(g).max(b) - r.min(g).min(b);
        if mask[p + 3] < 128 && chroma < 16 {
            known[i] = 1;
        }
    }

    let field = Field {
        gray: &gray,
        known: &known,
        w: width,
        h: height,
    };
    let mut repair = vec![0.0_f32; area];
    let mut confidence = vec![0.0_f32; area];
    let mut y = box_top;
    while y < box_bottom {
        let mut x = box_left;
        while x < box_right {
            let bottom = (y + CELL).min(box_bottom);
            let right = (x + CELL).min(box_right);
            let mut masked = false;
            'scan: for j in y..bottom {
                for i in x..right {
                    if mask[(j * width + i) * 4 + 3] >= 128 {
                        masked = true;
                        break 'scan;
                    }
                }
            }
            if masked {
                let cx = (x + right) >> 1;
                let cy = (y + bottom) >> 1;
                let axis = field
                    .line_axis(cx, cy, 28)
                    .or_else(|| field.line_axis(cx, cy, 52))
                    .or_else(|| field.line_axis(cx, cy, 72));
                if let Some(axis) = axis {
                    let mut seen = 0usize;
                    let mut matches = 0usize;
                    let mut visible_ink = 0usize;
                    let mut j = y;
                    while j < bottom {
                        let mut i = x;
                        while i < right {
                            if mask[(j * width + i) * 4 + 3] >= 128
                                && let (Some(a), Some(b)) =
                                    (field.trace(i, j, axis, -1.0), field.trace(i, j, axis, 1.0))
                            {
                                seen += 1;
                                if (a.value - b.value).abs() < 65.0 {
                                    matches += 1;
                                }
                                if a.value.min(b.value) < 225.0 {
                                    visible_ink += 1;
                                }
                            }
                            i += 2;
                        }
                        j += 2;
                    }
                    if seen >= 8
                        && (matches as f64) >= (seen as f64) * 0.56
                        && (visible_ink as f64) >= (seen as f64) * 0.13
                    {
                        let y0 = box_top.max(y.saturating_sub(BLEND_MARGIN));
                        let x0 = box_left.max(x.saturating_sub(BLEND_MARGIN));
                        let y1 = box_bottom.min(bottom + BLEND_MARGIN);
                        let x1 = box_right.min(right + BLEND_MARGIN);
                        for j in y0..y1 {
                            for i in x0..x1 {
                                let index = j * width + i;
                                let rgba = index * 4;
                                if mask[rgba + 3] < 128 || output[rgba + 3] == 0 {
                                    continue;
                                }
                                let a = field.trace(i, j, axis, -1.0);
                                let b = field.trace(i, j, axis, 1.0);
                                let near = match (a, b) {
                                    (Some(sa), Some(sb)) => {
                                        if sa.distance <= sb.distance {
                                            Some(sa)
                                        } else {
                                            Some(sb)
                                        }
                                    }
                                    (Some(sa), None) => Some(sa),
                                    (None, Some(sb)) => Some(sb),
                                    (None, None) => None,
                                };
                                let Some(near) = near else { continue };
                                let value = match (a, b) {
                                    (Some(sa), Some(sb)) if (sa.value - sb.value).abs() <= 80.0 => {
                                        (sa.value * sb.distance + sb.value * sa.distance)
                                            / (sa.distance + sb.distance)
                                    }
                                    _ if near.distance <= 20.0 => near.value,
                                    _ => continue,
                                };
                                let distance = (i + BLEND_MARGIN - x)
                                    .min(right + BLEND_MARGIN - i)
                                    .min(j + BLEND_MARGIN - y)
                                    .min(bottom + BLEND_MARGIN - j);
                                let weight =
                                    1.0_f64.min((distance + 1) as f64 / (2 * BLEND_MARGIN) as f64);
                                repair[index] = (f64::from(repair[index]) + value * weight) as f32;
                                confidence[index] = (f64::from(confidence[index]) + weight) as f32;
                            }
                        }
                    }
                }
            }
            x += CELL;
        }
        y += CELL;
    }

    for i in 0..area {
        let conf = f64::from(confidence[i]);
        if conf == 0.0 {
            continue;
        }
        let value = f64::from(repair[i]) / conf;
        let mix = conf.min(1.0) * 0.85;
        for channel in 0..3 {
            let j = i * 4 + channel;
            let blended = f64::from(output[j]) * (1.0 - mix) + value * mix;
            output[j] = to_uint8_clamp(blended);
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::restore_parallel_lines;

    #[test]
    fn continues_vertical_speedlines_across_masked_box_only() {
        let w = 160;
        let h = 160;
        let mut original = vec![240u8; w * h * 4];
        for y in 0..h {
            for x in 0..w {
                let p = (y * w + x) * 4;
                let v = if x % 8 < 2 { 30 } else { 245 };
                original[p] = v;
                original[p + 1] = v;
                original[p + 2] = v;
                original[p + 3] = 255;
            }
        }
        let mut mask = vec![0u8; w * h * 4];
        let mut output = original.clone();
        for y in 60..100 {
            for x in 60..100 {
                let p = (y * w + x) * 4;
                mask[p + 3] = 255;
                output[p] = 245;
                output[p + 1] = 245;
                output[p + 2] = 245;
            }
        }

        assert!(restore_parallel_lines(
            &original,
            &mut output,
            &mask,
            w,
            h,
            [60, 60, 100, 100]
        ));
        // Dark stripe at x = 64 (64 % 8 == 0) is restored inside the mask.
        assert!(output[(80 * w + 64) * 4] < 120);
        // Light stripe at x = 67 stays bright.
        assert!(output[(80 * w + 67) * 4] > 200);
        // Unmasked pixel outside [60, 100) stays identical.
        assert_eq!(
            &output[(20 * w + 64) * 4..(20 * w + 64) * 4 + 4],
            &original[(20 * w + 64) * 4..(20 * w + 64) * 4 + 4]
        );
    }
}
