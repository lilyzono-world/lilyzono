//! Koharu Layout HighRes for Studio's WebAssembly core: the model's input,
//! built in bands, and the layout that follows its output. The processing
//! lives in lilyzono-pipeline; this file only moves bytes across the WASM
//! boundary. The layout worker owns this state for one page at a time.
use image::RgbImage;
use lilyzono_pipeline::highres::input::{self, Resizer};
use lilyzono_pipeline::highres::layout::{self, CLASSES, InstanceMask, MASK_SIDE, Plan, QUERIES};
use std::cell::RefCell;
use std::collections::HashMap;

#[derive(Default)]
struct State {
    /// The page as RGB, kept for the layout's fitting.
    page: Vec<u8>,
    resizer: Resizer,
    /// Class logits then boxes, as the model returns them.
    outputs: Vec<f32>,
    plan: Option<Plan>,
    size: (u32, u32),
    mask_logits: Vec<f32>,
    projected: HashMap<u32, InstanceMask>,
    meta: Vec<f64>,
    masks: Vec<u8>,
}
thread_local! { static STATE: RefCell<State> = RefCell::new(State::default()); }

/// Room for the page's RGBA pixels. Call [`highres_page_rgb`] once written.
#[unsafe(no_mangle)]
pub extern "C" fn highres_page_input(pixels: usize) -> *mut u8 {
    let Some(len) = pixels.checked_mul(4) else {
        return std::ptr::null_mut();
    };
    STATE.with_borrow_mut(|s| {
        s.page.resize(len, 0);
        s.page.as_mut_ptr()
    })
}

/// Keeps the page as RGB, as the model's input and the layout read it.
#[unsafe(no_mangle)]
pub extern "C" fn highres_page_rgb() -> *const u8 {
    STATE.with_borrow_mut(|s| {
        input::drop_alpha(&mut s.page);
        s.page.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn highres_input_band(
    width: usize,
    height: usize,
    side: usize,
    first: usize,
    count: usize,
) -> *const f32 {
    STATE.with_borrow_mut(|s| s.resizer.run(&s.page, width, height, side, first, count))
}

/// Room for the model's class logits (300 x 5) followed by its boxes (300 x 4).
#[unsafe(no_mangle)]
pub extern "C" fn highres_layout_input() -> *mut f32 {
    STATE.with_borrow_mut(|s| {
        s.outputs.resize(QUERIES * (CLASSES + 4), 0.0);
        s.outputs.as_mut_ptr()
    })
}

/// Chooses the page's detections. Returns how many mask queries
/// [`highres_layout_queries`] lists, or -1 on bad input.
#[unsafe(no_mangle)]
pub extern "C" fn highres_layout_plan(width: u32, height: u32) -> i32 {
    STATE.with_borrow_mut(|s| {
        let (logits, boxes) = s
            .outputs
            .split_at(QUERIES * CLASSES.min(s.outputs.len() / QUERIES));
        match layout::plan(logits, boxes, width, height) {
            Ok(plan) => {
                let count = plan.mask_queries().len() as i32;
                s.plan = Some(plan);
                s.size = (width, height);
                s.projected.clear();
                count
            }
            Err(_) => -1,
        }
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn highres_layout_queries() -> *const u32 {
    STATE.with_borrow(|s| {
        s.plan
            .as_ref()
            .map_or(std::ptr::null(), |plan| plan.mask_queries().as_ptr())
    })
}

/// Room for one query's mask logits (480 x 480).
#[unsafe(no_mangle)]
pub extern "C" fn highres_layout_mask_input() -> *mut f32 {
    STATE.with_borrow_mut(|s| {
        s.mask_logits.resize(MASK_SIDE * MASK_SIDE, 0.0);
        s.mask_logits.as_mut_ptr()
    })
}

/// Projects the mask logits just written for `query` onto the page.
#[unsafe(no_mangle)]
pub extern "C" fn highres_layout_project(query: u32) -> bool {
    STATE.with_borrow_mut(|s| {
        if s.mask_logits.len() != MASK_SIDE * MASK_SIDE {
            return false;
        }
        let (width, height) = s.size;
        let mask = layout::project_mask(&s.mask_logits, width, height, MASK_SIDE);
        s.projected.insert(query, mask);
        true
    })
}

/// Settles the layout. Returns the number of texts, or -1 on failure.
#[unsafe(no_mangle)]
pub extern "C" fn highres_layout_finish(rtl: bool) -> i32 {
    STATE.with_borrow_mut(|s| {
        let (width, height) = s.size;
        let Some(plan) = s.plan.take() else {
            return -1;
        };
        let Some(page) = RgbImage::from_raw(width, height, std::mem::take(&mut s.page)) else {
            return -1;
        };
        let result = plan.finish(&s.projected, &page, rtl);
        s.page = page.into_raw();
        s.projected.clear();
        match result {
            Ok(layout) => {
                let count = layout.texts.len() as i32;
                (s.meta, s.masks) = layout.encode();
                count
            }
            Err(_) => -1,
        }
    })
}

/// The numbers of `Layout::encode`.
#[unsafe(no_mangle)]
pub extern "C" fn highres_layout_meta() -> *const f64 {
    STATE.with_borrow(|s| s.meta.as_ptr())
}

/// The mask bytes of `Layout::encode`.
#[unsafe(no_mangle)]
pub extern "C" fn highres_layout_masks() -> *const u8 {
    STATE.with_borrow(|s| s.masks.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn highres_release() {
    STATE.with_borrow_mut(|s| *s = State::default());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_empty_page_crosses_the_boundary_as_no_texts() {
        let input = highres_layout_input();
        // SAFETY: the buffer was just sized to 300 x 9 values.
        let values = unsafe { std::slice::from_raw_parts_mut(input, QUERIES * (CLASSES + 4)) };
        values.fill(-20.0);
        // Not all alike, which is what a lost graphics card returns.
        values[0] = -19.0;
        highres_page_input(4 * 3);
        highres_page_rgb();
        assert_eq!(highres_layout_plan(4, 3), 0);
        assert_eq!(highres_layout_finish(false), 0);
        // SAFETY: two header values for an empty layout.
        let meta = unsafe { std::slice::from_raw_parts(highres_layout_meta(), 2) };
        assert_eq!(meta, [0.0, 0.0]);
        highres_release();
    }
}
