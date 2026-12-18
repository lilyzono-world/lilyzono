//! Koharu Layout HighRes for Studio's WebAssembly core: the model's input,
//! built in bands, and the layout that follows its output. The processing
//! lives in lilyzono-pipeline; this file only moves bytes across the WASM
//! boundary. The layout worker owns this state for one page at a time.
use image::RgbImage;
use lilyzono_pipeline::highres::input::Resizer;
use lilyzono_pipeline::highres::layout::{
    self, CLASSES, InstanceMask, Layout, MASK_SIDE, Plan, QUERIES, Rect,
};
use std::cell::RefCell;
use std::collections::HashMap;

/// Values per text in [`highres_layout_meta`].
const TEXT_FIELDS: usize = 22;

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

#[unsafe(no_mangle)]
pub extern "C" fn highres_page_input(len: usize) -> *mut u8 {
    STATE.with_borrow_mut(|s| {
        s.page.resize(len, 0);
        s.page.as_mut_ptr()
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
                (s.meta, s.masks) = encode(&layout);
                count
            }
            Err(_) => -1,
        }
    })
}

/// Text count, balloon count, each balloon's edges, then for each text:
/// label, score, edges, has balloon, its edges, has panel, its edges, has
/// mask, its edges, assisted. Unset edges are 0.
#[unsafe(no_mangle)]
pub extern "C" fn highres_layout_meta() -> *const f64 {
    STATE.with_borrow(|s| s.meta.as_ptr())
}

/// Every text's mask pixels, one after another.
#[unsafe(no_mangle)]
pub extern "C" fn highres_layout_masks() -> *const u8 {
    STATE.with_borrow(|s| s.masks.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn highres_release() {
    STATE.with_borrow_mut(|s| *s = State::default());
}

fn encode(layout: &Layout) -> (Vec<f64>, Vec<u8>) {
    let edges = |rect: Option<Rect>| {
        let r = rect.unwrap_or_default();
        [
            f64::from(u8::from(rect.is_some())),
            r.left,
            r.top,
            r.right,
            r.bottom,
        ]
    };
    let mut meta = vec![layout.texts.len() as f64, layout.balloons.len() as f64];
    for balloon in &layout.balloons {
        meta.extend([balloon.left, balloon.top, balloon.right, balloon.bottom]);
    }
    let mut masks = Vec::new();
    for text in &layout.texts {
        let r = text.rect;
        meta.extend([
            f64::from(text.label),
            text.score,
            r.left,
            r.top,
            r.right,
            r.bottom,
        ]);
        meta.extend(edges(text.balloon));
        meta.extend(edges(text.panel));
        meta.extend(edges(text.mask.as_ref().map(|m| {
            Rect::new(m.left as f64, m.top as f64, m.right as f64, m.bottom as f64)
        })));
        meta.push(f64::from(u8::from(text.assisted)));
        if let Some(mask) = &text.mask {
            masks.extend_from_slice(&mask.pixels);
        }
    }
    debug_assert_eq!(
        meta.len(),
        2 + 4 * layout.balloons.len() + TEXT_FIELDS * layout.texts.len()
    );
    (meta, masks)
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
        highres_page_input(4 * 3 * 3).cast_const();
        assert_eq!(highres_layout_plan(4, 3), 0);
        assert_eq!(highres_layout_finish(false), 0);
        // SAFETY: two header values for an empty layout.
        let meta = unsafe { std::slice::from_raw_parts(highres_layout_meta(), 2) };
        assert_eq!(meta, [0.0, 0.0]);
        highres_release();
    }

    #[test]
    fn each_text_takes_a_fixed_number_of_values_and_its_mask_follows() {
        let rect = Rect::new(1.0, 2.0, 3.0, 4.0);
        let mask = InstanceMask::new(1, 2, 3, 3, vec![255, 0]);
        let layout = Layout {
            texts: vec![layout::Text {
                label: 1,
                score: 0.5,
                rect,
                balloon: None,
                panel: Some(rect),
                mask: Some(mask),
                assisted: true,
            }],
            balloons: vec![rect],
        };
        let (meta, masks) = encode(&layout);
        assert_eq!(meta.len(), 2 + 4 + TEXT_FIELDS);
        let text = &meta[6..];
        assert_eq!(text[..6], [1.0, 0.5, 1.0, 2.0, 3.0, 4.0]);
        assert_eq!(text[6], 0.0);
        assert_eq!(text[11..16], [1.0, 1.0, 2.0, 3.0, 4.0]);
        assert_eq!(text[16..21], [1.0, 1.0, 2.0, 3.0, 3.0]);
        assert_eq!(text[21], 1.0);
        assert_eq!(masks, [255, 0]);
    }
}
