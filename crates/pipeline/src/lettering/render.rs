//! Pure lettering layout, contrast sampling, vertical/arc glyph placement,
//! ink bounds calculation, and render entry preparation.

use super::{geometry::Rect, vi_compounds::normalize_vi_nfc};
use crate::cleanup::js_round;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use unicode_segmentation::UnicodeSegmentation;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct ArcPlacement {
    pub dx: f64,
    pub dy: f64,
    pub angle: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct LineMetric {
    pub width: f64,
    #[serde(rename = "spacedWidth")]
    pub spaced_width: f64,
    #[serde(rename = "actualBoundingBoxLeft")]
    pub actual_left: f64,
    #[serde(rename = "actualBoundingBoxRight")]
    pub actual_right: f64,
    #[serde(rename = "actualBoundingBoxAscent")]
    pub actual_ascent: f64,
    #[serde(rename = "actualBoundingBoxDescent")]
    pub actual_descent: f64,
}

fn clamp_spacing(px: Option<f64>) -> f64 {
    match px {
        Some(v) if v.is_finite() => v.clamp(-4.0, 20.0),
        _ => 0.0,
    }
}

/// Sample BT.601 luminance inside `box_` to distinguish dark backgrounds from light paper.
pub fn compute_region_contrast(
    rgba: &[u8],
    width: usize,
    height: usize,
    box_: Rect,
) -> (bool, f64) {
    if width == 0 || height == 0 || rgba.len() < width * height * 4 {
        return (false, 255.0);
    }
    let wf = width as f64;
    let hf = height as f64;
    let left = 0.0_f64.max((wf - 1.0).min((box_.left * wf).floor())) as usize;
    let top = 0.0_f64.max((hf - 1.0).min((box_.top * hf).floor())) as usize;
    let right = ((left + 1) as f64).max(wf.min((box_.right * wf).ceil())) as usize;
    let bottom = ((top + 1) as f64).max(hf.min((box_.bottom * hf).ceil())) as usize;
    let bw = right - left;
    let bh = bottom - top;
    let step = ((((bw * bh) as f64) / 400.0).sqrt().floor() as usize).max(1);
    let mut total_luma = 0.0;
    let mut count = 0usize;
    for y in (top..bottom).step_by(step) {
        let row_off = y * width;
        for x in (left..right).step_by(step) {
            let idx = (row_off + x) * 4;
            if rgba[idx + 3] < 16 {
                continue;
            }
            total_luma += f64::from(rgba[idx]) * 0.299
                + f64::from(rgba[idx + 1]) * 0.587
                + f64::from(rgba[idx + 2]) * 0.114;
            count += 1;
        }
    }
    if count == 0 {
        return (false, 255.0);
    }
    let luma = total_luma / count as f64;
    (luma < 120.0, js_round(luma))
}

/// Split lines into vertical top-to-bottom grapheme columns ordered right-to-left.
pub fn lay_out_vertical_columns(text: &str, max_chars_per_col: f64) -> Vec<Vec<String>> {
    let cap = if max_chars_per_col.is_finite() {
        (js_round(max_chars_per_col) as isize).max(1) as usize
    } else {
        1
    };
    let mut columns = Vec::new();
    for line in text.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)) {
        let glyphs: Vec<String> = line.graphemes(true).map(str::to_owned).collect();
        if glyphs.is_empty() {
            columns.push(Vec::new());
            continue;
        }
        for chunk in glyphs.chunks(cap) {
            columns.push(chunk.to_vec());
        }
    }
    if columns.is_empty() {
        vec![Vec::new()]
    } else {
        columns
    }
}

/// Compute centered `(dx, dy, angle)` placements along a circular arc (`bend > 0` arches up).
pub fn compute_arc_glyph_placements(widths: &[f64], spacing: f64, curve: f64) -> Vec<ArcPlacement> {
    if widths.is_empty() {
        return Vec::new();
    }
    let total_widths: f64 = widths.iter().sum();
    let total_w = 0.0_f64.max(total_widths + (widths.len() - 1) as f64 * spacing);
    let bend = if curve.is_finite() {
        curve.clamp(-100.0, 100.0)
    } else {
        0.0
    };
    let mut placements = Vec::with_capacity(widths.len());
    let mut cursor = -total_w / 2.0;
    if bend.abs() < 2.0 || total_w <= 0.0 {
        for &w in widths {
            placements.push(ArcPlacement {
                dx: cursor + w / 2.0,
                dy: 0.0,
                angle: 0.0,
            });
            cursor += w + spacing;
        }
        return placements;
    }
    let sign = if bend > 0.0 { 1.0 } else { -1.0 };
    let sweep = (bend.abs() / 100.0) * std::f64::consts::PI * 0.85;
    let radius = total_w / sweep;
    let sagitta = radius * (1.0 - (sweep / 2.0).cos());
    for &w in widths {
        let s = cursor + w / 2.0;
        let theta = s.abs() / radius;
        let dir = if s < 0.0 {
            -1.0
        } else if s > 0.0 {
            1.0
        } else {
            0.0
        };
        let dx = radius * theta.sin() * dir;
        let dy = sign * (-sagitta * 0.5 + radius * (1.0 - theta.cos()));
        let angle = (s / radius) * sign;
        placements.push(ArcPlacement { dx, dy, angle });
        cursor += w + spacing;
    }
    placements
}

fn is_vertical_rotate(glyph: &str) -> bool {
    matches!(
        glyph,
        "—" | "–"
            | "…"
            | "("
            | ")"
            | "["
            | "]"
            | "{"
            | "}"
            | "「"
            | "」"
            | "『"
            | "』"
            | "（"
            | "）"
            | "【"
            | "】"
            | "〈"
            | "〉"
            | "《"
            | "》"
            | "-"
            | "~"
            | "〜"
    )
}

/// Plan vertical column geometry, sizing, shadow parameters, and per-glyph coordinates.
pub fn plan_vertical_paint(input: &Value) -> Option<Value> {
    let lines: Vec<String> = serde_json::from_value(input["lines"].clone()).ok()?;
    let text = lines.join("\n").trim().to_owned();
    if text.is_empty() {
        return Some(json!(null));
    }
    let size = input["size"].as_f64()?;
    let x = input["x"].as_f64()?;
    let y = input["y"].as_f64()?;
    let box_width = input["box"]["width"].as_f64().unwrap_or(0.0);
    let box_height = input["box"]["height"].as_f64().unwrap_or(0.0);
    let box_left = input["box"]["left"].as_f64().unwrap_or(0.0);
    let box_top = input["box"]["top"].as_f64().unwrap_or(0.0);
    let spacing = clamp_spacing(input["letterSpacing"].as_f64());

    let avail_w = if box_width > 12.0 {
        box_width * 0.92
    } else {
        (size * 2.0).max(48.0)
    };
    let avail_h = if box_height > 12.0 {
        box_height * 0.9
    } else {
        (size * 3.0).max(72.0)
    };
    let mut draw_size = size.max(6.0);
    let mut step_y = (draw_size * 1.05 + spacing).max(8.0);
    let mut cols = lay_out_vertical_columns(&text, (avail_h / step_y).floor());
    let mut col_pitch = draw_size * 1.24;
    if !cols.is_empty() && cols.len() as f64 * col_pitch > avail_w {
        let shrink = (avail_w / (cols.len() as f64 * col_pitch)).max(0.45);
        draw_size = (draw_size * shrink).max(6.0);
        step_y = (draw_size * 1.05 + spacing).max(7.0);
        cols = lay_out_vertical_columns(&text, (avail_h / step_y).floor());
        col_pitch = draw_size * 1.24;
    }
    let cx = if box_width != 0.0 {
        box_left + box_width / 2.0
    } else {
        x
    };
    let cy = if box_height != 0.0 {
        box_top + box_height / 2.0
    } else {
        y
    };
    let max_col_len = cols.iter().map(Vec::len).max().unwrap_or(0).max(1);
    let total_h = (max_col_len - 1) as f64 * step_y;
    let top_y = cy - total_h / 2.0 - draw_size * 0.5;
    let bottom_y = cy + total_h / 2.0 + draw_size * 0.5;
    let rotate_deg = input["rotate"]
        .as_f64()
        .filter(|v| v.is_finite())
        .map_or(0.0, |v| v.clamp(-45.0, 45.0));

    let start_col_x = cx + ((cols.len() - 1) as f64 * col_pitch) / 2.0;
    let mut glyphs = Vec::new();
    for (col_idx, col) in cols.iter().enumerate() {
        let gx = start_col_x - col_idx as f64 * col_pitch;
        let col_start_y = cy - ((col.len().max(1) - 1) as f64 * step_y) / 2.0;
        for (row_idx, glyph) in col.iter().enumerate() {
            let gy = col_start_y + row_idx as f64 * step_y;
            glyphs.push(json!({
                "glyph": glyph,
                "x": gx,
                "y": gy,
                "rot90": is_vertical_rotate(glyph),
            }));
        }
    }

    Some(json!({
        "drawSize": draw_size,
        "cx": cx,
        "cy": cy,
        "topY": top_y,
        "bottomY": bottom_y,
        "rotateDeg": rotate_deg,
        "shadowBlur": js_round(draw_size * 0.14).max(2.0),
        "shadowOffsetY": js_round(draw_size * 0.06).max(1.0),
        "glyphs": glyphs,
    }))
}

/// Compute tight text ink bounds and layered PSD canvas box + `textSpec` from Canvas line metrics.
pub fn plan_layer_bounds(input: &Value) -> Option<Value> {
    let position = &input["position"];
    let layer = &input["layer"];
    let page_width = input["pageWidth"].as_f64()?;
    let page_height = input["pageHeight"].as_f64()?;
    let line_metrics: Vec<LineMetric> =
        serde_json::from_value(input["lineMetrics"].clone()).ok()?;

    let vertical = position["vertical"].as_bool().unwrap_or(false);
    let box_width = position["box"]["width"].as_f64().unwrap_or(0.0);
    let box_height = position["box"]["height"].as_f64().unwrap_or(0.0);
    let (ink_left, ink_top, ink_right, ink_bottom) =
        if vertical && box_width != 0.0 && box_height != 0.0 {
            let left = position["box"]["left"].as_f64()?;
            let top = position["box"]["top"].as_f64()?;
            (left, top, left + box_width, top + box_height)
        } else {
            let size = position["size"].as_f64()?;
            let leading = position["leading"].as_f64()?;
            let x = position["x"].as_f64()?;
            let y = position["y"].as_f64()?;
            let align = position["align"].as_str().unwrap_or("center");
            let curve = position["curve"].as_f64();
            let arch_extra = if !vertical
                && let Some(c) = curve
                && c.is_finite()
                && c.abs() >= 2.0
            {
                js_round(size * (c.abs() / 45.0) + size * 0.35)
            } else {
                0.0
            };
            let mut left = f64::INFINITY;
            let mut top = f64::INFINITY;
            let mut right = f64::NEG_INFINITY;
            let mut bottom = f64::NEG_INFINITY;
            for (index, m) in line_metrics.iter().enumerate() {
                let baseline = y + index as f64 * leading;
                let extra_w = (m.spaced_width - m.width).max(0.0);
                match align {
                    "left" => {
                        left = left.min(x - m.actual_left);
                        right = right.max(x + m.actual_right + extra_w);
                    }
                    "right" => {
                        left = left.min(x - m.actual_left - extra_w);
                        right = right.max(x + m.actual_right);
                    }
                    _ => {
                        left = left.min(x - m.actual_left - extra_w / 2.0);
                        right = right.max(x + m.actual_right + extra_w / 2.0);
                    }
                }
                top = top.min(baseline - m.actual_ascent - arch_extra);
                bottom = bottom.max(baseline + m.actual_descent + arch_extra);
            }
            (left, top, right, bottom)
        };

    let stroke = position["stroke"].as_f64().unwrap_or(0.0);
    let pad = stroke.ceil() + 2.0;
    let layer_left = layer["left"].as_f64()?;
    let layer_top = layer["top"].as_f64()?;
    let layer_right = layer["right"].as_f64()?;
    let layer_bottom = layer["bottom"].as_f64()?;

    let left = 0.0_f64.max((layer_left.min(ink_left) - pad).floor());
    let top = 0.0_f64.max((layer_top.min(ink_top) - pad).floor());
    let right = page_width.min((layer_right.max(ink_right) + pad).ceil());
    let bottom = page_height.min((layer_bottom.max(ink_bottom) + pad).ceil());

    let has_extra = position["letterSpacing"].as_f64().is_some_and(|v| v != 0.0)
        || position["vertical"] == true
        || position["shadow"] == true
        || position["fillEnd"].is_array()
        || position["curve"].as_f64().is_some_and(|v| v != 0.0);

    let text_spec = if has_extra {
        let t_data = &layer["text"];
        let mut spec = json!({
            "text": t_data["text"],
            "font": t_data["style"]["font"]["name"],
            "size": t_data["style"]["fontSize"],
            "leading": t_data["style"]["leading"],
            "bounds": [
                t_data["transform"][4],
                t_data["transform"][5],
                t_data["boxBounds"][3],
                t_data["boxBounds"][2],
            ],
            "fill": [
                t_data["style"]["fillColor"]["r"],
                t_data["style"]["fillColor"]["g"],
                t_data["style"]["fillColor"]["b"],
            ],
            "align": t_data["paragraphStyle"]["justification"],
            "italic": t_data["style"]["fauxItalic"] == true,
            "bold": t_data["style"]["fauxBold"] == true,
        });
        if let Some(stroke_eff) = layer["effects"]["stroke"]
            .as_array()
            .and_then(|a| a.first())
        {
            spec["stroke"] = json!({
                "width": stroke_eff["size"]["value"],
                "color": [
                    stroke_eff["color"]["r"],
                    stroke_eff["color"]["g"],
                    stroke_eff["color"]["b"],
                ],
            });
        }
        if position["letterSpacing"].as_f64().is_some_and(|v| v != 0.0) {
            spec["letterSpacing"] = position["letterSpacing"].clone();
        }
        if position["vertical"] == true {
            spec["vertical"] = json!(true);
        }
        if position["shadow"] == true {
            spec["shadow"] = json!(true);
        }
        if position["fillEnd"].is_array() {
            spec["fillEnd"] = position["fillEnd"].clone();
        }
        if position["curve"].as_f64().is_some_and(|v| v != 0.0) {
            spec["curve"] = position["curve"].clone();
        }
        spec
    } else {
        Value::Null
    };

    Some(json!({
        "left": left,
        "top": top,
        "right": right,
        "bottom": bottom,
        "width": right - left,
        "height": bottom - top,
        "textSpec": text_spec,
    }))
}

fn is_display_lettering(entry: &Value, width: f64, height: f64) -> bool {
    if entry["balloon"].is_object()
        || entry["manual"] == true
        || entry["roomEdited"] == true
        || entry["shape"].as_str().is_some_and(|s| !s.is_empty())
        || entry["style"]
            .as_object()
            .is_some_and(|obj| !obj.is_empty())
    {
        return false;
    }
    if let Some(role) = entry["fontRole"].as_str()
        && role != "normal"
        && role != "sfx"
    {
        return false;
    }
    let box_val = if entry["layoutSource"].is_object() {
        &entry["layoutSource"]
    } else {
        &entry["source"]
    };
    let (Some(l), Some(t), Some(r), Some(b)) = (
        box_val["left"].as_f64(),
        box_val["top"].as_f64(),
        box_val["right"].as_f64(),
        box_val["bottom"].as_f64(),
    ) else {
        return false;
    };
    if ![width, height, l, t, r, b].every_ok()
        || width <= 0.0
        || height <= 0.0
        || l < 0.0
        || t < 0.0
        || r > 1.0
        || b > 1.0
        || r <= l
        || b <= t
    {
        return false;
    }
    let w = (r - l) * width;
    let h = (b - t) * height;
    let unit = width.min(height);
    let short = w.min(h);
    let long = w.max(h);
    if short < 0.042 * unit || long < 0.12 * unit {
        return false;
    }
    let count = entry["ja"]
        .as_str()
        .unwrap_or("")
        .chars()
        .filter(|c| c.is_alphanumeric())
        .count();
    if count > 0 && (w * h / count as f64).sqrt() < 0.042 * unit {
        return false;
    }
    long / short >= 1.65
        || entry["kind"] == "free_text"
        || entry["label"].as_u64() == Some(1)
        || entry["outlinedEffect"] == true
        || entry["fontRole"] == "sfx"
}

trait AllFinite {
    fn every_ok(&self) -> bool;
}
impl AllFinite for [f64; 6] {
    fn every_ok(&self) -> bool {
        self.iter().all(|v| v.is_finite())
    }
}

/// Apply display-lettering detection and automatic Vietnamese dialogue defaults.
pub fn prepare_styled_entries(input: &Value) -> Option<Value> {
    let entries = input["entries"].as_array()?;
    let width = input["width"].as_f64()?;
    let height = input["height"].as_f64()?;
    let default_font = input["defaultFont"].as_str().unwrap_or("Arial");
    let family = input["family"].as_str().unwrap_or(default_font);
    let automatic_vi = input["automaticVi"].as_bool().unwrap_or(false);
    let is_default_family = family == default_font;

    let display: Vec<bool> = if is_default_family {
        entries
            .iter()
            .map(|entry| is_display_lettering(entry, width, height))
            .collect()
    } else {
        vec![false; entries.len()]
    };
    let needs_display_font = display.iter().any(|&v| v);

    Some(json!({
        "display": display,
        "needsDisplayFont": needs_display_font,
        "automaticViFlags": entries.iter().enumerate().map(|(i, entry)| {
            !display[i]
                && automatic_vi
                && entry["kind"] == "dialogue"
                && entry["manual"] != true
                && entry["roomEdited"] != true
                && entry["shape"].as_str().is_none_or(str::is_empty)
                && entry["fontRole"].as_str().is_none_or(|r| r == "normal")
                && entry["style"].as_object().is_none_or(|o| o.is_empty())
        }).collect::<Vec<bool>>(),
    }))
}

/// Clear skipped entries and apply NFC-normalized uppercase where requested.
pub fn finalize_printable_entries(input: &Value) -> Option<Value> {
    let entries = input["entries"].as_array()?;
    let skipped: Vec<usize> = input["cleanupSkipped"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_u64().map(|n| n as usize))
                .collect()
        })
        .unwrap_or_default();

    let out: Vec<Value> = entries
        .iter()
        .enumerate()
        .map(|(index, entry)| {
            let mut next = entry.clone();
            if skipped.contains(&(index + 1)) {
                next["translation"] = json!("");
            } else if next["style"]["uppercase"] == true
                && let Some(text) = next["translation"].as_str()
                && !text.is_empty()
            {
                let upper = normalize_vi_nfc(&text.to_uppercase());
                next["translation"] = json!(upper);
            }
            next
        })
        .collect();
    Some(json!(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn contrast_distinguishes_dark_screentone_vs_white_paper() {
        let (w, h) = (16, 16);
        let box_ = Rect {
            left: 0.25,
            top: 0.25,
            right: 0.75,
            bottom: 0.75,
        };
        let mut dark = vec![0u8; w * h * 4];
        for px in dark.as_chunks_mut::<4>().0 {
            px.copy_from_slice(&[15, 15, 15, 255]);
        }
        let (is_dark, luma) = compute_region_contrast(&dark, w, h, box_);
        assert!(is_dark);
        assert!(luma < 40.0);

        let mut light = vec![0u8; w * h * 4];
        for px in light.as_chunks_mut::<4>().0 {
            px.copy_from_slice(&[250, 250, 250, 255]);
        }
        let (is_dark, luma) = compute_region_contrast(&light, w, h, box_);
        assert!(!is_dark);
        assert!(luma > 230.0);
    }

    #[test]
    fn vertical_columns_preserve_graphemes_and_newlines() {
        assert_eq!(
            lay_out_vertical_columns("ABCDE\n12", 3.0),
            vec![vec!["A", "B", "C"], vec!["D", "E"], vec!["1", "2"]]
        );
        assert_eq!(
            lay_out_vertical_columns("A\u{0301}B", 1.0),
            vec![vec!["A\u{0301}"], vec!["B"]]
        );
    }

    #[test]
    fn arc_glyph_placements_arch_and_keep_flat_at_zero() {
        let flat = compute_arc_glyph_placements(&[20.0, 20.0, 20.0], 0.0, 0.0);
        assert_eq!(flat.len(), 3);
        assert_eq!(flat[1].dy, 0.0);
        assert_eq!(flat[1].angle, 0.0);

        let arch_up = compute_arc_glyph_placements(&[20.0, 20.0, 20.0, 20.0, 20.0], 2.0, 60.0);
        assert!(arch_up[2].dy < 0.0);
        assert!(arch_up[0].angle < 0.0 && arch_up[4].angle > 0.0);

        let dip_down = compute_arc_glyph_placements(&[20.0, 20.0, 20.0, 20.0, 20.0], 2.0, -60.0);
        assert!(dip_down[2].dy > 0.0);
        assert!(dip_down[0].angle > 0.0 && dip_down[4].angle < 0.0);
    }
}
