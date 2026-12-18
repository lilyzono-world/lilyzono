//! New WASM `extern "C"` exports for cleanup, scene, and review processing
//! backed by `crates/pipeline`.

use std::cell::RefCell;

#[derive(Default)]
struct CleanupBuffers {
    rgba: Vec<u8>,
    alt_rgba: Vec<u8>,
    mask: Vec<u8>,
    extra_mask: Vec<u8>,
    bytes_in: Vec<u8>,
    bytes_out: Vec<u8>,
    f32_buf: Vec<f32>,
    f32_alt: Vec<f32>,
    f32_out: Vec<f32>,
    f64_buf: Vec<f64>,
    f64_out: Vec<f64>,
    u32_out: Vec<u32>,
}

thread_local! {
    static BUFFERS: RefCell<CleanupBuffers> = RefCell::default();
}

#[unsafe(no_mangle)]
pub extern "C" fn cleanup_prepare_rgba(pixels: usize) -> *mut u8 {
    let Some(len) = pixels.checked_mul(4) else {
        return std::ptr::null_mut();
    };
    BUFFERS.with_borrow_mut(|b| {
        b.rgba.resize(len, 0);
        b.rgba.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn cleanup_rgba_ptr() -> *const u8 {
    BUFFERS.with_borrow(|b| b.rgba.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn cleanup_prepare_alt_rgba(pixels: usize) -> *mut u8 {
    let Some(len) = pixels.checked_mul(4) else {
        return std::ptr::null_mut();
    };
    BUFFERS.with_borrow_mut(|b| {
        b.alt_rgba.resize(len, 0);
        b.alt_rgba.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn cleanup_prepare_mask(pixels: usize) -> *mut u8 {
    let Some(len) = pixels.checked_mul(4) else {
        return std::ptr::null_mut();
    };
    BUFFERS.with_borrow_mut(|b| {
        b.mask.resize(len, 0);
        b.mask.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn cleanup_mask_ptr() -> *const u8 {
    BUFFERS.with_borrow(|b| b.mask.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn cleanup_prepare_extra_mask(pixels: usize) -> *mut u8 {
    let Some(len) = pixels.checked_mul(4) else {
        return std::ptr::null_mut();
    };
    BUFFERS.with_borrow_mut(|b| {
        b.extra_mask.resize(len, 0);
        b.extra_mask.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn cleanup_extra_mask_ptr() -> *const u8 {
    BUFFERS.with_borrow(|b| b.extra_mask.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn cleanup_prepare_f32(len: usize) -> *mut f32 {
    BUFFERS.with_borrow_mut(|b| {
        b.f32_buf.resize(len, 0.0);
        b.f32_buf.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn cleanup_prepare_f32_alt(len: usize) -> *mut f32 {
    BUFFERS.with_borrow_mut(|b| {
        b.f32_alt.resize(len, 0.0);
        b.f32_alt.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn cleanup_prepare_f64(len: usize) -> *mut f64 {
    BUFFERS.with_borrow_mut(|b| {
        b.f64_buf.resize(len, 0.0);
        b.f64_buf.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn cleanup_u32_ptr() -> *const u32 {
    BUFFERS.with_borrow(|b| b.u32_out.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn cleanup_f32_ptr() -> *const f32 {
    BUFFERS.with_borrow(|b| b.f32_out.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn cleanup_f64_ptr() -> *const f64 {
    BUFFERS.with_borrow(|b| b.f64_out.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn cleanup_restore_parallel_lines(
    width: usize,
    height: usize,
    box_left: usize,
    box_top: usize,
    box_right: usize,
    box_bottom: usize,
) -> *const u8 {
    BUFFERS.with_borrow_mut(|b| {
        let ok = lilyzono_pipeline::cleanup::line_continuation::restore_parallel_lines(
            &b.rgba,
            &mut b.alt_rgba,
            &b.mask,
            width,
            height,
            [box_left, box_top, box_right, box_bottom],
        );
        if ok {
            b.alt_rgba.as_ptr()
        } else {
            std::ptr::null()
        }
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn cleanup_flat_live_balloon_color(pixels: usize) -> i32 {
    BUFFERS.with_borrow(|b| {
        let Some(len) = pixels.checked_mul(4) else {
            return -1;
        };
        if b.rgba.len() != len {
            return -1;
        }
        match lilyzono_pipeline::cleanup::paper_sample::flat_live_balloon_color(&b.rgba) {
            Some([r, g, b]) => (i32::from(r) << 16) | (i32::from(g) << 8) | i32::from(b),
            None => -1,
        }
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn cleanup_white_dialogue_ink_mask(
    width: usize,
    height: usize,
    left: usize,
    top: usize,
    right: usize,
    bottom: usize,
) -> *const u8 {
    BUFFERS.with_borrow_mut(|b| {
        let Some(out) = lilyzono_pipeline::cleanup::paper_sample::white_dialogue_ink_mask(
            &b.rgba,
            width,
            height,
            [left, top, right, bottom],
        ) else {
            return std::ptr::null();
        };
        b.mask = out;
        b.mask.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn cleanup_boxes_overlap(
    a_left: f64,
    a_top: f64,
    a_right: f64,
    a_bottom: f64,
    b_left: f64,
    b_top: f64,
    b_right: f64,
    b_bottom: f64,
    margin: f64,
) -> bool {
    use lilyzono_pipeline::cleanup::redraw_windows::{Rect, overlaps};
    overlaps(
        Rect {
            left: a_left,
            top: a_top,
            right: a_right,
            bottom: a_bottom,
        },
        Rect {
            left: b_left,
            top: b_top,
            right: b_right,
            bottom: b_bottom,
        },
        margin,
    )
}

#[unsafe(no_mangle)]
pub extern "C" fn cleanup_split_glyph_columns(
    stride: usize,
    left: usize,
    top: usize,
    right: usize,
    bottom: usize,
) -> usize {
    BUFFERS.with_borrow_mut(|b| {
        let boxes = lilyzono_pipeline::cleanup::automatic_mask::split_glyph_columns(
            &b.rgba, stride, left, top, right, bottom,
        );
        b.u32_out.clear();
        for item in &boxes {
            b.u32_out.extend(item.iter().map(|&v| v as u32));
        }
        boxes.len()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn cleanup_detected_glyph_blocks(
    blocks_len: usize,
    sx: f64,
    sy: f64,
    claimed_count: usize,
    image_width: i32,
    image_height: i32,
    limit: usize,
) -> usize {
    BUFFERS.with_borrow_mut(|b| {
        let Some(claimed_len) = claimed_count.checked_mul(4) else {
            return 0;
        };
        if blocks_len > b.f32_buf.len() || claimed_len > b.f64_buf.len() {
            return 0;
        }
        let claimed: Vec<[i32; 4]> = b.f64_buf[..claimed_len]
            .as_chunks::<4>()
            .0
            .iter()
            .map(|c| [c[0] as i32, c[1] as i32, c[2] as i32, c[3] as i32])
            .collect();
        let out = lilyzono_pipeline::cleanup::automatic_mask::detected_glyph_blocks(
            &b.f32_buf[..blocks_len],
            sx,
            sy,
            &claimed,
            image_width,
            image_height,
            limit,
        );
        b.f64_out.clear();
        for item in &out {
            b.f64_out.extend_from_slice(&[
                f64::from(item.left),
                f64::from(item.top),
                f64::from(item.right),
                f64::from(item.bottom),
                item.score,
            ]);
        }
        out.len()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn cleanup_matching_glyph_block(
    blocks_count: usize,
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
) -> i32 {
    BUFFERS.with_borrow(|b| {
        let Some(len) = blocks_count.checked_mul(4) else {
            return -1;
        };
        if len > b.f64_buf.len() {
            return -1;
        }
        let blocks: Vec<[i32; 4]> = b.f64_buf[..len]
            .as_chunks::<4>()
            .0
            .iter()
            .map(|c| [c[0] as i32, c[1] as i32, c[2] as i32, c[3] as i32])
            .collect();
        lilyzono_pipeline::cleanup::automatic_mask::matching_glyph_block(
            &blocks,
            [left, top, right, bottom],
        )
        .map_or(-1, |idx| idx as i32)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn cleanup_horizontal_glyph_lines(
    canvas_width: usize,
    canvas_height: usize,
    sx: f64,
    sy: f64,
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
) -> usize {
    BUFFERS.with_borrow_mut(|b| {
        let lines = lilyzono_pipeline::cleanup::automatic_mask::horizontal_glyph_lines(
            &b.rgba,
            canvas_width,
            canvas_height,
            sx,
            sy,
            [left, top, right, bottom],
        );
        b.f64_out.clear();
        for item in &lines {
            b.f64_out.extend(item.iter().map(|&v| f64::from(v)));
        }
        lines.len()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn cleanup_merge_glyph_tile(
    t_w: usize,
    t_h: usize,
    out_w: usize,
    out_h: usize,
    tile_top: f64,
    tile_height: f64,
    image_height: f64,
) -> bool {
    BUFFERS.with_borrow_mut(|b| {
        let CleanupBuffers {
            rgba,
            alt_rgba,
            mask,
            extra_mask,
            ..
        } = b;
        lilyzono_pipeline::cleanup::automatic_mask::merge_glyph_tile(
            rgba,
            alt_rgba,
            mask,
            extra_mask,
            &lilyzono_pipeline::cleanup::automatic_mask::GlyphTileGeometry {
                tile_width: t_w,
                tile_height_px: t_h,
                out_width: out_w,
                out_height: out_h,
                tile_top,
                tile_height,
                image_height,
            },
        )
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn cleanup_scene_coverage(
    a_left: f64,
    a_top: f64,
    a_right: f64,
    a_bottom: f64,
    b_left: f64,
    b_top: f64,
    b_right: f64,
    b_bottom: f64,
) -> f64 {
    lilyzono_pipeline::cleanup::scene_regions::scene_coverage(
        [a_left, a_top, a_right, a_bottom],
        [b_left, b_top, b_right, b_bottom],
    )
}

#[unsafe(no_mangle)]
pub extern "C" fn cleanup_scene_overlap(
    a_left: f64,
    a_top: f64,
    a_right: f64,
    a_bottom: f64,
    b_left: f64,
    b_top: f64,
    b_right: f64,
    b_bottom: f64,
) -> f64 {
    lilyzono_pipeline::cleanup::scene_regions::scene_overlap(
        [a_left, a_top, a_right, a_bottom],
        [b_left, b_top, b_right, b_bottom],
    )
}

#[unsafe(no_mangle)]
pub extern "C" fn cleanup_directional_mask_bounds(
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
    image_width: i32,
    image_height: i32,
    grow: i32,
) -> *const f64 {
    BUFFERS.with_borrow_mut(|b| {
        let (seed, final_bounds) =
            lilyzono_pipeline::cleanup::scene_regions::directional_mask_bounds(
                [left, top, right, bottom],
                image_width,
                image_height,
                grow,
            );
        b.f64_out.clear();
        b.f64_out.extend(seed.iter().map(|&v| f64::from(v)));
        b.f64_out.extend(final_bounds.iter().map(|&v| f64::from(v)));
        b.f64_out.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn cleanup_decode_scene_proposals(
    anchors: usize,
    view_x: f64,
    view_y: f64,
    view_left: f64,
    view_top: f64,
    sx: f64,
    sy: f64,
    width: i32,
    height: i32,
) -> usize {
    BUFFERS.with_borrow_mut(|b| {
        let Some(len) = anchors.checked_mul(40) else {
            return 0;
        };
        if len > b.f32_buf.len() {
            return 0;
        }
        let view = lilyzono_pipeline::cleanup::scene_regions::SceneViewParams {
            view_x,
            view_y,
            view_left,
            view_top,
            sx,
            sy,
            width,
            height,
        };
        let Some(props) = lilyzono_pipeline::cleanup::scene_regions::decode_scene_proposals(
            &b.f32_buf[..len],
            anchors,
            &view,
        ) else {
            return 0;
        };
        b.f64_out.clear();
        b.f32_out.clear();
        for p in &props {
            b.f64_out.extend_from_slice(&[
                f64::from(p.source[0]),
                f64::from(p.source[1]),
                f64::from(p.source[2]),
                f64::from(p.source[3]),
                p.score,
                if p.sfx { 1.0 } else { 0.0 },
            ]);
            b.f32_out.extend_from_slice(&p.weights);
        }
        props.len()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn cleanup_project_prototype_samples(
    width: usize,
    height: usize,
    weights_len: usize,
    x0: usize,
    y0: usize,
    x1: usize,
    y1: usize,
) -> *const f32 {
    BUFFERS.with_borrow_mut(|b| {
        let Some(samples) = lilyzono_pipeline::cleanup::scene_regions::project_prototype_samples(
            &b.f32_buf,
            width,
            height,
            &b.f32_alt[..weights_len.min(b.f32_alt.len())],
            [x0, y0, x1, y1],
        ) else {
            return std::ptr::null();
        };
        b.f32_out = samples;
        b.f32_out.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn cleanup_build_scene_seed(
    bw: usize,
    bh: usize,
    box_left: i32,
    box_top: i32,
    seed_left: i32,
    seed_top: i32,
    seed_right: i32,
    seed_bottom: i32,
) -> *const u8 {
    BUFFERS.with_borrow_mut(|b| {
        let Some(seed) = lilyzono_pipeline::cleanup::scene_regions::build_scene_seed(
            &mut b.rgba,
            bw,
            bh,
            box_left,
            box_top,
            [seed_left, seed_top, seed_right, seed_bottom],
        ) else {
            return std::ptr::null();
        };
        b.bytes_out = seed;
        b.bytes_out.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn cleanup_prepare_bytes(len: usize) -> *mut u8 {
    BUFFERS.with_borrow_mut(|b| {
        b.bytes_in.resize(len, 0);
        b.bytes_in.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn cleanup_masks_agree(pixels: usize) -> bool {
    BUFFERS.with_borrow(|b| {
        let Some(len) = pixels.checked_mul(4) else {
            return false;
        };
        if b.rgba.len() != len || b.alt_rgba.len() != len {
            return false;
        }
        lilyzono_pipeline::cleanup::scene_recovery::masks_agree(&b.rgba, &b.alt_rgba)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn cleanup_residual_improved(pixels: usize, confirmed: usize) -> bool {
    BUFFERS.with_borrow(|b| {
        if b.bytes_in.len() != pixels {
            return false;
        }
        lilyzono_pipeline::cleanup::review::residual_improved(
            &b.rgba,
            &b.alt_rgba,
            &b.bytes_in,
            confirmed,
        )
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn cleanup_white_paper_covered(pixels: usize) -> bool {
    BUFFERS.with_borrow(|b| {
        if b.bytes_in.len() != pixels {
            return false;
        }
        lilyzono_pipeline::cleanup::review::white_paper_covered(&b.rgba, &b.alt_rgba, &b.bytes_in)
    })
}

pub(crate) fn with_mask<T>(read: impl FnOnce(&[u8]) -> T) -> T {
    BUFFERS.with_borrow(|b| read(&b.mask))
}

#[unsafe(no_mangle)]
pub extern "C" fn cleanup_feather_mask_alpha(
    width: usize,
    height: usize,
    radius: f64,
) -> *const u8 {
    BUFFERS.with_borrow_mut(|b| {
        let Some(len) = width.checked_mul(height).and_then(|p| p.checked_mul(4)) else {
            return std::ptr::null();
        };
        if b.mask.len() < len {
            return std::ptr::null();
        }
        b.extra_mask = lilyzono_pipeline::cleanup::planner::feather_mask_alpha(
            &b.mask[..len],
            width,
            height,
            radius,
        );
        b.extra_mask.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn cleanup_extract_mask_regions(
    width: usize,
    height: usize,
    cell_size: f64,
) -> usize {
    BUFFERS.with_borrow_mut(|b| {
        let Some(len) = width.checked_mul(height).and_then(|p| p.checked_mul(4)) else {
            return 0;
        };
        if b.mask.len() < len {
            return 0;
        }
        let boxes = lilyzono_pipeline::cleanup::planner::extract_mask_regions(
            &b.mask[..len],
            width,
            height,
            cell_size,
        );
        b.u32_out.clear();
        for item in &boxes {
            b.u32_out.extend_from_slice(item);
        }
        boxes.len()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn cleanup_colorize_detected_mask(pixels: usize) -> *const u8 {
    BUFFERS.with_borrow_mut(|b| {
        let Some(len) = pixels.checked_mul(4) else {
            return std::ptr::null();
        };
        if b.mask.len() < len {
            return std::ptr::null();
        }
        lilyzono_pipeline::cleanup::planner::colorize_detected_mask(&mut b.mask[..len]);
        b.mask.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn cleanup_has_mask_alpha(pixels: usize, threshold: u8) -> bool {
    BUFFERS.with_borrow(|b| {
        let Some(len) = pixels.checked_mul(4) else {
            return false;
        };
        if b.mask.len() < len {
            return false;
        }
        lilyzono_pipeline::cleanup::planner::has_mask_alpha(&b.mask[..len], threshold)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wasm_mask_exports_roundtrip() {
        let (w, h) = (9usize, 9usize);
        let pixels = w * h;
        let ptr = cleanup_prepare_mask(pixels);
        assert!(!ptr.is_null());
        unsafe {
            let slice = std::slice::from_raw_parts_mut(ptr, pixels * 4);
            slice.fill(0);
            for y in 2..=6 {
                for x in 2..=6 {
                    slice[(y * w + x) * 4 + 3] = 255;
                }
            }
        }
        assert!(cleanup_has_mask_alpha(pixels, 16));
        let feathered = cleanup_feather_mask_alpha(w, h, 1.0);
        assert!(!feathered.is_null());
        let count = cleanup_extract_mask_regions(w, h, 16.0);
        assert_eq!(count, 1);
        let colored = cleanup_colorize_detected_mask(pixels);
        assert!(!colored.is_null());
    }
}
