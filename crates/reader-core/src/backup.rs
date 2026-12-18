//! Portable backup payload validation, sanitization, and sync-code base64url helpers (`backup.ts`).

use crate::queue_state::chapter_id;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::HashSet;

pub const BACKUP_MAX_BYTES: usize = 2_000_000;
pub const SYNC_CODE_MAX_CHARS: usize = 500_000;
const MAX_FOLLOWED_ENTRIES: usize = 120;
const MAX_LOCAL_SHELVES: usize = 200;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupHistoryRecord {
    pub id: String,
    pub manga: String,
    pub chapter: String,
    pub title: String,
    pub position: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total: Option<u64>,
    pub time: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupGlossaryPreset {
    pub id: String,
    pub name: String,
    pub content: String,
    pub updated_at: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalBackupPayload {
    pub app: &'static str,
    pub version: u32,
    pub exported_at: f64,
    pub history: Vec<BackupHistoryRecord>,
    pub glossaries: Vec<BackupGlossaryPreset>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub library: Option<Vec<Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub local_shelves: Option<Vec<Value>>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum BackupErrorKind {
    Empty,
    TooLarge,
    InvalidJson,
    Incompatible,
    InvalidHistory,
    InvalidGlossaries,
    InvalidLibrary,
    InvalidLocalShelves,
}

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ParseBackupResult {
    Ok { payload: LocalBackupPayload },
    Err { error: BackupErrorKind },
}

#[inline]
fn utf16_slice(s: &str, max_units: usize) -> String {
    let mut count = 0usize;
    let mut end = 0usize;
    for (idx, ch) in s.char_indices() {
        let len = ch.len_utf16();
        if count + len > max_units {
            break;
        }
        count += len;
        end = idx + ch.len_utf8();
    }
    s[..end].to_string()
}

fn is_two_upper_ascii(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 2 && b[0].is_ascii_uppercase() && b[1].is_ascii_uppercase()
}

pub fn sanitize_followed_entry(raw: &Value, now: f64) -> Option<Value> {
    let rec = raw.as_object()?;
    let id_val = rec.get("id")?.as_f64()?;
    if !id_val.is_finite() || id_val <= 0.0 {
        return None;
    }
    let id = id_val.floor() as u64;
    if id == 0 {
        return None;
    }
    let title_raw = rec.get("title").and_then(|v| v.as_str()).unwrap_or("");
    let title = utf16_slice(title_raw.trim(), 160);
    if title.is_empty() {
        return None;
    }

    let genres: Vec<Value> = rec
        .get("genres")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|g| g.as_str())
                .map(|g| g.trim())
                .filter(|g| !g.is_empty())
                .map(|g| Value::String(utf16_slice(g, 32)))
                .take(4)
                .collect()
        })
        .unwrap_or_default();

    let added_at = rec
        .get("addedAt")
        .and_then(|v| v.as_f64())
        .filter(|&n| n.is_finite() && n > 0.0)
        .unwrap_or(now);
    let updated_at = rec
        .get("updatedAt")
        .and_then(|v| v.as_f64())
        .filter(|&n| n.is_finite() && n > 0.0)
        .unwrap_or(added_at);

    let mut out = Map::new();
    out.insert("id".to_string(), Value::from(id));
    out.insert("title".to_string(), Value::String(title));
    out.insert(
        "nativeTitle".to_string(),
        Value::String(utf16_slice(
            rec.get("nativeTitle")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim(),
            160,
        )),
    );
    out.insert(
        "subtitle".to_string(),
        Value::String(utf16_slice(
            rec.get("subtitle")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim(),
            200,
        )),
    );
    out.insert("coverUrl".to_string(), Value::String(String::new()));
    out.insert(
        "status".to_string(),
        Value::String(utf16_slice(
            rec.get("status")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim(),
            40,
        )),
    );
    out.insert("genres".to_string(), Value::Array(genres));
    if let Some(c) = rec.get("countryOfOrigin").and_then(|v| v.as_str())
        && is_two_upper_ascii(c)
    {
        out.insert("countryOfOrigin".to_string(), Value::String(c.to_string()));
    }
    if let Some(f) = rec.get("format").and_then(|v| v.as_str())
        && matches!(f, "MANGA" | "ONE_SHOT" | "NOVEL")
    {
        out.insert("format".to_string(), Value::String(f.to_string()));
    }
    out.insert("preferredUrl".to_string(), Value::String(String::new()));
    out.insert("preferredLabel".to_string(), Value::String(String::new()));
    out.insert("links".to_string(), Value::Array(Vec::new()));
    out.insert(
        "currentChapter".to_string(),
        Value::String(utf16_slice(
            rec.get("currentChapter")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim(),
            40,
        )),
    );
    if let Some(rs) = rec.get("readingStatus").and_then(|v| v.as_str())
        && matches!(rs, "reading" | "plan" | "finished" | "paused")
    {
        out.insert("readingStatus".to_string(), Value::String(rs.to_string()));
    }
    if let Some(fav) = rec.get("favorite").and_then(|v| v.as_bool()) {
        out.insert("favorite".to_string(), Value::Bool(fav));
    }
    if let Some(lr) = rec.get("lastReadAt").and_then(|v| v.as_f64())
        && lr.is_finite()
        && lr > 0.0
    {
        out.insert("lastReadAt".to_string(), Value::from(lr.min(now)));
    }
    out.insert(
        "note".to_string(),
        Value::String(utf16_slice(
            rec.get("note")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim(),
            240,
        )),
    );
    out.insert("addedAt".to_string(), Value::from(added_at));
    out.insert("updatedAt".to_string(), Value::from(updated_at));
    Some(Value::Object(out))
}

pub fn sanitize_local_shelf_entry(raw: &Value) -> Option<Value> {
    let rec = raw.as_object()?;
    let manga = rec
        .get("manga")
        .and_then(|v| v.as_str())
        .filter(|s| s.encode_utf16().count() <= 512)
        .unwrap_or("");
    let title = utf16_slice(
        rec.get("title")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim(),
        200,
    );
    let reading_status = rec
        .get("readingStatus")
        .and_then(|v| v.as_str())
        .filter(|s| matches!(*s, "reading" | "plan" | "finished" | "paused"));
    let favorite = rec.get("favorite").and_then(|v| v.as_bool());
    if manga.trim().is_empty()
        || title.is_empty()
        || (reading_status.is_none() && favorite.is_none())
    {
        return None;
    }
    let updated_at = rec
        .get("updatedAt")
        .and_then(|v| v.as_f64())
        .filter(|&n| n.is_finite() && n > 0.0)
        .unwrap_or(0.0);
    let mut out = Map::new();
    out.insert("manga".to_string(), Value::String(manga.to_string()));
    out.insert("title".to_string(), Value::String(title));
    if let Some(rs) = reading_status {
        out.insert("readingStatus".to_string(), Value::String(rs.to_string()));
    }
    if let Some(fav) = favorite {
        out.insert("favorite".to_string(), Value::Bool(fav));
    }
    out.insert("updatedAt".to_string(), Value::from(updated_at));
    Some(Value::Object(out))
}

pub fn build_backup_history(records: &[Value], now: f64) -> Vec<BackupHistoryRecord> {
    let mut sorted: Vec<&Value> = records.iter().collect();
    sorted.sort_by(|a, b| {
        let ta = a.get("time").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let tb = b.get("time").and_then(|v| v.as_f64()).unwrap_or(0.0);
        tb.total_cmp(&ta)
    });
    sorted
        .into_iter()
        .take(200)
        .filter_map(|item| {
            let obj = item.as_object()?;
            let manga = obj.get("manga").and_then(|v| v.as_str())?;
            let chapter = obj.get("chapter").and_then(|v| v.as_str())?;
            let title = obj.get("title").and_then(|v| v.as_str())?;
            let pos = obj
                .get("position")
                .and_then(|v| v.as_f64())
                .filter(|n| n.is_finite())
                .map(|n| n.floor().max(0.0) as u64)
                .unwrap_or(0);
            let total = obj
                .get("total")
                .and_then(|v| v.as_f64())
                .filter(|&n| n.is_finite() && n > 0.0)
                .map(|n| (n.floor() as u64).min(1000));
            let time = obj
                .get("time")
                .and_then(|v| v.as_f64())
                .filter(|n| n.is_finite())
                .unwrap_or(now);
            Some(BackupHistoryRecord {
                id: chapter_id(manga, chapter),
                manga: manga.to_string(),
                chapter: chapter.to_string(),
                title: title.to_string(),
                position: pos,
                total,
                time,
            })
        })
        .collect()
}

pub fn parse_backup_payload(raw: &str, now: f64) -> ParseBackupResult {
    if raw.trim().is_empty() {
        return ParseBackupResult::Err {
            error: BackupErrorKind::Empty,
        };
    }
    if raw.encode_utf16().count() > BACKUP_MAX_BYTES {
        return ParseBackupResult::Err {
            error: BackupErrorKind::TooLarge,
        };
    }
    let Ok(parsed) = serde_json::from_str::<Value>(raw) else {
        return ParseBackupResult::Err {
            error: BackupErrorKind::InvalidJson,
        };
    };
    let Some(obj) = parsed.as_object() else {
        return ParseBackupResult::Err {
            error: BackupErrorKind::Incompatible,
        };
    };
    if obj.get("app").and_then(|v| v.as_str()) != Some("lilyzono")
        || obj.get("version").and_then(|v| v.as_f64()) != Some(1.0)
    {
        return ParseBackupResult::Err {
            error: BackupErrorKind::Incompatible,
        };
    }
    if let Some(h) = obj.get("history")
        && !h.is_array()
    {
        return ParseBackupResult::Err {
            error: BackupErrorKind::InvalidHistory,
        };
    }
    if let Some(g) = obj.get("glossaries")
        && !g.is_array()
    {
        return ParseBackupResult::Err {
            error: BackupErrorKind::InvalidGlossaries,
        };
    }
    if let Some(l) = obj.get("library")
        && !l.is_array()
    {
        return ParseBackupResult::Err {
            error: BackupErrorKind::InvalidLibrary,
        };
    }
    if let Some(ls) = obj.get("localShelves")
        && !ls.is_array()
    {
        return ParseBackupResult::Err {
            error: BackupErrorKind::InvalidLocalShelves,
        };
    }

    let mut history = Vec::new();
    if let Some(arr) = obj.get("history").and_then(|v| v.as_array()) {
        for item in arr {
            let Some(rec) = item.as_object() else {
                continue;
            };
            let manga = rec
                .get("manga")
                .and_then(|v| v.as_str())
                .filter(|s| s.encode_utf16().count() <= 512 && !s.trim().is_empty())
                .unwrap_or("");
            let chapter = rec
                .get("chapter")
                .and_then(|v| v.as_str())
                .filter(|s| s.encode_utf16().count() <= 512 && !s.trim().is_empty())
                .unwrap_or("");
            let title = utf16_slice(
                rec.get("title")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim(),
                200,
            );
            let position = rec
                .get("position")
                .and_then(|v| v.as_f64())
                .filter(|&n| n.is_finite() && n >= 0.0)
                .map(|n| n.floor() as i64)
                .unwrap_or(-1);
            let time = rec
                .get("time")
                .and_then(|v| v.as_f64())
                .filter(|n| n.is_finite())
                .unwrap_or(-1.0);
            if manga.is_empty()
                || chapter.is_empty()
                || title.is_empty()
                || position < 0
                || time < 0.0
            {
                continue;
            }
            let total = rec
                .get("total")
                .and_then(|v| v.as_f64())
                .filter(|&n| n.is_finite() && n > 0.0)
                .map(|n| (n.floor() as u64).min(1000));
            history.push(BackupHistoryRecord {
                id: chapter_id(manga, chapter),
                manga: manga.to_string(),
                chapter: chapter.to_string(),
                title,
                position: position as u64,
                total,
                time,
            });
            if history.len() >= 200 {
                break;
            }
        }
    }

    let mut glossaries = Vec::new();
    if let Some(arr) = obj.get("glossaries").and_then(|v| v.as_array()) {
        for item in arr {
            let Some(rec) = item.as_object() else {
                continue;
            };
            let name = utf16_slice(
                rec.get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim(),
                60,
            );
            let content = utf16_slice(
                rec.get("content")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim(),
                4000,
            );
            if name.is_empty() || content.is_empty() {
                continue;
            }
            let updated_at = rec
                .get("updatedAt")
                .and_then(|v| v.as_f64())
                .filter(|n| n.is_finite())
                .unwrap_or(now);
            let id = rec
                .get("id")
                .and_then(|v| v.as_str())
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .map(|s| utf16_slice(s, 80))
                .unwrap_or_else(|| format!("glossary-{updated_at}"));
            glossaries.push(BackupGlossaryPreset {
                id,
                name,
                content,
                updated_at,
            });
            if glossaries.len() >= 50 {
                break;
            }
        }
    }

    let library = obj.get("library").and_then(|v| v.as_array()).map(|arr| {
        let mut out = Vec::new();
        for item in arr {
            if let Some(valid) = sanitize_followed_entry(item, now) {
                out.push(valid);
                if out.len() >= MAX_FOLLOWED_ENTRIES {
                    break;
                }
            }
        }
        out
    });

    let local_shelves = obj
        .get("localShelves")
        .and_then(|v| v.as_array())
        .map(|arr| {
            let mut out = Vec::new();
            for item in arr {
                if let Some(valid) = sanitize_local_shelf_entry(item) {
                    out.push(valid);
                    if out.len() >= MAX_LOCAL_SHELVES {
                        break;
                    }
                }
            }
            out
        });

    let exported_at = obj
        .get("exportedAt")
        .and_then(|v| v.as_f64())
        .filter(|n| n.is_finite())
        .unwrap_or(now);

    let _ = HashSet::<()>::new();
    ParseBackupResult::Ok {
        payload: LocalBackupPayload {
            app: "lilyzono",
            version: 1,
            exported_at,
            history,
            glossaries,
            library,
            local_shelves,
        },
    }
}

const B64_URL: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

pub fn to_base64url(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as usize;
        let b1 = *chunk.get(1).unwrap_or(&0) as usize;
        let b2 = *chunk.get(2).unwrap_or(&0) as usize;
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(B64_URL[(triple >> 18) & 0x3f] as char);
        out.push(B64_URL[(triple >> 12) & 0x3f] as char);
        if chunk.len() > 1 {
            out.push(B64_URL[(triple >> 6) & 0x3f] as char);
        }
        if chunk.len() > 2 {
            out.push(B64_URL[triple & 0x3f] as char);
        }
    }
    out
}

pub fn from_base64url(input: &str) -> Option<Vec<u8>> {
    let mut clean: Vec<u8> = Vec::with_capacity(input.len());
    for &b in input.as_bytes() {
        if b.is_ascii_whitespace() {
            continue;
        }
        let val = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'-' | b'+' => 62,
            b'_' | b'/' => 63,
            b'=' => break,
            _ => return None,
        };
        clean.push(val);
    }
    if clean.len() % 4 == 1 {
        return None;
    }
    let mut out = Vec::with_capacity((clean.len() * 3) / 4);
    for chunk in clean.chunks(4) {
        let v0 = chunk[0] as u32;
        let v1 = chunk[1] as u32;
        let v2 = *chunk.get(2).unwrap_or(&0) as u32;
        let v3 = *chunk.get(3).unwrap_or(&0) as u32;
        let triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
        out.push(((triple >> 16) & 0xff) as u8);
        if chunk.len() >= 3 {
            out.push(((triple >> 8) & 0xff) as u8);
        }
        if chunk.len() >= 4 {
            out.push((triple & 0xff) as u8);
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_backup_and_base64url_roundtrip() {
        assert!(matches!(
            parse_backup_payload("{bad", 1000.0),
            ParseBackupResult::Err {
                error: BackupErrorKind::InvalidJson
            }
        ));
        assert!(matches!(
            parse_backup_payload(r#"{"app":"other","version":1}"#, 1000.0),
            ParseBackupResult::Err {
                error: BackupErrorKind::Incompatible
            }
        ));
        let raw = r#"{"app":"lilyzono","version":1,"history":[{"manga":"m","chapter":"1","title":"T","position":2,"total":2000,"time":10}],"glossaries":[]}"#;
        let ParseBackupResult::Ok { payload } = parse_backup_payload(raw, 1000.0) else {
            panic!("expected ok");
        };
        assert_eq!(payload.history[0].total, Some(1000));

        let data = b"hello\x00world\xff!";
        let b64 = to_base64url(data);
        assert_eq!(from_base64url(&b64).as_deref(), Some(&data[..]));
        assert_eq!(from_base64url("!!!"), None);
    }
}
