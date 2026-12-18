//! Reader translation queue pricing normalization, cost estimation, and approval prompt
//! (`reader-queue-cost.ts`).

use crate::text_norm::js_trim;
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const QUEUE_LIMIT: usize = 12;
pub const RAW_MAX_PAGES: usize = 120;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pricing {
    pub mode: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub input: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub input_tokens: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_tokens: Option<f64>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueSettings {
    pub signature: String,
    pub label: String,
    pub api: bool,
    pub sends_images: bool,
}

pub fn normalize_pricing(raw: &Value) -> Pricing {
    let obj = raw.as_object();
    let mode = match obj.and_then(|m| m.get("mode")).and_then(|v| v.as_str()) {
        Some("tokens") => "tokens".to_string(),
        _ => "page".to_string(),
    };
    let read_field = |key: &str, integer_nonzero: bool| -> Option<f64> {
        let v = obj?.get(key)?.as_f64()?;
        if !v.is_finite() || !(0.0..=1e9).contains(&v) {
            return None;
        }
        if integer_nonzero && (v.fract() != 0.0 || v == 0.0) {
            return None;
        }
        Some(v)
    };
    Pricing {
        mode,
        page: read_field("page", false),
        input: read_field("input", false),
        output: read_field("output", false),
        input_tokens: read_field("inputTokens", true),
        output_tokens: read_field("outputTokens", true),
    }
}

pub fn estimate_cost(pages: f64, raw: &Value) -> Option<f64> {
    if !pages.is_finite()
        || pages.fract() != 0.0
        || pages < 1.0
        || pages > (QUEUE_LIMIT * RAW_MAX_PAGES) as f64
    {
        return None;
    }
    let norm = normalize_pricing(raw);
    if norm.mode == "page" {
        return norm.page.map(|p| pages * p);
    }
    let input = norm.input?;
    let output = norm.output?;
    let input_tokens = norm.input_tokens?;
    let output_tokens = norm.output_tokens?;
    if input_tokens == 0.0 || output_tokens == 0.0 {
        return None;
    }
    Some(pages * (input * input_tokens + output * output_tokens) / 1_000_000.0)
}

pub fn validate_approval_counts(settings: &QueueSettings, chapters: f64, pages: f64) -> bool {
    chapters.is_finite()
        && chapters.fract() == 0.0
        && chapters >= 1.0
        && chapters <= QUEUE_LIMIT as f64
        && pages.is_finite()
        && pages.fract() == 0.0
        && pages >= chapters
        && pages <= chapters * RAW_MAX_PAGES as f64
        && !js_trim(&settings.label).is_empty()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn normalizes_and_estimates_cost() {
        assert_eq!(
            estimate_cost(12.0, &json!({ "mode": "page", "page": 0.25 })),
            Some(3.0)
        );
        assert_eq!(
            estimate_cost(12.0, &json!({ "mode": "page", "page": 0 })),
            Some(0.0)
        );
        let tokens = json!({ "mode": "tokens", "input": 2, "output": 4, "inputTokens": 1000, "outputTokens": 500 });
        assert_eq!(estimate_cost(10.0, &tokens), Some(0.04));
        for bad in [
            json!({}),
            json!({ "page": -1 }),
            json!({ "page": "2" }),
            json!({ "mode": "tokens", "input": 2, "output": 4, "inputTokens": 0, "outputTokens": 500 }),
        ] {
            assert_eq!(estimate_cost(2.0, &bad), None);
        }
    }
}
