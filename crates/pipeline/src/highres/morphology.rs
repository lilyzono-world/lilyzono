//! Deterministic grayscale morphology for the raw-WASM HighRes mask port.
//! Binary square kernels use separable windows; Euclidean dilation uses disks.
use image::{GrayImage, ImageBuffer, Luma};

pub enum Norm {
    LInf,
    L2,
}
pub enum Connectivity {
    Four,
    Eight,
}

fn square(image: &GrayImage, radius: u8, erode: bool) -> GrayImage {
    let (w, h) = (image.width() as usize, image.height() as usize);
    if w == 0 || h == 0 {
        return image.clone();
    }
    let r = radius as isize;
    let outside = if erode { 1 } else { 0 };
    let mut horizontal = vec![0u8; w * h];
    let mut result = GrayImage::new(w as u32, h as u32);
    for y in 0..h {
        let at = |x: isize| {
            if x < 0 || x >= w as isize {
                outside
            } else {
                i32::from(image.as_raw()[y * w + x as usize] != 0)
            }
        };
        let mut count: i32 = (-r..=r).map(&at).sum();
        for x in 0..w {
            horizontal[y * w + x] = if if erode {
                count == (2 * r + 1) as i32
            } else {
                count > 0
            } {
                255
            } else {
                0
            };
            count += at(x as isize + r + 1) - at(x as isize - r);
        }
    }
    for x in 0..w {
        let at = |y: isize| {
            if y < 0 || y >= h as isize {
                outside
            } else {
                i32::from(horizontal[y as usize * w + x] != 0)
            }
        };
        let mut count: i32 = (-r..=r).map(&at).sum();
        for y in 0..h {
            result.as_mut()[y * w + x] = if if erode {
                count == (2 * r + 1) as i32
            } else {
                count > 0
            } {
                255
            } else {
                0
            };
            count += at(y as isize + r + 1) - at(y as isize - r);
        }
    }
    result
}
pub fn dilate(image: &GrayImage, norm: Norm, radius: u8) -> GrayImage {
    if matches!(norm, Norm::LInf) {
        return square(image, radius, false);
    }
    let mut result = image.clone();
    let r = i32::from(radius);
    for (x, y, pixel) in image.enumerate_pixels().filter(|(_, _, p)| p.0[0] != 0) {
        let _ = pixel;
        for dy in -r..=r {
            for dx in -r..=r {
                let (xx, yy) = (x as i32 + dx, y as i32 + dy);
                if dx * dx + dy * dy <= r * r
                    && xx >= 0
                    && yy >= 0
                    && xx < image.width() as i32
                    && yy < image.height() as i32
                {
                    result.put_pixel(xx as u32, yy as u32, Luma([255]));
                }
            }
        }
    }
    result
}
pub fn close(image: &GrayImage, _norm: Norm, radius: u8) -> GrayImage {
    square(&square(image, radius, false), radius, true)
}

pub fn connected_components(
    image: &GrayImage,
    connectivity: Connectivity,
    background: Luma<u8>,
) -> ImageBuffer<Luma<u32>, Vec<u32>> {
    let (w, h) = (image.width() as usize, image.height() as usize);
    let mut result = ImageBuffer::new(w as u32, h as u32);
    let mut label = 0;
    let mut stack = Vec::new();
    for y in 0..h {
        for x in 0..w {
            let at = y * w + x;
            if image.as_raw()[at] == background.0[0] || result.as_raw()[at] != 0 {
                continue;
            }
            label += 1;
            result.as_mut()[at] = label;
            stack.push(at);
            while let Some(at) = stack.pop() {
                let (x, y) = ((at % w) as i32, (at / w) as i32);
                for dy in -1i32..=1 {
                    for dx in -1i32..=1 {
                        if (dx == 0 && dy == 0)
                            || (matches!(connectivity, Connectivity::Four)
                                && dx.abs() + dy.abs() != 1)
                        {
                            continue;
                        }
                        let (xx, yy) = (x + dx, y + dy);
                        if xx < 0 || yy < 0 || xx >= w as i32 || yy >= h as i32 {
                            continue;
                        }
                        let next = yy as usize * w + xx as usize;
                        if result.as_raw()[next] == 0 && image.as_raw()[next] == image.as_raw()[at]
                        {
                            result.as_mut()[next] = label;
                            stack.push(next);
                        }
                    }
                }
            }
        }
    }
    result
}
