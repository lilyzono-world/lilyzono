//! LZP project manifest serialization/validation and CBZ/ZIP image archive filtering & sorting.

use super::scene_project::deserialize_scene_manifest;
use serde_json::{Map, Value, json};
use std::cmp::Ordering;
use std::collections::HashSet;

const MAX_MASK_POINTS: usize = 4096;

fn stored_mime(ext: &str) -> &'static str {
    match ext {
        "webp" => "image/webp",
        "avif" => "image/avif",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        _ => "image/png",
    }
}

fn image_archive_mime(ext: &str) -> Option<&'static str> {
    match ext {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        "avif" => Some("image/avif"),
        _ => None,
    }
}

fn extension(name: &str) -> String {
    let value = name.rsplit('.').next().unwrap_or("").to_lowercase();
    if !value.is_empty() && value.len() <= 8 && value.bytes().all(|b| b.is_ascii_alphanumeric()) {
        value
    } else {
        "png".to_owned()
    }
}

fn valid_box(bounds: &Value) -> bool {
    let Some(obj) = bounds.as_object() else {
        return false;
    };
    let read = |k: &str| {
        obj.get(k)
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite() && (0.0..=1.0).contains(v))
    };
    let (Some(l), Some(t), Some(r), Some(b)) =
        (read("left"), read("top"), read("right"), read("bottom"))
    else {
        return false;
    };
    r > l && b > t
}

fn valid_mask_bounds(points: &Value) -> bool {
    let Some(arr) = points.as_array() else {
        return false;
    };
    if arr.len() < 3 || arr.len() > MAX_MASK_POINTS {
        return false;
    }
    let (mut left, mut top, mut right, mut bottom) = (1.0_f64, 1.0_f64, 0.0_f64, 0.0_f64);
    for point in arr {
        let Some(pair) = point.as_array() else {
            return false;
        };
        if pair.len() != 2 {
            return false;
        }
        let (Some(x), Some(y)) = (
            pair[0]
                .as_f64()
                .filter(|v| v.is_finite() && (0.0..=1.0).contains(v)),
            pair[1]
                .as_f64()
                .filter(|v| v.is_finite() && (0.0..=1.0).contains(v)),
        ) else {
            return false;
        };
        left = left.min(x);
        top = top.min(y);
        right = right.max(x);
        bottom = bottom.max(y);
    }
    right > left && bottom > top
}

fn validated_entries(value: &Value) -> Result<Vec<Value>, String> {
    let arr = value
        .as_array()
        .ok_or_else(|| "Dự án có vùng chữ sai định dạng.".to_owned())?;
    if arr.len() > 1000 {
        return Err("Dự án có vùng chữ sai định dạng.".to_owned());
    }
    let mut out = Vec::with_capacity(arr.len());
    for entry in arr {
        let obj = entry
            .as_object()
            .ok_or_else(|| "Dự án có vùng chữ sai định dạng.".to_owned())?;
        let has_poly = obj.contains_key("polygon") && !obj["polygon"].is_null();
        if !obj.get("room").is_some_and(valid_box)
            || !obj.get("source").is_some_and(valid_box)
            || !obj.get("ja").is_some_and(Value::is_string)
            || !obj.get("translation").is_some_and(Value::is_string)
            || (has_poly && !valid_mask_bounds(&obj["polygon"]))
        {
            return Err("Dự án có vùng chữ sai định dạng.".to_owned());
        }
        let mut clean = obj.clone();
        clean.remove("reviewStamp");
        if !clean.get("balloon").is_some_and(valid_box) {
            clean.remove("balloon");
        }
        out.push(Value::Object(clean));
    }
    Ok(out)
}

fn validated_history(value: &Value) -> Option<Value> {
    let record = value.as_object()?;
    let current = record.get("current")?.as_str()?;
    let parse_snapshots = |key: &str| -> Result<Vec<Value>, ()> {
        let Some(raw_list) = record.get(key) else {
            return Ok(Vec::new());
        };
        if raw_list.is_null() {
            return Ok(Vec::new());
        }
        let list = raw_list.as_array().ok_or(())?;
        let start = list.len().saturating_sub(50);
        let mut out = Vec::with_capacity(list.len() - start);
        for item in &list[start..] {
            let obj = item.as_object().ok_or(())?;
            let state = obj.get("state").and_then(Value::as_object).ok_or(())?;
            let font = state.get("font").and_then(Value::as_str).ok_or(())?;
            let label = obj.get("label").and_then(Value::as_str).ok_or(())?;
            let index = obj
                .get("index")
                .and_then(|v| {
                    v.as_i64().or_else(|| {
                        v.as_f64()
                            .filter(|f| f.is_finite() && f.fract() == 0.0)
                            .map(|f| f as i64)
                    })
                })
                .ok_or(())?;
            let entries =
                validated_entries(state.get("entries").unwrap_or(&Value::Null)).map_err(|_| ())?;
            if index < -1 || index >= entries.len() as i64 {
                return Err(());
            }
            let unplaced: Vec<Value> = state
                .get("unplaced")
                .and_then(Value::as_array)
                .map(|arr| arr.iter().filter(|v| v.is_string()).cloned().collect())
                .unwrap_or_default();
            out.push(json!({
                "index": index,
                "label": label.chars().take(160).collect::<String>(),
                "state": {
                    "entries": entries,
                    "font": font.chars().take(150).collect::<String>(),
                    "unplaced": unplaced,
                },
            }));
        }
        Ok(out)
    };
    let past = parse_snapshots("past").ok()?;
    let future = parse_snapshots("future").ok()?;
    Some(json!({
        "current": current.chars().take(160).collect::<String>(),
        "past": past,
        "future": future,
    }))
}

fn validate_studio_frames(value: &Value) -> Vec<Value> {
    let Some(arr) = value.as_array() else {
        return Vec::new();
    };
    let mut frames = Vec::new();
    for item in arr.iter().take(100) {
        let Some(obj) = item.as_object() else {
            continue;
        };
        if let (Some(name), Some(bounds)) =
            (obj.get("name").and_then(Value::as_str), obj.get("bounds"))
            && !name.trim().is_empty()
            && valid_box(bounds)
        {
            frames.push(json!({
                "name": name.chars().take(100).collect::<String>(),
                "bounds": bounds,
            }));
        }
    }
    frames
}

fn strip_transient_fields(value: &Value) -> Value {
    match value {
        Value::Array(arr) => Value::Array(arr.iter().map(strip_transient_fields).collect()),
        Value::Object(obj) => {
            let mut out = Map::new();
            for (k, v) in obj {
                if k == "layoutMask" || k == "layoutSource" {
                    continue;
                }
                out.insert(k.clone(), strip_transient_fields(v));
            }
            Value::Object(out)
        }
        other => other.clone(),
    }
}

/// Build `{ app: "Lilyzono", version: 3, pages }` manifest JSON with transient mask fields stripped.
pub fn build_project_manifest(pages: &Value) -> Value {
    json!({
        "app": "Lilyzono",
        "version": 3,
        "pages": strip_transient_fields(pages),
    })
}

/// Validate an imported `project.json` manifest (v1, v2, v3) and return normalized page plans.
pub fn validate_project_manifest(metadata: &Value) -> Result<Value, String> {
    let version = metadata["version"].as_u64().unwrap_or(0);
    let pages = metadata["pages"].as_array();
    if metadata["app"] != "Lilyzono"
        || !(1..=3).contains(&version)
        || pages.is_none_or(|p| p.is_empty() || p.len() > 120)
    {
        return Err("Phiên bản hoặc số trang của dự án LZP không hợp lệ.".to_owned());
    }
    let pages = pages.unwrap();

    if version >= 2 {
        let mut out_pages = Vec::with_capacity(pages.len());
        for (index, page) in pages.iter().enumerate() {
            let base = format!("pages/{index}/");
            let Some(raw) = page["raw"].as_str() else {
                return Err("Tên ảnh trong dự án LZP không hợp lệ.".to_owned());
            };
            let Some(name) = page["name"].as_str() else {
                return Err("Tên ảnh trong dự án LZP không hợp lệ.".to_owned());
            };
            if !raw.starts_with(&base) {
                return Err("Tên ảnh trong dự án LZP không hợp lệ.".to_owned());
            }
            let raw_mime = stored_mime(&extension(raw));
            let clean_path = page["clean"].as_str().filter(|s| !s.is_empty());
            let base_clean_val = &page["baseClean"];
            if !base_clean_val.is_null()
                && base_clean_val.as_str() != Some("")
                && base_clean_val.as_str() != clean_path
                && base_clean_val.as_str() != Some(format!("{base}base-clean.png").as_str())
            {
                return Err("Tên lớp redraw nền trong dự án LZP không hợp lệ.".to_owned());
            }
            let base_clean_path = if base_clean_val.is_null() || base_clean_val.as_str() == Some("")
            {
                None
            } else {
                base_clean_val.as_str()
            };
            let paint_val = &page["paint"];
            if !paint_val.is_null()
                && paint_val.as_str() != Some("")
                && paint_val.as_str() != Some(format!("{base}paint.png").as_str())
            {
                return Err("Tên lớp vẽ trong dự án LZP không hợp lệ.".to_owned());
            }
            let paint_path = paint_val.as_str().filter(|s| !s.is_empty());
            let mask_val = &page["mask"];
            if !mask_val.is_null()
                && mask_val.as_str() != Some("")
                && mask_val.as_str() != Some(format!("{base}mask.png").as_str())
            {
                return Err("Tên lớp mask trong dự án LZP không hợp lệ.".to_owned());
            }
            let mask_path = mask_val.as_str().filter(|s| !s.is_empty());

            let entries = validated_entries(&page["entries"])?;
            let entries_len = entries.len() as i64;
            let filter_indices = |v: &Value| -> Vec<i64> {
                v.as_array()
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|item| {
                                item.as_i64().filter(|&idx| idx > 0 && idx <= entries_len)
                            })
                            .collect()
                    })
                    .unwrap_or_default()
            };
            let font = page["font"]
                .as_str()
                .filter(|s| !s.is_empty())
                .map_or_else(|| "Arial".to_owned(), |s| s.chars().take(150).collect());
            let cleanup_mode = match page["cleanupMode"].as_str() {
                Some("all") => json!("all"),
                Some("typeset") => json!("typeset"),
                _ => Value::Null,
            };
            let cleanup_strategy = match page["cleanupStrategy"].as_str() {
                Some("safe") => "safe",
                Some("medium") => "medium",
                _ => "koharu",
            };
            let scene_res = deserialize_scene_manifest(&page["scene"], &base)?;
            let unplaced: Vec<Value> = page["unplaced"]
                .as_array()
                .map(|arr| arr.iter().filter(|v| v.is_string()).cloned().collect())
                .unwrap_or_default();

            out_pages.push(json!({
                "raw": raw,
                "name": name,
                "rawMime": raw_mime,
                "studioFrames": validate_studio_frames(&page["studioFrames"]),
                "clean": clean_path,
                "baseClean": base_clean_path,
                "baseCleanSameAsClean": base_clean_path.is_some() && base_clean_path == clean_path,
                "paint": paint_path,
                "mask": mask_path,
                "scene": scene_res["scene"],
                "sceneAssets": scene_res["assets"],
                "entries": entries,
                "font": font,
                "cleanupSkipped": filter_indices(&page["cleanupSkipped"]),
                "baseSkipped": filter_indices(&page["baseSkipped"]),
                "history": validated_history(&page["history"]).unwrap_or(Value::Null),
                "cleanupMode": cleanup_mode,
                "cleanupStrategy": cleanup_strategy,
                "language": if page["language"] == "en" { "en" } else { "vi" },
                "readingOrder": if page["readingOrder"] == "ltr" { "ltr" } else { "rtl" },
                "sfxMode": if page["sfxMode"] == "keep" { "keep" } else { "remove" },
                "keepScreentone": page["keepScreentone"] != false,
                "cleanKey": page["cleanKey"].as_str(),
                "unplaced": unplaced,
                "manual": page["manual"] == true,
                "script": page["script"] == true || page["review"] == true,
                "ocr": page["ocr"] == true,
            }));
        }
        Ok(json!({ "version": version, "pages": out_pages }))
    } else {
        let mut legacy_pages = Vec::with_capacity(pages.len());
        for (index, page) in pages.iter().enumerate() {
            let base = format!("pages/{index}/");
            let Some(raw) = page["raw"].as_str() else {
                return Err("Tên ảnh trong dự án LZP không hợp lệ.".to_owned());
            };
            let Some(name) = page["name"].as_str() else {
                return Err("Tên ảnh trong dự án LZP không hợp lệ.".to_owned());
            };
            if !raw.starts_with(&base) {
                return Err("Tên ảnh trong dự án LZP không hợp lệ.".to_owned());
            }
            let mut layers = Vec::new();
            if let Some(saved) = page["layers"].as_array() {
                for layer in saved {
                    if layer["visible"] == false {
                        continue;
                    }
                    let kind = layer["kind"].as_str().unwrap_or("");
                    if kind != "redraw" && kind != "pixel" {
                        continue;
                    }
                    let path = if kind == "redraw" {
                        Some(format!("{base}working.png"))
                    } else {
                        layer["png"].as_str().map(str::to_owned)
                    };
                    if let Some(path) = path {
                        layers.push(json!({
                            "path": path,
                            "blend": layer["blend"],
                            "opacity": layer["opacity"].as_f64().unwrap_or(1.0),
                        }));
                    }
                }
            }
            let regions = page["regions"].as_array().cloned().unwrap_or_default();
            legacy_pages.push(json!({
                "raw": raw,
                "name": name,
                "rawMime": stored_mime(&extension(raw)),
                "layers": layers,
                "regions": regions,
            }));
        }
        Ok(json!({ "version": 1, "pages": legacy_pages }))
    }
}

/// Convert legacy v1 region tuples into normalized `DialogueEntry` values + `cleanKey`.
pub fn legacy_regions_to_entries(regions: &[Value], width: f64, height: f64) -> Value {
    let relative = |bounds: &Value| -> Option<Value> {
        let arr = bounds.as_array()?;
        if arr.len() != 4 {
            return None;
        }
        let edge =
            |v: &Value, size: f64| -> Option<f64> { Some((v.as_f64()? / size).clamp(0.0, 1.0)) };
        Some(json!({
            "left": edge(&arr[0], width)?,
            "top": edge(&arr[1], height)?,
            "right": edge(&arr[2], width)?,
            "bottom": edge(&arr[3], height)?,
        }))
    };

    let mut entries = Vec::new();
    let mut keys = Vec::new();
    let mut font = None;
    for region in regions {
        if font.is_none()
            && let Some(fam) = region["style"]["family"].as_str()
            && !fam.is_empty()
        {
            font = Some(fam.to_owned());
        }
        let Some(text) = region["text"].as_str() else {
            continue;
        };
        let Some(source) = relative(&region["box"]) else {
            continue;
        };
        let room_src = if !region["manual_rect"].is_null() {
            &region["manual_rect"]
        } else if !region["fitted_lobe"].is_null() {
            &region["fitted_lobe"]
        } else {
            &region["box"]
        };
        let Some(room) = relative(room_src) else {
            continue;
        };
        if valid_box(&source) && valid_box(&room) {
            let translation = text.replace('\u{0003}', "\n");
            let idx = entries.len();
            if !translation.trim().is_empty() {
                keys.push(idx.to_string());
            }
            entries.push(json!({
                "ja": "",
                "translation": translation,
                "source": source,
                "room": room,
                "kind": if region["kind"] == "sfx" { "free_text" } else { "dialogue" },
                "manual": false,
            }));
        }
    }
    json!({
        "entries": entries,
        "cleanKey": keys.join(","),
        "font": font.unwrap_or_else(|| "Arial".to_owned()),
    })
}

fn vi_base_char(ch: char) -> char {
    match ch {
        'à' | 'á' | 'ả' | 'ã' | 'ạ' | 'ă' | 'ằ' | 'ắ' | 'ẳ' | 'ẵ' | 'ặ' | 'â' | 'ầ' | 'ấ' | 'ẩ'
        | 'ẫ' | 'ậ' | 'À' | 'Á' | 'Ả' | 'Ã' | 'Ạ' | 'Ă' | 'Ằ' | 'Ắ' | 'Ẳ' | 'Ẵ' | 'Ặ' | 'Â'
        | 'Ầ' | 'Ấ' | 'Ẩ' | 'Ẫ' | 'Ậ' => 'a',
        'è' | 'é' | 'ẻ' | 'ẽ' | 'ẹ' | 'ê' | 'ề' | 'ế' | 'ể' | 'ễ' | 'ệ' | 'È' | 'É' | 'Ẻ' | 'Ẽ'
        | 'Ẹ' | 'Ê' | 'Ề' | 'Ế' | 'Ể' | 'Ễ' | 'Ệ' => 'e',
        'ì' | 'í' | 'ỉ' | 'ĩ' | 'ị' | 'Ì' | 'Í' | 'Ỉ' | 'Ĩ' | 'Ị' => 'i',
        'ò' | 'ó' | 'ỏ' | 'õ' | 'ọ' | 'ô' | 'ồ' | 'ố' | 'ổ' | 'ỗ' | 'ộ' | 'ơ' | 'ờ' | 'ớ' | 'ở'
        | 'ỡ' | 'ợ' | 'Ò' | 'Ó' | 'Ỏ' | 'Õ' | 'Ọ' | 'Ô' | 'Ồ' | 'Ố' | 'Ổ' | 'Ỗ' | 'Ộ' | 'Ơ'
        | 'Ờ' | 'Ớ' | 'Ở' | 'Ỡ' | 'Ợ' => 'o',
        'ù' | 'ú' | 'ủ' | 'ũ' | 'ụ' | 'ư' | 'ừ' | 'ứ' | 'ử' | 'ữ' | 'ự' | 'Ù' | 'Ú' | 'Ủ' | 'Ũ'
        | 'Ụ' | 'Ư' | 'Ừ' | 'Ứ' | 'Ử' | 'Ữ' | 'Ự' => 'u',
        'ỳ' | 'ý' | 'ỷ' | 'ỹ' | 'ỵ' | 'Ỳ' | 'Ý' | 'Ỷ' | 'Ỹ' | 'Ỵ' => 'y',
        'đ' | 'Đ' => 'd',
        other => other.to_ascii_lowercase(),
    }
}

#[derive(Clone, Copy)]
enum NatTok<'a> {
    Num(&'a str),
    Text(&'a str),
}

fn nat_tokens(s: &str) -> Vec<NatTok<'_>> {
    let mut tokens = Vec::new();
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i].is_ascii_digit() {
            let start = i;
            while i < bytes.len() && bytes[i].is_ascii_digit() {
                i += 1;
            }
            tokens.push(NatTok::Num(&s[start..i]));
        } else {
            let start = i;
            while i < bytes.len() && !bytes[i].is_ascii_digit() {
                i += 1;
            }
            tokens.push(NatTok::Text(&s[start..i]));
        }
    }
    tokens
}

fn natural_vi_cmp(a: &str, b: &str) -> Ordering {
    let ta = nat_tokens(a);
    let tb = nat_tokens(b);
    for (xa, xb) in ta.iter().zip(&tb) {
        let ord = match (xa, xb) {
            (NatTok::Num(na), NatTok::Num(nb)) => {
                let va = na.trim_start_matches('0');
                let vb = nb.trim_start_matches('0');
                va.len()
                    .cmp(&vb.len())
                    .then_with(|| va.cmp(vb))
                    .then_with(|| na.len().cmp(&nb.len()))
            }
            (NatTok::Text(sa), NatTok::Text(sb)) => {
                let mut ord = Ordering::Equal;
                for (ca, cb) in sa.chars().zip(sb.chars()) {
                    ord = vi_base_char(ca).cmp(&vi_base_char(cb));
                    if ord != Ordering::Equal {
                        break;
                    }
                }
                if ord == Ordering::Equal {
                    ord = sa.chars().count().cmp(&sb.chars().count());
                }
                ord
            }
            (NatTok::Num(_), NatTok::Text(_)) => Ordering::Less,
            (NatTok::Text(_), NatTok::Num(_)) => Ordering::Greater,
        };
        if ord != Ordering::Equal {
            return ord;
        }
    }
    ta.len().cmp(&tb.len()).then_with(|| a.cmp(b))
}

/// Filter, natural-sort, validate limits, and assign unique output names for archive images.
pub fn filter_sort_image_archive(
    names: &[String],
    file_name: &str,
    max_pages: isize,
) -> Result<Value, String> {
    if max_pages <= 0 {
        return Err("Bộ ảnh đã đạt giới hạn tối đa.".to_owned());
    }
    let mut entries: Vec<String> = names
        .iter()
        .filter(|name| {
            if name.is_empty()
                || name.ends_with('/')
                || name.starts_with("__MACOSX/")
                || name.contains("/__MACOSX/")
            {
                return false;
            }
            let base = name.rsplit('/').next().unwrap_or("");
            if base.is_empty() || base.starts_with('.') {
                return false;
            }
            let ext = base.rsplit('.').next().unwrap_or("").to_lowercase();
            image_archive_mime(&ext).is_some()
        })
        .cloned()
        .collect();

    if entries.is_empty() {
        return Err(format!(
            "Không tìm thấy ảnh PNG, JPG hoặc WEBP trong {file_name}."
        ));
    }
    if entries.len() as isize > max_pages {
        return Err(format!(
            "Tệp nén có {} ảnh, vượt quá giới hạn còn lại ({max_pages} trang).",
            entries.len()
        ));
    }

    entries.sort_by(|a, b| natural_vi_cmp(a, b));

    let mut used = HashSet::new();
    let out: Vec<Value> = entries
        .into_iter()
        .map(|entry_name| {
            let base = entry_name.rsplit('/').next().unwrap_or(&entry_name);
            let unique_name = if used.contains(base) {
                entry_name.replace('/', "_")
            } else {
                base.to_owned()
            };
            used.insert(unique_name.clone());
            let ext = base.rsplit('.').next().unwrap_or("").to_lowercase();
            let mime = image_archive_mime(&ext).unwrap_or("image/png");
            json!({
                "entryName": entry_name,
                "uniqueName": unique_name,
                "mimeType": mime,
            })
        })
        .collect();
    Ok(json!(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filters_sorts_naturally_and_deduplicates_archive_images() {
        let names: Vec<String> = [
            "__MACOSX/._001.png",
            "ch1/10.png",
            "ch1/notes.txt",
            "ch1/2.jpg",
            "ch1/.DS_Store",
            "ch2/2.jpg",
        ]
        .into_iter()
        .map(String::from)
        .collect();
        let res = filter_sort_image_archive(&names, "chap.cbz", 10).unwrap();
        let arr = res.as_array().unwrap();
        assert_eq!(arr.len(), 3);
        assert_eq!(arr[0]["uniqueName"], "2.jpg");
        assert_eq!(arr[0]["mimeType"], "image/jpeg");
        assert_eq!(arr[1]["uniqueName"], "10.png");
        assert_eq!(arr[2]["uniqueName"], "ch2_2.jpg");
    }

    #[test]
    fn validates_project_manifest_and_strips_transient_fields() {
        let pages = json!([{
            "raw": "pages/0/raw.png",
            "name": "p1.png",
            "clean": null,
            "baseClean": null,
            "paint": null,
            "mask": "pages/0/mask.png",
            "font": "Arial",
            "cleanupStrategy": "koharu",
            "entries": [{
                "ja": "テスト",
                "translation": "Thử nghiệm",
                "kind": "dialogue",
                "room": { "left": 0.1, "top": 0.1, "right": 0.4, "bottom": 0.5 },
                "source": { "left": 0.1, "top": 0.1, "right": 0.4, "bottom": 0.5 },
                "layoutMask": { "box": {} },
                "layoutSource": { "left": 0.1 },
            }],
        }]);
        let manifest = build_project_manifest(&pages);
        assert_eq!(manifest["version"], 3);
        assert!(manifest["pages"][0]["entries"][0]["layoutMask"].is_null());
        assert!(manifest["pages"][0]["entries"][0]["layoutSource"].is_null());

        let validated = validate_project_manifest(&manifest).unwrap();
        assert_eq!(validated["version"], 3);
        assert_eq!(validated["pages"][0]["mask"], "pages/0/mask.png");
        assert_eq!(validated["pages"][0]["cleanupStrategy"], "koharu");

        let mut bad = manifest.clone();
        bad["pages"][0]["mask"] = json!("pages/0/other.png");
        assert!(validate_project_manifest(&bad).is_err());
    }
}
