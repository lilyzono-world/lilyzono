use lilyzono_unicode::{is_letter, is_upper_letter, js_trim};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GlossarySuggestion {
    pub source: String,
    pub target: String,
    pub count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GlossaryEntryInput {
    #[serde(default)]
    pub ja: Option<String>,
    #[serde(default)]
    pub translation: Option<String>,
}

const HONORIFIC_SUFFIXES: &[&str] = &["さん", "くん", "ちゃん", "様", "先生", "先輩", "殿"];

const STOP_CAP_WORDS: &[&str] = &[
    "Anh", "Em", "Tôi", "Ta", "Ngươi", "Cậu", "Tớ", "Mình", "Bạn", "Chị", "Cô", "Chú", "Bác",
    "Ông", "Bà", "Không", "Có", "Đây", "Kia", "Đó", "Này", "Vậy", "Thật", "Nhưng", "Nếu", "Vì",
    "Khi", "Đừng", "Hãy", "Xin", "Cảm", "Chào", "Ồ", "À", "Ừ", "Ơ", "Khoan", "Đợi", "Mau", "Đi",
    "Về", "Sao", "Gì", "Tên", "Kìa", "Chà", "Thôi", "Rồi", "Mà", "Thì", "Là", "Với", "Cho", "Đến",
    "Từ", "Ở", "The", "This", "That", "What", "When", "Where", "Why", "How", "You", "Wait", "Stop",
    "Hey", "No", "Yes",
];

fn is_honorific_stem_char(c: char) -> bool {
    matches!(
        c,
        '\u{4e00}'..='\u{9faf}' | '\u{3040}'..='\u{309f}' | '\u{30a0}'..='\u{30ff}'
    )
}

fn is_katakana_term_char(c: char) -> bool {
    matches!(c, '\u{30a1}'..='\u{30f6}' | 'ー')
}

fn is_ascii_word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

fn ascii_word_boundary(chars: &[char], char_pos: usize) -> bool {
    let left = char_pos
        .checked_sub(1)
        .is_some_and(|i| is_ascii_word(chars[i]));
    let right = chars.get(char_pos).is_some_and(|&c| is_ascii_word(c));
    left != right
}

fn extract_honorific_terms(ja: &str, out: &mut HashSet<String>) {
    let chars: Vec<char> = ja.chars().collect();
    let mut i = 0usize;
    while i < chars.len() {
        let mut matched = None;
        if is_honorific_stem_char(chars[i]) {
            let max_stem = (chars.len() - i).min(8);
            for stem_len in (1..=max_stem).rev() {
                if !chars[i..i + stem_len]
                    .iter()
                    .all(|&c| is_honorific_stem_char(c))
                {
                    continue;
                }
                let rest: String = chars[i + stem_len..].iter().take(3).collect();
                if let Some(suf) = HONORIFIC_SUFFIXES.iter().find(|&&s| rest.starts_with(s)) {
                    let suf_len = suf.chars().count();
                    matched = Some(i + stem_len + suf_len);
                    break;
                }
            }
        }
        if let Some(end) = matched {
            out.insert(chars[i..end].iter().collect());
            i = end;
        } else {
            i += 1;
        }
    }
}

fn extract_katakana_terms(ja: &str, out: &mut HashSet<String>) {
    let chars: Vec<char> = ja.chars().collect();
    let mut i = 0usize;
    while i < chars.len() {
        if is_katakana_term_char(chars[i]) {
            let mut end = i + 1;
            while end < chars.len() && end - i < 16 && is_katakana_term_char(chars[end]) {
                end += 1;
            }
            if end - i >= 3 {
                out.insert(chars[i..end].iter().collect());
                i = end;
                continue;
            }
        }
        i += 1;
    }
}

fn extract_target_words(tr: &str) -> Vec<String> {
    // Reproduce JS `/\b(\p{Lu}[\p{L}'-]{1,18})\b/gu` where `\b` is an ASCII
    // word boundary (`[A-Za-z0-9_]`), not a Unicode `\p{L}` boundary.
    let chars: Vec<char> = tr.chars().collect();
    let mut out = Vec::new();
    let mut i = 0usize;
    while i < chars.len() {
        if is_upper_letter(chars[i]) && ascii_word_boundary(&chars, i) {
            let mut max_end = i + 1;
            while max_end < chars.len()
                && max_end - (i + 1) < 18
                && (is_letter(chars[max_end]) || matches!(chars[max_end], '\'' | '-'))
            {
                max_end += 1;
            }
            let mut found_end = None;
            for end in (i + 2..=max_end).rev() {
                if ascii_word_boundary(&chars, end) {
                    found_end = Some(end);
                    break;
                }
            }
            if let Some(end) = found_end {
                let word: String = chars[i..end].iter().collect();
                let trimmed = js_trim(&word);
                if !trimmed.is_empty() {
                    out.push(trimmed.to_string());
                }
                i = end;
                continue;
            }
        }
        i += 1;
    }
    out
}

fn parse_existing_glossary_sources(existing: &str) -> HashSet<String> {
    let mut seen = HashSet::new();
    for raw_line in existing.split('\n') {
        let clean = js_trim(raw_line.strip_suffix('\r').unwrap_or(raw_line));
        if clean.is_empty() {
            continue;
        }
        let split_pos = ["→", "=>", "=", ":"]
            .iter()
            .filter_map(|sep| clean.find(sep))
            .min();
        let left = match split_pos {
            Some(pos) => js_trim(&clean[..pos]),
            None => clean,
        };
        if !left.is_empty() {
            seen.insert(left.to_string());
        }
    }
    seen
}

/// Extracts recurring character names and honorific terms from translated page entries
/// so users can save them into their series glossary with one click.
pub fn extract_glossary_suggestions(
    entries: &[GlossaryEntryInput],
    existing_glossary: &str,
    limit: usize,
) -> Vec<GlossarySuggestion> {
    let existing = parse_existing_glossary_sources(existing_glossary);
    let stop_words: HashSet<&str> = STOP_CAP_WORDS.iter().copied().collect();

    struct Bucket {
        count: usize,
        votes_order: Vec<String>,
        votes: HashMap<String, usize>,
    }

    let mut by_source: HashMap<String, Bucket> = HashMap::new();

    for entry in entries {
        let Some(ja) = entry.ja.as_deref().map(js_trim).filter(|s| !s.is_empty()) else {
            continue;
        };
        let Some(tr) = entry
            .translation
            .as_deref()
            .map(js_trim)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };

        let mut terms = HashSet::new();
        extract_honorific_terms(ja, &mut terms);
        extract_katakana_terms(ja, &mut terms);
        if terms.is_empty() {
            continue;
        }

        let mut candidates_order = Vec::new();
        let mut candidates_seen = HashSet::new();
        for token in extract_target_words(tr) {
            if !stop_words.contains(token.as_str()) && candidates_seen.insert(token.clone()) {
                candidates_order.push(token);
            }
        }

        for term in terms {
            if existing.contains(&term) {
                continue;
            }
            let bucket = by_source.entry(term).or_insert_with(|| Bucket {
                count: 0,
                votes_order: Vec::new(),
                votes: HashMap::new(),
            });
            bucket.count += 1;
            for cand in &candidates_order {
                if !bucket.votes.contains_key(cand) {
                    bucket.votes_order.push(cand.clone());
                }
                *bucket.votes.entry(cand.clone()).or_insert(0) += 1;
            }
        }
    }

    let mut results = Vec::new();
    for (source, bucket) in by_source {
        if bucket.count < 2 {
            continue;
        }
        let mut best_target = String::new();
        let mut best_votes = 0usize;
        for cand in bucket.votes_order {
            let votes = bucket.votes[&cand];
            if votes > best_votes {
                best_target = cand;
                best_votes = votes;
            }
        }
        if best_target.is_empty() || best_votes < 2 {
            continue;
        }
        results.push(GlossarySuggestion {
            source,
            target: best_target,
            count: bucket.count,
        });
    }

    // Deliberate difference from JS `localeCompare`: use deterministic Unicode
    // scalar ordering rather than host-locale collation.
    results.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.source.cmp(&b.source)));
    results.truncate(limit.max(1));
    results
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_recurring_terms_and_excludes_existing() {
        let entries = vec![
            GlossaryEntryInput {
                ja: Some("ルフィは強いな".into()),
                translation: Some("Tên Luffy mạnh thật đấy!".into()),
            },
            GlossaryEntryInput {
                ja: Some("おいルフィ！".into()),
                translation: Some("Này Luffy ơi!".into()),
            },
            GlossaryEntryInput {
                ja: Some("ゾロさん、こっち".into()),
                translation: Some("Anh Zoro ơi, bên này!".into()),
            },
            GlossaryEntryInput {
                ja: Some("ゾロさんはすごい".into()),
                translation: Some("Chú ý Zoro giỏi quá!".into()),
            },
        ];
        let suggestions = extract_glossary_suggestions(&entries, "ゾロさん → Zoro", 12);
        assert_eq!(
            suggestions,
            vec![GlossarySuggestion {
                source: "ルフィ".into(),
                target: "Luffy".into(),
                count: 2
            }]
        );
    }
}
