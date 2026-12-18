//! Sound-effect room expansion between continuous panel rules.

use super::geometry::{Rect, pixel_box, relative_box};
use serde_json::{Value, json};

/// Find the span around the source anchor between continuous panel rules.
pub fn sfx_panel_span(rgba: &[u8], width: usize, height: usize, anchor: usize) -> u32 {
    if height < 4
        || anchor >= width
        || width > u16::MAX as usize
        || rgba.len() != width.saturating_mul(height).saturating_mul(4)
    {
        return 0;
    }
    let is_rule = |x: usize| {
        let dark = (0..height)
            .filter(|&y| {
                let offset = 4 * (y * width + x);
                rgba[offset..offset + 3]
                    .iter()
                    .all(|&channel| channel < 165)
            })
            .count();
        dark * 5 >= height * 4
    };
    if is_rule(anchor) {
        return 0;
    }
    let left = (0..anchor).rfind(|&x| is_rule(x)).map_or(0, |x| x + 1);
    let right = (anchor + 1..width).find(|&x| is_rule(x)).unwrap_or(width);
    left as u32 | (right as u32) << 16
}

fn read_rect(value: &Value) -> Option<Rect> {
    Some(Rect {
        left: value["left"].as_f64()?,
        top: value["top"].as_f64()?,
        right: value["right"].as_f64()?,
        bottom: value["bottom"].as_f64()?,
    })
}

pub fn can_open_sfx_room(entry: &Value) -> bool {
    let Some(text) = entry["translation"].as_str().map(str::trim) else {
        return false;
    };
    if text.is_empty() || text.contains('\n') {
        return false;
    }
    let ja = entry["ja"].as_str().map(str::trim).unwrap_or("");
    if entry["kind"] != "free_text"
        || entry["manual"] == true
        || entry["polygon"].is_array()
        || entry["visible"] == false
        || entry["style"]["size"].as_f64().is_some_and(|s| s != 0.0)
        || text == ja
    {
        return false;
    }
    let (Some(room), Some(source)) = (read_rect(&entry["room"]), read_rect(&entry["source"]))
    else {
        return false;
    };
    room.left == source.left
        && room.top == source.top
        && room.right == source.right
        && room.bottom == source.bottom
}

#[derive(Clone, Copy)]
struct Occupied {
    index: usize,
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
}

fn initial_occupied(entries: &[Value], layout: &Value, width: f64, height: f64) -> Vec<Occupied> {
    let mut occupied = Vec::new();
    if let Some(positions) = layout["positions"].as_array() {
        for pos in positions {
            if pos["visible"] != true {
                continue;
            }
            let Some(index) = pos["index"].as_u64().map(|v| v as usize) else {
                continue;
            };
            let Some(y) = pos["y"].as_f64() else { continue };
            let Some(bx) = pos["box"]["left"].as_f64() else {
                continue;
            };
            let Some(bw) = pos["box"]["width"].as_f64() else {
                continue;
            };
            let Some(leading) = pos["leading"].as_f64() else {
                continue;
            };
            let lines_len = pos["lines"].as_array().map_or(0, Vec::len) as f64;
            let stroke = pos["stroke"].as_f64().unwrap_or(0.0);
            let margin = (stroke / 2.0).ceil() + 2.0;
            occupied.push(Occupied {
                index,
                left: bx - margin,
                right: bx + bw + margin,
                top: y - leading / 2.0 - margin,
                bottom: y + (lines_len - 0.5) * leading + margin,
            });
        }
    }
    if let Some(overflow) = layout["overflow"].as_array() {
        for region in overflow {
            let Some(region_num) = region.as_u64().map(|v| v as usize) else {
                continue;
            };
            let Some(idx) = region_num.checked_sub(1) else {
                continue;
            };
            let Some(entry) = entries.get(idx) else {
                continue;
            };
            if entry["manual"] != true
                && !entry["polygon"].is_array()
                && let Some(src) = read_rect(&entry["source"])
            {
                let px = pixel_box(src, width, height, 6.0);
                occupied.push(Occupied {
                    index: idx,
                    left: px.left,
                    top: px.top,
                    right: px.right,
                    bottom: px.bottom,
                });
            }
        }
    }
    occupied
}

/// Plan probe rectangles for SFX room expansion; returns lane + blocking rectangles for each eligible entry.
pub fn plan_sfx_probes(input: &Value) -> Option<Value> {
    let width = input["width"].as_f64()?;
    let height = input["height"].as_f64()?;
    let entries = input["entries"].as_array()?;
    let layout = &input["layout"];
    let scale = input["scale"].as_f64().unwrap_or(1.0);
    let occupied = initial_occupied(entries, layout, width, height);

    let mut leadings = vec![0.0_f64; entries.len()];
    if let Some(positions) = layout["positions"].as_array() {
        for pos in positions {
            if let (Some(idx), Some(leading)) = (
                pos["index"].as_u64().map(|v| v as usize),
                pos["leading"].as_f64(),
            ) && idx < leadings.len()
            {
                leadings[idx] = leading;
            }
        }
    }

    let mut probes = Vec::new();
    for (index, entry) in entries.iter().enumerate() {
        if !can_open_sfx_room(entry) {
            continue;
        }
        let Some(room) = read_rect(&entry["room"]) else {
            continue;
        };
        let bx = pixel_box(room, width, height, 0.0);
        let original_width = bx.right - bx.left;
        let original_height = bx.bottom - bx.top;
        if original_width < 8.0 || (scale == 1.0 && original_height <= original_width * 1.65) {
            continue;
        }
        let nominal_height = original_height.min((original_width * 0.56).min(width / 30.0).ceil());
        let line_height = leadings[index] * scale;
        let lane_height = if scale == 1.0 {
            nominal_height
        } else {
            height.min(nominal_height.max((line_height / 0.76).ceil() + 2.0))
        };
        let anchor = (bx.left + bx.right) / 2.0;
        let reach = (original_width / 2.0).max((original_width * 0.8).min(width * 0.06)) * scale;
        let left = 0.0_f64.max((anchor - reach).floor());
        let right = width.min((anchor + reach).ceil());
        let lane_width = right - left;
        let top = 0.0_f64
            .max((height - lane_height).min(((bx.top + bx.bottom - lane_height) / 2.0).floor()));
        let bottom = top + lane_height;

        let rects: Vec<[f64; 4]> = occupied
            .iter()
            .filter(|taken| {
                !(taken.index == index
                    || taken.right <= left
                    || taken.left >= right
                    || taken.bottom <= top
                    || taken.top >= bottom)
            })
            .map(|taken| {
                [
                    taken.left.floor() - left,
                    0.0,
                    taken.right.ceil() - taken.left.floor(),
                    lane_height,
                ]
            })
            .collect();

        let stroke = entry["style"]["stroke"].as_f64().unwrap_or(0.0);
        let margin = 3.0_f64.max((stroke / 2.0).ceil() + 1.0);
        probes.push(json!({
            "index": index,
            "left": left,
            "top": top,
            "bottom": bottom,
            "laneWidth": lane_width,
            "laneHeight": lane_height,
            "anchor": anchor,
            "anchorOffset": anchor.floor() - left,
            "margin": margin,
            "originalWidth": original_width,
            "rects": rects,
        }));
    }
    Some(json!({ "probes": probes }))
}

/// Resolve a single SFX probe span into a normalized expanded room and pixel box.
pub fn resolve_sfx_rooms(input: &Value) -> Option<Value> {
    let width = input["width"].as_f64()?;
    let height = input["height"].as_f64()?;
    let scale = input["scale"].as_f64().unwrap_or(1.0);
    let results = input["probes"].as_array()?;
    let mut resolved = Vec::with_capacity(results.len());

    for probe in results {
        let Some(index) = probe["index"].as_u64().map(|v| v as usize) else {
            continue;
        };
        let Some(left) = probe["left"].as_f64() else {
            continue;
        };
        let Some(top) = probe["top"].as_f64() else {
            continue;
        };
        let Some(bottom) = probe["bottom"].as_f64() else {
            continue;
        };
        let Some(anchor) = probe["anchor"].as_f64() else {
            continue;
        };
        let Some(margin) = probe["margin"].as_f64() else {
            continue;
        };
        let Some(original_width) = probe["originalWidth"].as_f64() else {
            continue;
        };
        let Some(span) = probe["span"].as_u64().map(|v| v as u32) else {
            continue;
        };
        let l = left + (span & 0xffff) as f64 + margin;
        let r = left + (span >> 16) as f64 - margin;
        let drift = original_width * if scale == 1.0 { 0.22 } else { 0.49 };
        let room = Rect {
            left: l.max((2.0 * (anchor - drift) - r).ceil()),
            top,
            right: r.min((2.0 * (anchor + drift) - l).floor()),
            bottom,
        };
        if room.right - room.left < 8.0 {
            resolved.push(json!({ "index": index, "room": null, "pixel": null }));
        } else {
            let rel = relative_box(room, width, height);
            resolved.push(json!({ "index": index, "room": rel, "pixel": room }));
        }
    }
    Some(json!({ "resolved": resolved }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sfx_panel_span_detects_continuous_rules() {
        let width = 36;
        let height = 14;
        let mut rgba = vec![255u8; width * height * 4];
        assert_eq!(sfx_panel_span(&rgba, width, height, 20), 36 << 16);
        let mut put = |x: usize, y: usize, gray: u8| {
            let o = (y * width + x) * 4;
            rgba[o..o + 3].fill(gray);
        };
        for y in 0..height {
            put(5, y, 30);
            put(30, y, 50);
            put(17 + y / 3, y, 40);
        }
        assert_eq!(sfx_panel_span(&rgba, width, height, 20), 6 | (30 << 16));
        assert_eq!(sfx_panel_span(&rgba, width, height, 32), 31 | (36 << 16));
        assert_eq!(sfx_panel_span(&rgba, width, height, 30), 0);
    }

    #[test]
    fn can_open_sfx_room_filters_manual_polygon_and_edited() {
        let room = json!({ "left": 0.45, "top": 0.1, "right": 0.54, "bottom": 0.7 });
        let base = json!({
            "kind": "free_text",
            "ja": "ゴホ",
            "translation": "Khụ",
            "source": room,
            "room": room
        });
        assert!(can_open_sfx_room(&base));
        assert!(!can_open_sfx_room(&json!({
            "kind": "dialogue", "ja": "ゴホ", "translation": "Khụ", "source": room, "room": room
        })));
        assert!(!can_open_sfx_room(&json!({
            "kind": "free_text", "manual": true, "ja": "ゴホ", "translation": "Khụ", "source": room, "room": room
        })));
        assert!(!can_open_sfx_room(&json!({
            "kind": "free_text", "ja": "ゴホ", "translation": "Khụ\nkhụ", "source": room, "room": room
        })));
    }
}
