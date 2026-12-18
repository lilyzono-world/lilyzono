//! Full-page and two-page spread border detection (`reader-fit.ts`).

use serde::Serialize;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct PageCrop {
    pub x: usize,
    pub y: usize,
    pub width: usize,
    pub height: usize,
}

/// Traces background gutters on both sides of the page while ignoring sparse arrows.
pub fn detect_page_crop(data: &[u8], w: usize, h: usize) -> Option<PageCrop> {
    if w < 100 || h < 80 || data.len() != w * h * 4 {
        return None;
    }
    let wf = w as f64;
    let hf = h as f64;
    let ref_idx = 4 * (((hf * 0.34).floor() as usize) * w + ((wf * 0.08).floor() as usize));
    if data[ref_idx + 3] != 255 {
        return None;
    }
    let ref_r = data[ref_idx] as i32;
    let ref_g = data[ref_idx + 1] as i32;
    let ref_b = data[ref_idx + 2] as i32;

    let normal = 22i32;
    let mut tolerance = normal;
    let background = |x: usize, y: usize, limit: i32| -> bool {
        let i = 4 * (y * w + x);
        data[i + 3] == 255
            && (data[i] as i32 - ref_r).abs() <= limit
            && (data[i + 1] as i32 - ref_g).abs() <= limit
            && (data[i + 2] as i32 - ref_b).abs() <= limit
    };

    let side = (wf * 0.06).floor() as usize;
    let gutter_matches = |y: usize, limit: i32| -> usize {
        let mut matching = 0usize;
        for i in 0..12usize {
            let x = side + ((wf * (i as f64) / 300.0).floor() as usize);
            if background(x, y, limit) {
                matching += 1;
            }
            if background(w - x - 1, y, limit) {
                matching += 1;
            }
        }
        matching
    };

    if ref_r.max(ref_g).max(ref_b) <= 32 {
        let mut flat = 0usize;
        for i in 5..15usize {
            flat += gutter_matches((hf * (i as f64) / 20.0).floor() as usize, 4);
        }
        if (flat as f64) >= 24.0 * 10.0 * 0.9 {
            tolerance = 7;
        }
    }

    let gutter_row = |y: usize| -> bool { gutter_matches(y, tolerance) >= 15 };
    let bar = |bottom: bool| -> Option<usize> {
        let mut i = 0usize;
        while (i as f64) < hf * 0.24 {
            let y = if bottom { h - 1 - i } else { i };
            let y1 = if bottom { y.wrapping_sub(1) } else { y + 1 };
            let y2 = if bottom { y.wrapping_sub(2) } else { y + 2 };
            if y1 < h && y2 < h && gutter_row(y) && gutter_row(y1) && gutter_row(y2) {
                return Some(i);
            }
            i += 1;
        }
        None
    };

    let top = bar(false)?;
    let bottom = bar(true)?;
    if ((top + bottom) as f64) > hf * 0.35 {
        return None;
    }
    let last = h - bottom;
    let span = (last - top) as f64;

    let edge = |right: bool| -> usize {
        let mut offset = side;
        while (offset as f64) < wf * 0.42 {
            let x = if right { w - 1 - offset } else { offset };
            let mut different = 0usize;
            for y in top..last {
                if !background(x, y, tolerance) {
                    different += 1;
                }
            }
            let fraction = (different as f64) / span;
            if fraction < 0.15 {
                offset += 1;
                continue;
            }
            if fraction < 0.55 {
                let mut inside = 0usize;
                let probe_x = if right { x - 2 } else { x + 2 };
                for y in top..last {
                    if !background(probe_x, y, tolerance) {
                        inside += 1;
                    }
                }
                if (inside as f64) < 0.65 * span {
                    return 0;
                }
            }
            return offset;
        }
        0
    };

    let left = edge(false);
    let right = edge(true);
    if (left.min(right) as f64) < wf * 0.1 || (left.abs_diff(right) as f64) > wf * 0.06 {
        return None;
    }
    let width = w - left - right;
    let height = last - top;

    if tolerance < normal {
        let mut contrast = 0usize;
        for j in 0..16usize {
            let y = top + (((j as f64) + 0.5) * (height as f64) / 16.0).floor() as usize;
            for i in 0..16usize {
                let x = left + (((i as f64) + 0.5) * (width as f64) / 16.0).floor() as usize;
                if !background(x, y, normal) {
                    contrast += 1;
                }
            }
        }
        if (contrast as f64) < 16.0 * 16.0 * 0.05 {
            return None;
        }
    }

    Some(PageCrop {
        x: left,
        y: top,
        width,
        height,
    })
}

/// Rounds outward in original image coordinates (`pageCrop` wrapper math).
pub fn scale_page_crop(
    crop: PageCrop,
    src_w: usize,
    src_h: usize,
    sample_w: usize,
    sample_h: usize,
) -> PageCrop {
    let x = ((crop.x as f64) * (src_w as f64) / (sample_w as f64)).floor() as usize;
    let y = ((crop.y as f64) * (src_h as f64) / (sample_h as f64)).floor() as usize;
    let right =
        (((crop.x + crop.width) as f64) * (src_w as f64) / (sample_w as f64)).ceil() as usize;
    let bottom =
        (((crop.y + crop.height) as f64) * (src_h as f64) / (sample_h as f64)).ceil() as usize;
    PageCrop {
        x,
        y,
        width: right.saturating_sub(x),
        height: bottom.saturating_sub(y),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_spread_crop_and_ignores_arrows() {
        let w = 1000usize;
        let h = 450usize;
        let mut data = vec![0u8; w * h * 4];
        for y in 0..h {
            for x in 0..w {
                let i = (y * w + x) * 4;
                let bar = !(36..395).contains(&y);
                let arrow = (201..234).contains(&y) && !(85..=915).contains(&x);
                let in_page = (245..755).contains(&x);
                let gutter = x > 495 && x < 505;
                let v = if bar || arrow || (in_page && !gutter) {
                    245
                } else {
                    67
                };
                data[i] = v;
                data[i + 1] = v;
                data[i + 2] = v;
                data[i + 3] = 255;
            }
        }
        assert_eq!(
            detect_page_crop(&data, w, h),
            Some(PageCrop {
                x: 245,
                y: 36,
                width: 510,
                height: 359
            })
        );
    }
}
