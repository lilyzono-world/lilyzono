//! JSON dispatch for lettering and project ops (`70..=99`) via `page_json`.

use lilyzono_pipeline::lettering::{
    contour::contour_rows,
    geometry::{Rect, elongated_strip_chunks},
    manga_vi::balance_manga_vi,
    sfx_room::{can_open_sfx_room, plan_sfx_probes, resolve_sfx_rooms},
    vi_compounds::compound_gaps,
};
use serde_json::{Value, json};

pub fn dispatch(op: u32, value: &Value) -> Option<Value> {
    match op {
        70 => {
            let text = value["text"].as_str()?;
            Some(json!(compound_gaps(text)))
        }
        71 => {
            let text = value["text"].as_str()?;
            let lines: Vec<String> = serde_json::from_value(value["lines"].clone()).ok()?;
            let Some(available) = value["available"].as_f64() else {
                return Some(json!(lines));
            };
            let row_widths: Option<Vec<f64>> = if value["rowWidths"].is_null() {
                None
            } else {
                let raw = value["rowWidths"].as_array()?;
                let mut parsed = Vec::with_capacity(raw.len());
                for item in raw {
                    let Some(v) = item.as_f64() else {
                        return Some(json!(lines));
                    };
                    parsed.push(v);
                }
                Some(parsed)
            };
            let result = balance_manga_vi(
                text,
                &lines,
                &|s| super::lettering::advance(s, 0, 0),
                available,
                row_widths.as_deref(),
            );
            Some(json!(result))
        }
        72 => {
            let width = value["width"].as_u64()? as usize;
            let height = value["height"].as_u64()? as usize;
            let x = value["x"].as_f64()?;
            let y = value["y"].as_f64()?;
            let expected = width.checked_mul(height)?.checked_mul(4)?;
            super::imaging::with_mask(|mask| {
                if mask.len() < expected {
                    return None;
                }
                Some(json!(contour_rows(&mask[..expected], width, height, x, y)))
            })
        }
        73 => Some(json!(can_open_sfx_room(&value["entry"]))),
        74 => plan_sfx_probes(value),
        75 => resolve_sfx_rooms(value),
        76 => {
            let box_: Rect = serde_json::from_value(value["box"].clone()).ok()?;
            Some(json!(elongated_strip_chunks(box_)))
        }
        _ => None,
    }
}
