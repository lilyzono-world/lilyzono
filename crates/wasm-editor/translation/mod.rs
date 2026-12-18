mod bergamot;
mod glossary;
mod series_store;

use serde_json::json;
use std::cell::RefCell;

thread_local! { static JSON: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) }; }

#[unsafe(no_mangle)]
pub extern "C" fn prepare_json(len: usize) -> *mut u8 {
    JSON.with_borrow_mut(|buffer| {
        buffer.resize(len, 0);
        buffer.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn json_pointer() -> *const u8 {
    JSON.with_borrow(|buffer| buffer.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn page_json(operation: u32) -> usize {
    JSON.with_borrow_mut(|buffer| {
        if (75..=89).contains(&operation) {
            return series_store::page_json(operation, buffer);
        }
        let result = std::str::from_utf8(buffer)
            .ok()
            .and_then(lilyzono_js_text::parse_json)
            .and_then(|value| match operation {
                0 => bergamot::plan(&value),
                1 => bergamot::finish(&value),
                2 => super::lettering::layout(&value),
                6 => super::ocr::assign(&value),
                7 => Some(bergamot::models()),
                8 => super::imaging::with_rgba(|rgba| super::font_profile::apply(&value, rgba)),
                9 => Some(super::font_profile::definitions()),
                10 => super::lettering::balance_manga_vi_json(&value),
                11 => super::lettering::compound_gaps_json(&value),
                20..=44 => lilyzono_translation::dispatch(operation, &value),
                60..=64 => super::quality::dispatch(operation, &value),
                65..=69 => super::lettering_ops::dispatch(operation, &value),
                70 => super::project_ops::build_manifest(&value),
                71 => super::project_ops::validate_manifest(&value),
                72 => super::project_ops::legacy_regions(&value),
                73 => super::project_ops::filter_image_archive(&value),
                74 => super::project_ops::name_image_archive(&value),
                _ => None,
            });
        if let Some(value) = result {
            buffer.clear();
            serde_json::to_writer(&mut *buffer, &value).expect("write into vector");
            buffer.len()
        } else {
            0
        }
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn parse_script(format: u32) -> usize {
    JSON.with_borrow_mut(|buffer| {
        let extension = ["txt", "docx", "xlsx"]
            .get(format as usize)
            .copied()
            .unwrap_or("");
        let result = match lilyzono_script::parse(extension, buffer) {
            Ok(pages) => json!({"pages": pages}),
            Err(lilyzono_script::Error(status, detail)) => {
                json!({"status": status, "detail": detail})
            }
        };
        buffer.clear();
        serde_json::to_writer(&mut *buffer, &result).expect("write into vector");
        buffer.len()
    })
}
