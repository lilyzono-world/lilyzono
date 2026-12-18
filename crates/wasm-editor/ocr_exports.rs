use lilyzono_pipeline::ocr::{cjk_ocr, manga_ocr, scene_ocr};
use std::cell::RefCell;

thread_local! {
    static OCR_RGBA_IN: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static OCR_MASK_IN: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static OCR_DICT_IN: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static OCR_F32_IN: RefCell<Vec<f32>> = const { RefCell::new(Vec::new()) };
    static OCR_F32_OUT: RefCell<Vec<f32>> = const { RefCell::new(Vec::new()) };
    static OCR_U8_OUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static OCR_I32_OUT: RefCell<Vec<i32>> = const { RefCell::new(Vec::new()) };
    static OCR_USED: RefCell<Vec<bool>> = const { RefCell::new(Vec::new()) };
    static OCR_INVERT_FLAG: RefCell<bool> = const { RefCell::new(false) };
    static OCR_LAST_CONFIDENCE: RefCell<f64> = const { RefCell::new(0.0) };
}

#[unsafe(no_mangle)]
pub extern "C" fn ocr_rgba_input(len: usize) -> *mut u8 {
    OCR_RGBA_IN.with_borrow_mut(|buf| {
        buf.resize(len, 0);
        buf.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn ocr_mask_input(len: usize) -> *mut u8 {
    OCR_MASK_IN.with_borrow_mut(|buf| {
        buf.resize(len, 0);
        buf.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn ocr_dict_input(len: usize) -> *mut u8 {
    OCR_DICT_IN.with_borrow_mut(|buf| {
        buf.resize(len, 0);
        buf.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn ocr_f32_input(len: usize) -> *mut f32 {
    OCR_F32_IN.with_borrow_mut(|buf| {
        buf.resize(len, 0.0);
        buf.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn ocr_f32_output_ptr() -> *const f32 {
    OCR_F32_OUT.with_borrow(|buf| buf.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn ocr_u8_output_ptr() -> *const u8 {
    OCR_U8_OUT.with_borrow(|buf| buf.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn ocr_i32_output_ptr() -> *const i32 {
    OCR_I32_OUT.with_borrow(|buf| buf.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn ocr_i32_output_len() -> usize {
    OCR_I32_OUT.with_borrow(|buf| buf.len())
}

#[unsafe(no_mangle)]
pub extern "C" fn ocr_cjk_invert_flag() -> bool {
    OCR_INVERT_FLAG.with_borrow(|&flag| flag)
}

#[unsafe(no_mangle)]
pub extern "C" fn ocr_last_confidence() -> f64 {
    OCR_LAST_CONFIDENCE.with_borrow(|&conf| conf)
}

#[unsafe(no_mangle)]
pub extern "C" fn ocr_cjk_split_lines(width: usize, height: usize, is_zh: bool) -> usize {
    let lang = if is_zh {
        cjk_ocr::CjkRecLang::Zh
    } else {
        cjk_ocr::CjkRecLang::Ko
    };
    let (lines, invert) =
        OCR_RGBA_IN.with_borrow(|rgba| cjk_ocr::split_bubble_text_lines(rgba, width, height, lang));
    OCR_INVERT_FLAG.with_borrow_mut(|flag| *flag = invert);
    OCR_I32_OUT.with_borrow_mut(|out| {
        out.clear();
        for line in &lines {
            out.push(line.left as i32);
            out.push(line.top as i32);
            out.push(line.right as i32);
            out.push(line.bottom as i32);
            out.push(line.vertical_chars.len() as i32);
            for vc in &line.vertical_chars {
                out.push(vc.left as i32);
                out.push(vc.top as i32);
                out.push(vc.right as i32);
                out.push(vc.bottom as i32);
            }
        }
    });
    lines.len()
}

#[unsafe(no_mangle)]
pub extern "C" fn ocr_cjk_build_tensor(width: usize, height: usize, invert: bool) -> usize {
    let (tensor, tensor_width) = OCR_RGBA_IN
        .with_borrow(|rgba| cjk_ocr::build_pp_ocr_line_tensor(rgba, width, height, invert));
    OCR_F32_OUT.with_borrow_mut(|out| {
        *out = tensor;
    });
    tensor_width
}

#[unsafe(no_mangle)]
pub extern "C" fn ocr_cjk_ctc_decode(time_steps: usize, num_classes: usize) -> usize {
    let (text, confidence) = OCR_F32_IN.with_borrow(|logits| {
        OCR_DICT_IN.with_borrow(|dict_bytes| {
            let dict_str = std::str::from_utf8(dict_bytes).unwrap_or("");
            let dict: Vec<&str> = if dict_str.is_empty() {
                Vec::new()
            } else {
                dict_str.split('\0').collect()
            };
            cjk_ocr::decode_pp_ocr_ctc(logits, time_steps, num_classes, &dict)
        })
    });
    OCR_LAST_CONFIDENCE.with_borrow_mut(|conf| *conf = confidence);
    OCR_U8_OUT.with_borrow_mut(|out| {
        out.clear();
        out.extend_from_slice(text.as_bytes());
        out.len()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn ocr_scene_reset(width: usize) {
    OCR_USED.with_borrow_mut(|used| {
        used.clear();
        used.resize(width, false);
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn ocr_scene_best_token(previous: usize, repeated: usize, cap: usize) -> usize {
    let (best, log_conf) = OCR_F32_IN.with_borrow(|logits| {
        OCR_USED.with_borrow_mut(|used| {
            if used.len() < logits.len() {
                used.resize(logits.len(), false);
            }
            let (best, log_conf) =
                scene_ocr::scene_best_token(logits, used, previous, repeated, cap);
            if best != 2 && best < used.len() {
                used[best] = true;
            }
            (best, log_conf)
        })
    });
    OCR_LAST_CONFIDENCE.with_borrow_mut(|conf| *conf = log_conf);
    best
}

#[unsafe(no_mangle)]
pub extern "C" fn ocr_scene_image_input(has_alpha: bool, inverse: bool) -> usize {
    let channels = OCR_RGBA_IN.with_borrow(|rgba| {
        if has_alpha {
            OCR_MASK_IN.with_borrow(|alpha| {
                scene_ocr::scene_image_input_channels(rgba, Some(alpha), inverse)
            })
        } else {
            scene_ocr::scene_image_input_channels(rgba, None, inverse)
        }
    });
    let len = channels.len();
    OCR_F32_OUT.with_borrow_mut(|out| *out = channels);
    len
}

#[unsafe(no_mangle)]
pub extern "C" fn ocr_manga_invert_light_ink() {
    OCR_RGBA_IN.with_borrow_mut(|rgba| manga_ocr::invert_light_ink_rgba(rgba));
}

#[unsafe(no_mangle)]
pub extern "C" fn ocr_manga_compose_outlined(width: usize, height: usize, margin: usize) -> usize {
    let composed = OCR_RGBA_IN.with_borrow(|pixels| {
        OCR_MASK_IN.with_borrow(|selected| {
            manga_ocr::compose_outlined_crop(pixels, selected, width, height, margin)
        })
    });
    let len = composed.len();
    OCR_U8_OUT.with_borrow_mut(|out| *out = composed);
    len
}

#[unsafe(no_mangle)]
pub extern "C" fn ocr_manga_compose_masked(
    width: usize,
    height: usize,
    margin: usize,
    light_ink: bool,
) -> usize {
    let composed = OCR_RGBA_IN.with_borrow(|source| {
        OCR_MASK_IN.with_borrow(|selected| {
            manga_ocr::compose_masked_crop(source, selected, width, height, margin, light_ink)
        })
    });
    let len = composed.len();
    OCR_U8_OUT.with_borrow_mut(|out| *out = composed);
    len
}

#[unsafe(no_mangle)]
pub extern "C" fn ocr_manga_clear_unmasked() {
    OCR_RGBA_IN.with_borrow_mut(|rgba| {
        OCR_MASK_IN.with_borrow(|mask| manga_ocr::clear_unmasked_to_white(rgba, mask));
    });
}
