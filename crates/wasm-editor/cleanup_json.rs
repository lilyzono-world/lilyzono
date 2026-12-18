//! JSON dispatch for cleanup and quality ops (`40..=69`) via `page_json`.

use lilyzono_pipeline::{
    cleanup::{
        redraw_windows::{
            Rect, compact_redraw_windows, contextual_redraw_window, full_redraw_window,
            redraw_input_size, redraw_windows, wide_context_redraw_windows, wider_redraw_window,
        },
        scene_recovery::{
            ExistingSceneEntry, fragment_of_unverified_caption, overlaps_existing_text,
            recovered_entry_index,
        },
        scene_regions::{CandidateMeta, merge_detected_scene_candidates},
    },
    quality::project_quality::{
        PageQualitySnapshot, QualityEntry, QualityIssueKind, QualityPage, check_project_quality,
        editor_issue_positions, has_visible_translation,
    },
};
use serde_json::{Value, json};

fn parse_rect(v: &Value) -> Option<Rect> {
    Some(Rect {
        left: v.get("left")?.as_f64()?,
        top: v.get("top")?.as_f64()?,
        right: v.get("right")?.as_f64()?,
        bottom: v.get("bottom")?.as_f64()?,
    })
}

fn rect_json(r: Rect) -> Value {
    json!({
        "left": r.left,
        "top": r.top,
        "right": r.right,
        "bottom": r.bottom,
    })
}

fn parse_box4(v: &Value) -> Option<[f64; 4]> {
    Some([
        v.get("left")?.as_f64()?,
        v.get("top")?.as_f64()?,
        v.get("right")?.as_f64()?,
        v.get("bottom")?.as_f64()?,
    ])
}

fn parse_regions(v: &Value) -> Option<Vec<(Rect, Option<Rect>)>> {
    let arr = v.as_array()?;
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let box_rect = parse_rect(item.get("box")?)?;
        let panel = match item.get("panel") {
            Some(p) if !p.is_null() => Some(parse_rect(p)?),
            _ => None,
        };
        out.push((box_rect, panel));
    }
    Some(out)
}

fn windows_json(plans: &[lilyzono_pipeline::cleanup::redraw_windows::RedrawWindowPlan]) -> Value {
    Value::Array(
        plans
            .iter()
            .map(|plan| {
                json!({
                    "box": rect_json(plan.box_rect),
                    "panelIndex": plan.panel_index,
                    "regions": plan.pieces.iter().map(|p| {
                        json!({
                            "regionIndex": p.region_index,
                            "box": rect_json(p.box_rect),
                        })
                    }).collect::<Vec<_>>(),
                })
            })
            .collect(),
    )
}

struct WindowInputs {
    window_box: Rect,
    panel: Option<Rect>,
    piece_boxes: Vec<Rect>,
    width: f64,
    height: f64,
}

fn parse_window_inputs(v: &Value) -> Option<WindowInputs> {
    let window_box = parse_rect(v.get("box")?)?;
    let panel = match v.get("panel") {
        Some(p) if !p.is_null() => Some(parse_rect(p)?),
        _ => None,
    };
    let piece_boxes: Vec<Rect> = v
        .get("regions")?
        .as_array()?
        .iter()
        .map(parse_rect)
        .collect::<Option<_>>()?;
    let width = v.get("width")?.as_f64()?;
    let height = v.get("height")?.as_f64()?;
    Some(WindowInputs {
        window_box,
        panel,
        piece_boxes,
        width,
        height,
    })
}

fn parse_existing_entries(v: &Value) -> Option<Vec<ExistingSceneEntry>> {
    let arr = v.as_array()?;
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        out.push(ExistingSceneEntry {
            index: item.get("index")?.as_u64()? as usize,
            source: parse_box4(item.get("source")?)?,
            is_free_text: item.get("kind").and_then(Value::as_str) == Some("free_text"),
            preserve_caption: item
                .get("preserveCaption")
                .and_then(Value::as_bool)
                .unwrap_or(false),
        });
    }
    Some(out)
}

fn parse_rejected(v: &Value) -> Option<Vec<usize>> {
    Some(
        v.as_array()?
            .iter()
            .filter_map(|x| x.as_u64().map(|n| n as usize))
            .collect(),
    )
}

fn parse_quality_entry(v: &Value) -> Option<QualityEntry> {
    let source = match v.get("source") {
        Some(s) if s.is_object() => parse_box4(s)?,
        _ => [0.0; 4],
    };
    Some(QualityEntry {
        id: v.get("id").and_then(Value::as_str).map(ToOwned::to_owned),
        kind: v
            .get("kind")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned(),
        ja: v.get("ja").and_then(Value::as_str).unwrap_or("").to_owned(),
        translation: v
            .get("translation")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned(),
        source,
        visible: v.get("visible").and_then(Value::as_bool) != Some(false),
        font_role: v
            .get("fontRole")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned),
        outlined_effect: v
            .get("outlinedEffect")
            .and_then(Value::as_bool)
            .unwrap_or(false),
    })
}

fn parse_quality_entries(v: &Value) -> Option<Vec<QualityEntry>> {
    v.as_array()?
        .iter()
        .map(parse_quality_entry)
        .collect::<Option<Vec<_>>>()
}

pub fn dispatch(op: u32, value: &Value) -> Option<Value> {
    match op {
        40 => {
            let box_rect = parse_rect(value.get("box")?)?;
            let fixed = value.get("fixed")?.as_bool()?;
            let (width, height) = redraw_input_size(box_rect, fixed);
            Some(json!({ "width": width, "height": height }))
        }
        41 => {
            let regions = parse_regions(value.get("regions")?)?;
            let width = value.get("width")?.as_f64()?;
            let height = value.get("height")?.as_f64()?;
            let pack = value.get("pack").and_then(Value::as_bool).unwrap_or(false);
            Some(windows_json(&redraw_windows(&regions, width, height, pack)))
        }
        42 => {
            let regions = parse_regions(value.get("regions")?)?;
            let width = value.get("width")?.as_f64()?;
            let height = value.get("height")?.as_f64()?;
            Some(windows_json(&compact_redraw_windows(
                &regions, width, height,
            )))
        }
        43 => {
            let regions = parse_regions(value.get("regions")?)?;
            let width = value.get("width")?.as_f64()?;
            let height = value.get("height")?.as_f64()?;
            let context = value
                .get("context")
                .and_then(Value::as_f64)
                .unwrap_or(192.0);
            Some(windows_json(&wide_context_redraw_windows(
                &regions, width, height, context,
            )))
        }
        44 => {
            let WindowInputs {
                window_box,
                panel,
                piece_boxes,
                width,
                height,
            } = parse_window_inputs(value)?;
            Some(
                wider_redraw_window(window_box, panel, &piece_boxes, width, height)
                    .map_or(Value::Null, rect_json),
            )
        }
        45 => {
            let WindowInputs {
                window_box,
                panel,
                piece_boxes,
                width,
                height,
            } = parse_window_inputs(value)?;
            Some(
                full_redraw_window(window_box, panel, &piece_boxes, width, height)
                    .map_or(Value::Null, rect_json),
            )
        }
        46 => {
            let WindowInputs {
                panel,
                piece_boxes,
                width,
                height,
                ..
            } = parse_window_inputs(value)?;
            let box_rect = contextual_redraw_window(panel, &piece_boxes, width, height)?;
            Some(rect_json(box_rect))
        }
        47 => {
            let arr = value.get("candidates")?.as_array()?;
            let mut candidates = Vec::with_capacity(arr.len());
            for item in arr {
                candidates.push(CandidateMeta {
                    source: parse_box4(item.get("source")?)?,
                    score: item.get("score")?.as_f64()?,
                    cell_span: item.get("cellSpan")?.as_f64()?,
                    stretch: item.get("stretch")?.as_bool()?,
                    proto_id: item.get("protoId")?.as_u64()? as usize,
                    inverse: item
                        .get("inverse")
                        .and_then(Value::as_bool)
                        .unwrap_or(false),
                });
            }
            let kept = merge_detected_scene_candidates(&candidates);
            Some(Value::Array(
                kept.into_iter()
                    .map(|k| {
                        json!({
                            "weightIndex": k.weight_index,
                            "score": k.score,
                            "corroborated": k.corroborated,
                            "inverse": k.inverse,
                        })
                    })
                    .collect(),
            ))
        }
        48 => {
            let source = parse_box4(value.get("source")?)?;
            let existing = parse_existing_entries(value.get("existing")?)?;
            let rejected = parse_rejected(value.get("rejected")?)?;
            Some(json!(overlaps_existing_text(source, &existing, &rejected)))
        }
        49 => {
            let source = parse_box4(value.get("source")?)?;
            let sfx = value.get("sfx").and_then(Value::as_bool).unwrap_or(false);
            let existing = parse_existing_entries(value.get("existing")?)?;
            let rejected = parse_rejected(value.get("rejected")?)?;
            Some(json!(fragment_of_unverified_caption(
                source, sfx, &existing, &rejected
            )))
        }
        50 => {
            let source = parse_box4(value.get("source")?)?;
            let nearest = match value.get("nearest") {
                Some(n) if !n.is_null() => Some((
                    n.get("index")?.as_u64()? as usize,
                    parse_box4(n.get("source")?)?,
                )),
                _ => None,
            };
            Some(match recovered_entry_index(source, nearest) {
                Some(idx) => json!(idx),
                None => Value::Null,
            })
        }
        51 => {
            let raw_pages = value.get("pages")?.as_array()?;
            let mut pages = Vec::with_capacity(raw_pages.len());
            for p in raw_pages {
                let page_index = p.get("pageIndex")?.as_u64()? as usize;
                let editor = match p.get("editor") {
                    Some(ed) if !ed.is_null() => Some(PageQualitySnapshot {
                        entries: parse_quality_entries(ed.get("entries")?)?,
                        unplaced: ed
                            .get("unplaced")?
                            .as_array()?
                            .iter()
                            .filter_map(|s| s.as_str().map(ToOwned::to_owned))
                            .collect(),
                        overflow: parse_rejected(ed.get("overflow")?)?,
                        cleanup_skipped: parse_rejected(ed.get("cleanupSkipped")?)?,
                        layout_pending: ed
                            .get("layoutPending")
                            .and_then(Value::as_bool)
                            .unwrap_or(false),
                    }),
                    _ => None,
                };
                pages.push(QualityPage { page_index, editor });
            }
            let glossary = value.get("glossary").and_then(Value::as_str).unwrap_or("");
            let report = check_project_quality(&pages, glossary);
            let issues: Vec<Value> = report
                .issues
                .into_iter()
                .map(|issue| {
                    let mut obj = serde_json::Map::new();
                    obj.insert("pageIndex".to_string(), json!(issue.page_index));
                    if let Some(li) = issue.line_index {
                        obj.insert("lineIndex".to_string(), json!(li));
                    }
                    if let Some(ui) = issue.unplaced_index {
                        obj.insert("unplacedIndex".to_string(), json!(ui));
                    }
                    if let Some(ex) = issue.excerpt {
                        obj.insert("excerpt".to_string(), json!(ex));
                    }
                    match issue.kind {
                        QualityIssueKind::Unopened => {
                            obj.insert("kind".to_string(), json!("unopened"));
                        }
                        QualityIssueKind::Missing => {
                            obj.insert("kind".to_string(), json!("missing"));
                        }
                        QualityIssueKind::Unchanged => {
                            obj.insert("kind".to_string(), json!("unchanged"));
                        }
                        QualityIssueKind::Original => {
                            obj.insert("kind".to_string(), json!("original"));
                        }
                        QualityIssueKind::Term { source, target } => {
                            obj.insert("kind".to_string(), json!("term"));
                            obj.insert(
                                "term".to_string(),
                                json!({ "source": source, "target": target }),
                            );
                        }
                        QualityIssueKind::Number { source, target } => {
                            obj.insert("kind".to_string(), json!("number"));
                            obj.insert(
                                "number".to_string(),
                                json!({ "source": source, "target": target }),
                            );
                        }
                        QualityIssueKind::Overflow => {
                            obj.insert("kind".to_string(), json!("overflow"));
                        }
                        QualityIssueKind::Uncleaned => {
                            obj.insert("kind".to_string(), json!("uncleaned"));
                        }
                        QualityIssueKind::Unplaced => {
                            obj.insert("kind".to_string(), json!("unplaced"));
                        }
                    }
                    Value::Object(obj)
                })
                .collect();
            Some(json!({
                "pageCount": report.page_count,
                "checkedLines": report.checked_lines,
                "pendingLayouts": report.pending_layouts,
                "issues": issues,
            }))
        }
        52 => {
            let entries = parse_quality_entries(value.get("entries")?)?;
            let rendered = parse_quality_entries(value.get("rendered")?)?;
            let ref_matches: Vec<Option<usize>> = value
                .get("refMatches")?
                .as_array()?
                .iter()
                .map(|x| x.as_i64().filter(|&n| n >= 0).map(|n| n as usize))
                .collect();
            let one_based = parse_rejected(value.get("oneBased")?)?;
            Some(json!(editor_issue_positions(
                &entries,
                &rendered,
                &ref_matches,
                &one_based
            )))
        }
        53 => {
            let entries = parse_quality_entries(value.get("entries")?)?;
            Some(json!(has_visible_translation(&entries)))
        }
        _ => None,
    }
}
