use super::Rect;
use lilyzono_pipeline::ocr;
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

/// How many of the token ids in `ocr_token_input` to keep, fewer when the reading loops.
#[unsafe(no_mangle)]
pub extern "C" fn ocr_before_loop() -> usize {
    LOGITS.with_borrow(|tokens| ocr::before_loop(tokens))
}

/// The logits `ocr_token_input` made room for.
pub(crate) fn with_logits<T>(read: impl FnOnce(&[f32]) -> T) -> T {
    LOGITS.with_borrow(|logits| read(logits))
}

/// Takes the text `ocr_text_input` made room for.
pub(crate) fn take_text() -> String {
    let bytes = TEXT.take();
    String::from_utf8(bytes)
        .unwrap_or_else(|error| String::from_utf8_lossy(error.as_bytes()).into_owned())
}

/// Leaves a text at `ocr_text_output` and returns its length in bytes.
pub(crate) fn put_text(text: String) -> usize {
    let length = text.len();
    TEXT.set(text.into_bytes());
    length
}

thread_local! {
    static TEXT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static CROP: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static LAYOUT: RefCell<[f64; 9]> = const { RefCell::new([0.0; 9]) };
}

/// Room for `len` bytes of UTF-8 read by `ocr_clean_text`.
#[unsafe(no_mangle)]
pub extern "C" fn ocr_text_input(len: usize) -> *mut u8 {
    TEXT.with_borrow_mut(|text| {
        text.clear();
        text.resize(len, 0);
        text.as_mut_ptr()
    })
}

/// Cleans the decoded text in place and returns its new length in bytes; read
/// it at `ocr_text_output`.
#[unsafe(no_mangle)]
pub extern "C" fn ocr_clean_text() -> usize {
    TEXT.with_borrow_mut(|text| {
        *text = ocr::clean_text(&String::from_utf8_lossy(text)).into_bytes();
        text.len()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn ocr_text_output() -> *const u8 {
    TEXT.with_borrow(|text| text.as_ptr())
}

/// Lays out a cleanup region's crop for a view. Writes nine numbers to
/// `ocr_layout`: the source box, drawn width and height, horizontal and
/// vertical padding, and 1 for light ink. False when there is no crop.
#[unsafe(no_mangle)]
pub extern "C" fn ocr_crop_layout(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    view: usize,
) -> bool {
    let region = lilyzono_pipeline::cleanup::windows::Rect::new(left, top, right, bottom);
    let Some(crop) = ocr::crop_layout(region, view) else {
        return false;
    };
    LAYOUT.set([
        crop.source.left,
        crop.source.top,
        crop.source.right,
        crop.source.bottom,
        crop.width,
        crop.height,
        crop.pad_x,
        crop.pad_y,
        f64::from(u8::from(crop.light_ink)),
    ]);
    true
}

#[unsafe(no_mangle)]
pub extern "C" fn ocr_layout() -> *const f64 {
    LAYOUT.with_borrow(|layout| layout.as_ptr())
}

fn put_crop(crop: Option<Vec<u8>>) -> *const u8 {
    crop.map_or(std::ptr::null(), |crop| {
        CROP.with_borrow_mut(|out| {
            *out = crop;
            out.as_ptr()
        })
    })
}

/// Runs `make` on the `prepare_rgba` page and the mask buffer when both are
/// `width` × `height`.
fn masked_crop(
    width: usize,
    height: usize,
    make: impl FnOnce(&[u8], &[u8]) -> Vec<u8>,
) -> *const u8 {
    let len = width.saturating_mul(height).saturating_mul(4);
    put_crop(super::imaging::with_page_and_mask(|page, mask| {
        (page.len() == len && mask.len() == len).then(|| make(page, mask))
    }))
}

/// Turns the light lettering of the crop in the `prepare_rgba` buffer dark.
/// `width` and `height` include the padding.
#[unsafe(no_mangle)]
pub extern "C" fn ocr_darken_light_ink(
    width: usize,
    height: usize,
    pad_x: usize,
    pad_y: usize,
) -> *const u8 {
    let len = width.saturating_mul(height).saturating_mul(4);
    put_crop(super::imaging::with_rgba(|rgba| {
        (rgba.len() == len).then(|| {
            let mut crop = rgba.to_vec();
            ocr::darken_light_ink(&mut crop, width, height, pad_x, pad_y);
            crop
        })
    }))
}

/// White border `ocr_outlined` adds on each side.
#[unsafe(no_mangle)]
pub extern "C" fn ocr_outlined_margin() -> usize {
    ocr::OUTLINED_MARGIN
}

#[unsafe(no_mangle)]
pub extern "C" fn ocr_outlined(width: usize, height: usize) -> *const u8 {
    masked_crop(width, height, |page, mask| {
        ocr::outlined(page, mask, width, height)
    })
}

/// White border for `ocr_ink_on_paper`, or 0 when the region is not readable.
#[unsafe(no_mangle)]
pub extern "C" fn ocr_masked_margin(width: f64, height: f64) -> usize {
    ocr::masked_margin(width, height).unwrap_or(0)
}

#[unsafe(no_mangle)]
pub extern "C" fn ocr_ink_on_paper(
    width: usize,
    height: usize,
    margin: usize,
    light_ink: bool,
) -> *const u8 {
    masked_crop(width, height, |page, mask| {
        ocr::ink_on_paper(page, mask, width, height, margin, light_ink)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn ocr_effect_fits(width: f64, height: f64) -> bool {
    ocr::effect_fits(width, height)
}

/// The page under the mask `balloon_fill` left, on a white square as wide as
/// the longer side.
#[unsafe(no_mangle)]
pub extern "C" fn ocr_masked_square(width: usize, height: usize) -> *const u8 {
    masked_crop(width, height, |page, mask| {
        ocr::masked_square(page, mask, width, height)
    })
}

/// White border for a region read as it is, or 0 when it is empty.
#[unsafe(no_mangle)]
pub extern "C" fn ocr_plain_padding(width: f64, height: f64) -> f64 {
    ocr::plain_padding(width, height).unwrap_or(0.0)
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
