#![allow(clippy::too_many_arguments)]

use lilyzono_reader::{
    bubble_geometry::{self, BubbleImageRect, BubblePoint, BubbleTapRegionRequest, RawBox},
    enhance::{self, HeaderError, RecoverySettings},
    fit, layer_pixels, qr, scan_matcher, scan_seams,
    video_crop::{self, Insets},
};
use std::cell::RefCell;

thread_local! {
    static JSON: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static U8_IN: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static U8_IN_B: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static U8_OUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static I32_IN: RefCell<Vec<i32>> = const { RefCell::new(Vec::new()) };
    static I32_OUT: RefCell<Vec<i32>> = const { RefCell::new(Vec::new()) };
    static F32_IN: RefCell<Vec<f32>> = const { RefCell::new(Vec::new()) };
    static F32_OUT: RefCell<Vec<f32>> = const { RefCell::new(Vec::new()) };
    static F64_IN: RefCell<Vec<f64>> = const { RefCell::new(Vec::new()) };
    static F64_OUT: RefCell<Vec<f64>> = const { RefCell::new(Vec::new()) };
}

#[unsafe(no_mangle)]
pub extern "C" fn reader_abi_version() -> u32 {
    lilyzono_reader::ABI_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn reader_u8_input(len: usize) -> *mut u8 {
    U8_IN.with_borrow_mut(|buf| {
        buf.resize(len, 0);
        buf.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn reader_u8_input_b(len: usize) -> *mut u8 {
    U8_IN_B.with_borrow_mut(|buf| {
        buf.resize(len, 0);
        buf.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn reader_u8_output() -> *const u8 {
    U8_OUT.with_borrow(|buf| buf.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn reader_i32_input(len: usize) -> *mut i32 {
    I32_IN.with_borrow_mut(|buf| {
        buf.resize(len, 0);
        buf.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn reader_i32_output() -> *const i32 {
    I32_OUT.with_borrow(|buf| buf.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn reader_f32_input(len: usize) -> *mut f32 {
    F32_IN.with_borrow_mut(|buf| {
        buf.resize(len, 0.0);
        buf.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn reader_f32_output() -> *const f32 {
    F32_OUT.with_borrow(|buf| buf.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn reader_f64_input(len: usize) -> *mut f64 {
    F64_IN.with_borrow_mut(|buf| {
        buf.resize(len, 0.0);
        buf.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn reader_f64_output() -> *const f64 {
    F64_OUT.with_borrow(|buf| buf.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn prepare_json(len: usize) -> *mut u8 {
    JSON.with_borrow_mut(|buffer| {
        buffer.resize(len, 0);
        buffer.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn json_pointer() -> *const u8 {
    JSON.with_borrow(|buffer| buffer.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn reader_json(operation: u32) -> usize {
    JSON.with_borrow_mut(|buffer| {
        let result: Option<serde_json::Value> = serde_json::from_slice::<serde_json::Value>(buffer)
            .ok()
            .and_then(|value| match operation {
                1 => {
                    let req: BubbleTapRegionRequest = serde_json::from_value(value).ok()?;
                    let hit =
                        bubble_geometry::bubble_tap_region(req.around, req.point, &req.regions);
                    serde_json::to_value(hit).ok()
                }
                _ => None,
            });
        if let Some(value) = result {
            buffer.clear();
            serde_json::to_writer(&mut *buffer, &value).expect("write into vector");
            buffer.len()
        } else {
            0
        }
    })
}

// ---- QR ----

#[unsafe(no_mangle)]
pub extern "C" fn qr_encode() -> usize {
    U8_IN.with_borrow(|input| {
        let Some(matrix) = qr::encode_qr_matrix(input) else {
            return 0;
        };
        let size = matrix.size;
        U8_OUT.with_borrow_mut(|out| {
            out.clear();
            out.extend(matrix.modules.into_iter().map(u8::from));
        });
        size
    })
}

// ---- Page Fit & Video Crop ----

#[unsafe(no_mangle)]
pub extern "C" fn page_crop_detect(w: usize, h: usize) -> u32 {
    U8_IN.with_borrow(|input| {
        let Some(crop) = fit::detect_page_crop(input, w, h) else {
            return 0;
        };
        I32_OUT.with_borrow_mut(|out| {
            out.clear();
            out.extend_from_slice(&[
                crop.x as i32,
                crop.y as i32,
                crop.width as i32,
                crop.height as i32,
            ]);
        });
        1
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn video_crop_measure(w: usize, h: usize) -> *const i32 {
    U8_IN.with_borrow(|input| {
        let edges = video_crop::measure_video_frame(input, w, h);
        I32_OUT.with_borrow_mut(|out| {
            out.clear();
            out.extend_from_slice(&[edges.left, edges.top, edges.right, edges.bottom]);
            out.as_ptr()
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn video_crop_vote(count: usize) -> u32 {
    I32_IN.with_borrow(|input| {
        if input.len() < count * 4 {
            return 0;
        }
        let samples: Vec<Insets> = input[..count * 4]
            .as_chunks::<4>()
            .0
            .iter()
            .map(|&[left, top, right, bottom]| Insets {
                left,
                top,
                right,
                bottom,
            })
            .collect();
        let Some(region) = video_crop::vote_video_crop(&samples) else {
            return 0;
        };
        I32_OUT.with_borrow_mut(|out| {
            out.clear();
            out.extend_from_slice(&[region.left, region.top, region.right, region.bottom]);
        });
        1
    })
}

// ---- Reader Enhance ----

#[unsafe(no_mangle)]
pub extern "C" fn enhance_fits(w: f64, h: f64, scale: f64) -> u32 {
    u32::from(enhance::fits_recovery(w, h, scale))
}

#[unsafe(no_mangle)]
pub extern "C" fn enhance_check_header(total_size: usize) -> u32 {
    U8_IN.with_borrow(
        |input| match enhance::check_recovery_header(input, total_size) {
            Ok(()) => 0,
            Err(HeaderError::Range) => 1,
            Err(HeaderError::InvalidImage) => 2,
            Err(HeaderError::UnsupportedHeader) => 3,
        },
    )
}

#[unsafe(no_mangle)]
pub extern "C" fn enhance_strips(w: usize, h: usize, scale: u32) -> usize {
    let Some(strips) = enhance::recovery_strips(w, h, scale) else {
        return 0;
    };
    let count = strips.len();
    I32_OUT.with_borrow_mut(|out| {
        out.clear();
        for s in strips {
            out.extend_from_slice(&[
                s.start as i32,
                s.height as i32,
                s.skip as i32,
                s.rows as i32,
            ]);
        }
    });
    count
}

#[unsafe(no_mangle)]
pub extern "C" fn enhance_recover(
    w: usize,
    h: usize,
    scale: u32,
    denoise: u32,
    sharpen: u32,
    tones: u32,
) -> usize {
    U8_IN.with_borrow(|input| {
        let opts = RecoverySettings {
            scale,
            denoise: denoise != 0,
            sharpen: sharpen != 0,
            tones: tones != 0,
        };
        let Some(result) = enhance::recover_strip(input, w, h, opts) else {
            return 0;
        };
        let len = result.len();
        U8_OUT.with_borrow_mut(|out| *out = result);
        len
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn enhance_predict() -> *const f32 {
    F32_IN.with_borrow(|input| {
        let mut patch = [0.0f32; 8];
        if input.len() >= 8 {
            patch.copy_from_slice(&input[..8]);
        }
        let pred = enhance::predict_subpixels(&patch);
        F32_OUT.with_borrow_mut(|out| {
            out.clear();
            out.extend_from_slice(&pred);
            out.as_ptr()
        })
    })
}

// ---- Chapter Scan Matcher & Seams ----

#[unsafe(no_mangle)]
pub extern "C" fn scan_is_empty() -> u32 {
    U8_IN.with_borrow(|a| u32::from(scan_matcher::is_empty_scan(a)))
}

#[unsafe(no_mangle)]
pub extern "C" fn scan_same() -> u32 {
    U8_IN.with_borrow(|a| U8_IN_B.with_borrow(|b| u32::from(scan_matcher::same_scan(a, b))))
}

#[unsafe(no_mangle)]
pub extern "C" fn scan_sharpness() -> f64 {
    U8_IN.with_borrow(|a| scan_matcher::scan_sharpness(a))
}

#[unsafe(no_mangle)]
pub extern "C" fn scan_overlap() -> usize {
    U8_IN.with_borrow(|a| U8_IN_B.with_borrow(|b| scan_matcher::scan_overlap(a, b)))
}

#[unsafe(no_mangle)]
pub extern "C" fn seam_precise_overlap(estimate: usize) -> usize {
    U8_IN.with_borrow(|a| U8_IN_B.with_borrow(|b| scan_seams::precise_overlap(a, b, estimate)))
}

#[unsafe(no_mangle)]
pub extern "C" fn seam_row_costs() -> usize {
    U8_IN.with_borrow(|rows| {
        let costs = scan_seams::row_costs(rows);
        let len = costs.len();
        F32_OUT.with_borrow_mut(|out| *out = costs);
        len
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn seam_strip_break() -> usize {
    F32_IN.with_borrow(|cost| scan_seams::strip_break(cost))
}

// ---- Bubble Geometry ----

#[unsafe(no_mangle)]
pub extern "C" fn bubble_image_rect_calc(
    bl: f64,
    bt: f64,
    bw: f64,
    bh: f64,
    nw: f64,
    nh: f64,
) -> u32 {
    let Some(rect) = bubble_geometry::bubble_image_rect(bl, bt, bw, bh, nw, nh) else {
        return 0;
    };
    F64_OUT.with_borrow_mut(|out| {
        out.clear();
        out.extend_from_slice(&[rect.left, rect.top, rect.width, rect.height]);
    });
    1
}

#[unsafe(no_mangle)]
pub extern "C" fn bubble_point_calc(
    rl: f64,
    rt: f64,
    rw: f64,
    rh: f64,
    x: f64,
    y: f64,
    clamp: u32,
) -> u32 {
    let rect = BubbleImageRect {
        left: rl,
        top: rt,
        width: rw,
        height: rh,
    };
    let Some(pt) = bubble_geometry::bubble_point(rect, x, y, clamp != 0) else {
        return 0;
    };
    F64_OUT.with_borrow_mut(|out| {
        out.clear();
        out.extend_from_slice(&[pt.x, pt.y]);
    });
    1
}

#[unsafe(no_mangle)]
pub extern "C" fn bubble_rect_between_calc(ax: f64, ay: f64, bx: f64, by: f64) -> *const f64 {
    let r = bubble_geometry::bubble_rect_between(
        BubblePoint { x: ax, y: ay },
        BubblePoint { x: bx, y: by },
    );
    F64_OUT.with_borrow_mut(|out| {
        out.clear();
        out.extend_from_slice(&[r.left, r.top, r.right, r.bottom]);
        out.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn bubble_tap_window_calc(px: f64, py: f64, rw: f64, rh: f64) -> *const f64 {
    let r = bubble_geometry::bubble_tap_window(
        BubblePoint { x: px, y: py },
        BubbleImageRect {
            left: 0.0,
            top: 0.0,
            width: rw,
            height: rh,
        },
    );
    F64_OUT.with_borrow_mut(|out| {
        out.clear();
        out.extend_from_slice(&[r.left, r.top, r.right, r.bottom]);
        out.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn bubble_is_crop(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    width: f64,
    height: f64,
) -> u32 {
    u32::from(bubble_geometry::is_bubble_crop(
        RawBox {
            left,
            top,
            right,
            bottom,
        },
        width,
        height,
    ))
}

// ---- Layer Pixels ----

#[unsafe(no_mangle)]
pub extern "C" fn layer_placement_calc(
    angle: f64,
    width: f64,
    height: f64,
    ink_w: f64,
    ink_h: f64,
    left: f64,
    top: f64,
) -> *const f64 {
    let m = layer_pixels::layer_placement_matrix(angle, width, height, ink_w, ink_h, left, top);
    F64_OUT.with_borrow_mut(|out| {
        out.clear();
        out.extend_from_slice(&m);
        out.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn layer_bounds_calc(
    a: f64,
    b: f64,
    c: f64,
    d: f64,
    e: f64,
    f: f64,
    ink_w: f64,
    ink_h: f64,
    page_w: f64,
    page_h: f64,
) -> *const f64 {
    let bounds =
        layer_pixels::layer_transformed_bounds([a, b, c, d, e, f], ink_w, ink_h, page_w, page_h);
    F64_OUT.with_borrow_mut(|out| {
        out.clear();
        out.extend_from_slice(&bounds);
        out.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn layer_type_matrix_calc(orig_left: f64, orig_top: f64) -> *const f64 {
    F64_IN.with_borrow(|input| {
        let mut t = [0.0f64; 6];
        let mut old = [0.0f64; 6];
        if input.len() >= 12 {
            t.copy_from_slice(&input[..6]);
            old.copy_from_slice(&input[6..12]);
        }
        let m = layer_pixels::layer_type_matrix(t, orig_left, orig_top, old);
        F64_OUT.with_borrow_mut(|out| {
            out.clear();
            out.extend_from_slice(&m);
            out.as_ptr()
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn layer_font_size(height: f64, has_text: u32) -> f64 {
    if has_text == 0 {
        return layer_pixels::layer_default_font_size(height, None);
    }
    U8_IN.with_borrow(|buf| {
        let text = std::str::from_utf8(buf).ok();
        layer_pixels::layer_default_font_size(height, text)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn layer_hex_rgb() -> u32 {
    U8_IN.with_borrow(|buf| {
        let s = std::str::from_utf8(buf).unwrap_or("");
        let [r, g, b] = layer_pixels::parse_hex_rgb(s);
        ((r as u32) << 16) | ((g as u32) << 8) | (b as u32)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn layer_paint_segment_bounds(
    fx: f64,
    fy: f64,
    tx: f64,
    ty: f64,
    radius: f64,
    w: f64,
    h: f64,
) -> u32 {
    let Some(b) = layer_pixels::paint_segment_bounds(fx, fy, tx, ty, radius, w, h) else {
        return 0;
    };
    I32_OUT.with_borrow_mut(|out| {
        out.clear();
        out.extend_from_slice(&[b.left as i32, b.top as i32, b.width as i32, b.height as i32]);
    });
    1
}

#[unsafe(no_mangle)]
pub extern "C" fn layer_paint_selection_bounds(w: f64, h: f64) -> u32 {
    F64_IN.with_borrow(|input| {
        let pts: Vec<(f64, f64)> = input
            .as_chunks::<2>()
            .0
            .iter()
            .map(|&[x, y]| (x, y))
            .collect();
        let Some(b) = layer_pixels::paint_selection_bounds(&pts, w, h) else {
            return 0;
        };
        I32_OUT.with_borrow_mut(|out| {
            out.clear();
            out.extend_from_slice(&[b.left as i32, b.top as i32, b.width as i32, b.height as i32]);
        });
        1
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn json_channel_handles_unknown_operation() {
        assert_eq!(reader_abi_version(), 1);
        let input = br#"{}"#;
        let ptr = prepare_json(input.len());
        unsafe {
            std::ptr::copy_nonoverlapping(input.as_ptr(), ptr, input.len());
        }
        assert_eq!(reader_json(u32::MAX), 0);
        assert!(!json_pointer().is_null());
    }
}
