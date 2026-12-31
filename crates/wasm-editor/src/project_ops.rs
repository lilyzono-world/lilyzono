//! WASM exports and JSON operations (70..=74 and 80) for `lilyzono_pipeline::project`.

use lilyzono_pipeline::project::{
    self, CURRENT_PROJECT_VERSION, LegacyRegionInput, MAX_ENTRIES, MAX_HISTORY_SNAPSHOTS,
    MAX_STUDIO_FRAMES, PSD_TYPE_DATA_MATRIX_BYTES, PSD_TYPE_DATA_MIN_LEN,
};
use serde_json::{Map, Value, json};
use std::cell::RefCell;

#[derive(Default)]
struct ProjectOpsState {
    input: Vec<u8>,
    output: Vec<u8>,
}

thread_local! {
    static STATE: RefCell<ProjectOpsState> = RefCell::default();
}

#[unsafe(no_mangle)]
pub extern "C" fn prepare_project_bytes(len: usize) -> *mut u8 {
    STATE.with_borrow_mut(|s| {
        s.input.clear();
        s.input.resize(len, 0);
        s.input.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn project_ops_output_ptr() -> *const u8 {
    STATE.with_borrow(|s| s.output.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn project_size_within_limit(bytes: f64) -> bool {
    project::size_within_project_limit(bytes)
}

#[unsafe(no_mangle)]
pub extern "C" fn project_max_pages_valid(max_pages: f64) -> bool {
    project::max_pages_valid(max_pages)
}

/// Computes `file_extension(name)` on `prepare_project_bytes[..name_len]` and writes the ASCII
/// extension to `project_ops_output_ptr`.
#[unsafe(no_mangle)]
pub extern "C" fn project_file_extension(name_len: usize) -> usize {
    STATE.with_borrow_mut(|s| {
        let name = s
            .input
            .get(..name_len)
            .and_then(|bytes| std::str::from_utf8(bytes).ok())
            .unwrap_or("");
        let ext = project::file_extension(name);
        s.output.clear();
        s.output.extend_from_slice(ext.as_bytes());
        s.output.len()
    })
}

/// Patches the 48-byte big-endian PSD `typeData` affine matrix uploaded into
/// `prepare_project_bytes(48)` and writes the updated 48 bytes to `project_ops_output_ptr`.
/// Returns `false` if `data_len < 52` or the input buffer has fewer than 48 bytes.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn project_psd_update_type_data(
    a: f64,
    b: f64,
    c: f64,
    d: f64,
    e: f64,
    f: f64,
    orig_left: f64,
    orig_top: f64,
    data_len: usize,
) -> bool {
    if data_len < PSD_TYPE_DATA_MIN_LEN {
        return false;
    }
    STATE.with_borrow_mut(|s| {
        let Some(slice) = s.input.get(..PSD_TYPE_DATA_MATRIX_BYTES) else {
            return false;
        };
        let mut matrix_bytes: [u8; PSD_TYPE_DATA_MATRIX_BYTES] = slice.try_into().unwrap();
        project::patch_psd_type_matrix_bytes(
            &mut matrix_bytes,
            [a, b, c, d, e, f],
            orig_left,
            orig_top,
        );
        s.output.clear();
        s.output.extend_from_slice(&matrix_bytes);
        true
    })
}

/// Parses hex byte pairs from `prepare_project_bytes[..color_len]` and writes the channel bytes
/// to `project_ops_output_ptr`.
#[unsafe(no_mangle)]
pub extern "C" fn project_parse_hex_rgb(color_len: usize) -> usize {
    STATE.with_borrow_mut(|s| {
        let color = s
            .input
            .get(..color_len)
            .and_then(|bytes| std::str::from_utf8(bytes).ok())
            .unwrap_or("");
        let rgb = project::parse_hex_rgb(color);
        s.output.clear();
        s.output.extend_from_slice(&rgb);
        s.output.len()
    })
}

fn completed_stages(value: &Value) -> Option<Vec<&str>> {
    let stages = value.as_array()?.iter().filter_map(Value::as_str);
    Some(project::normalize_completed_stages(stages))
}

fn strip_transient_fields(value: &Value) -> Value {
    match value {
        Value::Array(arr) => Value::Array(arr.iter().map(strip_transient_fields).collect()),
        Value::Object(obj) => {
            let mut out = Map::new();
            for (k, v) in obj {
                if project::is_transient_manifest_key(k) {
                    continue;
                }
                if k == "completedStages" {
                    if let Some(stages) = completed_stages(v) {
                        out.insert(k.clone(), json!(stages));
                    }
                } else {
                    out.insert(k.clone(), strip_transient_fields(v));
                }
            }
            Value::Object(out)
        }
        other => other.clone(),
    }
}

/// Op 70: build `{ app: "Lilyzono", version: 3, pages }` with transient mask keys stripped, and
/// `glossary` when the project has names and terms.
pub(crate) fn build_manifest(value: &Value) -> Option<Value> {
    let pages = value.get("pages")?;
    let mut manifest = json!({
        "app": "Lilyzono",
        "version": CURRENT_PROJECT_VERSION,
        "pages": strip_transient_fields(pages),
    });
    if let Some(glossary) = value.get("glossary").and_then(Value::as_str)
        && !glossary.trim().is_empty()
    {
        manifest["glossary"] = json!(glossary);
    }
    Some(manifest)
}

fn is_js_truthy(val: Option<&Value>) -> bool {
    match val {
        None | Some(Value::Null) | Some(Value::Bool(false)) => false,
        Some(Value::Number(n)) => n.as_f64().is_some_and(|f| f != 0.0 && !f.is_nan()),
        Some(Value::String(s)) => !s.is_empty(),
        Some(Value::Bool(true)) | Some(Value::Array(_)) | Some(Value::Object(_)) => true,
    }
}

fn js_strict_eq(a: Option<&Value>, b: Option<&Value>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(Value::Null), Some(Value::Null)) => true,
        (Some(Value::Bool(x)), Some(Value::Bool(y))) => x == y,
        (Some(Value::String(x)), Some(Value::String(y))) => x == y,
        (Some(Value::Number(x)), Some(Value::Number(y))) => {
            x.as_f64().zip(y.as_f64()).is_some_and(|(fx, fy)| fx == fy)
        }
        _ => false,
    }
}

fn valid_box_value(bounds: &Value) -> bool {
    let Some(obj) = bounds.as_object() else {
        return false;
    };
    let read = |key: &str| obj.get(key).and_then(Value::as_f64);
    let (Some(left), Some(top), Some(right), Some(bottom)) =
        (read("left"), read("top"), read("right"), read("bottom"))
    else {
        return false;
    };
    project::is_valid_normalized_box(left, top, right, bottom)
}

fn valid_mask_polygon_value(points: &Value) -> bool {
    let Some(arr) = points.as_array() else {
        return false;
    };
    if arr.len() < 3 || arr.len() > lilyzono_pipeline::cleanup::boundaries::MAX_MASK_POINTS {
        return false;
    }
    let mut parsed = Vec::with_capacity(arr.len());
    for point in arr {
        let Some(pair) = point.as_array() else {
            return false;
        };
        if pair.len() != 2 {
            return false;
        }
        let (Some(x), Some(y)) = (pair[0].as_f64(), pair[1].as_f64()) else {
            return false;
        };
        parsed.push([x, y]);
    }
    project::is_valid_mask_polygon(&parsed)
}

fn validated_entries(value: Option<&Value>) -> Result<Vec<Value>, &'static str> {
    let err = "Dự án có vùng chữ sai định dạng.";
    let Some(arr) = value.and_then(Value::as_array) else {
        return Err(err);
    };
    if arr.len() > MAX_ENTRIES {
        return Err(err);
    }
    let mut out = Vec::with_capacity(arr.len());
    for entry in arr {
        let Some(obj) = entry.as_object() else {
            return Err(err);
        };
        let has_polygon = obj.contains_key("polygon");
        if !obj.get("room").is_some_and(valid_box_value)
            || !obj.get("source").is_some_and(valid_box_value)
            || !obj.get("ja").is_some_and(Value::is_string)
            || !obj.get("translation").is_some_and(Value::is_string)
            || (has_polygon && !valid_mask_polygon_value(&obj["polygon"]))
        {
            return Err(err);
        }
        let mut clean = obj.clone();
        clean.shift_remove("reviewStamp");
        let balloon = clean.shift_remove("balloon");
        if let Some(b) = balloon
            && valid_box_value(&b)
        {
            clean.insert("balloon".to_owned(), b);
        }
        out.push(Value::Object(clean));
    }
    Ok(out)
}

fn validated_history(value: Option<&Value>) -> Option<Value> {
    let record = value?.as_object()?;
    let current = record.get("current")?.as_str()?;
    let parse_snapshots = |key: &str| -> Result<Vec<Value>, ()> {
        let Some(raw_list) = record.get(key) else {
            return Ok(Vec::new());
        };
        let list = raw_list.as_array().ok_or(())?;
        let start = list.len().saturating_sub(MAX_HISTORY_SNAPSHOTS);
        let mut out = Vec::with_capacity(list.len() - start);
        for item in &list[start..] {
            let obj = item.as_object().ok_or(())?;
            let state = obj.get("state").and_then(Value::as_object).ok_or(())?;
            let font = state.get("font").and_then(Value::as_str).ok_or(())?;
            let label = obj.get("label").and_then(Value::as_str).ok_or(())?;
            let raw_index = obj.get("index").and_then(Value::as_f64).ok_or(())?;
            let entries = validated_entries(state.get("entries")).map_err(|_| ())?;
            let index = project::valid_history_index(raw_index, entries.len()).ok_or(())?;
            let unplaced_arr = state.get("unplaced").and_then(Value::as_array).ok_or(())?;
            let unplaced: Vec<Value> = unplaced_arr
                .iter()
                .filter(|v| v.is_string())
                .cloned()
                .collect();
            let mut snapshot = json!({
                "index": index,
                "label": project::truncate_history_label(label),
                "state": {
                    "entries": entries,
                    "font": project::truncate_history_font(font),
                    "unplaced": unplaced,
                },
            });
            if let Some(group) = history_group(obj.get("group")) {
                snapshot["group"] = json!(group);
            }
            out.push(snapshot);
        }
        Ok(out)
    };
    let past = parse_snapshots("past").ok()?;
    let future = parse_snapshots("future").ok()?;
    let mut history = json!({
        "current": project::truncate_history_label(current),
        "past": past,
        "future": future,
    });
    if let Some(group) = history_group(record.get("currentGroup")) {
        history["currentGroup"] = json!(group);
    }
    Some(history)
}

/// The id that steps made on several pages at once share, a UUID.
fn history_group(value: Option<&Value>) -> Option<&str> {
    value?
        .as_str()
        .filter(|id| id.len() == 36 && id.chars().all(|ch| ch.is_ascii_hexdigit() || ch == '-'))
}

fn validate_studio_frames(value: Option<&Value>) -> Vec<Value> {
    let Some(arr) = value.and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut frames = Vec::new();
    for item in arr.iter().take(MAX_STUDIO_FRAMES) {
        let Some(obj) = item.as_object() else {
            continue;
        };
        let Some(raw_name) = obj.get("name").and_then(Value::as_str) else {
            continue;
        };
        let Some(name) = project::normalize_studio_frame_name(raw_name) else {
            continue;
        };
        let Some(bounds) = obj.get("bounds") else {
            continue;
        };
        if valid_box_value(bounds) {
            frames.push(json!({
                "name": name,
                "bounds": bounds,
            }));
        }
    }
    frames
}

/// Op 71: validate an imported `project.json` manifest (v1, v2, v3) and return page plans.
pub(crate) fn validate_manifest(metadata: &Value) -> Option<Value> {
    let err = |msg: &str| Some(json!({ "ok": false, "error": msg }));
    let Some(meta_obj) = metadata.as_object() else {
        return err("Phiên bản hoặc số trang của dự án LZP không hợp lệ.");
    };
    let app = meta_obj.get("app").and_then(Value::as_str);
    let version_f = meta_obj.get("version").and_then(Value::as_f64);
    let pages_arr = meta_obj.get("pages").and_then(Value::as_array);
    let version =
        match project::validate_project_header(app, version_f, pages_arr.map_or(0, Vec::len)) {
            Ok(v) => v,
            Err(msg) => return err(msg),
        };
    let pages = pages_arr.unwrap();

    if version >= 2 {
        let glossary = match meta_obj.get("glossary") {
            None => "",
            Some(Value::String(text)) if project::is_valid_glossary(text) => text,
            Some(_) => return err("Danh sách tên và thuật ngữ trong dự án LZP không hợp lệ."),
        };
        let mut out_pages = Vec::with_capacity(pages.len());
        for (index, page) in pages.iter().enumerate() {
            let base = project::page_base_prefix(index);
            let Some(page_obj) = page.as_object() else {
                return err("Tên ảnh trong dự án LZP không hợp lệ.");
            };
            let Some(raw) = page_obj.get("raw").and_then(Value::as_str) else {
                return err("Tên ảnh trong dự án LZP không hợp lệ.");
            };
            let Some(name) = page_obj.get("name").and_then(Value::as_str) else {
                return err("Tên ảnh trong dự án LZP không hợp lệ.");
            };
            if !project::is_valid_raw_path(raw, &base) {
                return err("Tên ảnh trong dự án LZP không hợp lệ.");
            }
            let raw_mime = project::stored_mime_for_path(raw);

            let clean_val = page_obj.get("clean");
            let clean_path = clean_val.and_then(Value::as_str).filter(|s| !s.is_empty());

            let base_clean_val = page_obj.get("baseClean");
            let (base_clean_path, base_clean_same_as_clean) = if is_js_truthy(base_clean_val) {
                let same = js_strict_eq(base_clean_val, clean_val);
                let expected = project::expected_base_clean_path(&base);
                if !same && base_clean_val.and_then(Value::as_str) != Some(expected.as_str()) {
                    return err("Tên lớp redraw nền trong dự án LZP không hợp lệ.");
                }
                if same {
                    (clean_path.map(str::to_owned), true)
                } else {
                    (Some(expected), false)
                }
            } else {
                (None, false)
            };

            let paint_val = page_obj.get("paint");
            let expected_paint = project::expected_paint_path(&base);
            if is_js_truthy(paint_val)
                && paint_val.and_then(Value::as_str) != Some(expected_paint.as_str())
            {
                return err("Tên lớp vẽ trong dự án LZP không hợp lệ.");
            }
            let paint_path = paint_val.and_then(Value::as_str).filter(|s| !s.is_empty());

            let mask_val = page_obj.get("mask");
            let expected_mask = project::expected_mask_path(&base);
            if is_js_truthy(mask_val)
                && mask_val.and_then(Value::as_str) != Some(expected_mask.as_str())
            {
                return err("Tên lớp mask trong dự án LZP không hợp lệ.");
            }
            let mask_path = mask_val.and_then(Value::as_str).filter(|s| !s.is_empty());

            let entries = match validated_entries(page_obj.get("entries")) {
                Ok(entries) => entries,
                Err(msg) => return err(msg),
            };
            let filter_skipped = |val: Option<&Value>| -> Vec<usize> {
                val.and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|item| {
                                item.as_f64()
                                    .and_then(|n| project::valid_skipped_index(n, entries.len()))
                            })
                            .collect()
                    })
                    .unwrap_or_default()
            };
            let font = project::normalize_font_name(page_obj.get("font").and_then(Value::as_str));
            let cleanup_mode = project::normalize_cleanup_mode(
                page_obj.get("cleanupMode").and_then(Value::as_str),
            );
            let cleanup_strategy = project::normalize_cleanup_strategy(
                page_obj.get("cleanupStrategy").and_then(Value::as_str),
            );
            let language =
                project::normalize_language(page_obj.get("language").and_then(Value::as_str));
            let source_lang = project::normalize_source_language(
                page_obj.get("sourceLang").and_then(Value::as_str),
            );
            let reading_order = project::normalize_reading_order(
                page_obj.get("readingOrder").and_then(Value::as_str),
            );
            let sfx_mode =
                project::normalize_sfx_mode(page_obj.get("sfxMode").and_then(Value::as_str));
            let keep_screentone = page_obj.get("keepScreentone") != Some(&Value::Bool(false));
            let clean_key = page_obj.get("cleanKey").and_then(Value::as_str);
            let unplaced: Vec<Value> = page_obj
                .get("unplaced")
                .and_then(Value::as_array)
                .map(|arr| arr.iter().filter(|v| v.is_string()).cloned().collect())
                .unwrap_or_default();
            let manual = page_obj.get("manual") == Some(&Value::Bool(true));
            let script = page_obj.get("script") == Some(&Value::Bool(true))
                || page_obj.get("review") == Some(&Value::Bool(true));
            let ocr = page_obj.get("ocr") == Some(&Value::Bool(true));

            out_pages.push(json!({
                "base": base,
                "raw": raw,
                "name": name,
                "rawMime": raw_mime,
                "studioFrames": validate_studio_frames(page_obj.get("studioFrames")),
                "clean": clean_path,
                "baseClean": base_clean_path,
                "baseCleanSameAsClean": base_clean_same_as_clean,
                "paint": paint_path,
                "mask": mask_path,
                "entries": entries,
                "font": font,
                "cleanupSkipped": filter_skipped(page_obj.get("cleanupSkipped")),
                "baseSkipped": filter_skipped(page_obj.get("baseSkipped")),
                "completedStages": page_obj.get("completedStages").and_then(completed_stages),
                "history": validated_history(page_obj.get("history")),
                "cleanupMode": cleanup_mode,
                "cleanupStrategy": cleanup_strategy,
                "language": language,
                "readingOrder": reading_order,
                "sourceLang": source_lang,
                "sfxMode": sfx_mode,
                "keepScreentone": keep_screentone,
                "cleanKey": clean_key,
                "unplaced": unplaced,
                "manual": manual,
                "script": script,
                "ocr": ocr,
            }));
        }
        Some(json!({ "ok": true, "version": version, "pages": out_pages, "glossary": glossary }))
    } else {
        let mut legacy_pages = Vec::with_capacity(pages.len());
        for (index, page) in pages.iter().enumerate() {
            let base = project::page_base_prefix(index);
            let Some(page_obj) = page.as_object() else {
                return err("Tên ảnh trong dự án LZP không hợp lệ.");
            };
            let Some(raw) = page_obj.get("raw").and_then(Value::as_str) else {
                return err("Tên ảnh trong dự án LZP không hợp lệ.");
            };
            let Some(name) = page_obj.get("name").and_then(Value::as_str) else {
                return err("Tên ảnh trong dự án LZP không hợp lệ.");
            };
            if !project::is_valid_raw_path(raw, &base) {
                return err("Tên ảnh trong dự án LZP không hợp lệ.");
            }
            let mut layers = Vec::new();
            if let Some(saved) = page_obj.get("layers").and_then(Value::as_array) {
                for layer in saved {
                    let Some(layer_obj) = layer.as_object() else {
                        continue;
                    };
                    if layer_obj.get("visible") == Some(&Value::Bool(false)) {
                        continue;
                    }
                    let path = match layer_obj.get("kind").and_then(Value::as_str) {
                        Some("redraw") => Some(project::expected_legacy_working_path(&base)),
                        Some("pixel") => layer_obj
                            .get("png")
                            .and_then(Value::as_str)
                            .map(str::to_owned),
                        _ => None,
                    };
                    if let Some(path) = path {
                        layers.push(json!({
                            "path": path,
                            "blend": project::normalize_legacy_blend(
                                layer_obj.get("blend").and_then(Value::as_str),
                            ),
                            "opacity": project::clamp_legacy_opacity(
                                layer_obj.get("opacity").and_then(Value::as_f64),
                            ),
                        }));
                    }
                }
            }
            let regions = page_obj
                .get("regions")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            legacy_pages.push(json!({
                "raw": raw,
                "name": name,
                "rawMime": project::stored_mime_for_path(raw),
                "layers": layers,
                "regions": regions,
            }));
        }
        Some(json!({ "ok": true, "version": 1, "pages": legacy_pages }))
    }
}

fn json_to_js_number(val: &Value) -> f64 {
    match val {
        Value::Number(n) => n.as_f64().unwrap_or(f64::NAN),
        Value::Null => 0.0,
        Value::Bool(false) => 0.0,
        Value::Bool(true) => 1.0,
        Value::String(s) => project::js_string_to_number(s),
        Value::Array(arr) => match arr.len() {
            0 => 0.0,
            1 => json_to_js_number(&arr[0]),
            _ => f64::NAN,
        },
        Value::Object(_) => f64::NAN,
    }
}

fn json_bounds_tuple(val: &Value) -> Option<[f64; 4]> {
    let arr = val.as_array()?;
    let read = |idx: usize| arr.get(idx).map_or(f64::NAN, json_to_js_number);
    Some([read(0), read(1), read(2), read(3)])
}

/// Op 72: convert legacy v1 region records into normalized `DialogueEntry` values + `cleanKey` + `font`.
pub(crate) fn legacy_regions(value: &Value) -> Option<Value> {
    let width = value.get("width")?.as_f64()?;
    let height = value.get("height")?.as_f64()?;
    let regions_arr = value.get("regions")?.as_array()?;
    let mut inputs = Vec::with_capacity(regions_arr.len());
    for region in regions_arr {
        let Some(obj) = region.as_object() else {
            continue;
        };
        let font_family = obj
            .get("style")
            .and_then(Value::as_object)
            .and_then(|s| s.get("family"))
            .and_then(Value::as_str)
            .map(str::to_owned);
        let box_val = obj.get("box");
        let box_bounds = box_val.and_then(json_bounds_tuple);
        let room_val = obj
            .get("manual_rect")
            .filter(|v| !v.is_null())
            .or_else(|| obj.get("fitted_lobe").filter(|v| !v.is_null()))
            .or(box_val);
        let room_bounds = room_val.and_then(json_bounds_tuple);
        let text = obj.get("text").and_then(Value::as_str).map(str::to_owned);
        let is_sfx = obj.get("kind").and_then(Value::as_str) == Some("sfx");
        inputs.push(LegacyRegionInput {
            box_bounds,
            room_bounds,
            text,
            is_sfx,
            font_family,
        });
    }
    let result = project::convert_legacy_regions(&inputs, width, height);
    let entries: Vec<Value> = result
        .entries
        .into_iter()
        .map(|entry| {
            json!({
                "ja": "",
                "translation": entry.translation,
                "source": {
                    "left": entry.source[0],
                    "top": entry.source[1],
                    "right": entry.source[2],
                    "bottom": entry.source[3],
                },
                "room": {
                    "left": entry.room[0],
                    "top": entry.room[1],
                    "right": entry.room[2],
                    "bottom": entry.room[3],
                },
                "kind": entry.kind,
                "manual": false,
            })
        })
        .collect();
    Some(json!({
        "entries": entries,
        "cleanKey": result.clean_key,
        "font": result.font,
    }))
}

/// Op 73: filter archive image entry names and enforce `maxPages`.
pub(crate) fn filter_image_archive(value: &Value) -> Option<Value> {
    let names_arr = value.get("names")?.as_array()?;
    let names: Vec<String> = names_arr
        .iter()
        .filter_map(|v| v.as_str().map(str::to_owned))
        .collect();
    let file_name = value.get("fileName")?.as_str()?;
    let max_pages = match value.get("maxPages").and_then(Value::as_f64) {
        Some(n) => n,
        None if value.get("infiniteMax") == Some(&Value::Bool(true)) => f64::INFINITY,
        None => f64::NAN,
    };
    match project::filter_image_archive_entries(&names, file_name, max_pages) {
        Ok(entries) => Some(json!({ "ok": true, "entries": entries })),
        Err(error) => Some(json!({ "ok": false, "error": error })),
    }
}

/// Op 80: name a chapter and its pages for batch export.
pub(crate) fn batch_names(value: &Value) -> Option<Value> {
    let id = usize::try_from(value.get("id")?.as_u64()?).ok()?;
    let label = value.get("label")?.as_str()?;
    let pages = value
        .get("pages")?
        .as_array()?
        .iter()
        .map(Value::as_str)
        .collect::<Option<Vec<_>>>()?;
    let (chapter, pages) = project::batch_archive_stems(id, label, pages);
    Some(json!({ "chapter": chapter, "pages": pages }))
}

/// Op 81: name loose PNG or PSD files from Studio or one batch chapter.
pub(crate) fn page_export_stems(value: &Value) -> Option<Value> {
    let names = value
        .as_array()?
        .iter()
        .map(Value::as_str)
        .collect::<Option<Vec<_>>>()?;
    Some(json!(project::page_export_stems(names)))
}

/// Op 74: assign unique filenames and MIME types to extracted archive image entries.
pub(crate) fn name_image_archive(value: &Value) -> Option<Value> {
    let entries_arr = value.get("entries")?.as_array()?;
    let entries: Vec<String> = entries_arr
        .iter()
        .filter_map(|v| v.as_str().map(str::to_owned))
        .collect();
    let named: Vec<Value> = project::assign_image_archive_names(&entries)
        .into_iter()
        .map(|item| {
            json!({
                "uniqueName": item.unique_name,
                "mimeType": item.mime_type,
            })
        })
        .collect();
    Some(Value::Array(named))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn build_manifest_strips_transient_fields_recursively() {
        let pages = json!([{
            "raw": "pages/0/raw.png",
            "name": "p1.png",
            "entries": [{
                "ja": "テスト",
                "translation": "Thử",
                "room": { "left": 0.1, "top": 0.1, "right": 0.4, "bottom": 0.5 },
                "source": { "left": 0.1, "top": 0.1, "right": 0.4, "bottom": 0.5 },
                "layoutMask": { "box": { "left": 0 } },
                "layoutSource": { "left": 0.1 },
            }],
        }]);
        let manifest = build_manifest(&json!({ "pages": pages })).unwrap();
        assert_eq!(manifest["app"], "Lilyzono");
        assert_eq!(manifest["version"], 3);
        let entry = manifest["pages"][0]["entries"][0].as_object().unwrap();
        assert!(!entry.contains_key("layoutMask"));
        assert!(!entry.contains_key("layoutSource"));
    }

    #[test]
    fn manifest_round_trips_only_known_completed_stages() {
        let mut manifest = build_manifest(&json!({ "pages": [{
            "raw": "pages/0/raw.png", "name": "p1.png", "entries": [],
            "completedStages": ["detect", "cleanup", "detect", "typeset", "full", {"apiKey": "private"}, "unknown"],
        }, {
            "raw": "pages/1/raw.png", "name": "p2.png", "entries": [],
        }] })).unwrap();
        let expected = json!(["detect", "cleanup", "typeset", "full"]);
        assert_eq!(manifest["pages"][0]["completedStages"], expected);
        assert!(manifest["pages"][1].get("completedStages").is_none());
        let loaded = validate_manifest(&manifest).unwrap();
        assert_eq!(loaded["ok"], true);
        assert_eq!(loaded["pages"][0]["completedStages"], expected);
        assert!(loaded["pages"][1]["completedStages"].is_null());

        manifest["pages"][0]["completedStages"] = json!([42, "cleanup", "invalid", "cleanup"]);
        manifest["pages"][1]["completedStages"] = json!("full");
        let loaded = validate_manifest(&manifest).unwrap();
        assert_eq!(loaded["pages"][0]["completedStages"], json!(["cleanup"]));
        assert!(loaded["pages"][1]["completedStages"].is_null());
    }

    #[test]
    fn manifest_round_trips_supported_source_languages() {
        let mut manifest = build_manifest(&json!({ "pages": [{
            "raw": "pages/0/raw.png", "name": "p1.png", "entries": [],
        }] }))
        .unwrap();
        let loaded = validate_manifest(&manifest).unwrap();
        assert_eq!(loaded["pages"][0]["sourceLang"], "ja");
        for (source, expected) in [
            ("ko", "ko"),
            ("zh", "zh"),
            ("en", "en"),
            ("auto", "auto"),
            ("invalid", "ja"),
        ] {
            manifest["pages"][0]["sourceLang"] = json!(source);
            let loaded = validate_manifest(&manifest).unwrap();
            assert_eq!(loaded["pages"][0]["sourceLang"], expected);
        }
    }

    #[test]
    fn manifest_round_trips_every_target_language() {
        for language in project::TARGET_LANGUAGES {
            let manifest = build_manifest(&json!({ "pages": [{
                "raw": "pages/0/raw.png", "name": "p1.png", "entries": [], "language": language,
            }] }))
            .unwrap();
            let loaded = validate_manifest(&manifest).unwrap();
            assert_eq!(loaded["pages"][0]["language"], language);
        }
    }

    #[test]
    fn a_project_keeps_its_names_and_terms() {
        let pages = json!([{ "raw": "pages/0/raw.png", "name": "p1.png", "entries": [] }]);
        let text = "凪 = Nagi\nnot a pair yet";
        let mut manifest = build_manifest(&json!({ "pages": pages, "glossary": text })).unwrap();
        assert_eq!(manifest["glossary"], text);
        assert_eq!(validate_manifest(&manifest).unwrap()["glossary"], text);

        for blank in [json!(null), json!(""), json!(" \n")] {
            let manifest = build_manifest(&json!({ "pages": pages, "glossary": blank })).unwrap();
            assert!(manifest.get("glossary").is_none());
            assert_eq!(validate_manifest(&manifest).unwrap()["glossary"], "");
        }

        for wrong in [json!(null), json!(["凪"]), json!("x".repeat(24_001))] {
            manifest["glossary"] = wrong;
            assert_eq!(validate_manifest(&manifest).unwrap()["ok"], false);
        }
    }

    #[test]
    fn validate_manifest_handles_v3_edges_and_rejects_corrupt_inputs() {
        let valid_box = json!({ "left": 0.1, "top": 0.2, "right": 0.5, "bottom": 0.6 });
        let manifest = json!({
            "app": "Lilyzono",
            "version": 3,
            "pages": [{
                "raw": "pages/0/raw.webp",
                "name": "01.webp",
                "clean": "pages/0/cleanup.png",
                "baseClean": "pages/0/cleanup.png",
                "paint": false,
                "mask": 0,
                "font": "Arial",
                "studioFrames": [
                    { "name": "   ", "bounds": valid_box },
                    { "name": "\u{FEFF}Frame 1", "bounds": valid_box },
                ],
                "entries": [{
                    "ja": "a",
                    "translation": "b",
                    "room": valid_box,
                    "source": valid_box,
                    "reviewStamp": "drop-me",
                    "balloon": valid_box,
                    "polygon": [[0.1, 0.1], [0.5, 0.1], [0.3, 0.6]],
                }],
                "cleanupSkipped": [0, 1, 2, 1.5],
                "history": {
                    "current": "init",
                    "past": [{
                        "index": 0,
                        "label": "step",
                        "state": {
                            "font": "Font",
                            "entries": [{
                                "ja": "a",
                                "translation": "b",
                                "room": valid_box,
                                "source": valid_box,
                            }],
                            "unplaced": ["ok", 42],
                        },
                    }],
                },
                "review": true,
            }],
        });
        let res = validate_manifest(&manifest).unwrap();
        assert_eq!(res["ok"], true);
        let page = &res["pages"][0];
        assert_eq!(page["rawMime"], "image/webp");
        assert_eq!(page["baseCleanSameAsClean"], true);
        assert!(page["paint"].is_null());
        assert!(page["mask"].is_null());
        assert_eq!(page["studioFrames"].as_array().unwrap().len(), 1);
        assert_eq!(page["cleanupSkipped"], json!([1]));
        assert_eq!(page["script"], true);
        assert_eq!(page["keepScreentone"], true);
        assert!(
            !page["entries"][0]
                .as_object()
                .unwrap()
                .contains_key("reviewStamp")
        );
        assert!(page["history"].is_object());
        assert_eq!(
            page["history"]["past"][0]["state"]["unplaced"],
            json!(["ok"])
        );

        // Explicit `"polygon": null` must fail like JS (`entry.polygon !== undefined`).
        let mut null_poly = manifest.clone();
        null_poly["pages"][0]["entries"][0]["polygon"] = Value::Null;
        assert_eq!(validate_manifest(&null_poly).unwrap()["ok"], false);

        // Explicit `"past": null` or missing `state.unplaced` invalidates history to null.
        let mut null_past = manifest.clone();
        null_past["pages"][0]["history"]["past"] = Value::Null;
        let res_null_past = validate_manifest(&null_past).unwrap();
        assert_eq!(res_null_past["ok"], true);
        assert!(res_null_past["pages"][0]["history"].is_null());

        let mut missing_unplaced = manifest.clone();
        missing_unplaced["pages"][0]["history"]["past"][0]["state"]
            .as_object_mut()
            .unwrap()
            .shift_remove("unplaced");
        let res_missing_unplaced = validate_manifest(&missing_unplaced).unwrap();
        assert!(res_missing_unplaced["pages"][0]["history"].is_null());
    }

    #[test]
    fn a_step_made_on_several_pages_stays_one_step_after_reopening() {
        let group = "0f8c1d5e-93f1-4a55-9d0e-6a1f4a3a2b77";
        let state = json!({ "entries": [], "font": "", "unplaced": [] });
        let mut manifest = build_manifest(&json!({ "pages": [{
            "raw": "pages/0/raw.png", "name": "p1.png", "entries": [],
            "history": {
                "current": "Later edit",
                "currentGroup": group,
                "past": [
                    { "index": -1, "label": "First", "state": state },
                    { "index": -1, "label": "Replace", "group": group, "state": state },
                ],
                "future": [],
            },
        }] }))
        .unwrap();
        let history = validate_manifest(&manifest).unwrap()["pages"][0]["history"].clone();
        assert_eq!(history["currentGroup"], group);
        assert!(history["past"][0].get("group").is_none());
        assert_eq!(history["past"][1]["group"], group);

        for wrong in [json!(7), json!(""), json!("<b>"), json!("x".repeat(36))] {
            manifest["pages"][0]["history"]["currentGroup"] = wrong.clone();
            manifest["pages"][0]["history"]["past"][1]["group"] = wrong;
            let history = validate_manifest(&manifest).unwrap()["pages"][0]["history"].clone();
            assert_eq!(history["past"].as_array().unwrap().len(), 2);
            assert!(history.get("currentGroup").is_none());
            assert!(history["past"][1].get("group").is_none());
        }
    }

    #[test]
    fn validate_manifest_and_legacy_regions_handle_v1() {
        let v1 = json!({
            "app": "Lilyzono",
            "version": 1,
            "pages": [{
                "raw": "pages/0/raw.jpg",
                "name": "p0.jpg",
                "layers": [
                    { "kind": "redraw", "blend": "multiply", "opacity": 1.5 },
                    { "kind": "pixel", "png": "pages/0/p1.png", "visible": false },
                    { "kind": "pixel", "png": "pages/0/p2.png", "blend": "bogus", "opacity": -0.2 },
                ],
                "regions": [
                    { "box": ["10", "20", 110, 220], "manual_rect": null, "fitted_lobe": [20, 30, 120, 230], "text": "a\u{0003}b", "kind": "sfx", "style": { "family": "Anime" } },
                ],
            }],
        });
        let res = validate_manifest(&v1).unwrap();
        assert_eq!(res["ok"], true);
        assert_eq!(res["version"], 1);
        let layers = res["pages"][0]["layers"].as_array().unwrap();
        assert_eq!(layers.len(), 2);
        assert_eq!(layers[0]["path"], "pages/0/working.png");
        assert_eq!(layers[0]["blend"], "multiply");
        assert_eq!(layers[0]["opacity"], 1.0);
        assert_eq!(layers[1]["path"], "pages/0/p2.png");
        assert_eq!(layers[1]["blend"], "source-over");
        assert_eq!(layers[1]["opacity"], 0.0);

        let converted = legacy_regions(&json!({
            "regions": res["pages"][0]["regions"],
            "width": 200.0,
            "height": 400.0,
        }))
        .unwrap();
        assert_eq!(converted["font"], "Anime");
        assert_eq!(converted["cleanKey"], "0");
        assert_eq!(converted["entries"][0]["translation"], "a\nb");
        assert_eq!(converted["entries"][0]["kind"], "free_text");
    }

    #[test]
    fn extern_c_helpers_and_archive_ops_work_across_buffers() {
        assert!(project_size_within_limit(project::MAX_PROJECT_BYTES as f64));
        assert!(!project_size_within_limit(
            (project::MAX_PROJECT_BYTES + 1) as f64
        ));
        assert!(!project_max_pages_valid(0.0));
        assert!(project_max_pages_valid(50.0));

        let name = b"page.WEBP";
        unsafe {
            let ptr = prepare_project_bytes(name.len());
            std::ptr::copy_nonoverlapping(name.as_ptr(), ptr, name.len());
            let len = project_file_extension(name.len());
            let ext = std::slice::from_raw_parts(project_ops_output_ptr(), len);
            assert_eq!(ext, b"webp");
        }

        let color = b"#ff8010";
        unsafe {
            let ptr = prepare_project_bytes(color.len());
            std::ptr::copy_nonoverlapping(color.as_ptr(), ptr, color.len());
            let len = project_parse_hex_rgb(color.len());
            let rgb = std::slice::from_raw_parts(project_ops_output_ptr(), len);
            assert_eq!(rgb, &[255, 128, 16]);
        }

        let mut old_bytes = [0u8; PSD_TYPE_DATA_MATRIX_BYTES];
        for (i, v) in [1.0_f64, 0.0, 0.0, 1.0, 4.0, 8.0].into_iter().enumerate() {
            old_bytes[i * 8..(i + 1) * 8].copy_from_slice(&v.to_be_bytes());
        }
        unsafe {
            let ptr = prepare_project_bytes(old_bytes.len());
            std::ptr::copy_nonoverlapping(old_bytes.as_ptr(), ptr, old_bytes.len());
            assert!(!project_psd_update_type_data(
                1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 51
            ));
            assert!(project_psd_update_type_data(
                2.0, 0.0, 0.0, 3.0, 10.0, 20.0, 1.0, 2.0, 52
            ));
            let out =
                std::slice::from_raw_parts(project_ops_output_ptr(), PSD_TYPE_DATA_MATRIX_BYTES);
            let mut vals = [0.0_f64; 6];
            for (i, slot) in vals.iter_mut().enumerate() {
                *slot = f64::from_be_bytes(out[i * 8..(i + 1) * 8].try_into().unwrap());
            }
            assert_eq!(vals, [2.0, 0.0, 0.0, 3.0, 16.0, 38.0]);
        }

        let filtered = filter_image_archive(&json!({
            "names": ["__MACOSX/1.png", "ch1/a.png", "ch2/a.png", "ch1/note.txt"],
            "fileName": "c.cbz",
            "maxPages": 10,
        }))
        .unwrap();
        assert_eq!(filtered["ok"], true);
        assert_eq!(filtered["entries"], json!(["ch1/a.png", "ch2/a.png"]));

        let named = name_image_archive(&json!({
            "entries": ["ch1/a.png", "ch2/a.png"],
        }))
        .unwrap();
        assert_eq!(
            named,
            json!([
                { "uniqueName": "a.png", "mimeType": "image/png" },
                { "uniqueName": "ch2_a.png", "mimeType": "image/png" },
            ])
        );
    }
}
