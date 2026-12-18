//! Reader translation queue state validation and safe restoration (`reader-queue-state.ts`).

use crate::queue_cost::{QUEUE_LIMIT, RAW_MAX_PAGES};
use crate::text_norm::parse_json;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct QueueJob {
    pub id: String,
    pub total: u32,
    pub done: u32,
    pub state: String,
}

#[inline]
pub fn chapter_id(manga: &str, chapter: &str) -> String {
    serde_json::to_string(&(manga, chapter)).expect("tuple serializes")
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.encode_utf16().count() <= 2048
}

fn valid_total(n: f64) -> Option<u32> {
    if n.is_finite() && n.fract() == 0.0 && n >= 1.0 && n <= RAW_MAX_PAGES as f64 {
        Some(n as u32)
    } else {
        None
    }
}

pub fn queueable(row: &Value) -> bool {
    let Some(obj) = row.as_object() else {
        return false;
    };
    let Some(id) = obj.get("id").and_then(|v| v.as_str()) else {
        return false;
    };
    let Some(total) = obj.get("total").and_then(|v| v.as_f64()) else {
        return false;
    };
    let Some(title) = obj.get("title").and_then(|v| v.as_str()) else {
        return false;
    };
    let Some(manga) = obj.get("manga").and_then(|v| v.as_str()) else {
        return false;
    };
    let Some(chapter) = obj.get("chapter").and_then(|v| v.as_str()) else {
        return false;
    };
    let _ = title;
    valid_id(id) && valid_total(total).is_some() && id == chapter_id(manga, chapter)
}

/// Never restores consent or a running task; keeps only bounded counters.
pub fn restore_queue(raw: Option<&str>) -> Vec<QueueJob> {
    let Some(raw) = raw else {
        return Vec::new();
    };
    if raw.is_empty() || raw.encode_utf16().count() > 160_000 {
        return Vec::new();
    }
    let Some(Value::Array(rows)) = parse_json::<Value>(raw) else {
        return Vec::new();
    };
    let mut result = Vec::new();
    let mut seen = HashSet::new();
    for row in rows.into_iter().take(QUEUE_LIMIT) {
        let Some(obj) = row.as_object() else {
            continue;
        };
        let Some(id) = obj.get("id").and_then(|v| v.as_str()) else {
            continue;
        };
        if !valid_id(id) || seen.contains(id) {
            continue;
        }
        let Some(total) = obj
            .get("total")
            .and_then(|v| v.as_f64())
            .and_then(valid_total)
        else {
            continue;
        };
        let Some(raw_state) = obj.get("state").and_then(|v| v.as_str()) else {
            continue;
        };
        let state = if raw_state == "running" {
            "paused"
        } else {
            raw_state
        };
        if !matches!(state, "waiting" | "paused" | "failed" | "complete") {
            continue;
        }
        let done = if state == "complete" {
            total
        } else if let Some(d) = obj.get("done").and_then(|v| v.as_f64())
            && d.is_finite()
            && d.fract() == 0.0
        {
            (d.max(0.0) as u32).min(total)
        } else {
            0
        };
        seen.insert(id.to_string());
        result.push(QueueJob {
            id: id.to_string(),
            total,
            done,
            state: state.to_string(),
        });
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn validates_and_restores_queue_safely() {
        assert_eq!(restore_queue(Some("{")).len(), 0);
        assert_eq!(restore_queue(Some("[null,{},42]")).len(), 0);
        let restored = restore_queue(Some(
            r#"[{"id":"[\"series\",\"1\"]","total":4,"done":2,"state":"running"}]"#,
        ));
        assert_eq!(
            restored,
            vec![QueueJob {
                id: r#"["series","1"]"#.to_string(),
                total: 4,
                done: 2,
                state: "paused".to_string()
            }]
        );
        assert!(queueable(&json!({
            "id": r#"["series","1"]"#,
            "manga": "series",
            "chapter": "1",
            "title": "T",
            "total": 4
        })));
        assert!(!queueable(&json!({
            "id": "wrong",
            "manga": "series",
            "chapter": "1",
            "title": "T",
            "total": 4
        })));
    }
}
