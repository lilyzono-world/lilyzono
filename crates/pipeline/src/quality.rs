//! Project quality checks: missing/unchanged/original script review, glossary
//! term consistency, numeric consistency, and rendered-to-editor issue index
//! mapping.
//!
//! Ported from `frontend/quality/quality-check.ts`. Normalization,
//! whitespace, UTF-16 limits and regex boundaries follow JavaScript semantics
//! so Studio and Reader produce identical diagnostics.

use std::collections::{HashMap, HashSet};

use icu_normalizer::ComposingNormalizerBorrowed;
use icu_properties::CodePointMapData;
use icu_properties::props::{GeneralCategory, GeneralCategoryGroup, Script};
use lilyzono_js_text::{collapse_whitespace, is_js_whitespace, js_trim, utf16_len, utf16_slice};

const EXCERPT_MAX_CHARS: usize = 120;
const MAX_DIGIT_RUN: usize = 10;
const MAX_NUMBERS_PER_LINE: usize = 8;
const CLOCK_HOUR_OFFSET: i64 = 12;
pub const GLOSSARY_MAX_UTF16: usize = 24_000;
const TERM_SOURCE_MAX_UTF16: usize = 80;
const TERM_TARGET_MAX_UTF16: usize = 80;
const GLOSSARY_MAX_TERMS: usize = 150;

const SCALE_WORDS: [&str; 9] = [
    "trăm", "nghìn", "ngàn", "triệu", "tỷ", "hundred", "thousand", "million", "billion",
];

#[derive(Clone, Debug, PartialEq)]
pub struct QualityEntry {
    pub id: Option<String>,
    pub kind: Option<String>,
    pub ja: Option<String>,
    pub translation: Option<String>,
    pub source: Option<[Option<f64>; 4]>,
    pub visible: bool,
    pub font_role: Option<String>,
    pub outlined_effect: bool,
}

impl Default for QualityEntry {
    fn default() -> Self {
        Self {
            id: None,
            kind: None,
            ja: None,
            translation: None,
            source: None,
            visible: true,
            font_role: None,
            outlined_effect: false,
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct PageQualitySnapshot {
    pub entries: Vec<QualityEntry>,
    pub unplaced: Vec<String>,
    pub overflow: Vec<usize>,
    pub cleanup_skipped: Vec<usize>,
    pub layout_pending: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct QualityPage {
    pub page_index: usize,
    pub editor: Option<PageQualitySnapshot>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum QualityIssueKind {
    Unopened,
    Missing,
    Unchanged,
    Original,
    Term { source: String, target: String },
    Number { source: String, target: String },
    Overflow,
    Uncleaned,
    Unplaced,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct QualityIssue {
    pub page_index: usize,
    pub line_index: Option<usize>,
    pub unplaced_index: Option<usize>,
    pub excerpt: Option<String>,
    pub kind: QualityIssueKind,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct QualityReport {
    pub page_count: usize,
    pub checked_lines: usize,
    pub pending_layouts: usize,
    pub issues: Vec<QualityIssue>,
}

#[inline]
fn category(ch: char) -> GeneralCategory {
    CodePointMapData::<GeneralCategory>::new().get(ch)
}

#[inline]
fn script(ch: char) -> Script {
    CodePointMapData::<Script>::new().get(ch)
}

#[inline]
fn is_letter(ch: char) -> bool {
    GeneralCategoryGroup::Letter.contains(category(ch))
}

#[inline]
pub(crate) fn is_word_char(ch: char) -> bool {
    let gc = category(ch);
    GeneralCategoryGroup::Letter.contains(gc)
        || GeneralCategoryGroup::Mark.contains(gc)
        || GeneralCategoryGroup::Number.contains(gc)
}

#[inline]
pub(crate) fn is_cjk(ch: char) -> bool {
    matches!(
        script(ch),
        Script::Han | Script::Hiragana | Script::Katakana | Script::Hangul
    )
}

#[inline]
fn is_latin(ch: char) -> bool {
    script(ch) == Script::Latin
}

fn normalize(text: &str) -> String {
    let compat = ComposingNormalizerBorrowed::new_nfkc().normalize(text);
    // Rust's `str::to_lowercase` applies Unicode SpecialCasing including
    // context-sensitive Greek Final Sigma, matching JS `String.prototype.toLowerCase`.
    let lower = compat.to_lowercase();
    collapse_whitespace(&lower)
}

fn comparable(normalized: &str) -> String {
    normalized.chars().filter(|&ch| is_word_char(ch)).collect()
}

fn excerpt(text: &str) -> String {
    collapse_whitespace(text)
        .chars()
        .take(EXCERPT_MAX_CHARS)
        .collect()
}

fn is_label(text: &str) -> bool {
    let mut chars = text.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    if !is_word_char(first) {
        return false;
    }
    chars.all(|ch| {
        // The old TypeScript check had no '・', which Japanese puts between the parts of a foreign
        // name (ジョン・スミス), so it skipped those names.
        is_word_char(ch)
            || is_js_whitespace(ch)
            || matches!(ch, '.' | '\'' | '’' | '·' | '・' | '-')
    })
}

fn has_letter_space_letter(text: &str) -> bool {
    let mut state = 0u8;
    for ch in text.chars() {
        match state {
            0 if is_letter(ch) => state = 1,
            1 if is_js_whitespace(ch) => state = 2,
            2 if is_letter(ch) => return true,
            2 if is_js_whitespace(ch) => {}
            _ => state = u8::from(is_letter(ch)),
        }
    }
    false
}

fn dialogue_numbers(text: &str) -> Vec<String> {
    // Stick to short integers in prose. Skip separator-linked digits, codes and scaled amounts.
    let mut has_letter = false;
    let mut digit_run = 0usize;
    // 0: idle/after letter, 1: after digit, 2: after digit + non-(letter|digit)
    let mut sep_state = 0u8;
    let mut prev: Option<char> = None;

    for ch in text.chars() {
        let is_digit = ch.is_ascii_digit();
        let letter = is_letter(ch);
        if letter {
            has_letter = true;
        }
        if is_digit {
            digit_run += 1;
            if digit_run >= MAX_DIGIT_RUN {
                return Vec::new();
            }
            if sep_state == 2 {
                return Vec::new();
            }
            sep_state = 1;
            if prev.is_some_and(|p| matches!(p, '-' | '+' | '−') || is_latin(p)) {
                return Vec::new();
            }
        } else {
            digit_run = 0;
            if letter {
                sep_state = 0;
            } else if sep_state == 1 {
                sep_state = 2;
            }
            if is_latin(ch) && prev.is_some_and(|p| p.is_ascii_digit()) {
                return Vec::new();
            }
        }
        prev = Some(ch);
    }

    if !has_letter {
        return Vec::new();
    }

    // /\d\s*[百千万億亿兆백천만억]|\d\s*(?:trăm|nghìn|ngàn|triệu|tỷ|hundred|thousand|million|billion)(?!\p{L})/u
    for (idx, ch) in text.char_indices() {
        if !ch.is_ascii_digit() {
            continue;
        }
        let rest = text[idx + 1..].trim_start_matches(is_js_whitespace);
        if rest.chars().next().is_some_and(|c| {
            matches!(
                c,
                '百' | '千' | '万' | '億' | '亿' | '兆' | '백' | '천' | '만' | '억'
            )
        }) {
            return Vec::new();
        }
        for scale in SCALE_WORDS {
            if let Some(after) = rest.strip_prefix(scale)
                && !after.chars().next().is_some_and(is_letter)
            {
                return Vec::new();
            }
        }
    }

    let bytes = text.as_bytes();
    let mut out = Vec::new();
    let mut k = 0;
    while k < bytes.len() {
        if bytes[k].is_ascii_digit() {
            let start = k;
            while k < bytes.len() && bytes[k].is_ascii_digit() {
                k += 1;
            }
            let stripped = text[start..k].trim_start_matches('0');
            if stripped.is_empty() {
                out.push("0".to_string());
            } else {
                out.push(stripped.to_string());
            }
        } else {
            k += 1;
        }
    }
    out
}

fn is_hour_hint(source: &str) -> bool {
    // /\d\s*[時时點点시]/u
    for (idx, ch) in source.char_indices() {
        if !ch.is_ascii_digit() {
            continue;
        }
        let rest = source[idx + 1..].trim_start_matches(is_js_whitespace);
        if rest
            .chars()
            .next()
            .is_some_and(|c| matches!(c, '時' | '时' | '點' | '点' | '시'))
        {
            return true;
        }
    }
    // /\b[ap]m\b/u — JS `\b` without `/i` uses ASCII `[A-Za-z0-9_]` word chars.
    let bytes = source.as_bytes();
    let is_ascii_word = |b: u8| b.is_ascii_alphanumeric() || b == b'_';
    for i in 0..bytes.len().saturating_sub(1) {
        if (bytes[i] == b'a' || bytes[i] == b'p') && bytes[i + 1] == b'm' {
            let before_ok = i == 0 || !is_ascii_word(bytes[i - 1]);
            let after_ok = i + 2 == bytes.len() || !is_ascii_word(bytes[i + 2]);
            if before_ok && after_ok {
                return true;
            }
        }
    }
    false
}

fn changed_number(source: &str, target: &str) -> Option<(String, String)> {
    if !source.bytes().any(|b| b.is_ascii_digit()) || !target.bytes().any(|b| b.is_ascii_digit()) {
        return None;
    }
    let from = dialogue_numbers(source);
    let mut to = dialogue_numbers(target);
    if from.len() != to.len() || from.len() > MAX_NUMBERS_PER_LINE {
        return None;
    }
    // Cancel matches once each, in any order. Only one unmatched pair is actionable.
    let mut missing: Option<String> = None;
    for value in from {
        if let Some(idx) = to.iter().position(|v| v == &value) {
            to.remove(idx);
        } else if missing.is_some() {
            return None;
        } else {
            missing = Some(value);
        }
    }
    let missing = missing?;
    // A clock hour may switch between 12- and 24-hour notation.
    if is_hour_hint(source)
        && let (Ok(a), Ok(b)) = (missing.parse::<i64>(), to[0].parse::<i64>())
        && (a - b).abs() == CLOCK_HOUR_OFFSET
    {
        return None;
    }
    Some((missing, to.swap_remove(0)))
}

struct Term {
    source: String,
    target: String,
    source_key: String,
    target_key: String,
    source_is_cjk: bool,
    target_is_cjk: bool,
}

fn arrow_len(s: &str) -> usize {
    if s.starts_with('→') {
        '→'.len_utf8()
    } else if s.starts_with("->") || s.starts_with("=>") {
        2
    } else if s.starts_with('=') {
        1
    } else {
        0
    }
}

fn has_arrow(s: &str) -> bool {
    s.char_indices().any(|(i, _)| arrow_len(&s[i..]) > 0)
}

fn split_glossary_row(row: &str) -> Option<(&str, &str)> {
    let mut s = js_trim(row);
    // Strip leading bullet `^[-*•]\s+`
    if let Some(first) = s.chars().next()
        && matches!(first, '-' | '*' | '•')
    {
        let after = &s[first.len_utf8()..];
        let trimmed = after.trim_start_matches(is_js_whitespace);
        if trimmed.len() < after.len() {
            s = trimmed;
        }
    }

    // Two columns copied from a spreadsheet have a tab between them. Beside another separator it is
    // white space, and with a third column there is no telling which one is the translation.
    let mut columns = s.split('\t');
    if let (Some(term), Some(translation), None) = (columns.next(), columns.next(), columns.next())
        && ![term, translation].iter().any(|text| has_arrow(text))
    {
        return Some((js_trim(term), js_trim(translation)));
    }

    // Split on `\s*(?:→|->|=>|=)\s*`; accept rows with exactly one separator.
    let mut found: Option<(usize, usize)> = None;
    let mut i = 0usize;
    while i < s.len() {
        let mut ws_end = i;
        while ws_end < s.len() {
            let ch = s[ws_end..].chars().next().unwrap();
            if is_js_whitespace(ch) {
                ws_end += ch.len_utf8();
            } else {
                break;
            }
        }
        let op = arrow_len(&s[ws_end..]);
        if op > 0 {
            let mut end = ws_end + op;
            while end < s.len() {
                let ch = s[end..].chars().next().unwrap();
                if is_js_whitespace(ch) {
                    end += ch.len_utf8();
                } else {
                    break;
                }
            }
            if found.is_some() {
                return None;
            }
            found = Some((i, end));
            i = end;
        } else if ws_end > i {
            i = ws_end;
        } else {
            i += s[i..].chars().next().unwrap().len_utf8();
        }
    }

    let (start, end) = found?;
    Some((js_trim(&s[..start]), js_trim(&s[end..])))
}

struct GlossarySlot {
    /// Missing when two lines give the same name different translations.
    term: Option<Term>,
    /// One-based lines that set this name.
    lines: Vec<usize>,
}

/// The names and terms in `text`, longest name first, and the one-based lines that give none.
fn parse_glossary(text: &str) -> (Vec<Term>, Vec<usize>) {
    // Preserve Map insertion order so equal-length ties stay deterministic before truncation.
    let mut slots: Vec<GlossarySlot> = Vec::new();
    let mut index_by_source: HashMap<String, usize> = HashMap::new();
    let mut ignored = Vec::new();
    let sliced = utf16_slice(text, GLOSSARY_MAX_UTF16);

    for (line, raw_row) in (1..).zip(sliced.split('\n')) {
        let row = raw_row.strip_suffix('\r').unwrap_or(raw_row);
        if js_trim(row).is_empty() {
            continue;
        }
        let pair = split_glossary_row(row).filter(|(source, target)| {
            utf16_len(source) <= TERM_SOURCE_MAX_UTF16
                && utf16_len(target) <= TERM_TARGET_MAX_UTF16
                && is_label(source)
                && is_label(target)
        });
        let Some((source, target)) = pair else {
            ignored.push(line);
            continue;
        };
        let source_key = normalize(source);
        let target_key = normalize(target);
        if let Some(&slot_idx) = index_by_source.get(&source_key) {
            let slot = &mut slots[slot_idx];
            slot.lines.push(line);
            if slot
                .term
                .as_ref()
                .is_none_or(|existing| existing.target_key != target_key)
            {
                slot.term = None;
            }
        } else {
            index_by_source.insert(source_key.clone(), slots.len());
            let source_is_cjk = source_key.chars().any(is_cjk);
            let target_is_cjk = target_key.chars().any(is_cjk);
            slots.push(GlossarySlot {
                term: Some(Term {
                    source: source.to_string(),
                    target: target.to_string(),
                    source_key,
                    target_key,
                    source_is_cjk,
                    target_is_cjk,
                }),
                lines: vec![line],
            });
        }
    }

    let mut kept = Vec::new();
    for slot in slots {
        match slot.term {
            Some(term) => kept.push((term, slot.lines)),
            None => ignored.extend(slot.lines),
        }
    }
    kept.sort_by_key(|(term, _)| std::cmp::Reverse(utf16_len(&term.source_key)));
    for (_, lines) in kept.drain(GLOSSARY_MAX_TERMS.min(kept.len())..) {
        ignored.extend(lines);
    }
    ignored.sort_unstable();
    (kept.into_iter().map(|(term, _)| term).collect(), ignored)
}

/// What Studio reads from a project's names and terms.
#[derive(Clone, Debug, PartialEq)]
pub struct Glossary {
    /// Name and translation, longest name first.
    pub terms: Vec<(String, String)>,
    /// One-based lines that are not used: no single `name = translation`, a sign that is not part
    /// of a name, two translations for one name, or past the limit on the number of terms.
    pub ignored: Vec<usize>,
}

pub fn read_glossary(text: &str) -> Glossary {
    let (terms, ignored) = parse_glossary(text);
    Glossary {
        terms: terms
            .into_iter()
            .map(|term| (term.source, term.target))
            .collect(),
        ignored,
    }
}

fn has_term_boundary(haystack: &str, start: usize, end: usize) -> bool {
    let before_ok = haystack[..start]
        .chars()
        .next_back()
        .is_none_or(|c| !is_word_char(c));
    let after_ok = haystack[end..]
        .chars()
        .next()
        .is_none_or(|c| !is_word_char(c));
    before_ok && after_ok
}

fn has_target_term(haystack: &str, needle: &str, is_cjk_term: bool) -> bool {
    if needle.is_empty() {
        return true;
    }
    let mut start = 0usize;
    while let Some(offset) = haystack[start..].find(needle) {
        let abs = start + offset;
        let end = abs + needle.len();
        if is_cjk_term || has_term_boundary(haystack, abs, end) {
            return true;
        }
        start = abs + haystack[abs..].chars().next().map_or(1, char::len_utf8);
    }
    false
}

fn find_source_terms<'a>(source_text: &str, terms: &'a [Term]) -> Vec<&'a Term> {
    let mut matched = Vec::new();
    let mut seen: HashSet<&str> = HashSet::new();
    let mut pos = 0usize;
    while pos < source_text.len() {
        let rest = &source_text[pos..];
        let mut hit: Option<&'a Term> = None;
        for term in terms {
            if !rest.starts_with(&term.source_key) {
                continue;
            }
            if !term.source_is_cjk
                && !has_term_boundary(source_text, pos, pos + term.source_key.len())
            {
                continue;
            }
            hit = Some(term);
            break;
        }
        if let Some(term) = hit {
            if seen.insert(term.source_key.as_str()) {
                matched.push(term);
            }
            if term.source_key.is_empty() {
                pos += rest.chars().next().map_or(1, char::len_utf8);
            } else {
                pos += term.source_key.len();
            }
        } else {
            pos += rest.chars().next().map_or(1, char::len_utf8);
        }
    }
    matched
}

/// Read-only, deterministic check of visible text and the renderer's last current fit results.
pub fn check_project_quality(pages: &[QualityPage], glossary: &str) -> QualityReport {
    let (terms, _) = parse_glossary(glossary);
    let mut report = QualityReport {
        page_count: pages.len(),
        checked_lines: 0,
        pending_layouts: 0,
        issues: Vec::new(),
    };

    for page in pages {
        let page_index = page.page_index;
        let Some(editor) = &page.editor else {
            report.issues.push(QualityIssue {
                page_index,
                line_index: None,
                unplaced_index: None,
                excerpt: None,
                kind: QualityIssueKind::Unopened,
            });
            continue;
        };
        if editor.layout_pending {
            report.pending_layouts += 1;
        }
        let overflow: HashSet<usize> = editor.overflow.iter().copied().collect();
        let uncleaned: HashSet<usize> = editor.cleanup_skipped.iter().copied().collect();

        for (line_index, entry) in editor.entries.iter().enumerate() {
            if !entry.visible {
                continue;
            }
            let source = entry.ja.as_deref().map(js_trim).unwrap_or("");
            let target = entry.translation.as_deref().map(js_trim).unwrap_or("");
            if target.is_empty() {
                if entry.kind.as_deref() == Some("dialogue") {
                    report.issues.push(QualityIssue {
                        page_index,
                        line_index: Some(line_index),
                        unplaced_index: None,
                        excerpt: Some(excerpt(source)),
                        kind: QualityIssueKind::Missing,
                    });
                }
                continue;
            }
            report.checked_lines += 1;
            let text = excerpt(target);
            let source_text = normalize(source);
            let target_text = normalize(target);
            // Ignore punctuation, numbers and single Latin terms (often correctly retained names).
            let unchanged = (source.chars().any(is_cjk) || has_letter_space_letter(source))
                && comparable(&source_text) == comparable(&target_text);
            let original = unchanged || target.chars().any(is_cjk);
            if original {
                report.issues.push(QualityIssue {
                    page_index,
                    line_index: Some(line_index),
                    unplaced_index: None,
                    excerpt: Some(text.clone()),
                    kind: if unchanged {
                        QualityIssueKind::Unchanged
                    } else {
                        QualityIssueKind::Original
                    },
                });
            } else if !source.is_empty() && !terms.is_empty() {
                for term in find_source_terms(&source_text, &terms) {
                    if !has_target_term(&target_text, &term.target_key, term.target_is_cjk) {
                        report.issues.push(QualityIssue {
                            page_index,
                            line_index: Some(line_index),
                            unplaced_index: None,
                            excerpt: Some(text.clone()),
                            kind: QualityIssueKind::Term {
                                source: term.source.clone(),
                                target: term.target.clone(),
                            },
                        });
                    }
                }
            }
            if !original
                && entry.kind.as_deref() == Some("dialogue")
                && entry.font_role.as_deref() != Some("sfx")
                && !entry.outlined_effect
                && let Some((src_num, dst_num)) = changed_number(&source_text, &target_text)
            {
                report.issues.push(QualityIssue {
                    page_index,
                    line_index: Some(line_index),
                    unplaced_index: None,
                    excerpt: Some(text.clone()),
                    kind: QualityIssueKind::Number {
                        source: src_num,
                        target: dst_num,
                    },
                });
            }
            if overflow.contains(&line_index) && !editor.layout_pending {
                report.issues.push(QualityIssue {
                    page_index,
                    line_index: Some(line_index),
                    unplaced_index: None,
                    excerpt: Some(text.clone()),
                    kind: QualityIssueKind::Overflow,
                });
            }
            if uncleaned.contains(&line_index) && !editor.layout_pending {
                report.issues.push(QualityIssue {
                    page_index,
                    line_index: Some(line_index),
                    unplaced_index: None,
                    excerpt: Some(text),
                    kind: QualityIssueKind::Uncleaned,
                });
            }
        }

        for (unplaced_index, text) in editor.unplaced.iter().enumerate() {
            if !js_trim(text).is_empty() {
                report.issues.push(QualityIssue {
                    page_index,
                    line_index: None,
                    unplaced_index: Some(unplaced_index),
                    excerpt: Some(excerpt(text)),
                    kind: QualityIssueKind::Unplaced,
                });
            }
        }
    }

    report
}

fn same_source_box(a: Option<[Option<f64>; 4]>, b: Option<[Option<f64>; 4]>) -> bool {
    let (Some(a), Some(b)) = (a, b) else {
        return false;
    };
    a.iter()
        .zip(b.iter())
        .all(|(&x, &y)| matches!((x, y), (Some(u), Some(v)) if u == v))
}

fn same_entry_content(a: &QualityEntry, b: &QualityEntry) -> bool {
    a.kind == b.kind
        && a.ja == b.ja
        && a.translation == b.translation
        && same_source_box(a.source, b.source)
}

/// Match fit/cleanup warnings after the renderer clones, adds or reorders scene blocks.
pub fn editor_issue_positions(
    entries: &[QualityEntry],
    rendered: &[Option<QualityEntry>],
    ref_matches: &[Option<usize>],
    one_based: &[Option<usize>],
) -> Vec<usize> {
    let mut positions = Vec::new();
    let mut seen: HashSet<usize> = HashSet::new();

    for &position in one_based {
        let Some(pos) = position.filter(|&p| p >= 1) else {
            continue;
        };
        let rendered_index = pos - 1;
        let Some(Some(item)) = rendered.get(rendered_index) else {
            continue;
        };
        let mut index = ref_matches
            .get(rendered_index)
            .copied()
            .flatten()
            .filter(|&i| i < entries.len());
        if index.is_none()
            && let Some(id) = item.id.as_deref().filter(|s| !s.is_empty())
        {
            index = entries
                .iter()
                .position(|entry| entry.id.as_deref() == Some(id));
        }
        if index.is_none() {
            let mut match_idx: Option<usize> = None;
            let mut count = 0usize;
            for (i, entry) in entries.iter().enumerate() {
                if same_entry_content(entry, item) {
                    match_idx = Some(i);
                    count += 1;
                    if count > 1 {
                        break;
                    }
                }
            }
            if count == 1 {
                index = match_idx;
            }
        }
        if let Some(i) = index
            && seen.insert(i)
        {
            positions.push(i);
        }
    }

    positions
}

/// A sentence in a sound-effect region can be fluent but invented. This is a
/// prompt to compare with the artwork, not a confidence score or a rejection.
pub fn review_free_text_ocr(kind: &str, manual: bool, text: &str) -> bool {
    if kind != "free_text" || manual {
        return false;
    }
    let text = ComposingNormalizerBorrowed::new_nfkc().normalize(text);
    let mut hiragana = 0;
    let mut katakana = 0;
    let mut han = 0;
    for ch in text.chars() {
        match script(ch) {
            Script::Hiragana => hiragana += 1,
            Script::Katakana => katakana += 1,
            Script::Han => han += 1,
            _ => {}
        }
    }
    if hiragana + katakana == 0 {
        return false;
    }
    // Count letters rather than bytes, spaces or repeated punctuation. Long
    // katakana alone is common in effects; a comma can betray a shorter phrase.
    let letters = hiragana + katakana + han;
    (letters >= 5 && hiragana > 0)
        || (letters >= 3 && text.contains(['、', '。', ',']))
        || (letters >= 4 && text.contains(['!', '?']))
}

/// Reconstruct page progress for old projects too. A rendered preview or a
/// clean blob alone is not evidence: even Scan creates both. Protect existing
/// translations (including hand edits) from automatic page replacement.
pub fn completed_stages(
    saved: &[&str],
    mode: Option<&str>,
    ocr: bool,
    script: bool,
    entries: &[QualityEntry],
) -> Vec<&'static str> {
    let translated = entries.iter().any(|e| {
        e.translation
            .as_deref()
            .is_some_and(|t| !t.trim().is_empty())
    });
    let full = saved.contains(&"full");
    let mut done = Vec::new();
    if full || ocr || translated || saved.contains(&"detect") {
        done.push("detect");
    }
    if full
        || mode == Some("all")
        || saved.contains(&"cleanup")
        || (saved.is_empty() && translated && mode.is_none() && (ocr || script))
    {
        done.push("cleanup");
    }
    if full
        // Opening a page to edit it by hand already sets this mode.
        || (translated && mode == Some("typeset"))
        || saved.contains(&"typeset")
        || (translated && mode.is_none() && (ocr || script))
    {
        done.push("typeset");
    }
    if full || translated {
        done.push("full");
    }
    done
}

pub fn has_visible_translation(entries: &[QualityEntry]) -> bool {
    entries.iter().any(|entry| {
        entry.visible
            && entry
                .translation
                .as_deref()
                .is_some_and(|text| !js_trim(text).is_empty())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn flags_phrase_like_effect_readings_but_never_dialogue_or_manual_text() {
        for text in [
            "ダメにゃダメだ",
            "アッシュ!",
            "はぁっ、はぁっ、はぁ…",
            "いいんじゃん",
            "いわー、いつも",
            "それは、",
            "ｱｯｼｭ！",
            "本当ですか",
            "  そ れ は，\n",
        ] {
            assert!(review_free_text_ocr("free_text", false, text), "{text}");
            assert!(!review_free_text_ocr("dialogue", false, text), "{text}");
            assert!(!review_free_text_ocr("free_text", true, text), "{text}");
        }
    }

    #[test]
    fn leaves_short_effects_and_non_japanese_text_alone() {
        for text in [
            "",
            "   ",
            "カチ",
            "ぽか",
            "がばっ",
            "コンコン",
            "ドキドキドキ",
            "キキーッ",
            "かあ～っ",
            "ドン！！！",
            "ぽ か……",
            "チョ",
            "Hello, there!",
            "你好世界！",
            "안녕하세요?",
        ] {
            assert!(!review_free_text_ocr("free_text", false, text), "{text}");
        }
    }

    #[test]
    fn completion_is_per_stage_and_blank_pages_need_explicit_success() {
        assert_eq!(completed_stages(&[], None, true, false, &[]), ["detect"]);
        assert_eq!(
            completed_stages(&[], Some("all"), false, false, &[]),
            ["cleanup"]
        );
        assert_eq!(
            completed_stages(&["cleanup"], Some("typeset"), false, false, &[]),
            ["cleanup"]
        );
        assert_eq!(
            completed_stages(&["typeset"], Some("typeset"), false, false, &[]),
            ["typeset"]
        );
        let all = ["detect", "cleanup", "typeset", "full"];
        assert_eq!(completed_stages(&["full"], None, false, false, &[]), all);
        assert_eq!(
            completed_stages(&[], None, true, false, &[entry("a", "edited")]),
            all
        );
        assert_eq!(
            completed_stages(&[], None, true, false, &[entry("a", "  ")]),
            ["detect"]
        );
        assert_eq!(
            completed_stages(&[], Some("typeset"), false, true, &[entry("", "script")]),
            ["detect", "typeset", "full"]
        );
    }

    fn entry(ja: &str, translation: &str) -> QualityEntry {
        QualityEntry {
            id: None,
            kind: Some("dialogue".to_string()),
            ja: Some(ja.to_string()),
            translation: Some(translation.to_string()),
            source: Some([Some(20.0), Some(22.0), Some(38.0), Some(48.0)]),
            visible: true,
            font_role: None,
            outlined_effect: false,
        }
    }

    fn single_page_issues(entries: Vec<QualityEntry>, glossary: &str) -> Vec<QualityIssue> {
        check_project_quality(
            &[QualityPage {
                page_index: 6,
                editor: Some(PageQualitySnapshot {
                    entries,
                    ..Default::default()
                }),
            }],
            glossary,
        )
        .issues
    }

    #[test]
    fn review_checks_all_pages_unassigned_lines_and_hidden_or_kept_effects() {
        let mut hidden = entry("会いたい", "");
        hidden.visible = false;
        let mut free_text = entry("ドン", "");
        free_text.kind = Some("free_text".to_string());

        let pages = vec![
            QualityPage {
                page_index: 0,
                editor: Some(PageQualitySnapshot {
                    entries: vec![
                        entry("会いたい", "  "),
                        entry("안 녕!", "안녕。"),
                        entry("面白い", "That was 面白い!"),
                        entry("", "Wait! ﾊｲ"),
                        hidden,
                        free_text,
                        entry("！？", "!?"),
                        entry("", "A very long English line"),
                        entry("It is me.", "IT IS ME!"),
                        entry("Nagi", "Nagi"),
                    ],
                    overflow: vec![4, 7],
                    cleanup_skipped: vec![7],
                    unplaced: vec!["Next script line".to_string(), "  ".to_string()],
                    layout_pending: false,
                }),
            },
            QualityPage {
                page_index: 1,
                editor: Some(PageQualitySnapshot {
                    entries: vec![entry("またね", "Hẹn gặp lại")],
                    overflow: vec![0],
                    layout_pending: true,
                    ..Default::default()
                }),
            },
            QualityPage {
                page_index: 2,
                editor: None,
            },
        ];

        let report = check_project_quality(&pages, "");
        assert_eq!(report.page_count, 3);
        assert_eq!(report.pending_layouts, 1);
        assert_eq!(report.checked_lines, 8);
        let summary: Vec<_> = report
            .issues
            .iter()
            .map(|i| (&i.kind, i.page_index, i.line_index.or(i.unplaced_index)))
            .collect();
        assert_eq!(
            summary,
            vec![
                (&QualityIssueKind::Missing, 0, Some(0)),
                (&QualityIssueKind::Unchanged, 0, Some(1)),
                (&QualityIssueKind::Original, 0, Some(2)),
                (&QualityIssueKind::Original, 0, Some(3)),
                (&QualityIssueKind::Overflow, 0, Some(7)),
                (&QualityIssueKind::Uncleaned, 0, Some(7)),
                (&QualityIssueKind::Unchanged, 0, Some(8)),
                (&QualityIssueKind::Unplaced, 0, Some(0)),
                (&QualityIssueKind::Unopened, 2, None),
            ]
        );
    }

    #[test]
    fn glossary_matches_explicit_names_longest_source_first_with_target_boundaries() {
        let glossary = [
            "- 凪 -> Nagi",
            "凪子 → Nagiko",
            "玲 => Đại Linh",
            "Xưng hô: Mai → An (xưng \"em\", gọi \"chị\")",
            "曖昧 = Unclear",
            "曖昧 → Ambiguous",
            "Sara → Sara",
            "別名 → Nickname/Alias",
        ]
        .join("\n");
        let report = check_project_quality(
            &[QualityPage {
                page_index: 4,
                editor: Some(PageQualitySnapshot {
                    entries: vec![
                        entry("凪子と話した。", "I spoke to Nagiko."),
                        entry("凪さんだよ。", "That’s Kanagi."),
                        entry("凪と凪が話した。", "Nagi talked to his friend."),
                        entry("玲 is speaking", "Đa\u{0323}i   Linh đang nói."),
                        entry("Xưng hô: Mai", "Current pronoun"),
                        entry("曖昧だ", "This is ambiguous"),
                        entry("Sara is arriving", "Sarah is arriving"),
                        entry("Saran is arriving", "Saran is here"),
                    ],
                    ..Default::default()
                }),
            }],
            &glossary,
        );
        assert_eq!(
            report.issues,
            vec![
                QualityIssue {
                    page_index: 4,
                    line_index: Some(1),
                    unplaced_index: None,
                    excerpt: Some("That’s Kanagi.".to_string()),
                    kind: QualityIssueKind::Term {
                        source: "凪".to_string(),
                        target: "Nagi".to_string(),
                    },
                },
                QualityIssue {
                    page_index: 4,
                    line_index: Some(6),
                    unplaced_index: None,
                    excerpt: Some("Sarah is arriving".to_string()),
                    kind: QualityIssueKind::Term {
                        source: "Sara".to_string(),
                        target: "Sara".to_string(),
                    },
                },
            ]
        );
    }

    #[test]
    fn read_glossary_gives_the_terms_and_the_lines_it_does_not_use() {
        let text = [
            "凪 = Nagi",
            "",
            "- ジョン・スミス → John Smith",
            "Nagi speaks politely",
            "玲 = Rei",
            "玲 -> Lei",
            "先輩 => Senpai/anh",
            "凪 → Nagi\r",
            "蓮\tRen",
            "- 東口\t East exit ",
            "駅\t=\tGa",
            "空\t=Sky",
            "海\tBiển\tđi biển",
            "山\t\tNúi",
            "\tRừng",
        ]
        .join("\n");
        let glossary = read_glossary(&text);
        assert_eq!(
            glossary.terms,
            vec![
                ("ジョン・スミス".to_string(), "John Smith".to_string()),
                ("東口".to_string(), "East exit".to_string()),
                ("凪".to_string(), "Nagi".to_string()),
                ("蓮".to_string(), "Ren".to_string()),
                ("駅".to_string(), "Ga".to_string()),
                ("空".to_string(), "Sky".to_string()),
            ]
        );
        // No pair, two translations for one name, a slash, and three columns or only one.
        assert_eq!(glossary.ignored, vec![4, 5, 6, 7, 13, 14, 15]);

        let long: String = (0..GLOSSARY_MAX_TERMS + 2)
            .map(|n| format!("Name{n} = Tên{n}\n"))
            .collect();
        let glossary = read_glossary(&long);
        assert_eq!(glossary.terms.len(), GLOSSARY_MAX_TERMS);
        assert_eq!(glossary.ignored.len(), 2);
    }

    #[test]
    fn numeric_review_reports_single_changed_value_with_fullwidth_digits() {
        let issues = single_page_issues(
            vec![
                entry("待って", "Chờ đã"),
                entry("あと１２分！", "Còn ２１ phút!"),
            ],
            "",
        );
        assert_eq!(
            issues,
            vec![QualityIssue {
                page_index: 6,
                line_index: Some(1),
                unplaced_index: None,
                excerpt: Some("Còn ２１ phút!".to_string()),
                kind: QualityIssueKind::Number {
                    source: "12".to_string(),
                    target: "21".to_string(),
                },
            }]
        );
    }

    #[test]
    fn numeric_review_matches_unordered_integers_once_each_including_repeats_and_zero() {
        let issues = single_page_issues(
            vec![
                entry("３人で２日間", "2 days for 3 people"),
                entry("０７分", "7 phút"),
                entry("3人で3日間", "4 days for 3 people"),
                entry("남은 기회는 0번", "You have 1 try left"),
            ],
            "",
        );
        let summary: Vec<_> = issues
            .iter()
            .map(|i| match &i.kind {
                QualityIssueKind::Number { source, target } => {
                    (i.line_index, source.as_str(), target.as_str())
                }
                other => panic!("unexpected issue: {other:?}"),
            })
            .collect();
        assert_eq!(summary, vec![(Some(2), "3", "4"), (Some(3), "0", "1")]);
    }

    #[test]
    fn numeric_review_skips_formatting_words_codes_clock_hours_and_ambiguous_pairings() {
        let issues = single_page_issues(
            vec![
                entry("１，２００円です", "Giá 1.200 yên"),
                entry("1500円", "Giá 1\u{202f}500 yên"),
                entry("重さは２．５キロ", "Nặng 2,50 kg"),
                entry("２万円", "20000 yen"),
                entry("3000円", "3 nghìn yên"),
                entry("午後３時", "Lúc 15 giờ"),
                entry("３日後", "Ba ngày nữa"),
                entry("二人いる", "There are 2 people"),
                entry("3人で2日", "2 days for three people"),
                entry("3人で2日", "4 days for 5 people"),
                entry("型番A12", "Model B13"),
                entry("１２？", "21!"),
            ],
            "",
        );
        assert!(issues.is_empty(), "expected no issues, got {issues:?}");
    }

    #[test]
    fn only_translated_visible_dialogue_gets_numeric_warnings() {
        let mut hidden = entry("あと3回", "4 lần nữa");
        hidden.visible = false;
        let mut free_text = entry("あと3回", "4 lần nữa");
        free_text.kind = Some("free_text".to_string());
        let mut sfx = entry("あと3回", "4 lần nữa");
        sfx.font_role = Some("sfx".to_string());
        let mut outlined = entry("あと3回", "4 lần nữa");
        outlined.outlined_effect = true;

        let issues = single_page_issues(
            vec![
                hidden,
                free_text,
                sfx,
                outlined,
                entry("あと3回", ""),
                entry("あと3回", "あと4回"),
            ],
            "",
        );
        let summary: Vec<_> = issues.iter().map(|i| (i.line_index, &i.kind)).collect();
        assert_eq!(
            summary,
            vec![
                (Some(4), &QualityIssueKind::Missing),
                (Some(5), &QualityIssueKind::Original),
            ]
        );
    }

    #[test]
    fn renderer_indices_translate_across_reordered_cloned_and_ambiguous_blocks() {
        let mut stable = entry("雪", "Snow");
        stable.id = Some("snow".to_string());
        let legacy = entry("水", "Water");
        let a = entry("文", "Text");
        let b = a.clone();
        let entries = vec![legacy.clone(), stable.clone(), a.clone(), b.clone()];
        let rendered = vec![
            Some(stable.clone()),
            Some(entry("", "An added effect")),
            Some(legacy.clone()),
            Some(b.clone()),
            Some(a.clone()),
        ];
        // Only rendered[4] shares object identity with entries[2] (`a`).
        let ref_matches = vec![None, None, None, None, Some(2)];
        let one_based = vec![
            Some(1),
            Some(2),
            Some(3),
            Some(4),
            Some(5),
            Some(0),
            Some(6),
            Some(1),
        ];
        assert_eq!(
            editor_issue_positions(&entries, &rendered, &ref_matches, &one_based),
            vec![1, 0, 2]
        );
    }

    #[test]
    fn has_visible_translation_respects_visibility_and_js_whitespace() {
        let mut hidden = entry("あ", "Translated");
        hidden.visible = false;
        let ws_only = entry("あ", "\u{FEFF}\u{3000} \t\n");
        let u0085 = entry("あ", "\u{0085}");
        assert!(!has_visible_translation(&[hidden.clone(), ws_only.clone()]));
        // U+0085 is NOT JavaScript whitespace.
        assert!(has_visible_translation(&[u0085]));
        assert!(has_visible_translation(&[hidden, entry("あ", "ok")]));
    }

    #[test]
    fn normalizes_greek_final_sigma_and_nfkc_cjk_terms_like_javascript() {
        assert_eq!(normalize("ΑΣ"), "ας");
        assert_eq!(normalize("ΑΣΑ"), "ασα");
        assert_eq!(normalize("あΣ"), "あσ");
        assert_eq!(normalize("A:Σ"), "a:ς");
        assert_eq!(normalize("AΣ:B"), "aσ:b");
        assert_eq!(normalize("㈠"), "(一)");

        // U+3220 (㈠) is Script=Common before NFKC, Script=Han after NFKC.
        // Because JS tests CJK on normalized `sourceKey`, no word boundary is required.
        let issues = single_page_issues(vec![entry("前(一)後", "Missing label")], "㈠ → One");
        assert_eq!(issues.len(), 1);
        assert_eq!(
            issues[0].kind,
            QualityIssueKind::Term {
                source: "㈠".to_string(),
                target: "One".to_string(),
            }
        );
    }
}
