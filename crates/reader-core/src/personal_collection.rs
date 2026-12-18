//! Personal scans and local chapter grouping, label validation, and number inference
//! (`personal-collection.ts`).

use crate::text_norm::{fold_vi_lowercase, is_js_whitespace};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

pub const LABEL_LENGTH: usize = 120;

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct PersonalLabel {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub series: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub number: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub read: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub favorite: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct PersonalChapter {
    pub record: Value,
    pub label: PersonalLabel,
    pub scanned: bool,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub order: Option<f64>,
    pub read: bool,
    pub page: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total: Option<f64>,
}

#[derive(Clone, Debug, Serialize)]
pub struct PersonalGroup {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub series: Option<String>,
    pub title: String,
    pub chapters: Vec<PersonalChapter>,
    pub latest: f64,
    pub status: String,
    pub read: usize,
}

#[inline]
fn has_control_char(s: &str) -> bool {
    s.chars().any(|c| {
        let cp = c as u32;
        cp <= 0x1f || cp == 0x7f
    })
}

pub fn valid_id(id: &str) -> bool {
    id.encode_utf16().count() <= 2048
        && !id.trim().is_empty()
        && !has_control_char(id)
        && !matches!(id, "__proto__" | "constructor" | "prototype")
}

pub fn clean_label(input: &str) -> Option<String> {
    if input.encode_utf16().count() > LABEL_LENGTH || has_control_char(input) {
        return None;
    }
    let trimmed = input.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

pub fn chapter_number(input: &str) -> Option<String> {
    let text = input.trim().replacen(',', ".", 1);
    let bytes = text.as_bytes();
    let dot = bytes.iter().position(|&b| b == b'.');
    let (int_part, frac_part) = match dot {
        Some(pos) => (&bytes[..pos], Some(&bytes[pos + 1..])),
        None => (bytes, None),
    };
    if int_part.is_empty() || int_part.len() > 8 || !int_part.iter().all(u8::is_ascii_digit) {
        return None;
    }
    if let Some(frac) = frac_part
        && (frac.is_empty() || frac.len() > 3 || !frac.iter().all(u8::is_ascii_digit))
    {
        return None;
    }
    Some(text)
}

pub fn is_reading_status(value: &str) -> bool {
    matches!(value, "reading" | "plan" | "finished" | "paused")
}

pub fn parse_labels(raw_json: Option<&str>) -> Vec<(String, PersonalLabel)> {
    let Some(raw_json) = raw_json else {
        return Vec::new();
    };
    let Ok(Value::Object(map)) = serde_json::from_str::<Value>(raw_json) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for (id, item) in map {
        if !valid_id(&id) {
            continue;
        }
        let Some(raw) = item.as_object() else {
            continue;
        };
        let mut label = PersonalLabel::default();
        if let Some(s) = raw
            .get("series")
            .and_then(|v| v.as_str())
            .and_then(clean_label)
        {
            label.series = Some(s);
        }
        if let Some(n) = raw
            .get("name")
            .and_then(|v| v.as_str())
            .and_then(clean_label)
        {
            label.name = Some(n);
        }
        if let Some(num) = raw
            .get("number")
            .and_then(|v| v.as_str())
            .and_then(chapter_number)
        {
            label.number = Some(num);
        }
        if let Some(r) = raw.get("read").and_then(|v| v.as_bool()) {
            label.read = Some(r);
        }
        if raw.get("favorite").and_then(|v| v.as_bool()) == Some(true) {
            label.favorite = Some(true);
        }
        if let Some(st) = raw.get("status").and_then(|v| v.as_str())
            && is_reading_status(st)
        {
            label.status = Some(st.to_string());
        }
        if label.series.is_some()
            || label.name.is_some()
            || label.number.is_some()
            || label.read.is_some()
            || label.favorite.is_some()
            || label.status.is_some()
        {
            out.push((id, label));
        }
    }
    out
}

pub fn series_key(title: &str) -> String {
    let mut out = String::with_capacity(title.len());
    let mut prev_space = true;
    for ch in title.trim_matches(is_js_whitespace).chars() {
        if is_js_whitespace(ch) {
            if !prev_space {
                out.push(' ');
                prev_space = true;
            }
        } else {
            for lc in ch.to_lowercase() {
                out.push(lc);
            }
            prev_space = false;
        }
    }
    if out.ends_with(' ') {
        out.pop();
    }
    out
}

pub fn search_key(text: &str) -> String {
    let mut collapsed = String::with_capacity(text.len());
    let mut prev_space = true;
    for ch in text.trim_matches(is_js_whitespace).chars() {
        if is_js_whitespace(ch) {
            if !prev_space {
                collapsed.push(' ');
                prev_space = true;
            }
        } else {
            collapsed.push(ch);
            prev_space = false;
        }
    }
    fold_vi_lowercase(&collapsed)
}

#[inline]
fn is_delim(ch: char) -> bool {
    ch.is_whitespace() || matches!(ch, '.' | '_' | '-' | '–' | '—')
}

#[inline]
fn is_sep(ch: char) -> bool {
    ch.is_whitespace() || matches!(ch, '.' | '_' | '-')
}

/// Scans `(\d+(?:[.,]\d+)?)` starting at byte index `pos` in `text`.
fn scan_decimal(text: &str, pos: usize) -> Option<(&str, usize)> {
    let rest = &text[pos..];
    let mut end_int = 0usize;
    for (idx, ch) in rest.char_indices() {
        if ch.is_ascii_digit() {
            end_int = idx + ch.len_utf8();
        } else {
            break;
        }
    }
    if end_int == 0 {
        return None;
    }
    let after = &rest[end_int..];
    if after.starts_with('.') || after.starts_with(',') {
        let mut end_frac = 0usize;
        for (idx, ch) in after[1..].char_indices() {
            if ch.is_ascii_digit() {
                end_frac = idx + ch.len_utf8();
            } else {
                break;
            }
        }
        if end_frac > 0 {
            let total = end_int + 1 + end_frac;
            return Some((&rest[..total], pos + total));
        }
    }
    Some((&rest[..end_int], pos + end_int))
}

/// Matches JS `inferredNumber`:
/// `/(?:^|[\s._\-–—])(?:#|ch(?:ap(?:ter)?)?|chương|tập|vol(?:ume)?|ep(?:isode)?)[\s._-]*(\d+(?:[.,]\d+)?)(?:\D|$)/iu`
/// or fallback `/(?:^|[\s._\-–—])(\d+(?:[.,]\d+)?)$/u`.
pub fn inferred_number(text: &str) -> Option<f64> {
    let lower = text.to_lowercase();
    let prefixes = [
        "chapter", "episode", "volume", "chương", "chap", "tập", "vol", "ch", "ep", "#",
    ];

    // Pass 1: keyword-prefixed chapter number
    let mut prev_ok = true;
    for (idx, ch) in lower.char_indices() {
        if prev_ok {
            let tail = &lower[idx..];
            for &kw in &prefixes {
                if tail.starts_with(kw) {
                    let mut cur = idx + kw.len();
                    while cur < lower.len() {
                        let next_ch = lower[cur..].chars().next().expect("valid slice");
                        if is_sep(next_ch) {
                            cur += next_ch.len_utf8();
                        } else {
                            break;
                        }
                    }
                    if let Some((num_str, end)) = scan_decimal(&lower, cur) {
                        let trailing_ok = lower[end..]
                            .chars()
                            .next()
                            .is_none_or(|c| !c.is_ascii_digit());
                        if trailing_ok {
                            let n = chapter_number(num_str)?;
                            return n.parse::<f64>().ok();
                        }
                    }
                }
            }
        }
        prev_ok = is_delim(ch);
    }

    // Pass 2: trailing number at end of string
    let mut prev_ok = true;
    for (idx, ch) in lower.char_indices() {
        if prev_ok
            && let Some((num_str, end)) = scan_decimal(&lower, idx)
            && end == lower.len()
        {
            let n = chapter_number(num_str)?;
            return n.parse::<f64>().ok();
        }
        prev_ok = is_delim(ch);
    }
    None
}

fn is_scan_stamp(s: &str) -> bool {
    let rest = if let Some(r) = s.strip_prefix("Bản quét ") {
        r
    } else if let Some(r) = s.strip_prefix("Scan ") {
        r
    } else {
        return false;
    };
    let b = rest.as_bytes();
    if b.len() != 23 {
        return false;
    }
    let digits = |range: std::ops::Range<usize>| b[range].iter().all(u8::is_ascii_digit);
    digits(0..4)
        && b[4] == b'-'
        && digits(5..7)
        && b[7] == b'-'
        && digits(8..10)
        && b[10] == b' '
        && digits(11..13)
        && b[13] == b'-'
        && digits(14..16)
        && b[16] == b'-'
        && digits(17..19)
        && b[19] == b'.'
        && digits(20..23)
}

fn is_scanned_chapter(record: &Value) -> bool {
    if let Some(b) = record.get("scanned").and_then(|v| v.as_bool()) {
        return b;
    }
    let ch = record.get("chapter").and_then(|v| v.as_str()).unwrap_or("");
    let title = record.get("title").and_then(|v| v.as_str()).unwrap_or("");
    is_scan_stamp(ch) || is_scan_stamp(title)
}

pub fn collect_personal(
    records: &[Value],
    labels: &HashMap<String, PersonalLabel>,
) -> Vec<PersonalGroup> {
    let mut order: Vec<String> = Vec::new();
    let mut groups: HashMap<String, PersonalGroup> = HashMap::new();
    let mut seen: HashSet<String> = HashSet::new();

    for record in records {
        let Some(obj) = record.as_object() else {
            continue;
        };
        let (Some(id), Some(manga), Some(chapter), Some(title), Some(time)) = (
            obj.get("id").and_then(|v| v.as_str()),
            obj.get("manga").and_then(|v| v.as_str()),
            obj.get("chapter").and_then(|v| v.as_str()),
            obj.get("title").and_then(|v| v.as_str()),
            obj.get("time").and_then(|v| v.as_f64()),
        ) else {
            continue;
        };
        if !valid_id(id) || seen.contains(id) || !time.is_finite() {
            continue;
        }
        let scanned = is_scanned_chapter(record);
        if !scanned && !manga.starts_with("local:") {
            continue;
        }
        seen.insert(id.to_string());
        let label = labels.get(id).cloned().unwrap_or_default();
        let name = label
            .name
            .as_deref()
            .filter(|s| !s.is_empty())
            .or_else(|| {
                let candidate = if scanned { title } else { chapter };
                if candidate.is_empty() {
                    None
                } else {
                    Some(candidate)
                }
            })
            .or(if title.is_empty() { None } else { Some(title) })
            .unwrap_or(chapter)
            .to_string();

        let series: Option<String> = label
            .series
            .as_deref()
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| {
                if !scanned {
                    let sliced = manga[6..].trim();
                    if !sliced.is_empty() {
                        Some(sliced.to_string())
                    } else {
                        let t = title.trim();
                        if t.is_empty() {
                            None
                        } else {
                            Some(t.to_string())
                        }
                    }
                } else {
                    None
                }
            });

        let key = match &series {
            Some(s) => format!("series:{}", series_key(s)),
            None => format!("scan:{id}"),
        };
        if !groups.contains_key(&key) {
            order.push(key.clone());
            groups.insert(
                key.clone(),
                PersonalGroup {
                    series: series.clone(),
                    title: series.clone().unwrap_or_else(|| name.clone()),
                    chapters: Vec::new(),
                    latest: time,
                    status: "reading".to_string(),
                    read: 0,
                },
            );
        }

        let total = obj.get("total").and_then(|v| v.as_f64()).filter(|&n| {
            n.is_finite() && n.fract() == 0.0 && n > 0.0 && n <= 9_007_199_254_740_991.0
        });
        let pos_page = obj
            .get("position")
            .and_then(|v| v.as_f64())
            .filter(|&p| p.is_finite() && p.fract() == 0.0 && p.abs() <= 9_007_199_254_740_991.0)
            .map(|p| (p + 1.0).max(1.0))
            .unwrap_or(1.0);
        let page = pos_page.min(total.unwrap_or(f64::INFINITY));
        let read = label.read.unwrap_or_else(|| total == Some(page));

        let original = if scanned { title } else { chapter };
        let ch_order = if let Some(num) = label.number.as_deref().filter(|s| !s.is_empty()) {
            num.parse::<f64>().ok()
        } else if scanned && original == chapter {
            inferred_number(label.name.as_deref().unwrap_or(""))
        } else {
            inferred_number(&name).or_else(|| inferred_number(original))
        };

        let group = groups.get_mut(&key).expect("inserted above");
        group.chapters.push(PersonalChapter {
            record: record.clone(),
            label,
            scanned,
            name,
            order: ch_order,
            read,
            page,
            total,
        });
        group.latest = group.latest.max(time);
        if read {
            group.read += 1;
        }
    }

    let mut out = Vec::with_capacity(order.len());
    for key in order {
        if let Some(group) = groups.remove(&key) {
            out.push(group);
        }
    }
    out
}

pub fn next_number(orders: &[Option<f64>]) -> String {
    let mut highest = 0.0f64;
    for order in orders {
        highest = highest.max(order.unwrap_or(0.0));
    }
    let val = highest.floor() + 1.0;
    chapter_number(&format!("{val:.0}")).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn infers_numbers_parses_labels_and_groups_personal() {
        assert_eq!(inferred_number("Chapter 10"), Some(10.0));
        assert_eq!(inferred_number("Ch. 2"), Some(2.0));
        assert_eq!(inferred_number("Chương 2.5"), Some(2.5));
        assert_eq!(inferred_number("Scan 2026-06-03 11-20-01.001"), Some(1.001));

        let labels = parse_labels(Some(
            r#"{"one":{"series":"  Đêm đỏ ","number":"03,5","read":false,"status":"bad"},"__proto__":{"series":"x"}}"#,
        ));
        assert_eq!(labels.len(), 1);
        assert_eq!(labels[0].1.number.as_deref(), Some("03.5"));

        let records = vec![
            json!({"id":"ten","manga":"local:Đêm đỏ","chapter":"Chapter 10","title":"Đêm đỏ","time":40,"position":1,"total":5}),
            json!({"id":"two","manga":"local:Đêm đỏ","chapter":"Ch. 2","title":"Đêm đỏ","time":20,"position":1,"total":5}),
        ];
        let groups = collect_personal(&records, &HashMap::new());
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].chapters[0].order, Some(10.0));
        assert_eq!(next_number(&[Some(10.0), Some(2.0)]), "11");
    }
}
