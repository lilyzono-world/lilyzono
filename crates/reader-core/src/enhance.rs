//! Image recovery bounds, raster header checks, tiling, bilateral/high-pass cleanup,
//! and embedded 2x super-resolution neural predictor (`reader-enhance-pixels.ts` + `reader-enhance-model.ts`).

pub const MAX_SOURCE_BYTES: usize = 32 * 1024 * 1024;
pub const MAX_SIDE: usize = 16384;
pub const MAX_PIXELS: usize = 16 * 1024 * 1024;
pub const STRIP_PIXELS: usize = 256 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RecoverySettings {
    pub scale: u32,
    pub denoise: bool,
    pub sharpen: bool,
    pub tones: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RecoveryStrip {
    pub start: usize,
    pub height: usize,
    pub skip: usize,
    pub rows: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HeaderError {
    Range,
    InvalidImage,
    UnsupportedHeader,
}

// Embedded 2x luminance super-resolution network weights (from reader-enhance-model.ts).
const FIRST: [f32; 96] = [
    -0.620014, -0.771012, 0.215803, -0.537437, 0.699414, -0.089021, 0.429962, 0.233854, -0.815845,
    -0.829663, -0.027122, -0.731849, -0.811458, -0.084032, -1.009668, -0.41161, 0.307163,
    -0.047754, -0.033746, -0.478728, 1.33033, 0.238719, -0.098648, -0.186571, -0.369924, 0.805284,
    -0.076101, 0.611, -0.845987, -0.085592, -0.474773, 0.349909, 0.157315, -0.555626, -0.698731,
    0.019145, 0.217103, 0.728296, 0.417736, 0.014038, -0.152931, -0.277128, -0.570755, 0.653784,
    -0.525396, 0.392717, 0.542784, -0.042798, 0.022844, 0.357248, 0.246489, 0.426866, 1.162777,
    -0.020067, 0.075868, -0.580875, 0.368302, -1.736657, 0.316067, -0.168887, -0.10376, -0.176593,
    0.359863, -0.161414, 0.569361, 0.562143, 0.220261, 0.468578, -0.443585, -0.227417, -0.521656,
    -0.477569, -0.223983, -0.424995, 0.103945, 0.136812, -0.657424, 0.097024, -0.645348, -0.259317,
    -1.73057, 0.045451, 0.035156, -0.205378, -0.15543, 0.037085, -0.058071, 0.112937, 0.190408,
    -0.308877, 0.181142, -0.520355, -0.254597, -0.365993, -0.99709, -0.942636,
];

const SECOND: [f32; 96] = [
    -0.223561, -0.368708, -0.309086, -0.458915, -0.340187, -0.387435, 0.038232, -0.181047,
    0.020875, -0.236216, -0.477172, -0.440153, 0.211879, -0.106228, -0.398349, 0.431951, -0.33401,
    0.366436, 0.262008, 0.315733, -0.610037, -0.993564, 0.078045, -0.264856, -0.522766, -0.712645,
    0.725324, 0.644547, -0.80446, -1.011445, -0.322165, 0.59821, -0.126276, -0.11211, 0.754439,
    0.563784, -0.385869, -0.345598, 0.599269, 0.674832, 0.37365, -0.434463, -0.440086, 0.838411,
    -1.47535, 0.009772, 0.713859, -0.168749, -0.469043, -0.135996, -0.225201, -0.494256, -0.178805,
    -0.238677, 0.13369, 0.412211, -0.18754, 0.187529, -0.241616, -0.412706, 0.018589, 0.412449,
    -0.159609, -0.164115, 0.261734, -0.607025, -0.585564, 0.342363, -0.028818, -0.104964, 0.063951,
    -0.963662, 0.336092, 0.007744, -0.287266, 0.543645, -0.107498, -0.011255, -0.009646, 0.453089,
    -0.055354, -0.006971, 0.141125, -0.67637, -0.605279, -0.651757, 0.37663, 0.520504, 0.158749,
    -0.070217, -0.284248, 0.633952, -0.039718, 0.227693, 0.664482, 0.353742,
];

const LAST: [f32; 32] = [
    -0.324523, -0.876135, 0.00956, -0.887998, 0.920082, 0.268999, 0.53728, 0.643646, 0.540762,
    0.000374, 1.023148, -0.026375, -0.140741, 0.37651, -0.227253, -0.627811, 0.167609, 0.743375,
    -1.022742, -0.03331, -0.439841, 0.36053, -0.363374, 0.746594, -0.518163, 0.13416, -0.008841,
    0.947345, 0.089844, -1.002268, 0.050969, -0.764334,
];

#[inline]
fn dense_layer(x: &[f32], weights: &[f32], out: &mut [f32], relu: bool) {
    let mut k = 0usize;
    for slot in out.iter_mut() {
        // JS Float32Array reads promote to f64 for `sum += x[i] * weights[k++]`,
        // then round back to f32 only when storing into `out[j]`.
        let mut sum = 0.0f64;
        for &xi in x {
            sum += (xi as f64) * (weights[k] as f64);
            k += 1;
        }
        *slot = (if relu { sum.max(0.0) } else { sum }) as f32;
    }
}

/// 3x3 patch minus centre -> four subpixel differences in raster order.
pub fn predict_subpixels(patch: &[f32; 8]) -> [f32; 4] {
    let mut a = [0.0f32; 12];
    let mut b = [0.0f32; 8];
    let mut out = [0.0f32; 4];
    dense_layer(patch, &FIRST, &mut a, true);
    dense_layer(&a, &SECOND, &mut b, true);
    dense_layer(&b, &LAST, &mut out, false);
    // Match TS: `(out[0] + out[1] + out[2] + out[3]) / 4` in f64, then subtract in f32 store.
    let mean = (out[0] as f64 + out[1] as f64 + out[2] as f64 + out[3] as f64) / 4.0;
    for slot in &mut out {
        *slot = (*slot as f64 - mean) as f32;
    }
    out
}

pub fn fits_recovery(width: f64, height: f64, scale: f64) -> bool {
    (scale == 1.0 || scale == 2.0 || scale == 4.0)
        && width.is_finite()
        && width.fract() == 0.0
        && width > 0.0
        && width * scale <= MAX_SIDE as f64
        && height.is_finite()
        && height.fract() == 0.0
        && height > 0.0
        && height * scale <= MAX_SIDE as f64
        && width * height * scale * scale <= MAX_PIXELS as f64
}

#[inline]
fn u32_be(bytes: &[u8], off: usize) -> Option<u32> {
    Some(u32::from_be_bytes(
        bytes.get(off..off + 4)?.try_into().ok()?,
    ))
}

#[inline]
fn u16_be(bytes: &[u8], off: usize) -> Option<u16> {
    Some(u16::from_be_bytes(
        bytes.get(off..off + 2)?.try_into().ok()?,
    ))
}

#[inline]
fn u32_le(bytes: &[u8], off: usize) -> Option<u32> {
    Some(u32::from_le_bytes(
        bytes.get(off..off + 4)?.try_into().ok()?,
    ))
}

#[inline]
fn u16_le(bytes: &[u8], off: usize) -> Option<u16> {
    Some(u16::from_le_bytes(
        bytes.get(off..off + 2)?.try_into().ok()?,
    ))
}

/// Rejects oversized common raster headers before decoding.
pub fn check_recovery_header(bytes: &[u8], total_size: usize) -> Result<(), HeaderError> {
    if total_size == 0 || total_size > MAX_SOURCE_BYTES {
        return Err(HeaderError::Range);
    }
    if bytes.len() < 12 {
        return Err(HeaderError::InvalidImage);
    }
    let check = |w: u32, h: u32| -> Result<(), HeaderError> {
        if fits_recovery(w as f64, h as f64, 1.0) {
            Ok(())
        } else {
            Err(HeaderError::Range)
        }
    };
    let tag = u32_be(bytes, 0).ok_or(HeaderError::InvalidImage)?;
    if tag == 0x8950_4e47 {
        let w = u32_be(bytes, 16).ok_or(HeaderError::Range)?;
        let h = u32_be(bytes, 20).ok_or(HeaderError::Range)?;
        return check(w, h);
    }
    if (tag >> 8) == 0x474946 {
        let w = u16_le(bytes, 6).ok_or(HeaderError::Range)? as u32;
        let h = u16_le(bytes, 8).ok_or(HeaderError::Range)? as u32;
        return check(w, h);
    }
    if (tag >> 16) == 0xffd8 {
        let mut pos = 2usize;
        while pos + 9 < bytes.len() && bytes[pos] == 255 {
            pos += 1;
            let marker = bytes[pos];
            if marker == 255 {
                continue;
            }
            if (0xc0..=0xcf).contains(&marker) && ![0xc4u8, 0xc8, 0xcc].contains(&marker) {
                let w = u16_be(bytes, pos + 6).ok_or(HeaderError::Range)? as u32;
                let h = u16_be(bytes, pos + 4).ok_or(HeaderError::Range)? as u32;
                return check(w, h);
            }
            if marker == 0xda {
                break;
            }
            let seg_len = u16_be(bytes, pos + 1).ok_or(HeaderError::Range)? as usize;
            pos += 1 + seg_len;
        }
    }
    if tag == 0x5249_4646 && u32_be(bytes, 8) == Some(0x5745_4250) {
        let chunk = u32_be(bytes, 12).ok_or(HeaderError::Range)?;
        if chunk == 0x5650_3858 {
            let w = 1 + (u32_le(bytes, 23).ok_or(HeaderError::Range)? >> 8);
            let h = 1 + (u32_le(bytes, 26).ok_or(HeaderError::Range)? >> 8);
            return check(w, h);
        }
        if chunk == 0x5650_384c {
            let size = u32_le(bytes, 21).ok_or(HeaderError::Range)?;
            return check(1 + (size & 16383), 1 + ((size >> 14) & 16383));
        }
        if chunk == 0x5650_3820 {
            let w = u16_le(bytes, 26).ok_or(HeaderError::Range)? & 16383;
            let h = u16_le(bytes, 28).ok_or(HeaderError::Range)? & 16383;
            return check(w as u32, h as u32);
        }
    }
    if u32_be(bytes, 4) == Some(0x6674_7970) {
        let mut found = false;
        let mut i = 8usize;
        while i + 16 <= bytes.len() {
            if u32_be(bytes, i) == Some(0x6973_7065) && u32_be(bytes, i - 4) == Some(20) {
                let w = u32_be(bytes, i + 8).ok_or(HeaderError::Range)?;
                let h = u32_be(bytes, i + 12).ok_or(HeaderError::Range)?;
                check(w, h)?;
                found = true;
            }
            i += 1;
        }
        if found {
            return Ok(());
        }
    }
    Err(HeaderError::UnsupportedHeader)
}

pub fn recovery_strips(width: usize, height: usize, scale: u32) -> Option<Vec<RecoveryStrip>> {
    if !fits_recovery(width as f64, height as f64, scale as f64) {
        return None;
    }
    let s = scale as usize;
    let step = (STRIP_PIXELS / (width * s * s)).max(1);
    let mut strips = Vec::new();
    let mut y = 0usize;
    while y < height {
        let rows = step.min(height - y);
        let start = y.saturating_sub(3);
        let end = (y + rows + 3).min(height);
        strips.push(RecoveryStrip {
            start,
            height: end - start,
            skip: y - start,
            rows,
        });
        y += step;
    }
    Some(strips)
}

#[inline]
fn luma(data: &[u8], i: usize) -> f64 {
    (77.0 * data[i] as f64 + 150.0 * data[i + 1] as f64 + 29.0 * data[i + 2] as f64) / 256.0
}

const CORNERS: [usize; 4] = [0, 2, 5, 7];

#[inline]
fn screened(p: &[f32; 8]) -> bool {
    let mut count = 0usize;
    for (i, &corner) in CORNERS.iter().enumerate() {
        let a = p[if (i & 1) != 0 { 4 } else { 3 }] as f64;
        let b = p[if (i & 2) != 0 { 6 } else { 1 }] as f64;
        let d = p[corner] as f64;
        let sum_abs = (a + b).abs();
        if a * b > 100.0 && (a - b).abs() < sum_abs * 0.42 && d.abs() < sum_abs * 0.28 {
            count += 1;
        }
    }
    count >= 2
}

/// Matches JS `Uint8ClampedArray` write (`ToUint8Clamp`: round half to even, clamp `[0, 255]`).
#[inline]
fn clamp_u8_js(v: f64) -> u8 {
    if v.is_nan() || v <= 0.0 {
        0
    } else if v >= 255.0 {
        255
    } else {
        v.round_ties_even() as u8
    }
}

fn pass(data: &[u8], width: usize, height: usize, opts: RecoverySettings, up: bool) -> Vec<u8> {
    let mut out = vec![0u8; data.len() * if up { 4 } else { 1 }];
    let stride = (width * 4) as isize;
    let mut patch = [0.0f32; 8];
    let mut neighbours = [0usize; 8];

    for y in 0..height {
        let top = if y > 0 { -stride } else { 0 };
        let bottom = if y + 1 < height { stride } else { 0 };
        for x in 0..width {
            let i = y * (width * 4) + 4 * x;
            let ii = i as isize;
            let left = if x > 0 { -4isize } else { 0 };
            let right = if x + 1 < width { 4isize } else { 0 };
            neighbours[0] = (ii + top + left) as usize;
            neighbours[1] = (ii + top) as usize;
            neighbours[2] = (ii + top + right) as usize;
            neighbours[3] = (ii + left) as usize;
            neighbours[4] = (ii + right) as usize;
            neighbours[5] = (ii + bottom + left) as usize;
            neighbours[6] = (ii + bottom) as usize;
            neighbours[7] = (ii + bottom + right) as usize;

            let centre = luma(data, i);
            let mut opaque = data[i + 3] == 255;
            let mut low = 0.0f64;
            let mut high = 0.0f64;
            for k in 0..8 {
                let pos = neighbours[k];
                if data[pos + 3] != 255 {
                    opaque = false;
                }
                let stored = (luma(data, pos) - centre) as f32;
                patch[k] = stored;
                let d = stored as f64;
                low = low.min(d);
                high = high.max(d);
            }
            let protect = !opaque || (opts.tones && screened(&patch));
            if up {
                let residual = if protect || low == high {
                    None
                } else {
                    Some(predict_subpixels(&patch))
                };
                for (p, &c) in CORNERS.iter().enumerate() {
                    let dest = 4 * ((y * 2 + (p >> 1)) * width * 2 + x * 2 + (p & 1));
                    let a = if (p & 1) != 0 { 4 } else { 3 };
                    let b = if (p & 2) != 0 { 6 } else { 1 };
                    let delta = if let Some(res) = residual {
                        high.min(low.max(res[p] as f64))
                            - (3.0 * patch[a] as f64 + 3.0 * patch[b] as f64 + patch[c] as f64)
                                / 16.0
                    } else {
                        0.0
                    };
                    for ch in 0..3 {
                        out[dest + ch] = if protect {
                            data[i + ch]
                        } else {
                            let val = delta
                                + (9.0 * data[i + ch] as f64
                                    + 3.0 * data[neighbours[a] + ch] as f64
                                    + 3.0 * data[neighbours[b] + ch] as f64
                                    + data[neighbours[c] + ch] as f64)
                                    / 16.0;
                            clamp_u8_js(val)
                        };
                    }
                    out[dest + 3] = data[i + 3];
                }
                continue;
            }

            let mut r = 0.0f64;
            let mut g = 0.0f64;
            let mut b = 0.0f64;
            let mut weight = 2.0f64;
            if opts.denoise && !protect {
                for &j in &neighbours {
                    let dr = data[j] as f64 - data[i] as f64;
                    let dg = data[j + 1] as f64 - data[i + 1] as f64;
                    let db = data[j + 2] as f64 - data[i + 2] as f64;
                    let w = (1.0 - (dr * dr + dg * dg + db * db) / (3.0 * 30.0 * 30.0)).max(0.0);
                    r += dr * w;
                    g += dg * w;
                    b += db * w;
                    weight += w;
                }
            }
            let line = if opts.sharpen && !protect && high - low > 38.0 {
                let raw =
                    -0.14 * (patch[1] as f64 + patch[3] as f64 + patch[4] as f64 + patch[6] as f64);
                raw.clamp(-26.0, 26.0)
            } else {
                0.0
            };
            out[i] = clamp_u8_js(data[i] as f64 + r / weight + line);
            out[i + 1] = clamp_u8_js(data[i + 1] as f64 + g / weight + line);
            out[i + 2] = clamp_u8_js(data[i + 2] as f64 + b / weight + line);
            out[i + 3] = data[i + 3];
        }
    }
    out
}

pub fn recover_strip(
    source: &[u8],
    width: usize,
    height: usize,
    opts: RecoverySettings,
) -> Option<Vec<u8>> {
    if !fits_recovery(width as f64, height as f64, opts.scale as f64)
        || source.len() != width * height * 4
    {
        return None;
    }
    let mut data = if opts.denoise || opts.sharpen {
        pass(source, width, height, opts, false)
    } else {
        source.to_vec()
    };
    let mut scale = 1u32;
    while scale < opts.scale {
        data = pass(
            &data,
            width * scale as usize,
            height * scale as usize,
            opts,
            true,
        );
        scale *= 2;
    }
    Some(data)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn gray(values: &[u8]) -> Vec<u8> {
        values.iter().flat_map(|&v| [v, v, v, 255]).collect()
    }

    #[test]
    fn recovery_bounds_and_headers() {
        assert!(fits_recovery(1024.0, 1024.0, 4.0));
        for (w, h, s) in [
            (1025.0, 1024.0, 4.0),
            (100.0, 8193.0, 2.0),
            (1.0, 0.0, 1.0),
            (f64::NAN, 1.0, 1.0),
            (4.0, 4.0, 3.0),
        ] {
            assert!(!fits_recovery(w, h, s));
        }
        assert_eq!(
            check_recovery_header(&[], 33 * 1024 * 1024),
            Err(HeaderError::Range)
        );
        let mut png = vec![0u8; 24];
        png[0..4].copy_from_slice(&0x8950_4e47u32.to_be_bytes());
        png[16..20].copy_from_slice(&5000u32.to_be_bytes());
        png[20..24].copy_from_slice(&5000u32.to_be_bytes());
        assert_eq!(check_recovery_header(&png, 24), Err(HeaderError::Range));
        assert_eq!(
            check_recovery_header(b"<svg>invalid</svg>", 18),
            Err(HeaderError::UnsupportedHeader)
        );
    }

    #[test]
    fn cleanup_and_upscale_preserve_tones_and_strip_joins() {
        let defaults = RecoverySettings {
            scale: 1,
            denoise: true,
            sharpen: true,
            tones: true,
        };
        let noisy = gray(&[127, 127, 127, 127, 142, 127, 127, 127, 127]);
        let cleaned = recover_strip(&noisy, 3, 3, defaults).unwrap();
        assert!(cleaned[16] < 134 && cleaned[16] >= 127);

        let w = 64usize;
        let h = 269usize;
        let opts = RecoverySettings {
            scale: 4,
            ..defaults
        };
        let src = gray(
            &(0..(w * h))
                .map(|i| ((i * 7 + (i % 23) * 53) % 256) as u8)
                .collect::<Vec<_>>(),
        );
        let strips = recovery_strips(w, h, 4).unwrap();
        assert!(strips.len() > 1);
        let full = recover_strip(&src, w, h, opts).unwrap();
        let mut joined = vec![0u8; full.len()];
        let pitch = w * 4 * 16;
        for strip in strips {
            let sub = &src[strip.start * w * 4..(strip.start + strip.height) * w * 4];
            let out = recover_strip(sub, w, strip.height, opts).unwrap();
            joined[(strip.start + strip.skip) * pitch
                ..(strip.start + strip.skip + strip.rows) * pitch]
                .copy_from_slice(&out[strip.skip * pitch..(strip.skip + strip.rows) * pitch]);
        }
        assert_eq!(joined, full);
    }
}
