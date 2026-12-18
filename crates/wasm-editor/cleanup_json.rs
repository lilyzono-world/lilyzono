//! JSON dispatch for cleanup and quality ops (`40..=69`) via `page_json`.

use lilyzono_pipeline::{
    cleanup::{
        planner::{
            EntryCleanupPlanInput, ModelRegionMeta, RemainingRegionPlanInput, ResidualItemInput,
            SeamWindowInput, finalize_skipped_indices, local_screentone_tiles, margin_fill_edges,
            paper_fill_margin, plan_entry_cleanup, plan_inpaint_initial, plan_inpaint_windows,
            plan_koharu_extra_entries, plan_model_redraw_windows, plan_remaining_region,
            plan_residual_groups, plan_residual_item, plan_seam_review_candidates,
            screentone_sample_box, should_accept_residual_repair, should_accept_seam_alternative,
            split_oversized_mask_boxes, telea_sample_box, tighten_free_text_box, window_sample_box,
        },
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
        54 => {
            let boxes: Vec<Rect> = value
                .get("boxes")?
                .as_array()?
                .iter()
                .map(parse_rect)
                .collect::<Option<_>>()?;
            let max_span = value
                .get("maxSpan")
                .and_then(Value::as_f64)
                .unwrap_or(420.0);
            let overlap = value.get("overlap").and_then(Value::as_f64).unwrap_or(48.0);
            Some(Value::Array(
                split_oversized_mask_boxes(&boxes, max_span, overlap)
                    .into_iter()
                    .map(rect_json)
                    .collect(),
            ))
        }
        55 => {
            let box_rect = parse_rect(value.get("box")?)?;
            let enclosed = value
                .get("enclosed")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            Some(match paper_fill_margin(box_rect, enclosed) {
                Some(margin) => json!({ "margin": margin }),
                None => Value::Null,
            })
        }
        56 => {
            let box_rect = parse_rect(value.get("box")?)?;
            let panel = match value.get("panel") {
                Some(p) if !p.is_null() => Some(parse_rect(p)?),
                _ => None,
            };
            let width = value.get("width")?.as_f64()?;
            let height = value.get("height")?.as_f64()?;
            Some(
                screentone_sample_box(box_rect, panel, width, height)
                    .map_or(Value::Null, rect_json),
            )
        }
        57 => {
            let source = parse_rect(value.get("source")?)?;
            let width = value.get("width")?.as_f64()?;
            let height = value.get("height")?.as_f64()?;
            Some(json!(margin_fill_edges(source, width, height)))
        }
        58 => {
            let box_rect = parse_rect(value.get("box")?)?;
            let width = value.get("width")?.as_f64()?;
            let height = value.get("height")?.as_f64()?;
            Some(telea_sample_box(box_rect, width, height).map_or(Value::Null, rect_json))
        }
        59 => {
            let boxes: Vec<Rect> = value
                .get("boxes")?
                .as_array()?
                .iter()
                .map(parse_rect)
                .collect::<Option<_>>()?;
            let keep_screentone = value
                .get("keepScreentone")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let plan = plan_inpaint_initial(&boxes, keep_screentone);
            Some(json!({
                "boxes": plan.boxes.into_iter().map(rect_json).collect::<Vec<_>>(),
                "flatTolerance": plan.flat_tolerance,
            }))
        }
        60 => {
            let pieces = parse_regions(value.get("pieces")?)?;
            let artwork_regions: Vec<Rect> = match value.get("artworkRegions") {
                Some(arr) if !arr.is_null() => arr
                    .as_array()?
                    .iter()
                    .map(parse_rect)
                    .collect::<Option<_>>()?,
                _ => Vec::new(),
            };
            let width = value.get("width")?.as_f64()?;
            let height = value.get("height")?.as_f64()?;
            let fixed_windows = value
                .get("fixedWindows")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let recover_linework = value
                .get("recoverLinework")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let plan = plan_inpaint_windows(
                &pieces,
                &artwork_regions,
                width,
                height,
                fixed_windows,
                recover_linework,
            );
            Some(json!({
                "windows": plan.windows.into_iter().map(|w| json!({
                    "box": rect_json(w.window.box_rect),
                    "panelIndex": w.window.panel_index,
                    "regions": w.window.pieces.iter().map(|p| json!({
                        "regionIndex": p.region_index,
                        "box": rect_json(p.box_rect),
                    })).collect::<Vec<_>>(),
                    "inferenceMargin": w.inference_margin,
                })).collect::<Vec<_>>(),
                "lineworkIndices": plan.linework_indices,
            }))
        }
        61 => {
            let width = value.get("width")?.as_u64()? as usize;
            let height = value.get("height")?.as_u64()? as usize;
            let pieces: Vec<Rect> = value
                .get("pieces")?
                .as_array()?
                .iter()
                .map(parse_rect)
                .collect::<Option<_>>()?;
            let artwork_regions: Vec<Rect> = value
                .get("artworkRegions")?
                .as_array()?
                .iter()
                .map(parse_rect)
                .collect::<Option<_>>()?;
            let tiles = super::cleanup_exports::with_mask(|mask| {
                local_screentone_tiles(mask, width, height, &pieces, &artwork_regions)
            });
            Some(Value::Array(
                tiles
                    .into_iter()
                    .map(|t| {
                        json!({
                            "pieceIndex": t.piece_index,
                            "box": rect_json(t.box_rect),
                        })
                    })
                    .collect(),
            ))
        }
        62 => {
            let boxes: Vec<Rect> = value
                .get("boxes")?
                .as_array()?
                .iter()
                .map(parse_rect)
                .collect::<Option<_>>()?;
            let existing: Vec<Rect> = value
                .get("existingSources")?
                .as_array()?
                .iter()
                .map(parse_rect)
                .collect::<Option<_>>()?;
            let width = value.get("width")?.as_f64()?;
            let height = value.get("height")?.as_f64()?;
            Some(Value::Array(
                plan_koharu_extra_entries(&boxes, &existing, width, height)
                    .into_iter()
                    .map(rect_json)
                    .collect(),
            ))
        }
        63 => {
            let index = value.get("index")?.as_u64()? as usize;
            let tight = parse_rect(value.get("tight")?)?;
            let others: Vec<(usize, Rect)> = value
                .get("others")?
                .as_array()?
                .iter()
                .map(|item| {
                    Some((
                        item.get("index")?.as_u64()? as usize,
                        parse_rect(item.get("source")?)?,
                    ))
                })
                .collect::<Option<_>>()?;
            Some(tighten_free_text_box(index, tight, &others).map_or(Value::Null, rect_json))
        }
        64 => {
            let source = parse_rect(value.get("source")?)?;
            let balloon = match value.get("balloon") {
                Some(b) if !b.is_null() => Some(parse_rect(b)?),
                _ => None,
            };
            let plan = plan_entry_cleanup(&EntryCleanupPlanInput {
                source,
                balloon,
                is_dialogue: value
                    .get("isDialogue")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                is_safe_strategy: value
                    .get("isSafeStrategy")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                live_tab: value
                    .get("liveTab")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                keep_screentone: value
                    .get("keepScreentone")
                    .and_then(Value::as_bool)
                    .unwrap_or(true),
                automatic: value
                    .get("automatic")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                width: value.get("width")?.as_f64()?,
                height: value.get("height")?.as_f64()?,
            });
            Some(json!({
                "koharuBox": rect_json(plan.koharu_box),
                "koharuPaperTolerance": plan.koharu_paper_tolerance,
                "dialogueBox": rect_json(plan.dialogue_box),
                "liveBalloonEligible": plan.live_balloon_eligible,
                "freeTextTight": rect_json(plan.free_text_tight),
                "freeTextBox": rect_json(plan.free_text_box),
                "printedBox": rect_json(plan.printed_box),
                "contourBox": rect_json(plan.contour_box),
                "outlineSizeEligible": plan.outline_size_eligible,
                "outlineRedrawBox": rect_json(plan.outline_redraw_box),
            }))
        }
        65 => {
            let plan = plan_remaining_region(&RemainingRegionPlanInput {
                source: parse_rect(value.get("source")?)?,
                tight: parse_rect(value.get("tight")?)?,
                sx: value.get("sx")?.as_f64()?,
                sy: value.get("sy")?.as_f64()?,
                has_segmentation: value
                    .get("hasSegmentation")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                discover: value
                    .get("discover")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                is_free_text: value
                    .get("isFreeText")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                is_polygon: value
                    .get("isPolygon")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                keep_screentone: value
                    .get("keepScreentone")
                    .and_then(Value::as_bool)
                    .unwrap_or(true),
                width: value.get("width")?.as_f64()?,
                height: value.get("height")?.as_f64()?,
            });
            Some(json!({
                "box": rect_json(plan.box_rect),
                "glyphRim": plan.glyph_rim,
                "tolerance": plan.tolerance,
            }))
        }
        66 => {
            let arr = value.get("regions")?.as_array()?;
            let mut regions = Vec::with_capacity(arr.len());
            for item in arr {
                regions.push(ModelRegionMeta {
                    box_rect: parse_rect(item.get("box")?)?,
                    panel: match item.get("panel") {
                        Some(p) if !p.is_null() => Some(parse_rect(p)?),
                        _ => None,
                    },
                    outlined: item
                        .get("outlined")
                        .and_then(Value::as_bool)
                        .unwrap_or(false),
                });
            }
            let width = value.get("width")?.as_f64()?;
            let height = value.get("height")?.as_f64()?;
            let fixed_windows = value
                .get("fixedWindows")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            Some(windows_json(&plan_model_redraw_windows(
                &regions,
                width,
                height,
                fixed_windows,
            )))
        }
        67 => {
            if let (Some(alt), Some(orig)) = (
                value.get("alternativeScore").and_then(Value::as_f64),
                value.get("score").and_then(Value::as_f64),
            ) {
                return Some(json!({ "accept": should_accept_seam_alternative(alt, orig) }));
            }
            if let Some(sample) = value.get("sampleBox") {
                let box_rect = parse_rect(sample)?;
                let width = value.get("width")?.as_f64()?;
                let height = value.get("height")?.as_f64()?;
                return Some(rect_json(window_sample_box(box_rect, width, height)));
            }
            let raw_windows = value.get("windows")?.as_array()?;
            let mut windows = Vec::with_capacity(raw_windows.len());
            for item in raw_windows {
                let panel = match item.get("panel") {
                    Some(p) if !p.is_null() => Some(parse_rect(p)?),
                    _ => None,
                };
                let piece_boxes: Vec<Rect> = item
                    .get("regions")?
                    .as_array()?
                    .iter()
                    .map(parse_rect)
                    .collect::<Option<_>>()?;
                windows.push(SeamWindowInput {
                    window_index: item.get("windowIndex")?.as_u64()? as usize,
                    box_rect: parse_rect(item.get("box")?)?,
                    panel,
                    piece_boxes,
                    score: item.get("score")?.as_f64()?,
                });
            }
            let has_budget = value
                .get("hasBudget")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let fixed_windows = value
                .get("fixedWindows")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let width = value.get("width")?.as_f64()?;
            let height = value.get("height")?.as_f64()?;
            let candidates =
                plan_seam_review_candidates(&windows, has_budget, fixed_windows, width, height);
            Some(Value::Array(
                candidates
                    .into_iter()
                    .map(|c| {
                        json!({
                            "windowIndex": c.window_index,
                            "widerBox": rect_json(c.wider_box),
                            "score": c.score,
                        })
                    })
                    .collect(),
            ))
        }
        68 => {
            if let (Some(improved), Some(before), Some(after)) = (
                value.get("improved").and_then(Value::as_bool),
                value.get("beforeSeam").and_then(Value::as_f64),
                value.get("afterSeam").and_then(Value::as_f64),
            ) {
                return Some(json!({
                    "accept": should_accept_residual_repair(improved, before, after)
                }));
            }
            if let Some(box_val) = value.get("box") {
                let box_rect = parse_rect(box_val)?;
                let panel = match value.get("panel") {
                    Some(p) if !p.is_null() => Some(parse_rect(p)?),
                    _ => None,
                };
                let is_free_text = value
                    .get("isFreeText")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let keep_screentone = value
                    .get("keepScreentone")
                    .and_then(Value::as_bool)
                    .unwrap_or(true);
                let fixed_windows = value
                    .get("fixedWindows")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let needs_window = value
                    .get("needsWindow")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let width = value.get("width")?.as_f64()?;
                let height = value.get("height")?.as_f64()?;
                let plan = plan_residual_item(&ResidualItemInput {
                    box_rect,
                    panel,
                    is_free_text,
                    keep_screentone,
                    fixed_windows,
                    needs_window,
                    width,
                    height,
                });
                return Some(json!({
                    "tolerance": plan.tolerance,
                    "window": plan.window.map(|w| json!({
                        "box": rect_json(w.box_rect),
                        "panelIndex": w.panel_index,
                        "regions": w.pieces.iter().map(|p| json!({
                            "regionIndex": p.region_index,
                            "box": rect_json(p.box_rect),
                        })).collect::<Vec<_>>(),
                    })),
                }));
            }
            let entries_outlined_effect: Vec<bool> = value
                .get("entriesOutlinedEffect")?
                .as_array()?
                .iter()
                .map(|x| x.as_bool().unwrap_or(false))
                .collect();
            let model_regions: Vec<(usize, bool)> = value
                .get("modelRegions")?
                .as_array()?
                .iter()
                .map(|item| {
                    Some((
                        item.get("index")?.as_u64()? as usize,
                        item.get("outlined")
                            .and_then(Value::as_bool)
                            .unwrap_or(false),
                    ))
                })
                .collect::<Option<_>>()?;
            let verified_indices = parse_rejected(value.get("verifiedIndices")?)?;
            let rejected_indices = parse_rejected(value.get("rejectedIndices")?)?;
            let groups = plan_residual_groups(
                &entries_outlined_effect,
                &model_regions,
                &verified_indices,
                &rejected_indices,
            );
            Some(json!({
                "protectedGroups": groups.protected_groups,
                "modelGroups": groups.model_groups,
            }))
        }
        69 => {
            let skipped = parse_rejected(value.get("skipped")?)?;
            Some(json!(finalize_skipped_indices(&skipped)))
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::dispatch;
    use serde_json::json;

    #[test]
    fn json_ops_54_to_69_dispatch_cleanly() {
        let split = dispatch(
            54,
            &json!({ "boxes": [{ "left": 0, "top": 0, "right": 900, "bottom": 100 }], "maxSpan": 420, "overlap": 48 }),
        )
        .unwrap();
        assert!(split.as_array().unwrap().len() >= 3);

        let margin = dispatch(
            55,
            &json!({ "box": { "left": 0, "top": 0, "right": 100, "bottom": 80 }, "enclosed": false }),
        )
        .unwrap();
        assert_eq!(margin["margin"], 4.0);

        let skipped = dispatch(69, &json!({ "skipped": [4, 1, 4, 2] })).unwrap();
        assert_eq!(skipped, json!([1, 2, 4]));
    }
}
