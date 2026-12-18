use lilyzono_unicode::{js_is_whitespace, js_round, js_trim, js_utf16_len, utf16_slice};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::HashMap;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CharacterProfile {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub traits: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CharacterRelation {
    pub speaker: String,
    pub listener: String,
    pub self_pronoun: String,
    pub other_pronoun: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChapterTurnRecord {
    pub page: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sp: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to: Option<String>,
    pub src: String,
    pub tr: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChapterPronounMemory {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub genre: Option<String>,
    #[serde(default)]
    pub characters: Vec<CharacterProfile>,
    #[serde(default)]
    pub relations: Vec<CharacterRelation>,
    #[serde(default)]
    pub recent_turns: Vec<ChapterTurnRecord>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TranslationTerm {
    pub source: String,
    pub target: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct StructuredMemoryUpdate {
    pub characters: Vec<CharacterProfile>,
    pub relations: Vec<CharacterRelation>,
    pub terms: Vec<TranslationTerm>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SpeakerPair {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sp: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StructuredApiExtraction {
    pub flat_lines: Map<String, Value>,
    pub speakers: Map<String, Value>,
    pub characters: Vec<CharacterProfile>,
    pub relations: Vec<CharacterRelation>,
    pub terms: Vec<TranslationTerm>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct TurnLineInput {
    #[serde(default)]
    pub sp: Option<String>,
    #[serde(default)]
    pub to: Option<String>,
    pub src: String,
    pub tr: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct SomBadgeRect {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, Copy, Deserialize)]
pub struct NormalizedBoxInput {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
}

fn is_js_dot_excluded(ch: char) -> bool {
    matches!(ch, '\n' | '\r' | '\u{2028}' | '\u{2029}')
}

fn is_ascii_b_key(key: &str) -> bool {
    let bytes = key.as_bytes();
    (3..=5).contains(&bytes.len())
        && (bytes[0] == b'b' || bytes[0] == b'B')
        && bytes[1..].iter().all(|b| b.is_ascii_digit())
}

fn first_string<'a>(obj: &'a Map<String, Value>, keys: &[&str]) -> Option<&'a str> {
    for &key in keys {
        if let Some(val) = obj.get(key)
            && !val.is_null()
        {
            return val.as_str();
        }
    }
    None
}

fn strip_parentheticals(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(open) = rest.find('(') {
        out.push_str(&rest[..open]);
        let after_open = &rest[open + 1..];
        if let Some(close) = after_open.find(')') {
            rest = &after_open[close + 1..];
        } else {
            out.push('(');
            rest = after_open;
            break;
        }
    }
    out.push_str(rest);
    out
}

fn parse_character_profile_str(cleaned: &str) -> CharacterProfile {
    // Mirrors JS: /^([^(:\n]{1,36}?)\s*(?:\(([^)]{1,60})\)|:\s*(.{1,60}))?$/u
    let chars: Vec<(usize, char)> = cleaned.char_indices().collect();
    let max_name = chars.len().min(36);
    for name_len in 1..=max_name {
        let end_idx = if name_len < chars.len() {
            chars[name_len].0
        } else {
            cleaned.len()
        };
        let prefix = &cleaned[..end_idx];
        if prefix.chars().any(|c| matches!(c, '(' | ':' | '\n')) {
            break;
        }
        let mut ws_end = end_idx;
        for &(pos, ch) in &chars[name_len..] {
            if js_is_whitespace(ch) {
                ws_end = pos + ch.len_utf8();
            } else {
                break;
            }
        }
        let rest = &cleaned[ws_end..];
        if rest.is_empty() {
            let name = js_trim(prefix);
            if !name.is_empty() {
                return CharacterProfile {
                    name: name.to_string(),
                    traits: None,
                };
            }
        } else if let Some(after_open) = rest.strip_prefix('(') {
            if let Some(inner) = after_open.strip_suffix(')') {
                let count = inner.chars().count();
                if (1..=60).contains(&count) && !inner.contains(')') {
                    let name = js_trim(prefix);
                    let traits = js_trim(inner);
                    if !name.is_empty() {
                        return CharacterProfile {
                            name: name.to_string(),
                            traits: (!traits.is_empty()).then(|| traits.to_string()),
                        };
                    }
                }
            }
        } else if let Some(after_colon) = rest.strip_prefix(':') {
            let after_ws = after_colon.trim_start_matches(js_is_whitespace);
            let count = after_ws.chars().count();
            if (1..=60).contains(&count) && !after_ws.chars().any(is_js_dot_excluded) {
                let name = js_trim(prefix);
                let traits = js_trim(after_ws);
                if !name.is_empty() {
                    return CharacterProfile {
                        name: name.to_string(),
                        traits: (!traits.is_empty()).then(|| traits.to_string()),
                    };
                }
            }
        }
    }
    CharacterProfile {
        name: utf16_slice(cleaned, 36).to_string(),
        traits: None,
    }
}

pub fn parse_character_profile(raw: &Value) -> Option<CharacterProfile> {
    if let Some(s) = raw.as_str() {
        let cleaned = js_trim(s);
        if cleaned.is_empty() {
            return None;
        }
        return Some(parse_character_profile_str(cleaned));
    }
    let obj = raw.as_object()?;
    let name_raw = first_string(obj, &["name", "id", "char"])?;
    let name_trimmed = js_trim(name_raw);
    if name_trimmed.is_empty() {
        return None;
    }
    let traits = first_string(obj, &["traits", "role", "gender", "desc"])
        .map(js_trim)
        .filter(|s| !s.is_empty())
        .map(|s| utf16_slice(s, 60).to_string());
    Some(CharacterProfile {
        name: utf16_slice(name_trimmed, 36).to_string(),
        traits,
    })
}

fn is_speaker_excluded(ch: char) -> bool {
    matches!(ch, '→' | '↔' | '-' | '>' | ':')
}

fn is_listener_excluded(ch: char) -> bool {
    matches!(ch, ':' | '→' | '↔' | '-' | '>')
}

fn match_arrow_at(s: &str) -> Option<usize> {
    if s.starts_with('→') || s.starts_with('↔') {
        s.chars().next().map(char::len_utf8)
    } else if s.starts_with("<->") {
        Some(3)
    } else if s.starts_with("->") {
        Some(2)
    } else if s.starts_with('-') {
        Some(1)
    } else {
        None
    }
}

fn split_optional_trailing_paren(s: &str) -> &str {
    let trimmed = s.trim_end_matches(js_is_whitespace);
    if let Some(before_close) = trimmed.strip_suffix(')')
        && let Some(open) = before_close.rfind('(')
    {
        return &trimmed[..open];
    }
    s
}

fn parse_relation_str(cleaned: &str) -> Option<CharacterRelation> {
    // Mirrors JS:
    // /^([^→↔\->:]+?)(?:\([^)]*\))?\s*(?:→|↔|<->|->|-)\s*([^:→↔\->]+?)(?:\([^)]*\))?\s*:\s*([^/\-,;|]+?)\s*(?:\/|-|,|–)\s*([^(\n;]{1,28})(.*)$/u
    let mut arrow_pos = None;
    let mut arrow_len = 0usize;
    let mut in_paren = false;
    for (idx, ch) in cleaned.char_indices() {
        if !in_paren
            && idx > 0
            && let Some(len) = match_arrow_at(&cleaned[idx..])
        {
            let before = split_optional_trailing_paren(&cleaned[..idx]);
            if !before.is_empty() && !before.chars().any(is_speaker_excluded) {
                arrow_pos = Some(idx);
                arrow_len = len;
                break;
            }
        }
        if ch == '(' {
            in_paren = true;
        } else if ch == ')' {
            in_paren = false;
        }
    }
    let arrow_pos = arrow_pos?;
    let speaker_raw = &cleaned[..arrow_pos];
    let after_arrow = &cleaned[arrow_pos + arrow_len..];
    let mut colon_pos = None;
    let mut in_listener_paren = false;
    for (idx, ch) in after_arrow.char_indices() {
        if ch == ':' && !in_listener_paren {
            let before = split_optional_trailing_paren(&after_arrow[..idx]);
            if !before.trim_start_matches(js_is_whitespace).is_empty()
                && !before.chars().any(is_listener_excluded)
            {
                colon_pos = Some(idx);
            }
            break;
        }
        if ch == '(' {
            in_listener_paren = true;
        } else if ch == ')' {
            in_listener_paren = false;
        }
    }
    let colon_rel = colon_pos?;
    let listener_raw = &after_arrow[..colon_rel];

    let speaker_stripped = strip_parentheticals(speaker_raw);
    let listener_stripped = strip_parentheticals(listener_raw);
    let speaker = utf16_slice(js_trim(&speaker_stripped), 36);
    let listener = utf16_slice(js_trim(&listener_stripped), 36);
    if speaker.is_empty() || listener.is_empty() {
        return None;
    }

    let after_colon = after_arrow[colon_rel + 1..].trim_start_matches(js_is_whitespace);
    let mut sep_pos = None;
    let mut sep_len = 0usize;
    for (idx, ch) in after_colon.char_indices() {
        if matches!(ch, ';' | '|') {
            return None;
        }
        if matches!(ch, '/' | '-' | ',' | '–') {
            if idx > 0 {
                sep_pos = Some(idx);
                sep_len = ch.len_utf8();
            }
            break;
        }
    }
    let sep_pos = sep_pos?;
    let self_raw = js_trim(&after_colon[..sep_pos]);
    let self_clean = self_raw.trim_matches(['"', '\'']);
    let self_pronoun = utf16_slice(self_clean, 24);
    if self_pronoun.is_empty() {
        return None;
    }

    let after_sep = after_colon[sep_pos + sep_len..].trim_start_matches(js_is_whitespace);
    if after_sep.chars().any(is_js_dot_excluded) {
        return None;
    }
    let mut other_end = after_sep.len();
    for (count, (idx, ch)) in after_sep.char_indices().enumerate() {
        if count >= 28 || matches!(ch, '(' | '\n' | ';') {
            other_end = idx;
            break;
        }
    }
    if other_end == 0 {
        return None;
    }
    let other_raw = js_trim(&after_sep[..other_end]);
    let other_clean = other_raw.trim_matches(['"', '\'']);
    let other_pronoun = utf16_slice(other_clean, 24);
    if other_pronoun.is_empty() {
        return None;
    }

    let tail = &after_sep[other_end..];
    let note_trimmed = tail
        .trim_start_matches(|c: char| {
            matches!(c, '(' | ')' | ';' | ',' | '-') || js_is_whitespace(c)
        })
        .trim_end_matches(|c: char| matches!(c, '(' | ')') || js_is_whitespace(c));
    let note_clean = js_trim(note_trimmed);

    Some(CharacterRelation {
        speaker: speaker.to_string(),
        listener: listener.to_string(),
        self_pronoun: self_pronoun.to_string(),
        other_pronoun: other_pronoun.to_string(),
        note: (!note_clean.is_empty()).then(|| utf16_slice(note_clean, 60).to_string()),
    })
}

pub fn parse_relation_entry(raw: &Value) -> Option<CharacterRelation> {
    if let Some(obj) = raw.as_object() {
        let sp = js_trim(first_string(obj, &["speaker", "sp", "from", "a"])?);
        let to = js_trim(first_string(obj, &["listener", "to", "b"])?);
        let self_p = js_trim(first_string(obj, &["selfPronoun", "self", "xung"])?);
        let other_p = js_trim(first_string(obj, &["otherPronoun", "other", "goi"])?);
        if sp.is_empty() || to.is_empty() || self_p.is_empty() || other_p.is_empty() {
            return None;
        }
        let note = obj
            .get("note")
            .and_then(|v| v.as_str())
            .map(js_trim)
            .filter(|s| !s.is_empty())
            .map(|s| utf16_slice(s, 60).to_string());
        return Some(CharacterRelation {
            speaker: utf16_slice(sp, 36).to_string(),
            listener: utf16_slice(to, 36).to_string(),
            self_pronoun: utf16_slice(self_p, 24).to_string(),
            other_pronoun: utf16_slice(other_p, 24).to_string(),
            note,
        });
    }
    let s = raw.as_str()?;
    let cleaned = js_trim(s);
    if cleaned.is_empty() {
        return None;
    }
    parse_relation_str(cleaned)
}

pub fn parse_translation_term(raw: &Value) -> Option<TranslationTerm> {
    let obj = raw.as_object()?;
    let source = utf16_slice(js_trim(obj.get("source")?.as_str()?), 80);
    let target = utf16_slice(js_trim(obj.get("target")?.as_str()?), 100);
    if source.is_empty() || target.is_empty() {
        return None;
    }
    Some(TranslationTerm {
        source: source.to_string(),
        target: target.to_string(),
    })
}

pub fn extract_structured_memory(raw: &Value) -> StructuredMemoryUpdate {
    let Some(obj) = raw.as_object() else {
        return StructuredMemoryUpdate::default();
    };
    let characters = obj
        .get("characters")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .take(48)
                .filter_map(parse_character_profile)
                .collect()
        })
        .unwrap_or_default();
    let relations = obj
        .get("relations")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .take(72)
                .filter_map(parse_relation_entry)
                .collect()
        })
        .unwrap_or_default();
    let terms = obj
        .get("terms")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .take(64)
                .filter_map(parse_translation_term)
                .collect()
        })
        .unwrap_or_default();
    StructuredMemoryUpdate {
        characters,
        relations,
        terms,
    }
}

pub fn extract_structured_api_lines(raw: &Value) -> Option<StructuredApiExtraction> {
    let obj = raw.as_object()?;
    let (line_source, is_root) = if let Some(lines) = obj.get("lines").and_then(|v| v.as_object()) {
        (lines, false)
    } else if let Some(bubbles) = obj.get("bubbles").and_then(|v| v.as_object()) {
        (bubbles, false)
    } else {
        (obj, true)
    };

    let mut flat_lines = Map::new();
    let mut speakers = Map::new();

    for (key, val) in line_source {
        if is_root
            && !is_ascii_b_key(key)
            && matches!(
                key.as_str(),
                "characters" | "relations" | "terms" | "lines" | "notes" | "genre"
            )
        {
            continue;
        }
        if let Some(s) = val.as_str() {
            flat_lines.insert(key.clone(), Value::String(s.to_string()));
        } else if let Some(rec) = val.as_object() {
            let Some(tr_raw) = first_string(rec, &["tr", "translation", "text"]) else {
                continue;
            };
            flat_lines.insert(key.clone(), Value::String(tr_raw.to_string()));
            let sp = first_string(rec, &["sp", "speaker"])
                .map(js_trim)
                .filter(|s| !s.is_empty())
                .map(|s| utf16_slice(s, 36).to_string());
            let to = first_string(rec, &["to", "listener"])
                .map(js_trim)
                .filter(|s| !s.is_empty())
                .map(|s| utf16_slice(s, 36).to_string());
            if sp.is_some() || to.is_some() {
                speakers.insert(
                    key.clone(),
                    serde_json::to_value(SpeakerPair { sp, to }).unwrap_or(Value::Null),
                );
            }
        }
    }

    let mem = extract_structured_memory(raw);
    Some(StructuredApiExtraction {
        flat_lines,
        speakers,
        characters: mem.characters,
        relations: mem.relations,
        terms: mem.terms,
    })
}

pub fn merge_chapter_memory(
    memory: &mut ChapterPronounMemory,
    characters: &[CharacterProfile],
    relations: &[CharacterRelation],
    lines: &[TurnLineInput],
    page_index: usize,
) {
    if !characters.is_empty() {
        let mut ordered: Vec<CharacterProfile> = Vec::with_capacity(memory.characters.len());
        let mut idx_by_key: HashMap<String, usize> = HashMap::new();
        for c in &memory.characters {
            let k = c.name.to_lowercase();
            idx_by_key.insert(k, ordered.len());
            ordered.push(c.clone());
        }
        for item in characters {
            let name_trimmed = js_trim(&item.name);
            let key = name_trimmed.to_lowercase();
            if key.is_empty() {
                continue;
            }
            if let Some(&pos) = idx_by_key.get(&key) {
                if let Some(new_traits) = &item.traits
                    && !new_traits.is_empty()
                {
                    let should_replace = match &ordered[pos].traits {
                        None => true,
                        Some(prev) => js_utf16_len(new_traits) > js_utf16_len(prev),
                    };
                    if should_replace {
                        ordered[pos].traits = Some(new_traits.clone());
                    }
                }
            } else {
                idx_by_key.insert(key, ordered.len());
                ordered.push(CharacterProfile {
                    name: name_trimmed.to_string(),
                    traits: item.traits.as_ref().filter(|t| !t.is_empty()).cloned(),
                });
            }
        }
        let start = ordered.len().saturating_sub(24);
        memory.characters = ordered.split_off(start);
    }

    if !relations.is_empty() {
        let mut ordered: Vec<(String, CharacterRelation)> =
            Vec::with_capacity(memory.relations.len());
        for r in &memory.relations {
            let key = format!(
                "{}->{}",
                r.speaker.to_lowercase(),
                r.listener.to_lowercase()
            );
            if let Some(pos) = ordered.iter().position(|(k, _)| k == &key) {
                ordered[pos].1 = r.clone();
            } else {
                ordered.push((key, r.clone()));
            }
        }
        for rel in relations {
            let sp = js_trim(&rel.speaker);
            let to = js_trim(&rel.listener);
            if sp.is_empty() || to.is_empty() {
                continue;
            }
            let key = format!("{}->{}", sp.to_lowercase(), to.to_lowercase());
            if let Some(pos) = ordered.iter().position(|(k, _)| k == &key) {
                ordered.remove(pos);
            }
            ordered.push((key, rel.clone()));
        }
        let start = ordered.len().saturating_sub(36);
        memory.relations = ordered.into_iter().skip(start).map(|(_, r)| r).collect();
    }

    if !lines.is_empty() {
        for line in lines {
            let src = js_trim(&line.src);
            let tr = js_trim(&line.tr);
            if src.is_empty() || tr.is_empty() {
                continue;
            }
            memory.recent_turns.push(ChapterTurnRecord {
                page: page_index + 1,
                sp: line.sp.as_ref().filter(|s| !s.is_empty()).cloned(),
                to: line.to.as_ref().filter(|s| !s.is_empty()).cloned(),
                src: utf16_slice(src, 60).to_string(),
                tr: utf16_slice(tr, 90).to_string(),
            });
        }
        if memory.recent_turns.len() > 18 {
            let start = memory.recent_turns.len() - 18;
            memory.recent_turns = memory.recent_turns.split_off(start);
        }
    }
}

pub fn previous_chapter_page_indices(
    indices: &[Option<usize>],
    page_index: Option<usize>,
) -> Option<Vec<usize>> {
    let pi = page_index?;
    let all_sequential = indices
        .iter()
        .enumerate()
        .all(|(i, opt)| opt.unwrap_or(i) == i && i < pi);
    if all_sequential {
        return None;
    }
    let mut items: Vec<(usize, usize)> = indices
        .iter()
        .enumerate()
        .filter_map(|(i, opt)| {
            let idx = opt.unwrap_or(i);
            (idx < pi).then_some((i, idx))
        })
        .collect();
    items.sort_by_key(|&(_, idx)| idx);
    Some(items.into_iter().map(|(orig_i, _)| orig_i).collect())
}

pub fn format_chapter_memory_prompt(
    memory: Option<&ChapterPronounMemory>,
    language: &str,
    page_index: Option<usize>,
) -> String {
    let Some(memory) = memory else {
        return String::new();
    };
    let en = language == "en";
    let has_chars = !memory.characters.is_empty();
    let has_rels = !memory.relations.is_empty();
    let turns: Vec<&ChapterTurnRecord> = match page_index {
        None => memory.recent_turns.iter().collect(),
        Some(pi) => {
            let mut filtered: Vec<&ChapterTurnRecord> = memory
                .recent_turns
                .iter()
                .filter(|t| t.page <= pi)
                .collect();
            filtered.sort_by_key(|t| t.page);
            filtered
        }
    };
    let has_turns = !turns.is_empty();
    let has_genre = memory.genre.as_ref().is_some_and(|g| !g.is_empty());
    if !has_chars && !has_rels && !has_turns && !has_genre {
        return String::new();
    }

    let mut sections = vec!["[Character & Pronoun Memory (Cross-Page)]".to_string()];
    if let Some(genre) = &memory.genre
        && !genre.is_empty()
    {
        sections.push(format!(
            "{}: {genre}",
            if en {
                "Genre"
            } else {
                "Thể loại bối cảnh"
            }
        ));
    }
    if has_chars {
        let joined = memory
            .characters
            .iter()
            .map(|c| match &c.traits {
                Some(traits) if !traits.is_empty() => format!("{} ({traits})", c.name),
                _ => c.name.clone(),
            })
            .collect::<Vec<_>>()
            .join("; ");
        sections.push(format!(
            "{}{joined}",
            if en {
                "Known characters: "
            } else {
                "Nhân vật đã biết: "
            }
        ));
    }
    if has_rels {
        sections.push(
            if en {
                "Established forms of address:"
            } else {
                "Quan hệ xưng hô cố định:"
            }
            .to_string(),
        );
        for r in &memory.relations {
            let note = match &r.note {
                Some(n) if !n.is_empty() => format!(" ({n})"),
                _ => String::new(),
            };
            sections.push(format!(
                "- {} → {}: {} \"{}\", {} \"{}\"{note}",
                r.speaker,
                r.listener,
                if en { "self" } else { "tự xưng" },
                r.self_pronoun,
                if en { "addresses as" } else { "gọi" },
                r.other_pronoun
            ));
        }
    }
    if has_turns {
        sections.push(
            if en {
                "Recent dialogue (keep roles and register consistent):"
            } else {
                "Thoại gần nhất (giữ đúng vai & ngôi):"
            }
            .to_string(),
        );
        let start = turns.len().saturating_sub(12);
        for t in &turns[start..] {
            let sp_empty = t.sp.as_deref().unwrap_or("").is_empty();
            let to_empty = t.to.as_deref().unwrap_or("").is_empty();
            let tag = if !sp_empty || !to_empty {
                format!(
                    "[{} → {}] ",
                    t.sp.as_deref().filter(|s| !s.is_empty()).unwrap_or("?"),
                    t.to.as_deref().filter(|s| !s.is_empty()).unwrap_or("?")
                )
            } else {
                String::new()
            };
            sections.push(format!("- P{} {tag}{} ⇒ {}", t.page, t.src, t.tr));
        }
    }
    sections.join("\n")
}

pub fn compute_som_badge_rect(
    box_left: f64,
    box_top: f64,
    width: f64,
    height: f64,
    badge_w: f64,
    badge_h: f64,
) -> SomBadgeRect {
    let px_left = js_round(box_left * width);
    let px_top = js_round(box_top * height);
    let raw_x = (px_left - 2.0).max(2.0);
    let raw_y = if px_top >= badge_h + 3.0 {
        px_top - badge_h - 2.0
    } else {
        px_top + 2.0
    };
    let x = raw_x.min((width - badge_w - 1.0).max(1.0)).max(1.0);
    let y = raw_y.min((height - badge_h - 1.0).max(1.0)).max(1.0);
    SomBadgeRect { x, y }
}

pub fn append_pronoun_pair_to_guide(
    guide: &str,
    char_a: &str,
    char_b: &str,
    self_pronoun: &str,
    other_pronoun: &str,
    two_way: bool,
) -> String {
    let a = utf16_slice(js_trim(char_a), 32);
    let b = utf16_slice(js_trim(char_b), 32);
    let self_p = utf16_slice(js_trim(self_pronoun), 20);
    let other_p = utf16_slice(js_trim(other_pronoun), 20);
    if a.is_empty() || b.is_empty() || self_p.is_empty() || other_p.is_empty() {
        return guide.to_string();
    }

    let mut lines: Vec<String> = guide
        .split('\n')
        .map(|l| js_trim(l.strip_suffix('\r').unwrap_or(l)))
        .filter(|l| !l.is_empty())
        .map(str::to_string)
        .collect();
    let mut candidates = vec![format!(
        "Xưng hô: {a} → {b} (xưng \"{self_p}\", gọi \"{other_p}\")"
    )];
    if two_way {
        candidates.push(format!(
            "Xưng hô: {b} → {a} (xưng \"{other_p}\", gọi \"{self_p}\")"
        ));
    }
    let mut existing: std::collections::HashSet<String> =
        lines.iter().map(|l| l.to_lowercase()).collect();
    for row in candidates {
        let lower = row.to_lowercase();
        if existing.insert(lower) {
            lines.push(row);
        }
    }
    let joined = lines.join("\n");
    utf16_slice(&joined, 1200).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn extracts_structured_api_lines_and_speakers() {
        let raw = json!({
            "characters": [{"name": "Aoi", "traits": "chị gái"}, "Sora (em trai)"],
            "relations": ["Sora → Aoi: em / chị", {"speaker": "Aoi", "listener": "Sora", "self": "chị", "other": "em"}],
            "lines": {
                "B001": {"sp": "Sora", "to": "Aoi", "tr": "Chị đi đâu thế?"},
                "B002": {"speaker": "Aoi", "listener": "Sora", "translation": "Chị ra ngoài chút."},
                "B003": "BỊCH!"
            }
        });
        let structured = extract_structured_api_lines(&raw).unwrap();
        assert_eq!(structured.characters.len(), 2);
        assert_eq!(structured.characters[1].name, "Sora");
        assert_eq!(structured.characters[1].traits.as_deref(), Some("em trai"));
        assert_eq!(structured.relations.len(), 2);
        assert_eq!(structured.relations[0].self_pronoun, "em");
        assert_eq!(structured.relations[0].other_pronoun, "chị");
        assert_eq!(structured.flat_lines["B001"], "Chị đi đâu thế?");
        assert_eq!(structured.flat_lines["B003"], "BỊCH!");
        assert_eq!(structured.speakers["B001"]["sp"], "Sora");
        assert_eq!(structured.speakers["B001"]["to"], "Aoi");

        let legacy =
            extract_structured_api_lines(&json!({"B001": "Xin chào", "B002": "Tạm biệt"})).unwrap();
        assert_eq!(legacy.flat_lines["B001"], "Xin chào");
        assert_eq!(legacy.flat_lines["B002"], "Tạm biệt");
    }

    #[test]
    fn merge_memory_dedupes_relations_and_caps_turns() {
        let mut mem = ChapterPronounMemory {
            genre: Some("Học đường".to_string()),
            ..Default::default()
        };
        for p in 0..22 {
            merge_chapter_memory(
                &mut mem,
                &[
                    CharacterProfile {
                        name: "Minh".to_string(),
                        traits: Some("nam sinh".to_string()),
                    },
                    CharacterProfile {
                        name: "Linh".to_string(),
                        traits: Some("đàn chị".to_string()),
                    },
                ],
                &[CharacterRelation {
                    speaker: "Minh".to_string(),
                    listener: "Linh".to_string(),
                    self_pronoun: "em".to_string(),
                    other_pronoun: "chị".to_string(),
                    note: None,
                }],
                &[TurnLineInput {
                    sp: Some("Minh".to_string()),
                    to: Some("Linh".to_string()),
                    src: format!("src-{p}"),
                    tr: format!("Chị ơi {p}"),
                }],
                p,
            );
        }
        assert_eq!(mem.characters.len(), 2);
        assert_eq!(mem.relations.len(), 1);
        assert_eq!(mem.recent_turns.len(), 18);
        assert_eq!(mem.recent_turns[0].src, "src-4");

        let prompt = format_chapter_memory_prompt(Some(&mem), "vi", None);
        assert!(prompt.contains("[Character & Pronoun Memory (Cross-Page)]"));
        assert!(prompt.contains("Minh → Linh: tự xưng \"em\", gọi \"chị\""));
        assert!(prompt.contains("[Minh → Linh]"));
    }

    #[test]
    fn out_of_order_pages_keep_story_order() {
        let mut mem = ChapterPronounMemory::default();
        let indices = [Some(7), Some(3), Some(1), Some(4)];
        for idx in [7, 3, 1, 4] {
            merge_chapter_memory(
                &mut mem,
                &[],
                &[],
                &[TurnLineInput {
                    sp: None,
                    to: None,
                    src: "source".to_string(),
                    tr: format!("line-{idx}"),
                }],
                idx,
            );
        }
        let prev = previous_chapter_page_indices(&indices, Some(4)).unwrap();
        let ordered_pages: Vec<usize> = prev.into_iter().map(|i| indices[i].unwrap()).collect();
        assert_eq!(ordered_pages, vec![1, 3]);
        let around = format_chapter_memory_prompt(Some(&mem), "vi", Some(4));
        assert!(around.contains("line-1"));
        assert!(around.contains("line-3"));
        assert!(!around.contains("line-4"));
        assert!(!around.contains("line-7"));
        assert_eq!(format_chapter_memory_prompt(Some(&mem), "en", Some(0)), "");
        assert_eq!(previous_chapter_page_indices(&indices, None), None);
    }

    #[test]
    fn som_badge_and_append_guide() {
        let rect = compute_som_badge_rect(0.01, 0.005, 400.0, 600.0, 22.0, 18.0);
        assert!(rect.x >= 1.0 && rect.y >= 1.0);

        let added = append_pronoun_pair_to_guide("Kuro → Kuro", "Minh", "Linh", "em", "chị", true);
        assert!(added.contains("Xưng hô: Minh → Linh (xưng \"em\", gọi \"chị\")"));
        assert!(added.contains("Xưng hô: Linh → Minh (xưng \"chị\", gọi \"em\")"));
        let deduped = append_pronoun_pair_to_guide(&added, "Minh", "Linh", "em", "chị", true);
        assert_eq!(deduped, added);
    }
}
