//! HighRes preprocessing over the existing RGB page, in bounded bands. No model
//! weights or browser objects cross this interface. CPU arithmetic intentionally
//! matches highres-input.ts: f64 sums, one f32 intermediate, nearest-even pixels.

const MAX_SIDE: usize = 1920;
const MAX_SOURCE_SIDE: usize = 65_536;
const MAX_ROWS: usize = 32;

#[derive(Default)]
struct Axis {
    offsets: Vec<usize>,
    taps: Vec<(usize, f64)>,
}

impl Axis {
    fn new(input: usize, output: usize, linear: bool) -> Self {
        let mut axis = Self::default();
        let n = input as f64;
        let m = output as f64;
        axis.offsets.push(0);
        for i in 0..output {
            if linear {
                let at = ((i as f64 + 0.5) * n / m - 0.5).max(0.0);
                let lo = at.floor() as usize;
                let f = at - lo as f64;
                axis.taps.push((lo.min(input - 1), 1.0 - f));
                axis.taps.push(((lo + 1).min(input - 1), f));
            } else {
                let start = i as f64 * n / m;
                let end = (i + 1) as f64 * n / m;
                let cell = (n - start).min(n / m);
                for j in start.floor() as usize..input.min(end.ceil() as usize) {
                    let share = end.min((j + 1) as f64) - start.max(j as f64);
                    if share > 1e-3 {
                        axis.taps.push((j, share / cell));
                    }
                }
            }
            axis.offsets.push(axis.taps.len());
        }
        axis
    }

    fn weights(&self, i: usize) -> &[(usize, f64)] {
        &self.taps[self.offsets[i]..self.offsets[i + 1]]
    }
}

// Lookup avoids three divisions per component, without approximating normalization.
const fn channel(mean: f64, deviation: f64) -> [f32; 256] {
    let mut lut = [0.0; 256];
    let mut i = 0;
    while i < 256 {
        lut[i] = ((i as f64 / 255.0 - mean) / deviation) as f32;
        i += 1;
    }
    lut
}
const RED: [f32; 256] = channel(0.485, 0.229);
const GREEN: [f32; 256] = channel(0.456, 0.224);
const BLUE: [f32; 256] = channel(0.406, 0.225);

#[derive(Default)]
pub(crate) struct Resizer {
    geometry: (usize, usize, usize),
    columns: Axis,
    rows: Axis,
    row: Vec<[f32; 3]>,
    band: Vec<f32>,
}

impl Resizer {
    /// Return consecutive R, G, B planes for rows [first, first + count).
    /// The pointer is borrowed until the next call into WASM.
    pub(crate) fn run(
        &mut self,
        rgb: &[u8],
        width: usize,
        height: usize,
        side: usize,
        first: usize,
        count: usize,
    ) -> *const f32 {
        if !(1..=MAX_SIDE).contains(&side)
            || !(1..=MAX_SOURCE_SIDE).contains(&width)
            || !(1..=MAX_SOURCE_SIDE).contains(&height)
            || !(1..=MAX_ROWS).contains(&count)
            || first >= side
            || count > side - first
            || width.checked_mul(height).and_then(|n| n.checked_mul(3)) != Some(rgb.len())
        {
            return std::ptr::null();
        }
        if self.geometry != (width, height, side) {
            let scale = side as f64 / width.max(height) as f64;
            let scaled = |n| ((n as f64 * scale).round_ties_even() as usize).max(1);
            self.columns = Axis::new(width, scaled(width), scale >= 1.0);
            self.rows = Axis::new(height, scaled(height), scale >= 1.0);
            self.row.resize(width, [0.0; 3]);
            self.geometry = (width, height, side);
        }
        let plane = count * side;
        self.band.resize(3 * plane, 0.0);
        let (red, other) = self.band.split_at_mut(plane);
        let (green, blue) = other.split_at_mut(plane);
        let w = self.columns.offsets.len() - 1;
        let h = self.rows.offsets.len() - 1;
        for y in first..first + count {
            let offset = (y - first) * side;
            let pad = offset + if y < h { w } else { 0 };
            red[pad..offset + side].fill(RED[255]);
            green[pad..offset + side].fill(GREEN[255]);
            blue[pad..offset + side].fill(BLUE[255]);
            if y >= h {
                continue;
            }
            let taps = self.rows.weights(y);
            for (x, pixel) in self.row.iter_mut().enumerate() {
                let (mut r, mut g, mut b) = (0.0, 0.0, 0.0);
                for &(sy, weight) in taps {
                    let i = (sy * width + x) * 3;
                    r += rgb[i] as f64 * weight;
                    g += rgb[i + 1] as f64 * weight;
                    b += rgb[i + 2] as f64 * weight;
                }
                *pixel = [r as f32, g as f32, b as f32];
            }
            for x in 0..w {
                let (mut r, mut g, mut b) = (0.0, 0.0, 0.0);
                for &(sx, weight) in self.columns.weights(x) {
                    let [cr, cg, cb] = self.row[sx];
                    r += cr as f64 * weight;
                    g += cg as f64 * weight;
                    b += cb as f64 * weight;
                }
                red[offset + x] = RED[r.round_ties_even() as u8 as usize];
                green[offset + x] = GREEN[g.round_ties_even() as u8 as usize];
                blue[offset + x] = BLUE[b.round_ties_even() as u8 as usize];
            }
        }
        self.band.as_ptr()
    }
}

/// The whole 3 x side x side tensor, built band by band. The app's native
/// engine compiles this file too (crates/engine) and calls this; Studio's
/// WASM build streams bands instead to keep its memory flat.
#[allow(dead_code)]
pub(crate) fn tensor(rgb: &[u8], width: usize, height: usize, side: usize) -> Option<Vec<f32>> {
    let mut resizer = Resizer::default();
    let area = side * side;
    let mut out = vec![0.0; 3 * area];
    for first in (0..side).step_by(MAX_ROWS) {
        let count = MAX_ROWS.min(side - first);
        if resizer
            .run(rgb, width, height, side, first, count)
            .is_null()
        {
            return None;
        }
        let plane = count * side;
        for c in 0..3 {
            let start = c * area + first * side;
            out[start..start + plane].copy_from_slice(&resizer.band[c * plane..(c + 1) * plane]);
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bands_preserve_rgb_rounding_padding_and_reuse() {
        let mut resizer = Resizer::default();
        let rgb = [0, 1, 2, 1, 2, 3];
        assert!(!resizer.run(&rgb, 2, 1, 1, 0, 1).is_null());
        assert_eq!(resizer.band, [RED[0], GREEN[2], BLUE[2]]);
        assert!(!resizer.run(&rgb, 2, 1, 2, 1, 1).is_null());
        assert_eq!(
            resizer.band,
            [
                RED[255], RED[255], GREEN[255], GREEN[255], BLUE[255], BLUE[255]
            ]
        );
        assert!(!resizer.run(&rgb, 2, 1, 2, 0, 1).is_null());
        assert_eq!(
            resizer.band,
            [RED[0], RED[1], GREEN[1], GREEN[2], BLUE[2], BLUE[3]]
        );
        assert!(resizer.run(&rgb, 2, 1, 2, 1, 2).is_null());
        assert!(resizer.run(&rgb, 2, 2, 2, 0, 2).is_null());
    }

    #[test]
    fn whole_tensor_matches_bands() {
        let (width, height, side) = (37, 53, 70);
        let rgb: Vec<u8> = (0..width * height * 3)
            .map(|i| (i * 7 % 251) as u8)
            .collect();
        let whole = tensor(&rgb, width, height, side).unwrap();
        let mut resizer = Resizer::default();
        let area = side * side;
        for first in [0, 32, 64] {
            let count = 32.min(side - first);
            assert!(
                !resizer
                    .run(&rgb, width, height, side, first, count)
                    .is_null()
            );
            let plane = count * side;
            for c in 0..3 {
                assert_eq!(
                    &whole[c * area + first * side..][..plane],
                    &resizer.band[c * plane..][..plane]
                );
            }
        }
        assert!(tensor(&rgb, width, height + 1, side).is_none());
    }
}
