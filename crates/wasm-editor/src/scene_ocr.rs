//! OCR of lettering on art for Studio's WebAssembly core. The processing lives
//! in lilyzono-pipeline; this file only moves data across the WASM boundary.
use lilyzono_pipeline::ocr::scene::{self, Reading, SIDE, Vocabulary};
use std::cell::RefCell;
use std::collections::BTreeMap;

#[derive(Default)]
struct State {
    vocabulary: Option<Vocabulary>,
    input: Vec<f32>,
    /// Cleanup may read several boxes at once, so each has its own text.
    readings: BTreeMap<u32, Reading>,
}
thread_local! { static STATE: RefCell<State> = RefCell::new(State::default()); }

/// Side of the model's square input.
#[unsafe(no_mangle)]
pub extern "C" fn scene_ocr_side() -> usize {
    SIDE
}

/// Builds the model's input from `prepare_rgba` and, with `masked`,
/// `prepare_image_mask`. Null when they are not `scene_ocr_side` px square.
#[unsafe(no_mangle)]
pub extern "C" fn scene_ocr_input(masked: bool, inverse: bool) -> *const f32 {
    let len = SIDE * SIDE * 4;
    let input = super::imaging::with_page_and_mask(|rgba, mask| {
        (rgba.len() == len && (!masked || mask.len() == len))
            .then(|| scene::input(rgba, masked.then_some(mask), inverse))
    });
    input.map_or(std::ptr::null(), |input| {
        STATE.with_borrow_mut(|s| {
            s.input = input;
            s.input.as_ptr()
        })
    })
}

/// Keeps the vocabulary in the text buffer, a JSON array, and returns how many
/// logits the model gives for each token. 0 when it is another model's.
#[unsafe(no_mangle)]
pub extern "C" fn scene_ocr_vocabulary() -> usize {
    let vocabulary = serde_json::from_str(&super::ocr::take_text())
        .ok()
        .and_then(Vocabulary::new);
    let classes = vocabulary.as_ref().map_or(0, Vocabulary::classes);
    STATE.with_borrow_mut(|s| s.vocabulary = vocabulary);
    classes
}

/// Starts an empty text and returns its number.
#[unsafe(no_mangle)]
pub extern "C" fn scene_ocr_start() -> u32 {
    STATE.with_borrow_mut(|s| {
        let id = s.readings.keys().next_back().map_or(1, |last| last + 1);
        s.readings.insert(id, Reading::default());
        id
    })
}

/// Adds the best token of the logits in `ocr_token_input` to the text and
/// returns it, or 2 at the end of the text. -1 for a text that was not
/// started or logits of another size.
#[unsafe(no_mangle)]
pub extern "C" fn scene_ocr_next(id: u32) -> i32 {
    STATE.with_borrow_mut(|s| {
        let (Some(vocabulary), Some(reading)) = (&s.vocabulary, s.readings.get_mut(&id)) else {
            return -1;
        };
        super::ocr::with_logits(|logits| {
            if logits.len() == vocabulary.classes() {
                reading.next(vocabulary, logits) as i32
            } else {
                -1
            }
        })
    })
}

/// Leaves the finished text at `ocr_text_output`, forgets it and returns its
/// length in bytes.
#[unsafe(no_mangle)]
pub extern "C" fn scene_ocr_finish(id: u32) -> usize {
    STATE.with_borrow_mut(|s| {
        let text = match (&s.vocabulary, s.readings.remove(&id)) {
            (Some(vocabulary), Some(reading)) => reading.text(vocabulary),
            _ => String::new(),
        };
        super::ocr::put_text(text)
    })
}
