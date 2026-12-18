//! Pure project quality checks, glossary term matching, numeric consistency
//! review, and rendered-to-editor issue index mapping.

use std::collections::{HashMap, HashSet};

use lilyzono_unicode::{
    is_cjk, is_latin, is_letter, is_mark, is_word_char, js_is_whitespace as is_js_whitespace, nfkc,
};

#[derive(Clone, Debug, Default)]
pub struct QualityEntry {
    pub id: Option<String>,
    pub kind: String,
    pub ja: String,
    pub translation: String,
    pub source: [f64; 4],
    pub visible: bool,
    pub font_role: Option<String>,
    pub outlined_effect: bool,
}

#[derive(Clone, Debug, Default)]
pub struct PageQualitySnapshot {
    pub entries: Vec<QualityEntry>,
    pub unplaced: Vec<String>,
    pub overflow: Vec<usize>,
    pub cleanup_skipped: Vec<usize>,
    pub layout_pending: bool,
}

#[derive(Clone, Debug)]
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

fn trim_js_ws(s: &str) -> &str {
    s.trim_matches(is_js_whitespace)
}

fn collapse_js_ws(s: &str) -> String {
    let trimmed = trim_js_ws(s);
    let mut out = String::with_capacity(trimmed.len());
    let mut in_ws = false;
    for ch in trimmed.chars() {
        if is_js_whitespace(ch) {
            if !in_ws {
                out.push(' ');
                in_ws = true;
            }
        } else {
            in_ws = false;
            out.push(ch);
        }
    }
    out
}

/// Reproduces JS `String.prototype.toLowerCase()` (including context-sensitive Greek Final Sigma).
fn js_to_lowercase(s: &str) -> String {
    let chars: Vec<char> = s.chars().collect();
    let mut out = String::with_capacity(s.len());
    for (i, &ch) in chars.iter().enumerate() {
        if ch == '\u{03A3}' {
            let prev_cased = chars[..i]
                .iter()
                .rev()
                .find(|&&c| !is_js_case_ignorable(c))
                .is_some_and(|&c| c.is_alphabetic());
            let next_cased = chars[i + 1..]
                .iter()
                .find(|&&c| !is_js_case_ignorable(c))
                .is_some_and(|&c| c.is_alphabetic());
            if prev_cased && !next_cased {
                out.push('\u{03C2}');
                continue;
            }
        }
        for lc in ch.to_lowercase() {
            out.push(lc);
        }
    }
    out
}

fn is_js_case_ignorable(c: char) -> bool {
    matches!(c, '\u{0027}' | '\u{00AD}' | '\u{2019}') || is_mark(c)
}

fn normalize(text: &str) -> String {
    let compat = nfkc(text);
    let lower = js_to_lowercase(&compat);
    collapse_js_ws(&lower)
}

fn comparable(normalized: &str) -> String {
    normalized.chars().filter(|&ch| is_word_char(ch)).collect()
}

fn excerpt(text: &str) -> String {
    collapse_js_ws(text).chars().take(120).collect()
}

fn is_label(s: &str) -> bool {
    let mut chars = s.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    if !is_word_char(first) {
        return false;
    }
    chars.all(|ch| {
        is_word_char(ch) || is_js_whitespace(ch) || matches!(ch, '.' | '\'' | '’' | '·' | '-')
    })
}

fn has_ascii_digit(s: &str) -> bool {
    s.bytes().any(|b| b.is_ascii_digit())
}

fn is_scale_word(word: &str) -> bool {
    matches!(
        word,
        "trăm" | "nghìn" | "ngàn" | "triệu" | "tỷ" | "hundred" | "thousand" | "million" | "billion"
    )
}

fn dialogue_numbers(text: &str) -> Vec<String> {
    if !text.chars().any(is_letter) {
        return Vec::new();
    }
    let chars: Vec<char> = text.chars().collect();
    // /\d{10}/
    let mut run = 0usize;
    for &ch in &chars {
        if ch.is_ascii_digit() {
            run += 1;
            if run >= 10 {
                return Vec::new();
            }
        } else {
            run = 0;
        }
    }
    // /\d[^\p{L}\d]+\d/u
    let mut i = 0;
    while i < chars.len() {
        if chars[i].is_ascii_digit()
            && i + 1 < chars.len()
            && !is_letter(chars[i + 1])
            && !chars[i + 1].is_ascii_digit()
        {
            let mut j = i + 2;
            while j < chars.len() && !is_letter(chars[j]) && !chars[j].is_ascii_digit() {
                j += 1;
            }
            if j < chars.len() && chars[j].is_ascii_digit() {
                return Vec::new();
            }
        }
        i += 1;
    }
    // /[-+−\p{Script=Latin}]\d|\d\p{Script=Latin}/u
    for w in chars.windows(2) {
        let (a, b) = (w[0], w[1]);
        if ((matches!(a, '-' | '+' | '−') || is_latin(a)) && b.is_ascii_digit())
            || (a.is_ascii_digit() && is_latin(b))
        {
            return Vec::new();
        }
    }
    // /\d\s*[百千万億亿兆백천만억]|\d\s*(?:trăm|...)(?!\p{L})/u
    for idx in 0..chars.len() {
        if !chars[idx].is_ascii_digit() {
            continue;
        }
        let mut pos = idx + 1;
        while pos < chars.len() && is_js_whitespace(chars[pos]) {
            pos += 1;
        }
        if pos >= chars.len() {
            continue;
        }
        if matches!(
            chars[pos],
            '百' | '千' | '万' | '億' | '亿' | '兆' | '백' | '천' | '만' | '억'
        ) {
            return Vec::new();
        }
        let rem: String = chars[pos..].iter().collect();
        for scale in [
            "trăm", "nghìn", "ngàn", "triệu", "tỷ", "hundred", "thousand", "million", "billion",
        ] {
            if let Some(after) = rem.strip_prefix(scale) {
                let next_is_letter = after.chars().next().is_some_and(is_letter);
                if !next_is_letter && is_scale_word(scale) {
                    return Vec::new();
                }
            }
        }
    }

    let mut out = Vec::new();
    let mut k = 0;
    let bytes = text.as_bytes();
    while k < bytes.len() {
        if bytes[k].is_ascii_digit() {
            let start = k;
            while k < bytes.len() && bytes[k].is_ascii_digit() {
                k += 1;
            }
            let num = &text[start..k];
            let stripped = num.trim_start_matches('0');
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
    let chars: Vec<char> = source.chars().collect();
    for idx in 0..chars.len() {
        if !chars[idx].is_ascii_digit() {
            continue;
        }
        let mut pos = idx + 1;
        while pos < chars.len() && is_js_whitespace(chars[pos]) {
            pos += 1;
        }
        if pos < chars.len() && matches!(chars[pos], '時' | '时' | '點' | '点' | '시') {
            return true;
        }
    }
    // /\b[ap]m\b/u
    let is_word = |c: char| c.is_ascii_alphanumeric() || c == '_';
    for (idx, _) in source.char_indices() {
        let rest = &source[idx..];
        if (rest.starts_with("am") || rest.starts_with("pm"))
            && source[..idx]
                .chars()
                .next_back()
                .is_none_or(|c| !is_word(c))
            && rest[2..].chars().next().is_none_or(|c| !is_word(c))
        {
            return true;
        }
    }
    false
}

fn changed_number(source: &str, target: &str) -> Option<(String, String)> {
    if !has_ascii_digit(source) || !has_ascii_digit(target) {
        return None;
    }
    let from = dialogue_numbers(source);
    let mut to = dialogue_numbers(target);
    if from.len() != to.len() || from.len() > 8 {
        return None;
    }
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
    if is_hour_hint(source)
        && let (Ok(a), Ok(b)) = (missing.parse::<i128>(), to[0].parse::<i128>())
        && (a - b).abs() == 12
    {
        return None;
    }
    Some((missing, to[0].clone()))
}

struct Term {
    source: String,
    target: String,
    source_key: String,
    target_key: String,
    source_is_cjk: bool,
    target_is_cjk: bool,
}

fn slice_utf16(s: &str, max_units: usize) -> &str {
    let mut units = 0usize;
    for (idx, ch) in s.char_indices() {
        let u = ch.len_utf16();
        if units + u > max_units {
            return &s[..idx];
        }
        units += u;
    }
    s
}

fn split_arrow_parts(row: &str) -> Option<(&str, &str)> {
    // Strip leading bullet `^[-*•]\s+`
    let mut s = trim_js_ws(row);
    let mut stripped_bullet = false;
    if let Some(first) = s.chars().next()
        && matches!(first, '-' | '*' | '•')
    {
        let after = &s[first.len_utf8()..];
        let after_ws = after.trim_start_matches(is_js_whitespace);
        if after_ws.len() < after.len() {
            s = after_ws;
            stripped_bullet = true;
        }
    }
    let _ = stripped_bullet;
    // Find all occurrences of `\s*(?:→|->|=>|=)\s*`
    let mut matches: Vec<(usize, usize)> = Vec::new();
    let mut i = 0;
    while i < s.len() {
        // Consume leading whitespace if an arrow starts right after it
        let mut ws_end = i;
        while ws_end < s.len() {
            let ch = s[ws_end..].chars().next().unwrap();
            if is_js_whitespace(ch) {
                ws_end += ch.len_utf8();
            } else {
                break;
            }
        }
        let rest = &s[ws_end..];
        let op_len = if rest.starts_with('→') {
            '→'.len_utf8()
        } else if rest.starts_with("->") || rest.starts_with("=>") {
            2
        } else if rest.starts_with('=') {
            1
        } else {
            0
        };
        if op_len > 0 {
            let mut end = ws_end + op_len;
            while end < s.len() {
                let ch = s[end..].chars().next().unwrap();
                if is_js_whitespace(ch) {
                    end += ch.len_utf8();
                } else {
                    break;
                }
            }
            matches.push((i, end));
            i = end;
        } else if i < s.len() {
            i += s[i..].chars().next().unwrap().len_utf8();
        }
    }
    if matches.len() != 1 {
        return None;
    }
    let (m_start, m_end) = matches[0];
    Some((trim_js_ws(&s[..m_start]), trim_js_ws(&s[m_end..])))
}

fn contains_term_with_boundaries(haystack: &str, needle: &str, is_cjk_term: bool) -> bool {
    if needle.is_empty() {
        return true;
    }
    let mut start = 0;
    while let Some(pos) = haystack[start..].find(needle) {
        let abs = start + pos;
        let end = abs + needle.len();
        if is_cjk_term {
            return true;
        }
        let before_ok = haystack[..abs]
            .chars()
            .next_back()
            .is_none_or(|c| !is_word_char(c));
        let after_ok = haystack[end..]
            .chars()
            .next()
            .is_none_or(|c| !is_word_char(c));
        if before_ok && after_ok {
            return true;
        }
        start = abs + haystack[abs..].chars().next().map_or(1, char::len_utf8);
    }
    false
}

fn glossary_terms(text: &str) -> Vec<Term> {
    let mut by_source: HashMap<String, Option<Term>> = HashMap::new();
    let sliced = slice_utf16(text, 24_000);
    for row in sliced.split('\n') {
        let row = row.strip_suffix('\r').unwrap_or(row);
        let Some((source, target)) = split_arrow_parts(row) else {
            continue;
        };
        if source.encode_utf16().count() > 80
            || target.encode_utf16().count() > 80
            || !is_label(source)
            || !is_label(target)
        {
            continue;
        }
        let source_key = normalize(source);
        let target_key = normalize(target);
        match by_source.get_mut(&source_key) {
            Some(slot) => {
                if slot.as_ref().is_none_or(|t| t.target_key != target_key) {
                    *slot = None;
                }
            }
            None => {
                by_source.insert(
                    source_key.clone(),
                    Some(Term {
                        source: source.to_string(),
                        target: target.to_string(),
                        source_is_cjk: source.chars().any(is_cjk),
                        target_is_cjk: target_key.chars().any(is_cjk),
                        source_key,
                        target_key,
                    }),
                );
            }
        }
    }
    let mut terms: Vec<Term> = by_source.into_values().flatten().collect();
    terms.sort_by(|a, b| {
        b.source_key
            .encode_utf16()
            .count()
            .cmp(&a.source_key.encode_utf16().count())
    });
    terms.truncate(150);
    terms
}

fn find_source_terms<'a>(source_text: &str, terms: &'a [Term]) -> Vec<&'a Term> {
    let mut matched: Vec<&'a Term> = Vec::new();
    let mut seen: HashSet<&str> = HashSet::new();
    let mut pos = 0usize;
    while pos < source_text.len() {
        let rest = &source_text[pos..];
        let mut hit: Option<&'a Term> = None;
        for term in terms {
            if !rest.starts_with(&term.source_key) {
                continue;
            }
            if !term.source_is_cjk {
                let before_ok = source_text[..pos]
                    .chars()
                    .next_back()
                    .is_none_or(|c| !is_word_char(c));
                let after_ok = rest[term.source_key.len()..]
                    .chars()
                    .next()
                    .is_none_or(|c| !is_word_char(c));
                if !before_ok || !after_ok {
                    continue;
                }
            }
            hit = Some(term);
            break;
        }
        if let Some(term) = hit {
            if seen.insert(term.source_key.as_str()) {
                matched.push(term);
            }
            pos += term.source_key.len().max(1);
        } else {
            pos += rest.chars().next().map_or(1, char::len_utf8);
        }
    }
    matched
}

pub fn check_project_quality(pages: &[QualityPage], glossary: &str) -> QualityReport {
    let terms = glossary_terms(glossary);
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
            let source = trim_js_ws(&entry.ja);
            let target = trim_js_ws(&entry.translation);
            if target.is_empty() {
                if entry.kind == "dialogue" {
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
            let has_letter_space_letter = {
                let mut state = 0u8;
                let mut found = false;
                for ch in source.chars() {
                    match state {
                        0 if is_letter(ch) => state = 1,
                        1 if is_js_whitespace(ch) => state = 2,
                        2 if is_letter(ch) => {
                            found = true;
                            break;
                        }
                        2 if is_js_whitespace(ch) => {}
                        _ => state = if is_letter(ch) { 1 } else { 0 },
                    }
                }
                found
            };
            let unchanged = (source.chars().any(is_cjk) || has_letter_space_letter)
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
                    if !contains_term_with_boundaries(
                        &target_text,
                        &term.target_key,
                        term.target_is_cjk,
                    ) {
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
                && entry.kind == "dialogue"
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
            if !trim_js_ws(text).is_empty() {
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

fn same_entry_content(a: &QualityEntry, b: &QualityEntry) -> bool {
    a.kind == b.kind && a.ja == b.ja && a.translation == b.translation && a.source == b.source
}

pub fn editor_issue_positions(
    entries: &[QualityEntry],
    rendered: &[QualityEntry],
    ref_matches: &[Option<usize>],
    one_based: &[usize],
) -> Vec<usize> {
    let mut positions: Vec<usize> = Vec::new();
    let mut seen: HashSet<usize> = HashSet::new();
    for &position in one_based {
        if position == 0 {
            continue;
        }
        let Some(item) = rendered.get(position - 1) else {
            continue;
        };
        let mut index = ref_matches.get(position - 1).copied().flatten();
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

pub fn has_visible_translation(entries: &[QualityEntry]) -> bool {
    entries
        .iter()
        .any(|entry| entry.visible && !trim_js_ws(&entry.translation).is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(ja: &str, translation: &str) -> QualityEntry {
        QualityEntry {
            id: None,
            kind: "dialogue".to_string(),
            ja: ja.to_string(),
            translation: translation.to_string(),
            source: [20.0, 22.0, 38.0, 48.0],
            visible: true,
            font_role: None,
            outlined_effect: false,
        }
    }

    #[test]
    fn checks_all_pages_and_preserves_hidden_or_sfx() {
        let mut hidden = entry("会いたい", "");
        hidden.visible = false;
        let mut sfx = entry("ドン", "");
        sfx.kind = "free_text".to_string();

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
                        sfx,
                        entry("！？", "!?"),
                        entry("", "A very long English line"),
                        entry("It is me.", "IT IS ME!"),
                        entry("Nagi", "Nagi"),
                    ],
                    unplaced: vec!["Next script line".to_string(), "  ".to_string()],
                    overflow: vec![4, 7],
                    cleanup_skipped: vec![7],
                    layout_pending: false,
                }),
            },
            QualityPage {
                page_index: 1,
                editor: Some(PageQualitySnapshot {
                    entries: vec![entry("またね", "Hẹn gặp lại")],
                    unplaced: vec![],
                    overflow: vec![0],
                    cleanup_skipped: vec![],
                    layout_pending: true,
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
    fn glossary_matches_longest_source_first_with_boundaries() {
        let pages = vec![QualityPage {
            page_index: 4,
            editor: Some(PageQualitySnapshot {
                entries: vec![
                    entry("凪子と話した。", "I spoke to Nagiko."),
                    entry("凪さんだよ。", "That’s Kanagi."),
                    entry("凪と凪が話した。", "Nagi talked to his friend."),
                    entry("玲 is speaking", "Đại   Linh đang nói."),
                    entry("Xưng hô: Mai", "Current pronoun"),
                    entry("曖昧だ", "This is ambiguous"),
                    entry("Sara is arriving", "Sarah is arriving"),
                    entry("Saran is arriving", "Saran is here"),
                ],
                ..Default::default()
            }),
        }];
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
        let report = check_project_quality(&pages, &glossary);
        assert_eq!(report.issues.len(), 2);
        assert_eq!(
            report.issues[0].kind,
            QualityIssueKind::Term {
                source: "凪".to_string(),
                target: "Nagi".to_string()
            }
        );
        assert_eq!(report.issues[0].line_index, Some(1));
        assert_eq!(
            report.issues[1].kind,
            QualityIssueKind::Term {
                source: "Sara".to_string(),
                target: "Sara".to_string()
            }
        );
        assert_eq!(report.issues[1].line_index, Some(6));
    }

    #[test]
    fn numeric_review_and_issue_position_mapping() {
        let pages = vec![QualityPage {
            page_index: 6,
            editor: Some(PageQualitySnapshot {
                entries: vec![
                    entry("待って", "Chờ đã"),
                    entry("あと１２分！", "Còn ２１ phút!"),
                    entry("３人で２日間", "2 days for 3 people"),
                    entry("3人で3日間", "4 days for 3 people"),
                    entry("午後３時", "Lúc 15 giờ"),
                    entry("１，２００円です", "Giá 1.200 yên"),
                ],
                ..Default::default()
            }),
        }];
        let report = check_project_quality(&pages, "");
        assert_eq!(report.issues.len(), 2);
        assert_eq!(
            report.issues[0].kind,
            QualityIssueKind::Number {
                source: "12".to_string(),
                target: "21".to_string()
            }
        );
        assert_eq!(report.issues[1].line_index, Some(3));
        assert_eq!(
            report.issues[1].kind,
            QualityIssueKind::Number {
                source: "3".to_string(),
                target: "4".to_string()
            }
        );

        let mut stable = entry("雪", "Snow");
        stable.id = Some("snow".to_string());
        let legacy = entry("水", "Water");
        let a = entry("文", "Text");
        let b = a.clone();
        let entries = vec![legacy.clone(), stable.clone(), a.clone(), b.clone()];
        let rendered = vec![stable, entry("", "An added effect"), legacy, b, a];
        let refs = vec![Some(1), None, None, None, Some(2)];
        assert_eq!(
            editor_issue_positions(&entries, &rendered, &refs, &[1, 2, 3, 4, 5, 0, 6, 1]),
            vec![1, 0, 2]
        );
    }
}
