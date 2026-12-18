//! Parallel speed-line continuation across large glyph masks when visible
//! strokes agree on both sides of the mask.
//!
//! Ported from `frontend/local-typeset/line-continuation.ts`. Uses V8's scaled
//! `hypot` formula (`max * sqrt(1 + (min/max)^2)`), JavaScript `Math.round`,
//! `Float32Array` intermediate accumulation, and ECMAScript `ToUint8Clamp`
//! rounding so WebAssembly output matches the original TypeScript byte-for-byte.

use super::js_round;
use super::windows::Rect;

const CELL: usize = 24;
const BLEND_MARGIN: usize = 6;
const MAX_GAP: usize = 144;
const AXIS_BORDER: usize = 2;
const AXIS_STRIDE: usize = 2;
const AXIS_MIN_STRENGTH: f64 = 15.0;
const AXIS_WEIGHT_CAP: f64 = 24.0;
const AXIS_MIN_SAMPLES: usize = 52;
const AXIS_MIN_ANISOTROPY: f64 = 0.74;
const AXIS_RADII: [usize; 3] = [28, 52, 72];
const TRACE_STEP: usize = 2;
const MASK_ALPHA_THRESHOLD: u8 = 128;
const KNOWN_MAX_CHROMA: u8 = 16;
const CHECK_STRIDE: usize = 2;
const CHECK_MAX_DIFF: f64 = 65.0;
const CHECK_MAX_INK: f64 = 225.0;
const CHECK_MIN_SEEN: usize = 8;
const CHECK_MIN_MATCH_RATIO: f64 = 0.56;
const CHECK_MIN_INK_RATIO: f64 = 0.13;
const REPAIR_MAX_DIFF: f64 = 80.0;
const REPAIR_ONE_SIDED_MAX_DIST: f64 = 20.0;
const BLEND_MIX_SCALE: f64 = 0.85;

#[inline]
fn js_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a < b || (a == 0.0 && b == 0.0 && a.is_sign_negative()) {
        a
    } else {
        b
    }
}

#[inline]
fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a > b || (a == 0.0 && b == 0.0 && a.is_sign_positive()) {
        a
    } else {
        b
    }
}

/// Reproduces V8's two-argument `Math.hypot(a, b)` formula
/// (`max * sqrt(1 + (min / max)^2)`). Rust's `f64::hypot` uses compensated
/// splitting that can differ by 1 ULP from V8's `Math.hypot`.
#[inline]
fn js_hypot(a: f64, b: f64) -> f64 {
    let aa = a.abs();
    let bb = b.abs();
    if aa.is_infinite() || bb.is_infinite() {
        return f64::INFINITY;
    }
    if aa.is_nan() || bb.is_nan() {
        return f64::NAN;
    }
    let (max, min) = if aa >= bb { (aa, bb) } else { (bb, aa) };
    if max == 0.0 {
        return 0.0;
    }
    let r = min / max;
    max * (1.0 + r * r).sqrt()
}

/// ECMAScript `ToUint8Clamp`: round half to even, clamped to `0..=255`.
#[inline]
fn to_uint8_clamp(value: f64) -> u8 {
    if value.is_nan() || value <= 0.0 {
        return 0;
    }
    if value >= 255.0 {
        return 255;
    }
    value.round_ties_even() as u8
}

/// Patch coordinates on the page and the local box inside that patch.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PatchBounds {
    pub left: f64,
    pub top: f64,
    pub width: f64,
    pub height: f64,
    pub box_left: f64,
    pub box_top: f64,
    pub box_right: f64,
    pub box_bottom: f64,
}

/// Computes the padded patch around `box_rect` clamped to the page canvas.
pub fn patch_bounds(canvas_width: f64, canvas_height: f64, box_rect: Rect) -> Option<PatchBounds> {
    let gap = MAX_GAP as f64;
    let left = js_max(0.0, box_rect.left - gap);
    let top = js_max(0.0, box_rect.top - gap);
    let width = js_min(canvas_width, box_rect.right + gap) - left;
    let height = js_min(canvas_height, box_rect.bottom + gap) - top;
    if !(width > 0.0 && height > 0.0 && width.is_finite() && height.is_finite()) {
        return None;
    }
    Some(PatchBounds {
        left,
        top,
        width,
        height,
        box_left: box_rect.left - left,
        box_top: box_rect.top - top,
        box_right: box_rect.right - left,
        box_bottom: box_rect.bottom - top,
    })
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

/// A 24 × 24 masked cell whose surrounding gradient tensor passed the
/// anisotropy check; `atan2_y = 2 * xy` and `atan2_x = xx - yy`.
#[derive(Clone, Copy, Debug)]
pub struct CellTensor {
    pub x: usize,
    pub y: usize,
    pub right: usize,
    pub bottom: usize,
    pub atan2_y: f64,
    pub atan2_x: f64,
}

/// Intermediate state for splitting structure-tensor extraction from axis
/// trigonometry (so the WASM boundary can keep `Math.atan2/sin/cos` in JS).
pub struct LineContinuationPlan {
    width: usize,
    height: usize,
    box_bounds: [usize; 4],
    gray: Vec<f32>,
    known: Vec<u8>,
    pub cells: Vec<CellTensor>,
}

struct Field<'a> {
    gray: &'a [f32],
    known: &'a [u8],
    w: usize,
    h: usize,
}

impl<'a> Field<'a> {
    fn line_tensor(&self, x: usize, y: usize, radius: usize) -> Option<(f64, f64)> {
        let mut xx = 0.0_f64;
        let mut yy = 0.0_f64;
        let mut xy = 0.0_f64;
        let mut n = 0usize;
        let y0 = AXIS_BORDER.max(y.saturating_sub(radius));
        let y1 = self.h.saturating_sub(AXIS_BORDER).min(y + radius);
        let x0 = AXIS_BORDER.max(x.saturating_sub(radius));
        let x1 = self.w.saturating_sub(AXIS_BORDER).min(x + radius);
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
                    let strength = js_hypot(dx, dy);
                    if strength >= AXIS_MIN_STRENGTH {
                        // Cap the influence of a single heavy panel border.
                        let weight = 1.0 / AXIS_WEIGHT_CAP.max(strength);
                        xx += dx * dx * weight;
                        yy += dy * dy * weight;
                        xy += dx * dy * weight;
                        n += 1;
                    }
                }
                i += AXIS_STRIDE;
            }
            j += AXIS_STRIDE;
        }
        if n < AXIS_MIN_SAMPLES || js_hypot(xx - yy, 2.0 * xy) < (xx + yy) * AXIS_MIN_ANISOTROPY {
            return None;
        }
        Some((2.0 * xy, xx - yy))
    }

    fn trace(&self, x: usize, y: usize, axis: Axis, sign: f64) -> Option<Sample> {
        let mut distance = TRACE_STEP;
        while distance <= MAX_GAP {
            let d = distance as f64;
            let xx = x as f64 + axis.x * sign * d;
            let yy = y as f64 + axis.y * sign * d;
            if !xx.is_finite() || !yy.is_finite() {
                return None;
            }
            let left = xx.floor() as isize;
            let top = yy.floor() as isize;
            if left < 1 || top < 1 || left + 2 >= self.w as isize || top + 2 >= self.h as isize {
                return None;
            }
            let next_x = js_round(xx + axis.x * sign * TRACE_STEP as f64) as isize;
            let next_y = js_round(yy + axis.y * sign * TRACE_STEP as f64) as isize;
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
            distance += TRACE_STEP;
        }
        None
    }
}

/// Builds grayscale/known planes and finds every masked cell whose surrounding
/// gradient tensor qualifies for parallel-line continuation.
pub fn prepare_line_continuation(
    original: &[u8],
    mask: &[u8],
    width: usize,
    height: usize,
    box_bounds: [usize; 4],
) -> Option<LineContinuationPlan> {
    let area = width.checked_mul(height)?;
    let byte_len = area.checked_mul(4)?;
    if width == 0 || height == 0 || original.len() != byte_len || mask.len() != byte_len {
        return None;
    }
    let [box_left, box_top, box_right, box_bottom] = box_bounds;
    if box_left >= box_right || box_top >= box_bottom || box_right > width || box_bottom > height {
        return None;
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
        if mask[p + 3] < MASK_ALPHA_THRESHOLD && chroma < KNOWN_MAX_CHROMA {
            known[i] = 1;
        }
    }

    let field = Field {
        gray: &gray,
        known: &known,
        w: width,
        h: height,
    };
    let mut cells = Vec::new();
    let mut y = box_top;
    while y < box_bottom {
        let mut x = box_left;
        while x < box_right {
            let bottom = (y + CELL).min(box_bottom);
            let right = (x + CELL).min(box_right);
            let mut masked = false;
            'scan: for j in y..bottom {
                for i in x..right {
                    if mask[(j * width + i) * 4 + 3] >= MASK_ALPHA_THRESHOLD {
                        masked = true;
                        break 'scan;
                    }
                }
            }
            if masked {
                let cx = (x + right) >> 1;
                let cy = (y + bottom) >> 1;
                let tensor = field
                    .line_tensor(cx, cy, AXIS_RADII[0])
                    .or_else(|| field.line_tensor(cx, cy, AXIS_RADII[1]))
                    .or_else(|| field.line_tensor(cx, cy, AXIS_RADII[2]));
                if let Some((atan2_y, atan2_x)) = tensor {
                    cells.push(CellTensor {
                        x,
                        y,
                        right,
                        bottom,
                        atan2_y,
                        atan2_x,
                    });
                }
            }
            x += CELL;
        }
        y += CELL;
    }

    Some(LineContinuationPlan {
        width,
        height,
        box_bounds,
        gray,
        known,
        cells,
    })
}

/// Applies parallel-line continuation for a prepared plan given one unit axis
/// `(ax, ay)` per cell in `plan.cells`, updating `output` in place.
pub fn apply_line_continuation(
    plan: &LineContinuationPlan,
    mask: &[u8],
    axes: &[(f64, f64)],
    output: &mut [u8],
) -> bool {
    let area = plan.width * plan.height;
    let byte_len = area * 4;
    if mask.len() != byte_len || output.len() != byte_len || axes.len() != plan.cells.len() {
        return false;
    }
    let [box_left, box_top, box_right, box_bottom] = plan.box_bounds;
    let width = plan.width;
    let height = plan.height;
    let field = Field {
        gray: &plan.gray,
        known: &plan.known,
        w: width,
        h: height,
    };
    let mut repair = vec![0.0_f32; area];
    let mut confidence = vec![0.0_f32; area];

    for (cell, &(ax, ay)) in plan.cells.iter().zip(axes.iter()) {
        let axis = Axis { x: ax, y: ay };
        let mut seen = 0usize;
        let mut matches = 0usize;
        let mut visible_ink = 0usize;
        let mut j = cell.y;
        while j < cell.bottom {
            let mut i = cell.x;
            while i < cell.right {
                if mask[(j * width + i) * 4 + 3] >= MASK_ALPHA_THRESHOLD
                    && let (Some(a), Some(b)) =
                        (field.trace(i, j, axis, -1.0), field.trace(i, j, axis, 1.0))
                {
                    seen += 1;
                    if (a.value - b.value).abs() < CHECK_MAX_DIFF {
                        matches += 1;
                    }
                    if js_min(a.value, b.value) < CHECK_MAX_INK {
                        visible_ink += 1;
                    }
                }
                i += CHECK_STRIDE;
            }
            j += CHECK_STRIDE;
        }
        if seen < CHECK_MIN_SEEN
            || (matches as f64) < (seen as f64) * CHECK_MIN_MATCH_RATIO
            || (visible_ink as f64) < (seen as f64) * CHECK_MIN_INK_RATIO
        {
            continue;
        }

        let y0 = box_top.max(cell.y.saturating_sub(BLEND_MARGIN));
        let x0 = box_left.max(cell.x.saturating_sub(BLEND_MARGIN));
        let y1 = box_bottom.min(cell.bottom + BLEND_MARGIN);
        let x1 = box_right.min(cell.right + BLEND_MARGIN);
        for j in y0..y1 {
            for i in x0..x1 {
                let index = j * width + i;
                let rgba = index * 4;
                if mask[rgba + 3] < MASK_ALPHA_THRESHOLD || output[rgba + 3] == 0 {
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
                    (Some(sa), Some(sb)) if (sa.value - sb.value).abs() <= REPAIR_MAX_DIFF => {
                        (sa.value * sb.distance + sb.value * sa.distance)
                            / (sa.distance + sb.distance)
                    }
                    _ if near.distance <= REPAIR_ONE_SIDED_MAX_DIST => near.value,
                    _ => continue,
                };
                let distance = (i + BLEND_MARGIN - cell.x)
                    .min(cell.right + BLEND_MARGIN - i)
                    .min(j + BLEND_MARGIN - cell.y)
                    .min(cell.bottom + BLEND_MARGIN - j);
                let weight = 1.0_f64.min((distance + 1) as f64 / (2 * BLEND_MARGIN) as f64);
                repair[index] = (f64::from(repair[index]) + value * weight) as f32;
                confidence[index] = (f64::from(confidence[index]) + weight) as f32;
            }
        }
    }

    for i in 0..area {
        let conf = f64::from(confidence[i]);
        if conf == 0.0 {
            continue;
        }
        let value = f64::from(repair[i]) / conf;
        let mix = conf.min(1.0) * BLEND_MIX_SCALE;
        for channel in 0..3 {
            let j = i * 4 + channel;
            let blended = f64::from(output[j]) * (1.0 - mix) + value * mix;
            output[j] = to_uint8_clamp(blended);
        }
    }
    true
}

/// Continues parallel speed lines across `mask` inside `box_bounds = [left, top, right, bottom]`
/// (coordinates local to the `width × height` patch), updating `output` in place.
pub fn restore_parallel_lines(
    original: &[u8],
    output: &mut [u8],
    mask: &[u8],
    width: usize,
    height: usize,
    box_bounds: [usize; 4],
) -> bool {
    let Some(plan) = prepare_line_continuation(original, mask, width, height, box_bounds) else {
        return false;
    };
    if plan.cells.is_empty() {
        return output.len() == width * height * 4;
    }
    let axes: Vec<(f64, f64)> = plan
        .cells
        .iter()
        .map(|cell| {
            let angle = 0.5 * cell.atan2_y.atan2(cell.atan2_x);
            (-angle.sin(), angle.cos())
        })
        .collect();
    apply_line_continuation(&plan, mask, &axes, output)
}

#[cfg(test)]
mod tests {
    use super::{PatchBounds, patch_bounds, restore_parallel_lines, to_uint8_clamp};
    use crate::cleanup::windows::Rect;

    #[test]
    fn uint8_clamp_rounds_half_to_even_and_clamps() {
        assert_eq!(to_uint8_clamp(f64::NAN), 0);
        assert_eq!(to_uint8_clamp(-5.0), 0);
        assert_eq!(to_uint8_clamp(0.5), 0);
        assert_eq!(to_uint8_clamp(1.5), 2);
        assert_eq!(to_uint8_clamp(2.5), 2);
        assert_eq!(to_uint8_clamp(254.5), 254);
        assert_eq!(to_uint8_clamp(255.4), 255);
        assert_eq!(to_uint8_clamp(300.0), 255);
    }

    #[test]
    fn patch_bounds_clamps_to_page_with_max_gap() {
        assert_eq!(
            patch_bounds(500.0, 400.0, Rect::new(200.0, 50.0, 260.0, 120.0)),
            Some(PatchBounds {
                left: 56.0,
                top: 0.0,
                width: 348.0,
                height: 264.0,
                box_left: 144.0,
                box_top: 50.0,
                box_right: 204.0,
                box_bottom: 120.0,
            })
        );
    }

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
        assert!(output[(80 * w + 64) * 4] < 120);
        assert!(output[(80 * w + 67) * 4] > 200);
        assert_eq!(
            &output[(20 * w + 64) * 4..(20 * w + 64) * 4 + 4],
            &original[(20 * w + 64) * 4..(20 * w + 64) * 4 + 4]
        );
    }

    #[test]
    fn ignores_colored_stripes_and_leaves_unmasked_output_unchanged() {
        let w = 120;
        let h = 120;
        let mut original = vec![240u8; w * h * 4];
        for y in 0..h {
            for x in 0..w {
                let p = (y * w + x) * 4;
                if x % 6 < 2 {
                    original[p] = 180;
                    original[p + 1] = 40;
                    original[p + 2] = 40;
                } else {
                    original[p] = 240;
                    original[p + 1] = 200;
                    original[p + 2] = 180;
                }
                original[p + 3] = 255;
            }
        }
        let mut mask = vec![0u8; w * h * 4];
        let mut output = vec![200u8; w * h * 4];
        for y in 40..80 {
            for x in 40..80 {
                mask[(y * w + x) * 4 + 3] = 255;
            }
        }
        let before = output.clone();
        assert!(restore_parallel_lines(
            &original,
            &mut output,
            &mask,
            w,
            h,
            [40, 40, 80, 80]
        ));
        assert_eq!(output, before);
    }
}
