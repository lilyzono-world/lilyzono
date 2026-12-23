use lilyzono_pipeline::quality::{
    PageQualitySnapshot, QualityEntry, QualityIssue, QualityIssueKind, QualityPage,
    check_project_quality, completed_stages, editor_issue_positions, has_visible_translation,
    read_glossary, review_free_text_ocr,
};
use serde_json::{Map, Value, json};

fn parse_opt_str(obj: &Map<String, Value>, key: &str) -> Option<Option<String>> {
    match obj.get(key) {
        None | Some(Value::Null) => Some(None),
        Some(Value::String(s)) => Some(Some(s.clone())),
        _ => None,
    }
}

fn parse_opt_bool(obj: &Map<String, Value>, key: &str, default: bool) -> Option<bool> {
    match obj.get(key) {
        None | Some(Value::Null) => Some(default),
        Some(Value::Bool(b)) => Some(*b),
        _ => None,
    }
}

fn parse_req_bool(obj: &Map<String, Value>, key: &str) -> Option<bool> {
    obj.get(key)?.as_bool()
}

fn parse_usize(value: &Value) -> Option<usize> {
    value.as_u64().and_then(|n| usize::try_from(n).ok())
}

fn parse_index_vec(value: &Value) -> Option<Vec<usize>> {
    let arr = value.as_array()?;
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        match item {
            Value::Null => {}
            Value::Number(n) => {
                let v = n.as_f64()?;
                if v.is_finite() && v.fract() == 0.0 && v >= 0.0 && v <= usize::MAX as f64 {
                    out.push(v as usize);
                }
            }
            _ => return None,
        }
    }
    Some(out)
}

fn parse_one_based(value: &Value) -> Option<Vec<Option<usize>>> {
    let arr = value.as_array()?;
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        match item {
            Value::Null => out.push(None),
            Value::Number(n) => {
                let v = n.as_f64()?;
                if v.is_finite() && v.fract() == 0.0 && v >= 1.0 && v <= usize::MAX as f64 {
                    out.push(Some(v as usize));
                } else {
                    out.push(None);
                }
            }
            _ => return None,
        }
    }
    Some(out)
}

fn parse_source_box(obj: &Map<String, Value>) -> Option<Option<[Option<f64>; 4]>> {
    match obj.get("source") {
        None | Some(Value::Null) => Some(None),
        Some(Value::Array(arr)) if arr.len() == 4 => {
            let mut coords = [None; 4];
            for (slot, item) in coords.iter_mut().zip(arr.iter()) {
                match item {
                    Value::Null => *slot = None,
                    Value::Number(n) => *slot = Some(n.as_f64()?),
                    _ => return None,
                }
            }
            Some(Some(coords))
        }
        _ => None,
    }
}

fn parse_entry(value: &Value) -> Option<QualityEntry> {
    let obj = value.as_object()?;
    Some(QualityEntry {
        id: parse_opt_str(obj, "id")?,
        kind: parse_opt_str(obj, "kind")?,
        ja: parse_opt_str(obj, "ja")?,
        translation: parse_opt_str(obj, "translation")?,
        source: parse_source_box(obj)?,
        visible: parse_opt_bool(obj, "visible", true)?,
        font_role: parse_opt_str(obj, "fontRole")?,
        outlined_effect: parse_opt_bool(obj, "outlinedEffect", false)?,
    })
}

fn parse_page(value: &Value) -> Option<QualityPage> {
    let obj = value.as_object()?;
    let page_index = parse_usize(obj.get("pageIndex")?)?;
    let editor = match obj.get("editor") {
        None | Some(Value::Null) => None,
        Some(Value::Object(ed)) => {
            let entries = ed
                .get("entries")?
                .as_array()?
                .iter()
                .map(parse_entry)
                .collect::<Option<Vec<_>>>()?;
            let unplaced = ed
                .get("unplaced")?
                .as_array()?
                .iter()
                .map(|v| v.as_str().map(str::to_string))
                .collect::<Option<Vec<_>>>()?;
            let overflow = parse_index_vec(ed.get("overflow")?)?;
            let cleanup_skipped = parse_index_vec(ed.get("cleanupSkipped")?)?;
            let layout_pending = parse_req_bool(ed, "layoutPending")?;
            Some(PageQualitySnapshot {
                entries,
                unplaced,
                overflow,
                cleanup_skipped,
                layout_pending,
            })
        }
        _ => return None,
    };
    Some(QualityPage { page_index, editor })
}

fn issue_to_json(issue: &QualityIssue) -> Value {
    let mut obj = Map::new();
    obj.insert("pageIndex".to_string(), json!(issue.page_index));
    if let Some(line_index) = issue.line_index {
        obj.insert("lineIndex".to_string(), json!(line_index));
    }
    if let Some(unplaced_index) = issue.unplaced_index {
        obj.insert("unplacedIndex".to_string(), json!(unplaced_index));
    }
    if let Some(excerpt) = &issue.excerpt {
        obj.insert("excerpt".to_string(), json!(excerpt));
    }
    match &issue.kind {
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
}

pub fn dispatch(operation: u32, value: &Value) -> Option<Value> {
    let obj = value.as_object()?;
    match operation {
        60 => {
            let pages = obj
                .get("pages")?
                .as_array()?
                .iter()
                .map(parse_page)
                .collect::<Option<Vec<_>>>()?;
            let glossary = parse_opt_str(obj, "glossary")?.unwrap_or_default();
            let report = check_project_quality(&pages, &glossary);
            Some(json!({
                "pageCount": report.page_count,
                "checkedLines": report.checked_lines,
                "pendingLayouts": report.pending_layouts,
                "issues": report.issues.iter().map(issue_to_json).collect::<Vec<_>>(),
            }))
        }
        61 => {
            let entries = obj
                .get("entries")?
                .as_array()?
                .iter()
                .map(parse_entry)
                .collect::<Option<Vec<_>>>()?;
            let rendered = obj
                .get("rendered")?
                .as_array()?
                .iter()
                .map(|item| match item {
                    Value::Null => Some(None),
                    other => parse_entry(other).map(Some),
                })
                .collect::<Option<Vec<_>>>()?;
            let ref_matches = obj
                .get("refMatches")?
                .as_array()?
                .iter()
                .map(|item| match item {
                    Value::Null => Some(None),
                    other => parse_usize(other).map(Some),
                })
                .collect::<Option<Vec<_>>>()?;
            if ref_matches.len() != rendered.len() {
                return None;
            }
            let one_based = parse_one_based(obj.get("oneBased")?)?;
            Some(json!(editor_issue_positions(
                &entries,
                &rendered,
                &ref_matches,
                &one_based,
            )))
        }
        62 => {
            let entries = obj
                .get("entries")?
                .as_array()?
                .iter()
                .map(parse_entry)
                .collect::<Option<Vec<_>>>()?;
            Some(json!(has_visible_translation(&entries)))
        }
        63 => {
            let flags = obj
                .get("entries")?
                .as_array()?
                .iter()
                .map(|entry| {
                    let entry = entry.as_object()?;
                    Some(review_free_text_ocr(
                        entry.get("kind")?.as_str()?,
                        parse_opt_bool(entry, "manual", false)?,
                        entry.get("ja")?.as_str()?,
                    ))
                })
                .collect::<Option<Vec<_>>>()?;
            Some(json!(flags))
        }
        64 => {
            let saved = obj
                .get("stages")?
                .as_array()?
                .iter()
                .map(Value::as_str)
                .collect::<Option<Vec<_>>>()?;
            let entries = obj
                .get("entries")?
                .as_array()?
                .iter()
                .map(parse_entry)
                .collect::<Option<Vec<_>>>()?;
            Some(json!(completed_stages(
                &saved,
                obj.get("mode").and_then(Value::as_str),
                parse_opt_bool(obj, "ocr", false)?,
                parse_opt_bool(obj, "script", false)?,
                &entries
            )))
        }
        75 => {
            let glossary = read_glossary(obj.get("text")?.as_str()?);
            Some(json!({ "terms": glossary.terms, "ignored": glossary.ignored }))
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::dispatch;
    use serde_json::json;

    #[test]
    fn ocr_review_flags_keep_editor_order_and_reject_malformed_sources() {
        let entries = json!({ "entries": [
            {"kind": "dialogue", "ja": "それは、"},
            {"kind": "free_text", "ja": "それは、"},
            {"kind": "free_text", "ja": "それは、", "manual": true},
            {"kind": "free_text", "ja": "それは、"}
        ] });
        assert_eq!(
            dispatch(63, &entries),
            Some(json!([false, true, false, true]))
        );
        assert!(dispatch(63, &json!({"entries": [{"kind": "free_text", "ja": 1}]})).is_none());
    }

    #[test]
    fn op_75_reads_names_and_terms() {
        assert_eq!(
            dispatch(75, &json!({ "text": "凪 = Nagi\nNagi" })),
            Some(json!({ "terms": [["凪", "Nagi"]], "ignored": [2] }))
        );
        assert!(dispatch(75, &json!({})).is_none());
    }

    #[test]
    fn dispatches_ops_60_to_62_and_rejects_invalid_inputs() {
        let report = dispatch(
            60,
            &json!({
                "pages": [{ "pageIndex": 0 }],
                "glossary": ""
            }),
        )
        .unwrap();
        assert_eq!(
            report,
            json!({
                "pageCount": 1,
                "checkedLines": 0,
                "pendingLayouts": 0,
                "issues": [{ "pageIndex": 0, "kind": "unopened" }]
            })
        );

        let positions = dispatch(
            61,
            &json!({
                "entries": [{ "kind": "dialogue", "ja": "雪", "translation": "Snow", "source": [1, 2, 3, 4] }],
                "rendered": [{ "kind": "dialogue", "ja": "雪", "translation": "Snow", "source": [1, 2, 3, 4] }],
                "refMatches": [null],
                "oneBased": [1, 0, 2]
            }),
        )
        .unwrap();
        assert_eq!(positions, json!([0]));

        let visible = dispatch(
            62,
            &json!({
                "entries": [{ "visible": true, "translation": "Hi" }]
            }),
        )
        .unwrap();
        assert_eq!(visible, json!(true));

        // Invalid inputs fail with None instead of silently returning empty defaults.
        assert!(dispatch(60, &json!({ "pages": "bad" })).is_none());
        assert!(dispatch(60, &json!({ "pages": [{ "pageIndex": -1 }] })).is_none());
        assert!(
            dispatch(
                61,
                &json!({ "entries": [], "rendered": [null], "refMatches": [], "oneBased": [] })
            )
            .is_none()
        );
        assert!(dispatch(62, &json!({ "entries": "not-an-array" })).is_none());
        assert!(dispatch(63, &json!({})).is_none());
    }
}
