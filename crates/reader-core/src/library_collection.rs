//! Local + followed library indexing, grouping, shelf filtering, and diacritic-insensitive search
//! (`library-collection.ts`).

use crate::text_norm::{fold_vi_lowercase, js_trim, parse_json};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

const RECENT_MS: f64 = 30.0 * 24.0 * 60.0 * 60_000.0;
const VERIFIED_VARIANT_PREFIX: &str = "reader-sparse-v1:";

#[inline]
pub fn reader_cache_signature(variant: &str) -> &str {
    variant
        .strip_prefix(VERIFIED_VARIANT_PREFIX)
        .unwrap_or(variant)
}

#[inline]
pub fn is_translation_variant(variant: &str) -> bool {
    if variant.is_empty() {
        return false;
    }
    if let Some(Value::Array(arr)) = parse_json::<Value>(variant) {
        return arr.first().and_then(|v| v.as_str()) != Some("cleanup");
    }
    variant != "cleanup"
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct LibraryCacheIndexData {
    pub sources: Vec<String>,
    pub variants: HashMap<String, Vec<String>>,
    pub translated: HashMap<String, usize>,
}

/// Aggregates IndexedDB `sources` and `pages` keys without materializing blobs.
pub fn index_library_cache(sources: &[Value], page_keys: &[Value]) -> LibraryCacheIndexData {
    let mut source_set = HashSet::new();
    let mut out_sources = Vec::new();
    for key in sources {
        if let Some(s) = key.as_str()
            && source_set.insert(s.to_string())
        {
            out_sources.push(s.to_string());
        }
    }

    let mut variant_sets: HashMap<String, HashSet<String>> = HashMap::new();
    let mut variants: HashMap<String, Vec<String>> = HashMap::new();
    let mut counts: HashMap<String, HashMap<String, isize>> = HashMap::new();
    let mut translated: HashMap<String, usize> = HashMap::new();

    for key in page_keys {
        let Some(arr) = key.as_array() else {
            continue;
        };
        let (Some(ch), Some(var), Some(idx)) = (
            arr.first().and_then(|v| v.as_str()),
            arr.get(1).and_then(|v| v.as_str()),
            arr.get(2).and_then(|v| v.as_f64()),
        ) else {
            continue;
        };
        if !idx.is_finite() || idx.fract() != 0.0 || idx < 0.0 {
            continue;
        }
        let vset = variant_sets.entry(ch.to_string()).or_default();
        if vset.insert(var.to_string()) {
            variants
                .entry(ch.to_string())
                .or_default()
                .push(var.to_string());
        }
        let by_model = counts.entry(ch.to_string()).or_default();
        let next = match by_model.get(var).copied() {
            Some(c) if c < 0 => -1,
            Some(c) => c + 1,
            None => {
                if is_translation_variant(var) {
                    1
                } else {
                    -1
                }
            }
        };
        by_model.insert(var.to_string(), next);
        if next > 0 {
            let best = translated.entry(ch.to_string()).or_insert(0);
            if (next as usize) > *best {
                *best = next as usize;
            }
        }
    }

    LibraryCacheIndexData {
        sources: out_sources,
        variants,
        translated,
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalShelfPreference {
    pub manga: String,
    pub title: String,
    pub reading_status: Option<String>,
    pub favorite: Option<bool>,
    pub updated_at: f64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalLibrarySeries {
    pub kind: &'static str,
    pub manga: String,
    pub title: String,
    pub chapter_count: usize,
    pub reading_status: String,
    pub favorite: bool,
    pub last_read_at: f64,
    pub updated_at: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_read: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_offline: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_translated: Option<Value>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfficialLibrarySeries {
    pub kind: &'static str,
    pub entry: Value,
    pub title: String,
    pub reading_status: String,
    pub favorite: bool,
    pub last_read_at: f64,
    pub updated_at: f64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(untagged)]
pub enum LibrarySeries {
    Local(LocalLibrarySeries),
    Official(OfficialLibrarySeries),
}

fn has_translation(record: &Value, cache: Option<&LibraryCacheIndexData>) -> bool {
    let Some(cache) = cache else {
        return false;
    };
    let Some(id) = record.get("id").and_then(|v| v.as_str()) else {
        return false;
    };
    let Some(raw_variant) = record.get("variant").and_then(|v| v.as_str()) else {
        return false;
    };
    let variant = reader_cache_signature(raw_variant);
    if variant.is_empty() || !is_translation_variant(variant) {
        return false;
    }
    cache
        .variants
        .get(id)
        .is_some_and(|list| list.iter().any(|v| v == variant))
}

pub fn collect_library_series(
    history: &[Value],
    follows: &[Value],
    preferences: &[LocalShelfPreference],
    cache: Option<&LibraryCacheIndexData>,
) -> Vec<LibrarySeries> {
    let mut order: Vec<String> = Vec::new();
    let mut local: HashMap<String, LocalLibrarySeries> = HashMap::new();
    let source_set: HashSet<&str> = cache
        .map(|c| c.sources.iter().map(|s| s.as_str()).collect())
        .unwrap_or_default();

    for pref in preferences {
        if pref.reading_status.is_none() && !pref.favorite.unwrap_or(false) {
            continue;
        }
        if !local.contains_key(&pref.manga) {
            order.push(pref.manga.clone());
        }
        local.insert(
            pref.manga.clone(),
            LocalLibrarySeries {
                kind: "local",
                manga: pref.manga.clone(),
                title: pref.title.clone(),
                chapter_count: 0,
                reading_status: pref
                    .reading_status
                    .clone()
                    .unwrap_or_else(|| "reading".to_string()),
                favorite: pref.favorite.unwrap_or(false),
                last_read_at: 0.0,
                updated_at: pref.updated_at,
                last_read: None,
                last_offline: None,
                last_translated: None,
            },
        );
    }

    for record in history {
        let Some(obj) = record.as_object() else {
            continue;
        };
        let (Some(id), Some(manga), Some(title), Some(chapter), Some(time)) = (
            obj.get("id").and_then(|v| v.as_str()),
            obj.get("manga").and_then(|v| v.as_str()),
            obj.get("title").and_then(|v| v.as_str()),
            obj.get("chapter").and_then(|v| v.as_str()),
            obj.get("time").and_then(|v| v.as_f64()),
        ) else {
            continue;
        };
        if id.is_empty()
            || manga.is_empty()
            || title.is_empty()
            || chapter.is_empty()
            || !time.is_finite()
        {
            continue;
        }
        if !local.contains_key(manga) {
            order.push(manga.to_string());
            local.insert(
                manga.to_string(),
                LocalLibrarySeries {
                    kind: "local",
                    manga: manga.to_string(),
                    title: title.to_string(),
                    chapter_count: 0,
                    reading_status: "reading".to_string(),
                    favorite: false,
                    last_read_at: 0.0,
                    updated_at: 0.0,
                    last_read: None,
                    last_offline: None,
                    last_translated: None,
                },
            );
        }
        let series = local.get_mut(manga).expect("inserted above");
        series.chapter_count += 1;
        series.updated_at = series.updated_at.max(time);
        let prev_read_time = series
            .last_read
            .as_ref()
            .and_then(|r| r.get("time"))
            .and_then(|v| v.as_f64());
        if prev_read_time.is_none_or(|t| time > t) {
            series.last_read_at = time;
            series.last_read = Some(record.clone());
            series.title = title.to_string();
        }
        let prev_off_time = series
            .last_offline
            .as_ref()
            .and_then(|r| r.get("time"))
            .and_then(|v| v.as_f64());
        if source_set.contains(id) && prev_off_time.is_none_or(|t| time > t) {
            series.last_offline = Some(record.clone());
        }
        let prev_tr_time = series
            .last_translated
            .as_ref()
            .and_then(|r| r.get("time"))
            .and_then(|v| v.as_f64());
        if has_translation(record, cache) && prev_tr_time.is_none_or(|t| time > t) {
            series.last_translated = Some(record.clone());
        }
    }

    let mut out = Vec::with_capacity(order.len() + follows.len());
    for key in order {
        if let Some(series) = local.remove(&key) {
            out.push(LibrarySeries::Local(series));
        }
    }
    for entry in follows {
        let title = entry
            .get("title")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let reading_status = entry
            .get("readingStatus")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .unwrap_or_else(|| {
                let cur = entry
                    .get("currentChapter")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                if cur.is_empty() { "plan" } else { "reading" }.to_string()
            });
        let favorite = entry.get("favorite").and_then(|v| v.as_bool()) == Some(true);
        let last_read_at = entry
            .get("lastReadAt")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0);
        let updated_at = entry
            .get("updatedAt")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0);
        out.push(LibrarySeries::Official(OfficialLibrarySeries {
            kind: "official",
            entry: entry.clone(),
            title,
            reading_status,
            favorite,
            last_read_at,
            updated_at,
        }));
    }
    out
}

pub fn in_library_shelf(series: &Value, shelf: &str, now: f64) -> bool {
    match shelf {
        "all" => true,
        "favorites" => series.get("favorite").and_then(|v| v.as_bool()) == Some(true),
        "translated" => {
            series.get("kind").and_then(|v| v.as_str()) == Some("local")
                && series.get("lastTranslated").is_some_and(|v| !v.is_null())
        }
        "recent" => {
            let last = series
                .get("lastReadAt")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0);
            last > 0.0 && last <= now && last >= now - RECENT_MS
        }
        other => series.get("readingStatus").and_then(|v| v.as_str()) == Some(other),
    }
}

pub fn matches_library_search(series: &Value, query: &str) -> bool {
    if query.is_empty() {
        return true;
    }
    let search = fold_vi_lowercase(js_trim(query));
    let kind = series.get("kind").and_then(|v| v.as_str());
    let fields: Vec<Option<&str>> = if kind == Some("official") {
        let entry = series.get("entry");
        vec![
            series.get("title").and_then(|v| v.as_str()),
            entry
                .and_then(|e| e.get("nativeTitle"))
                .and_then(|v| v.as_str()),
            entry
                .and_then(|e| e.get("subtitle"))
                .and_then(|v| v.as_str()),
            entry.and_then(|e| e.get("note")).and_then(|v| v.as_str()),
        ]
    } else {
        vec![
            series.get("title").and_then(|v| v.as_str()),
            series
                .get("lastRead")
                .and_then(|r| r.get("chapter"))
                .and_then(|v| v.as_str()),
            series
                .get("lastTranslated")
                .and_then(|r| r.get("chapter"))
                .and_then(|v| v.as_str()),
        ]
    };
    fields
        .into_iter()
        .flatten()
        .any(|f| !f.is_empty() && fold_vi_lowercase(f).contains(&search))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn indexes_sparse_translations_and_groups_local_series() {
        let actual_variant = r#"["free",{"guide":"private"}]"#;
        let cleanup_variant = r#"["cleanup",{}]"#;
        let sparse_variant = format!("reader-sparse-v1:{actual_variant}");
        let idx = index_library_cache(
            &[json!("sparse")],
            &[
                json!(["sparse", actual_variant, 2]),
                json!(["sparse", actual_variant, 5]),
                json!(["sparse", "other", 4]),
                json!(["sparse", cleanup_variant, 0]),
                json!(["only-clean", "cleanup", 0]),
            ],
        );
        assert_eq!(idx.translated.get("sparse").copied(), Some(2));
        assert!(!idx.translated.contains_key("only-clean"));

        let rec = json!({
            "id": "sparse", "manga": "local:Đêm Đỏ", "title": "Đêm Đỏ",
            "chapter": "Ch. 5", "time": 1000.0, "variant": sparse_variant
        });
        let all = collect_library_series(&[rec], &[], &[], Some(&idx));
        assert_eq!(all.len(), 1);
        let val = serde_json::to_value(&all[0]).unwrap();
        assert!(in_library_shelf(&val, "translated", 1000.0));
        assert!(matches_library_search(&val, "dem do"));
    }
}
