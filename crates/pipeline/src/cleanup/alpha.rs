//! Square dilation and erosion of an RGBA mask's alpha channel. Colour
//! channels are copied unchanged. The radius is rounded and kept to 0..=12.

use super::js_round;

fn radius(value: f64) -> usize {
    let r = js_round(value).clamp(0.0, 12.0);
    if r.is_nan() { 0 } else { r as usize }
}

/// Grows the mask by `radius` pixels in every direction.
pub fn dilate(rgba: &[u8], width: usize, height: usize, radius_px: f64) -> Vec<u8> {
    let r = radius(radius_px);
    if r == 0 || width == 0 || height == 0 {
        return rgba.to_vec();
    }
    let mut horizontal = vec![0u8; width * height];
    for y in 0..height {
        let row = y * width;
        for x in 0..width {
            let mut max = 0;
            for kx in x.saturating_sub(r)..=(x + r).min(width - 1) {
                let a = rgba[(row + kx) * 4 + 3];
                if a > max {
                    max = a;
                    if max == 255 {
                        break;
                    }
                }
            }
            horizontal[row + x] = max;
        }
    }
    let mut out = rgba.to_vec();
    for y in 0..height {
        let (y0, y1) = (y.saturating_sub(r), (y + r).min(height - 1));
        for x in 0..width {
            let mut max = 0;
            for ky in y0..=y1 {
                let a = horizontal[ky * width + x];
                if a > max {
                    max = a;
                    if max == 255 {
                        break;
                    }
                }
            }
            out[(y * width + x) * 4 + 3] = max;
        }
    }
    out
}

/// Shrinks the mask by `radius` pixels. Pixels within `radius` of the image
/// edge become transparent.
pub fn erode(rgba: &[u8], width: usize, height: usize, radius_px: f64) -> Vec<u8> {
    let r = radius(radius_px);
    if r == 0 || width == 0 || height == 0 {
        return rgba.to_vec();
    }
    let mut horizontal = vec![0u8; width * height];
    for y in 0..height {
        let row = y * width;
        for x in 0..width {
            let mut min = if x < r || x + r >= width { 0 } else { 255 };
            for kx in x.saturating_sub(r)..=(x + r).min(width - 1) {
                if min == 0 {
                    break;
                }
                min = min.min(rgba[(row + kx) * 4 + 3]);
            }
            horizontal[row + x] = min;
        }
    }
    let mut out = rgba.to_vec();
    for y in 0..height {
        let (y0, y1) = (y.saturating_sub(r), (y + r).min(height - 1));
        for x in 0..width {
            let mut min = if y < r || y + r >= height { 0 } else { 255 };
            for ky in y0..=y1 {
                if min == 0 {
                    break;
                }
                min = min.min(horizontal[ky * width + x]);
            }
            out[(y * width + x) * 4 + 3] = min;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::{dilate, erode};

    fn alpha(rgba: &[u8]) -> Vec<u8> {
        rgba.as_chunks::<4>().0.iter().map(|p| p[3]).collect()
    }

    #[test]
    fn dilation_grows_by_the_radius_and_keeps_colour() {
        let (w, h) = (9, 9);
        let mut src = vec![0u8; w * h * 4];
        src[(4 * w + 4) * 4..(4 * w + 4) * 4 + 4].copy_from_slice(&[239, 68, 68, 255]);
        let one = alpha(&dilate(&src, w, h, 1.0));
        assert_eq!(one.iter().filter(|&&a| a == 255).count(), 9);
        let two = dilate(&src, w, h, 2.0);
        assert_eq!(alpha(&two).iter().filter(|&&a| a == 255).count(), 25);
        assert_eq!(&two[(4 * w + 4) * 4..(4 * w + 4) * 4 + 3], &[239, 68, 68]);
        assert_eq!(
            two[(2 * w + 2) * 4],
            0,
            "colour of grown pixels is not invented"
        );
        assert_eq!(dilate(&src, w, h, 0.0), src);
    }

    #[test]
    fn dilation_keeps_partial_alpha() {
        let mut src = vec![0u8; 80 * 20 * 4];
        src[3] = 1;
        src[7] = 127;
        assert_eq!(dilate(&src, 80, 20, 3.0)[11], 127);
    }

    #[test]
    fn erosion_shrinks_and_clears_the_edges() {
        let (w, h) = (8, 8);
        let mut src = vec![0u8; w * h * 4];
        for y in 1..7 {
            for x in 1..7 {
                src[(y * w + x) * 4 + 3] = 255;
            }
        }
        let eroded = alpha(&erode(&src, w, h, 1.0));
        let kept: Vec<_> = (0..w * h).filter(|&i| eroded[i] == 255).collect();
        assert_eq!(kept.len(), 16);
        assert!(
            kept.iter()
                .all(|&i| (2..6).contains(&(i % w)) && (2..6).contains(&(i / w)))
        );
        let full = vec![255u8; w * h * 4];
        let edge = alpha(&erode(&full, w, h, 1.0));
        assert_eq!(edge[0], 0);
        assert_eq!(edge[w + 1], 255);
    }
}
