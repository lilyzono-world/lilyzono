use lilyzono_pipeline::ocr::{
    detection::Rect,
    native_assign::{
        NativeAssignResult, TextBox, assign_native_boxes, best_token_index, is_japanese_char,
        token_log_confidence,
    },
};
use serde_json::{Value, json};
use std::cell::RefCell;

thread_local! { static LOGITS: RefCell<Vec<f32>> = const { RefCell::new(Vec::new()) }; }

#[unsafe(no_mangle)]
pub extern "C" fn ocr_token_input(length: usize) -> *mut f32 {
    LOGITS.with_borrow_mut(|logits| {
        logits.resize(length, 0.0);
        logits.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn ocr_best_token() -> usize {
    LOGITS.with_borrow(|logits| best_token_index(logits))
}

#[unsafe(no_mangle)]
pub extern "C" fn ocr_token_log_confidence(best: usize) -> f64 {
    LOGITS.with_borrow(|logits| token_log_confidence(logits, best))
}

fn bounds(value: &Value) -> Option<Rect> {
    let result = Rect {
        left: value["left"].as_f64()?.clamp(0.0, 1.0),
        top: value["top"].as_f64()?.clamp(0.0, 1.0),
        right: value["right"].as_f64()?.clamp(0.0, 1.0),
        bottom: value["bottom"].as_f64()?.clamp(0.0, 1.0),
    };
    (result.area() > 0.0).then_some(result)
}

pub fn assign(input: &Value) -> Option<Value> {
    let rtl = input["rtl"].as_bool()?;
    let regions: Vec<_> = input["regions"]
        .as_array()?
        .iter()
        .take(512)
        .map(|region| bounds(&region["source"]))
        .collect();
    let native: Vec<_> = input["detected"]
        .as_array()?
        .iter()
        .take(512)
        .filter_map(|result| {
            let text: String = result["text"]
                .as_str()?
                .chars()
                .take(512)
                .filter(|ch| !ch.is_whitespace() && !ch.is_control())
                .collect();
            text.chars().any(is_japanese_char).then_some(TextBox {
                text,
                bounds: bounds(&result["bounds"])?,
            })
        })
        .collect();

    match assign_native_boxes(native, &regions, rtl) {
        NativeAssignResult::Native(items) => Some(json!({
            "native": items.into_iter().map(|item| {
                let r = item.bounds;
                let source = json!({"left": r.left, "top": r.top, "right": r.right, "bottom": r.bottom});
                json!({"source": source, "room": source, "kind": "dialogue", "ja": item.text})
            }).collect::<Vec<_>>()
        })),
        NativeAssignResult::Texts(matches) => Some(json!({ "texts": matches })),
    }
}
