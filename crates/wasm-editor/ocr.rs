use super::Rect;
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
    LOGITS.with_borrow(|logits| {
        let Some(&first) = logits.first() else {
            return 0;
        };
        let mut best = (0, first);
        for (index, &logit) in logits.iter().enumerate().skip(1) {
            if logit > best.1 {
                best = (index, logit);
            }
        }
        best.0
    })
}

struct TextBox {
    text: String,
    bounds: Rect,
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

fn japanese(ch: char) -> bool {
    matches!(ch, '\u{3040}'..='\u{30ff}' | '\u{31f0}'..='\u{31ff}' | '\u{3400}'..='\u{4dbf}' |
        '\u{4e00}'..='\u{9fff}' | '\u{f900}'..='\u{faff}' | '\u{ff66}'..='\u{ff9d}' | '\u{20000}'..='\u{323af}')
}

fn reading_order(items: &mut [TextBox], rtl: bool) {
    items.sort_by(|a, b| a.bounds.top.total_cmp(&b.bounds.top));
    let mut index = 0;
    while index < items.len() {
        let first = items[index].bounds;
        let count = items[index + 1..]
            .iter()
            .take_while(|item| {
                let next = item.bounds;
                let overlap = first.bottom.min(next.bottom) - first.top.max(next.top);
                overlap > (first.bottom - first.top).min(next.bottom - next.top) * 0.45
            })
            .count();
        items[index..=index + count].sort_by(|a, b| {
            if rtl {
                b.bounds.right.total_cmp(&a.bounds.right)
            } else {
                a.bounds.left.total_cmp(&b.bounds.left)
            }
        });
        index += count + 1;
    }
}

pub fn assign(input: &Value) -> Option<Value> {
    let rtl = input["rtl"].as_bool()?;
    let regions: Vec<_> = input["regions"]
        .as_array()?
        .iter()
        .take(512)
        .map(|region| bounds(&region["source"]))
        .collect();
    let mut native: Vec<_> = input["detected"]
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
            text.chars().any(japanese).then_some(TextBox {
                text,
                bounds: bounds(&result["bounds"])?,
            })
        })
        .collect();
    reading_order(&mut native, rtl);
    if regions.is_empty() {
        return Some(json!({"native": native.into_iter().map(|item| {
            let r = item.bounds;
            let source = json!({"left":r.left,"top":r.top,"right":r.right,"bottom":r.bottom});
            json!({"source":source,"room":source,"kind":"dialogue","ja":item.text})
        }).collect::<Vec<_>>() }));
    }
    let mut matches = vec![String::new(); regions.len()];
    for item in native {
        let best = regions
            .iter()
            .enumerate()
            .filter_map(|(index, region)| {
                let region = (*region)?;
                let overlap = region.overlap(item.bounds) / item.bounds.area();
                (overlap >= 0.55).then_some((index, overlap))
            })
            .max_by(|(_, a), (_, b)| a.total_cmp(b));
        if let Some((index, _)) = best {
            matches[index].push_str(&item.text);
        }
    }
    Some(json!({"texts": matches}))
}
