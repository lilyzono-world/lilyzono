//! New WASM `extern "C"` exports for cleanup, scene, and review processing
//! backed by `crates/pipeline`.

use std::cell::RefCell;

#[derive(Default)]
struct CleanupBuffers {
    rgba: Vec<u8>,
    alt_rgba: Vec<u8>,
    mask: Vec<u8>,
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
