//! JSON dispatch for translation and OCR ops (`10..=39`) via `page_json`.

use lilyzono_pipeline::ocr::{
    cjk_ocr, comic_layout, japanese_page, manga_ocr,
    sfx_detections::{self, DetectionBoxTuple},
};
use serde_json::{Value, json};

fn as_tuple(v: &Value) -> Option<DetectionBoxTuple> {
    let arr = v.as_array()?;
    if arr.len() != 6 {
        return None;
    }
    Some([
        arr[0].as_f64()?,
        arr[1].as_f64()?,
        arr[2].as_f64()?,
        arr[3].as_f64()?,
        arr[4].as_f64()?,
        arr[5].as_f64()?,
    ])
}

fn as_tuple_list(v: &Value) -> Option<Vec<DetectionBoxTuple>> {
    v.as_array()?.iter().map(as_tuple).collect()
}

fn layout_box_json(b: &comic_layout::LayoutBox) -> Value {
    json!({ "left": b.left, "top": b.top, "right": b.right, "bottom": b.bottom })
}

pub fn dispatch(op: u32, value: &Value) -> Option<Value> {
    match op {
        23 => match value["kind"].as_str()? {
            "uncertain" => {
                let views: Vec<Vec<DetectionBoxTuple>> = value["views"]
                    .as_array()?
                    .iter()
                    .map(as_tuple_list)
                    .collect::<Option<_>>()?;
                let accepted = as_tuple_list(&value["accepted"])?;
                Some(json!({ "boxes": sfx_detections::uncertain_effects(&views, &accepted) }))
            }
            "confirmed_zoom" => {
                let proposal = as_tuple(&value["proposal"])?;
                let enlarged = as_tuple_list(&value["enlarged"])?;
                Some(json!({
                    "box": sfx_detections::confirmed_zoom_effect(proposal, &enlarged)
                }))
            }
            "supplemental" => {
                let primary = as_tuple_list(&value["primary"])?;
                let tiles: Vec<Vec<DetectionBoxTuple>> = value["tiles"]
                    .as_array()?
                    .iter()
                    .map(as_tuple_list)
                    .collect::<Option<_>>()?;
                let cleanup = value["cleanup"].as_bool().unwrap_or(false);
                Some(json!({
                    "boxes": sfx_detections::supplemental_effects(&primary, &tiles, cleanup)
                }))
            }
            _ => None,
        },
        24 => match value["kind"].as_str()? {
            "offsets" => {
                let length = usize::try_from(value["length"].as_u64()?).ok()?;
                let tile_size = usize::try_from(value["tileSize"].as_u64()?).ok()?;
                Some(json!({ "offsets": comic_layout::tile_offsets(length, tile_size) }))
            }
            "filter_slice" => {
                let boxes = as_tuple_list(&value["boxes"])?;
                let slice_left = value["sliceLeft"].as_f64()?;
                let slice_width = value["sliceWidth"].as_f64()?;
                let image_width = value["imageWidth"].as_f64()?;
                Some(json!({
                    "boxes": comic_layout::filter_slice_detections(&boxes, slice_left, slice_width, image_width)
                }))
            }
            "filter_tile" => {
                let boxes = as_tuple_list(&value["boxes"])?;
                let x = value["x"].as_f64()?;
                let y = value["y"].as_f64()?;
                let width = value["width"].as_f64()?;
                let height = value["height"].as_f64()?;
                let image_width = value["imageWidth"].as_f64()?;
                let image_height = value["imageHeight"].as_f64()?;
                Some(json!({
                    "boxes": comic_layout::filter_tile_detections(&boxes, x, y, width, height, image_width, image_height)
                }))
            }
            "weak_crops" => {
                let primary = as_tuple_list(&value["primary"])?;
                let all = as_tuple_list(&value["all"])?;
                let image_width = value["imageWidth"].as_f64()?;
                let image_height = value["imageHeight"].as_f64()?;
                let crops: Vec<Value> = comic_layout::weak_vertical_effect_crops(
                    &primary,
                    &all,
                    image_width,
                    image_height,
                )
                .into_iter()
                .map(|(proposal, [left, top, right, bottom])| {
                    json!({
                        "proposal": proposal,
                        "crop": { "left": left, "top": top, "right": right, "bottom": bottom }
                    })
                })
                .collect();
                Some(json!({ "crops": crops }))
            }
            "zoom_box" => {
                let proposal = as_tuple(&value["proposal"])?;
                let image_width = value["imageWidth"].as_f64()?;
                let image_height = value["imageHeight"].as_f64()?;
                let [x, y, width, height] =
                    comic_layout::zoom_crop_box(proposal, image_width, image_height);
                Some(json!({ "x": x, "y": y, "width": width, "height": height }))
            }
            "build_entries" => {
                let regions = as_tuple_list(&value["regions"])?;
                let balloons = as_tuple_list(&value["balloons"])?;
                let rooms: Vec<[f64; 4]> = value["rooms"]
                    .as_array()?
                    .iter()
                    .map(|r| {
                        Some([
                            r["left"].as_f64()?,
                            r["top"].as_f64()?,
                            r["right"].as_f64()?,
                            r["bottom"].as_f64()?,
                        ])
                    })
                    .collect::<Option<_>>()?;
                let panels: Vec<Option<[f64; 4]>> = value["panels"]
                    .as_array()?
                    .iter()
                    .map(|p| {
                        if p.is_null() {
                            Some(None)
                        } else {
                            Some(Some([
                                p["left"].as_f64()?,
                                p["top"].as_f64()?,
                                p["right"].as_f64()?,
                                p["bottom"].as_f64()?,
                            ]))
                        }
                    })
                    .collect::<Option<_>>()?;
                let image_width = value["imageWidth"].as_f64()?;
                let image_height = value["imageHeight"].as_f64()?;
                let entries: Vec<Value> = comic_layout::build_layout_entries(
                    &regions,
                    &balloons,
                    &rooms,
                    &panels,
                    image_width,
                    image_height,
                )
                .into_iter()
                .map(|e| {
                    let mut obj = serde_json::Map::new();
                    obj.insert(
                        "kind".into(),
                        Value::String(
                            if e.kind_dialogue {
                                "dialogue"
                            } else {
                                "free_text"
                            }
                            .into(),
                        ),
                    );
                    if let Some(p) = &e.panel {
                        obj.insert("panel".into(), layout_box_json(p));
                    }
                    if e.outlined_effect {
                        obj.insert("outlinedEffect".into(), Value::Bool(true));
                    }
                    if e.corroborated_small {
                        obj.insert("corroboratedSmall".into(), Value::Bool(true));
                    }
                    if let Some(b) = &e.balloon {
                        obj.insert("balloon".into(), layout_box_json(b));
                    }
                    obj.insert("ja".into(), Value::String(String::new()));
                    obj.insert("source".into(), layout_box_json(&e.source));
                    obj.insert("room".into(), layout_box_json(&e.room));
                    Value::Object(obj)
                })
                .collect();
                Some(json!({ "entries": entries }))
            }
            _ => None,
        },
        25 => match value["kind"].as_str()? {
            "parse_dict" => {
                let raw = value["raw"].as_str()?;
                Some(json!({ "dict": cjk_ocr::parse_pp_ocr_dict(raw) }))
            }
            "cjk_auto_sample" => {
                let regions: Vec<(bool, f64)> = value["regions"]
                    .as_array()?
                    .iter()
                    .map(|r| Some((r["dialogue"].as_bool()?, r["area"].as_f64()?)))
                    .collect::<Option<_>>()?;
                Some(json!({ "indices": cjk_ocr::select_auto_lang_indices(&regions) }))
            }
            "manga_finish" => {
                let text = value["text"].as_str()?;
                let log_confidence = value["logConfidence"].as_f64()?;
                let token_count = usize::try_from(value["tokenCount"].as_u64()?).ok()?;
                Some(json!({
                    "text": manga_ocr::clean_decoded_manga_ocr_text(text),
                    "confidence": manga_ocr::manga_ocr_confidence(log_confidence, token_count),
                }))
            }
            "manga_crop_layout" => {
                let w = i32::try_from(value["w"].as_i64()?).ok()?;
                let h = i32::try_from(value["h"].as_i64()?).ok()?;
                let scale = value["scale"].as_f64()?;
                let padding = value["padding"].as_f64()?;
                Some(json!({ "layout": manga_ocr::cleanup_crop_layout(w, h, scale, padding) }))
            }
            "manga_margins" => {
                let w = usize::try_from(value["w"].as_u64()?).ok()?;
                let h = usize::try_from(value["h"].as_u64()?).ok()?;
                Some(json!({
                    "maskedMargin": manga_ocr::masked_crop_margin(w, h),
                    "regionPadding": manga_ocr::region_crop_padding(w, h),
                }))
            }
            "japanese_page_simple" => {
                let simple = japanese_page::should_use_simple_ocr_layout(
                    value["detector"].as_str(),
                    value["cpuOnly"].as_bool()?,
                    value["liveTab"].as_bool()?,
                    value["sourceLang"].as_str()?,
                    value["rtl"].as_bool()?,
                    value["recognize"].as_bool()?,
                    value["reviewStartedAt"].as_f64(),
                    value["sfxMode"].as_str()?,
                );
                Some(json!({ "simple": simple }))
            }
            "japanese_page_merge" => {
                let texts: Vec<String> = value["texts"]
                    .as_array()?
                    .iter()
                    .map(|v| Some(v.as_str()?.to_string()))
                    .collect::<Option<_>>()?;
                let is_free_text: Vec<bool> = value["isFreeText"]
                    .as_array()?
                    .iter()
                    .map(|v| v.as_bool())
                    .collect::<Option<_>>()?;
                let extra: Vec<String> = value["extra"]
                    .as_array()?
                    .iter()
                    .map(|v| Some(v.as_str()?.to_string()))
                    .collect::<Option<_>>()?;
                Some(json!({
                    "merged": japanese_page::merge_region_ocr_texts(&texts, &is_free_text, &extra)
                }))
            }
            _ => None,
        },
        _ => lilyzono_translation::dispatch(op, value),
    }
}
