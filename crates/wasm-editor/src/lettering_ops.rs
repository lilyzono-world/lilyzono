//! WASM bindings and JSON op dispatch (`65..=69`) for `lilyzono_pipeline::lettering::render`.

use lilyzono_pipeline::cleanup::windows::Rect;
use lilyzono_pipeline::lettering::entry_fonts::{FontEntry, FontRules, RoleFont, entry_fonts};
use lilyzono_pipeline::lettering::render::{
    self, HorizontalPaintInput, LayerBoundsInput, LineMetric, RenderEntryMeta, TextAlign,
    VerticalPaintInput,
};
use serde_json::{Value, json};
use std::cell::RefCell;

#[derive(Default)]
struct State {
    f64_in: Vec<f64>,
    u32_in: Vec<u32>,
    f64_out: Vec<f64>,
    u32_out: Vec<u32>,
}

thread_local! {
    static STATE: RefCell<State> = RefCell::default();
}

#[unsafe(no_mangle)]
pub extern "C" fn prepare_lettering_f64(len: usize) -> *mut f64 {
    STATE.with_borrow_mut(|s| {
        s.f64_in.resize(len, 0.0);
        s.f64_in.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn prepare_lettering_u32(len: usize) -> *mut u32 {
    STATE.with_borrow_mut(|s| {
        s.u32_in.resize(len, 0);
        s.u32_in.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn lettering_f64_output() -> *const f64 {
    STATE.with_borrow(|s| s.f64_out.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn lettering_u32_output() -> *const u32 {
    STATE.with_borrow(|s| s.u32_out.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn lettering_clamp_spacing(px: f64) -> f64 {
    render::clamp_spacing(px)
}

#[unsafe(no_mangle)]
pub extern "C" fn lettering_spaced_text_width(
    glyph_width_sum: f64,
    glyph_count: usize,
    spacing: f64,
) -> f64 {
    render::spaced_text_width(glyph_width_sum, glyph_count, spacing)
}

#[unsafe(no_mangle)]
pub extern "C" fn lettering_aligned_text_start_x(x: f64, total_width: f64, align: u32) -> f64 {
    render::aligned_text_start_x(x, total_width, TextAlign::from_code(align))
}

#[unsafe(no_mangle)]
pub extern "C" fn lettering_curved_line_anchor_x(x: f64, total_width: f64, align: u32) -> f64 {
    render::curved_line_anchor_x(x, total_width, TextAlign::from_code(align))
}

#[unsafe(no_mangle)]
pub extern "C" fn lettering_is_vertical_rotate_char(codepoint: u32) -> bool {
    render::is_vertical_rotate_codepoint(codepoint)
}

#[unsafe(no_mangle)]
pub extern "C" fn lettering_sfx_scale(is_vi: bool) -> f64 {
    render::sfx_scale(is_vi)
}

/// Splits `line_count` pre-segmented line lengths in `prepare_lettering_u32`
/// into vertical columns and writes `[line, start, end]` triples to `lettering_u32_output`.
#[unsafe(no_mangle)]
pub extern "C" fn lettering_vertical_column_spans(
    line_count: usize,
    max_chars_per_col: f64,
) -> usize {
    STATE.with_borrow_mut(|s| {
        let count = line_count.min(s.u32_in.len());
        let lengths: Vec<usize> = s.u32_in[..count].iter().map(|&v| v as usize).collect();
        let spans = render::layout_vertical_column_spans(&lengths, max_chars_per_col);
        s.u32_out.clear();
        s.u32_out.reserve(spans.len() * 3);
        for span in &spans {
            s.u32_out.push(span.line as u32);
            s.u32_out.push(span.start as u32);
            s.u32_out.push(span.end as u32);
        }
        spans.len()
    })
}

/// Plans vertical painting from 14 header floats in `prepare_lettering_f64` and
/// `line_count` grapheme lengths in `prepare_lettering_u32`.
///
/// Writes 10 header floats + `glyph_count * 2` `[x, y]` floats to `lettering_f64_output`,
/// and `glyph_count * 2` `[line, glyph]` indices to `lettering_u32_output`.
#[unsafe(no_mangle)]
pub extern "C" fn lettering_vertical_paint_plan(line_count: usize) -> usize {
    STATE.with_borrow_mut(|s| {
        if s.f64_in.len() < 14 || s.u32_in.len() < line_count {
            return 0;
        }
        let h = &s.f64_in;
        let fill = if h[10] != 0.0 {
            Some([h[11], h[12], h[13]])
        } else {
            None
        };
        let input = VerticalPaintInput {
            size: h[0],
            x: h[1],
            y: h[2],
            has_box: h[3] != 0.0,
            box_left: h[4],
            box_top: h[5],
            box_width: h[6],
            box_height: h[7],
            letter_spacing: h[8],
            rotate: h[9],
            fill,
        };
        let lengths: Vec<usize> = s.u32_in[..line_count].iter().map(|&v| v as usize).collect();
        let plan = render::plan_vertical_paint(&lengths, input);
        s.f64_out.clear();
        s.f64_out.reserve(10 + plan.glyphs.len() * 2);
        s.f64_out.extend([
            plan.draw_size,
            plan.cx,
            plan.cy,
            plan.top_y,
            plan.bottom_y,
            if plan.dark_ink { 1.0 } else { 0.0 },
            plan.shadow_blur,
            plan.shadow_offset_y,
            plan.rotate_deg,
            plan.rotate_rad,
        ]);
        s.u32_out.clear();
        s.u32_out.reserve(plan.glyphs.len() * 2);
        for g in &plan.glyphs {
            s.u32_out.push(g.line as u32);
            s.u32_out.push(g.glyph as u32);
            s.f64_out.push(g.x);
            s.f64_out.push(g.y);
        }
        plan.glyphs.len()
    })
}

/// Plans horizontal painting from 9 floats in `prepare_lettering_f64`:
/// `[size, leading, y, has_fill, fill_r, fill_g, fill_b, rotate, curve]`.
/// Writes 9 floats to `lettering_f64_output`:
/// `[top_y, bottom_y, dark_ink, shadow_blur, shadow_offset_y, rotate_deg, rotate_rad, rotate_cy, curved]`.
#[unsafe(no_mangle)]
pub extern "C" fn lettering_horizontal_paint_plan(line_count: usize) -> *const f64 {
    STATE.with_borrow_mut(|s| {
        if s.f64_in.len() < 9 {
            return std::ptr::null();
        }
        let h = &s.f64_in;
        let fill = if h[3] != 0.0 {
            Some([h[4], h[5], h[6]])
        } else {
            None
        };
        let plan = render::plan_horizontal_paint(HorizontalPaintInput {
            line_count,
            size: h[0],
            leading: h[1],
            y: h[2],
            fill,
            rotate: h[7],
            curve: h[8],
        });
        s.f64_out.clear();
        s.f64_out.extend([
            plan.top_y,
            plan.bottom_y,
            if plan.dark_ink { 1.0 } else { 0.0 },
            plan.shadow_blur,
            plan.shadow_offset_y,
            plan.rotate_deg,
            plan.rotate_rad,
            plan.rotate_cy,
            if plan.curved { 1.0 } else { 0.0 },
        ]);
        s.f64_out.as_ptr()
    })
}

/// Computes non-transcendental circular-arc parameters for `count` glyph widths
/// in `prepare_lettering_f64`. Writes `[total_w, curved, sign, sweep, radius]`
/// followed by `count * 3` floats to `lettering_f64_output` and returns total length.
#[unsafe(no_mangle)]
pub extern "C" fn lettering_arc_glyph_params(count: usize, spacing: f64, curve: f64) -> usize {
    STATE.with_borrow_mut(|s| {
        let len = count.min(s.f64_in.len());
        let params = render::compute_arc_glyph_params(&s.f64_in[..len], spacing, curve);
        s.f64_out.clear();
        s.f64_out.reserve(5 + params.items.len() * 3);
        s.f64_out.extend([
            params.total_w,
            if params.curved { 1.0 } else { 0.0 },
            params.sign,
            params.sweep,
            params.radius,
        ]);
        for item in &params.items {
            s.f64_out.extend_from_slice(item);
        }
        s.f64_out.len()
    })
}

/// Computes layered PSD text ink + canvas bounds from 22 header floats followed
/// by `line_count * 6` line-metric floats in `prepare_lettering_f64`.
/// Writes `[left, top, right, bottom, width, height, has_text_spec]` to `lettering_f64_output`.
#[unsafe(no_mangle)]
pub extern "C" fn lettering_layer_canvas_bounds(line_count: usize) -> *const f64 {
    STATE.with_borrow_mut(|s| {
        let Some(metrics_len) = line_count.checked_mul(6) else {
            return std::ptr::null();
        };
        let Some(needed) = 22usize.checked_add(metrics_len) else {
            return std::ptr::null();
        };
        if s.f64_in.len() < needed {
            return std::ptr::null();
        }
        let h = &s.f64_in[..22];
        let input = LayerBoundsInput {
            vertical: h[0] != 0.0,
            size: h[1],
            leading: h[2],
            x: h[3],
            y: h[4],
            has_box: h[5] != 0.0,
            box_left: h[6],
            box_top: h[7],
            box_width: h[8],
            box_height: h[9],
            align: TextAlign::from_code(h[10] as u32),
            curve: h[11],
            stroke: h[12],
            letter_spacing: h[13],
            shadow: h[14] != 0.0,
            has_fill_end: h[15] != 0.0,
            layer_left: h[16],
            layer_top: h[17],
            layer_right: h[18],
            layer_bottom: h[19],
            page_width: h[20],
            page_height: h[21],
        };
        let mut metrics = Vec::with_capacity(line_count);
        for chunk in s.f64_in[22..needed].chunks_exact(6) {
            metrics.push(LineMetric {
                width: chunk[0],
                spaced_width: chunk[1],
                actual_left: chunk[2],
                actual_right: chunk[3],
                actual_ascent: chunk[4],
                actual_descent: chunk[5],
            });
        }
        let res = render::plan_layer_canvas_bounds(input, &metrics);
        s.f64_out.clear();
        s.f64_out.extend([
            res.left,
            res.top,
            res.right,
            res.bottom,
            res.width,
            res.height,
            if res.has_text_spec { 1.0 } else { 0.0 },
        ]);
        s.f64_out.as_ptr()
    })
}

/// Reduces `word_count * 5` measured word metrics in `prepare_lettering_f64`
/// into `[above, below, side, pitch]` in `lettering_f64_output`.
#[unsafe(no_mangle)]
pub extern "C" fn lettering_reduce_glyph_metrics(word_count: usize) -> *const f64 {
    STATE.with_borrow_mut(|s| {
        let Some(needed) = word_count.checked_mul(5) else {
            return std::ptr::null();
        };
        if s.f64_in.len() < needed {
            return std::ptr::null();
        }
        let mut samples = Vec::with_capacity(word_count);
        for chunk in s.f64_in[..needed].chunks_exact(5) {
            samples.push([chunk[0], chunk[1], chunk[2], chunk[3], chunk[4]]);
        }
        let out = render::reduce_glyph_metrics(&samples);
        s.f64_out.clear();
        s.f64_out.extend(out);
        s.f64_out.as_ptr()
    })
}

/// Reads `changed[0..entry_count]` followed by `pos_count` `[index, line_count]` pairs
/// from `prepare_lettering_u32`. Writes `keep[0..entry_count]` to `lettering_u32_output`
/// and returns `needs_refit`.
#[unsafe(no_mangle)]
pub extern "C" fn lettering_sfx_select_nominal(entry_count: usize, pos_count: usize) -> bool {
    STATE.with_borrow_mut(|s| {
        let Some(pos_len) = pos_count.checked_mul(2) else {
            return false;
        };
        let Some(needed) = entry_count.checked_add(pos_len) else {
            return false;
        };
        if s.u32_in.len() < needed {
            return false;
        }
        let changed: Vec<bool> = s.u32_in[..entry_count].iter().map(|&v| v != 0).collect();
        let mut positions = Vec::with_capacity(pos_count);
        for pair in s.u32_in[entry_count..needed].chunks_exact(2) {
            positions.push((pair[0] as usize, pair[1] as usize));
        }
        let (keep, needs_refit) = render::sfx_select_nominal(&changed, &positions);
        s.u32_out.clear();
        s.u32_out.extend(keep.into_iter().map(u32::from));
        needs_refit
    })
}

/// Reads `changed[0..entry_count]` and `pos_count` `[index, line_count]` pairs from
/// `prepare_lettering_u32`, and `pos_count` sizes from `prepare_lettering_f64`.
/// Writes `entry_count * 2` `[has_limit, limit]` floats to `lettering_f64_output`.
#[unsafe(no_mangle)]
pub extern "C" fn lettering_sfx_trial_limits(
    entry_count: usize,
    pos_count: usize,
    sfx_scale: f64,
) -> *const f64 {
    STATE.with_borrow_mut(|s| {
        let Some(pos_len) = pos_count.checked_mul(2) else {
            return std::ptr::null();
        };
        let Some(u32_needed) = entry_count.checked_add(pos_len) else {
            return std::ptr::null();
        };
        if s.u32_in.len() < u32_needed || s.f64_in.len() < pos_count {
            return std::ptr::null();
        }
        let changed: Vec<bool> = s.u32_in[..entry_count].iter().map(|&v| v != 0).collect();
        let mut positions = Vec::with_capacity(pos_count);
        for (pair, &size) in s.u32_in[entry_count..u32_needed]
            .chunks_exact(2)
            .zip(&s.f64_in[..pos_count])
        {
            positions.push((pair[0] as usize, size, pair[1] as usize));
        }
        let limits = render::sfx_trial_limits(&changed, &positions, sfx_scale);
        s.f64_out.clear();
        s.f64_out.reserve(entry_count * 2);
        for lim in limits {
            match lim {
                Some(v) => s.f64_out.extend([1.0, v]),
                None => s.f64_out.extend([0.0, 0.0]),
            }
        }
        s.f64_out.as_ptr()
    })
}

/// Reads:
/// - `u32_in`: `has_limit[entry_count]`, `base_idx[base_count]`, `[trial_idx, trial_lines][trial_count]`
/// - `f64_in`: `limit[entry_count]`, `base_size[base_count]`, `trial_size[trial_count]`
///
/// Writes `fitted[entry_count]` to `lettering_u32_output`,
/// `[has_final_limit, final_limit][entry_count]` to `lettering_f64_output`,
/// and returns `needs_refit`.
#[unsafe(no_mangle)]
pub extern "C" fn lettering_sfx_select_trial(
    entry_count: usize,
    base_count: usize,
    trial_count: usize,
) -> bool {
    STATE.with_borrow_mut(|s| {
        let Some(u32_base_end) = entry_count.checked_add(base_count) else {
            return false;
        };
        let Some(trial_u32_len) = trial_count.checked_mul(2) else {
            return false;
        };
        let Some(u32_needed) = u32_base_end.checked_add(trial_u32_len) else {
            return false;
        };
        let Some(f64_needed) = u32_base_end.checked_add(trial_count) else {
            return false;
        };
        if s.u32_in.len() < u32_needed || s.f64_in.len() < f64_needed {
            return false;
        }
        let limits: Vec<Option<f64>> = (0..entry_count)
            .map(|i| (s.u32_in[i] != 0).then_some(s.f64_in[i]))
            .collect();
        let base_positions: Vec<(usize, f64)> = (0..base_count)
            .map(|i| {
                (
                    s.u32_in[entry_count + i] as usize,
                    s.f64_in[entry_count + i],
                )
            })
            .collect();
        let mut trial_positions = Vec::with_capacity(trial_count);
        for (pair, &size) in s.u32_in[u32_base_end..u32_needed]
            .chunks_exact(2)
            .zip(&s.f64_in[u32_base_end..f64_needed])
        {
            trial_positions.push((pair[0] as usize, size, pair[1] as usize));
        }
        let (fitted, final_limits, needs_refit) =
            render::sfx_select_trial(&limits, &base_positions, &trial_positions);
        s.u32_out.clear();
        s.u32_out.extend(fitted.into_iter().map(u32::from));
        s.f64_out.clear();
        s.f64_out.reserve(entry_count * 2);
        for lim in final_limits {
            match lim {
                Some(v) => s.f64_out.extend([1.0, v]),
                None => s.f64_out.extend([0.0, 0.0]),
            }
        }
        needs_refit
    })
}

/// JSON op dispatch for lettering ops (`65..=69`) via `page_json`.
pub fn dispatch(op: u32, value: &Value) -> Option<Value> {
    match op {
        65 => classify_render_entries_json(value),
        66 => entry_fonts_json(value),
        _ => None,
    }
}

/// Per line the values to draw it with, without those that stay as saved.
fn entry_fonts_json(value: &Value) -> Option<Value> {
    let roles: Vec<_> = value["roles"]
        .as_array()?
        .iter()
        .map(|font| {
            Some(RoleFont {
                role: font["role"].as_str()?,
                family: font["family"].as_str()?,
                ready: font["ready"].as_bool()?,
            })
        })
        .collect::<Option<_>>()?;
    let unavailable: Vec<_> = value["unavailable"]
        .as_array()?
        .iter()
        .filter_map(Value::as_str)
        .collect();
    let rules = FontRules {
        roles: &roles,
        page_font: value["pageFont"].as_str()?,
        default_font: value["defaultFont"].as_str()?,
        language: value["language"].as_str()?,
        installed_dialogue: value["installedDialogue"].as_str(),
        chosen_dialogue: value["chosenDialogue"].as_str(),
        unavailable: &unavailable,
    };
    let entries: Vec<_> = value["entries"]
        .as_array()?
        .iter()
        .map(|entry| {
            let style = &entry["style"];
            FontEntry {
                kind: entry["kind"].as_str().unwrap_or(""),
                role: entry["fontRole"].as_str(),
                font: style["font"].as_str(),
                vertical: style["vertical"] == true,
                leading: style["leading"].as_f64(),
                italic: style["italic"].as_bool(),
                uppercase: style["uppercase"].as_bool(),
            }
        })
        .collect();
    let fonts = entry_fonts(&entries, &rules).into_iter().map(|line| {
        let mut style = serde_json::Map::new();
        let values = [
            ("font", line.font.map(Value::from)),
            ("leading", line.leading.map(Value::from)),
            ("italic", line.italic.map(Value::from)),
            ("uppercase", line.uppercase.map(Value::from)),
        ];
        for (key, found) in values {
            if let Some(found) = found {
                style.insert(key.to_owned(), found);
            }
        }
        match line.role {
            Some(role) => json!({ "fontRole": role, "style": style }),
            None => json!({ "style": style }),
        }
    });
    Some(fonts.collect())
}

fn classify_render_entries_json(value: &Value) -> Option<Value> {
    let entries_val = value["entries"].as_array()?;
    let width = value["width"].as_f64().unwrap_or(f64::NAN);
    let height = value["height"].as_f64().unwrap_or(f64::NAN);
    let default_font = value["defaultFont"].as_str().unwrap_or("Arial");
    let family = value["family"].as_str().unwrap_or(default_font);
    let language = value["language"].as_str().unwrap_or("");
    let cleanup_strategy = value["cleanupStrategy"].as_str();

    let mut metas = Vec::with_capacity(entries_val.len());
    for entry in entries_val {
        let box_val = &entry["sourceBox"];
        let source_box = if box_val.is_object() {
            match (
                box_val["left"].as_f64(),
                box_val["top"].as_f64(),
                box_val["right"].as_f64(),
                box_val["bottom"].as_f64(),
            ) {
                (Some(left), Some(top), Some(right), Some(bottom)) => {
                    Some(Rect::new(left, top, right, bottom))
                }
                _ => None,
            }
        } else {
            None
        };
        metas.push(RenderEntryMeta {
            kind: entry["kind"].as_str().unwrap_or(""),
            manual: entry["manual"].as_bool().unwrap_or(false),
            room_edited: entry["roomEdited"].as_bool().unwrap_or(false),
            has_balloon: entry["hasBalloon"].as_bool().unwrap_or(false),
            has_shape: entry["hasShape"].as_bool().unwrap_or(false),
            has_style_keys: entry["hasStyleKeys"].as_bool().unwrap_or(false),
            font_role: entry["fontRole"].as_str(),
            label: entry["label"].as_u64(),
            outlined_effect: entry["outlinedEffect"].as_bool().unwrap_or(false),
            ja: entry["ja"].as_str().unwrap_or(""),
            printed: entry["printed"].as_f64(),
            source_box,
        });
    }
    let res = render::classify_render_entries(
        &metas,
        width,
        height,
        family,
        default_font,
        language,
        cleanup_strategy,
    );
    let kinds: Vec<u8> = res.kinds.into_iter().map(|k| k as u8).collect();
    Some(json!({
        "kinds": kinds,
        "needsDisplayFont": res.needs_display_font,
    }))
}
