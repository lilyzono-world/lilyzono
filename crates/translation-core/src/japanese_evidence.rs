use lilyzono_unicode::{
    is_decimal_digit, is_han, is_hiragana, is_katakana, is_punct, is_symbol, js_is_whitespace, nfkc,
};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DialogueKind {
    Dialogue,
    FreeText,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OcrEvidenceRead {
    pub text: String,
    pub confidence: f64,
}

fn has_kana(s: &str) -> bool {
    s.chars().any(|c| is_hiragana(c) || is_katakana(c))
}

fn is_japanese_text_char(c: char) -> bool {
    is_han(c) || is_hiragana(c) || is_katakana(c) || matches!(c, '々' | '〆' | 'ー')
}

fn is_han_only(s: &str) -> bool {
    !s.is_empty() && s.chars().all(|c| is_han(c) || c == '々')
}

fn is_kana_run(s: &str) -> bool {
    let chars: Vec<char> = s.chars().collect();
    let mut i = 0usize;
    while i < chars.len() && matches!(chars[i], '\u{30A1}'..='\u{30FA}') {
        i += 1;
    }
    if !(2..=6).contains(&i) {
        return false;
    }
    chars[i..].iter().all(|&c| c == 'ー')
}

fn is_katakana_count_char(c: char) -> bool {
    matches!(c, '\u{30A1}'..='\u{30FA}')
}

fn has_three_katakana(s: &str) -> bool {
    let mut run = 0usize;
    for c in s.chars() {
        if is_katakana_count_char(c) {
            run += 1;
            if run >= 3 {
                return true;
            }
        } else {
            run = 0;
        }
    }
    false
}

fn has_two_katakana(s: &str) -> bool {
    let mut run = 0usize;
    for c in s.chars() {
        if is_katakana_count_char(c) {
            run += 1;
            if run >= 2 {
                return true;
            }
        } else {
            run = 0;
        }
    }
    false
}

fn reading(text: &str, kind: DialogueKind) -> String {
    let normalized: String = nfkc(text)
        .chars()
        .filter(|&c| !is_punct(c) && !js_is_whitespace(c) && !matches!(c, '〜' | '~' | '♪' | '♡'))
        .collect();
    let content = if kind == DialogueKind::Dialogue {
        let mut chars: Vec<char> = normalized
            .chars()
            .filter(|&c| !is_decimal_digit(c))
            .collect();
        if chars.len() >= 5
            && chars[chars.len() - 1].is_ascii_uppercase()
            && chars[chars.len() - 5..chars.len() - 1]
                .iter()
                .all(|&c| is_hiragana(c) || is_katakana(c))
        {
            chars.pop();
        }
        chars.into_iter().collect::<String>()
    } else {
        normalized
    };
    if content.is_empty() || !content.chars().all(is_japanese_text_char) {
        return String::new();
    }
    let mapped: Vec<char> = content
        .chars()
        .map(|c| {
            if matches!(c, '\u{3041}'..='\u{3096}') {
                char::from_u32(c as u32 + 0x60).unwrap_or(c)
            } else {
                c
            }
        })
        .collect();
    let mut out = String::with_capacity(content.len());
    let mut prev: Option<char> = None;
    let mut run = 0usize;
    for c in mapped {
        if is_katakana_count_char(c) {
            if prev == Some(c) {
                run += 1;
                if run <= 2 {
                    out.push(c);
                }
            } else {
                prev = Some(c);
                run = 1;
                out.push(c);
            }
        } else {
            prev = None;
            run = 0;
            out.push(c);
        }
    }
    out
}

fn balloon_punctuation(text: &str) -> String {
    let mut value = String::new();
    for c in nfkc(text).chars() {
        if js_is_whitespace(c) {
            continue;
        }
        match c {
            '⋯' | '⋮' => value.push_str("..."),
            '・' => value.push('.'),
            _ => value.push(c),
        }
    }
    let bytes = value.as_bytes();
    let valid_dots = {
        let dots = bytes.iter().take_while(|&&b| b == b'.').count();
        dots >= 2 && bytes[dots..].iter().all(|&b| b == b'!' || b == b'?')
    };
    let valid_bangs =
        (1..=4).contains(&bytes.len()) && bytes.iter().all(|&b| b == b'!' || b == b'?');
    if !valid_dots && !valid_bangs {
        return String::new();
    }
    let mut out = String::with_capacity(value.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'.' {
            let mut j = i + 1;
            while j < bytes.len() && bytes[j] == b'.' {
                j += 1;
            }
            if j - i >= 2 {
                out.push('…');
            } else {
                out.push('.');
            }
            i = j;
        } else {
            out.push(bytes[i] as char);
            i += 1;
        }
    }
    out
}

fn shared_pairs(a: &str, b: &str) -> usize {
    let au: Vec<u16> = a.encode_utf16().collect();
    let bu: Vec<u16> = b.encode_utf16().collect();
    let mut pairs: HashMap<(u16, u16), usize> = HashMap::new();
    for i in 1..au.len() {
        *pairs.entry((au[i - 1], au[i])).or_insert(0) += 1;
    }
    let mut count = 0usize;
    for i in 1..bu.len() {
        let pair = (bu[i - 1], bu[i]);
        if let Some(available) = pairs.get_mut(&pair)
            && *available > 0
        {
            *available -= 1;
            count += 1;
        }
    }
    count
}

fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

pub fn corroborated_japanese_phrase(reads: &[OcrEvidenceRead]) -> bool {
    let phrases: Vec<(String, f64)> = reads
        .iter()
        .filter_map(|r| {
            let value = reading(&r.text, DialogueKind::Dialogue);
            (r.confidence >= 0.59 && utf16_len(&value) >= 6 && has_kana(&value))
                .then_some((value, r.confidence))
        })
        .collect();
    phrases.iter().enumerate().any(|(index, (a, confidence))| {
        phrases[index + 1..].iter().any(|(b, other)| {
            if confidence.max(*other) < 0.73 {
                return false;
            }
            let shared = shared_pairs(a, b);
            shared >= 3 && (shared as f64) >= 0.42 * ((utf16_len(a).max(utf16_len(b)) - 1) as f64)
        })
    })
}

pub fn corroborated_japanese_block(reads: &[OcrEvidenceRead], score: f64) -> bool {
    let strong_count = reads
        .iter()
        .filter(|r| {
            let value = reading(&r.text, DialogueKind::Dialogue);
            r.confidence >= 0.55
                && utf16_len(&value) >= 6
                && value.chars().filter(|&c| is_katakana_count_char(c)).count() >= 3
        })
        .count();
    if score >= 0.80 && strong_count >= 2 {
        return true;
    }
    if score < 0.32 {
        return false;
    }
    let readings: Vec<(String, f64)> = reads
        .iter()
        .filter(|r| r.confidence >= 0.28 && has_three_katakana(&nfkc(&r.text)))
        .map(|r| (reading(&r.text, DialogueKind::FreeText), r.confidence))
        .filter(|(text, _)| is_kana_run(text))
        .collect();
    readings
        .iter()
        .enumerate()
        .any(|(index, (a_text, a_conf))| {
            let a_prefix: String = a_text.chars().take(2).collect();
            readings[index + 1..].iter().any(|(b_text, b_conf)| {
                let b_prefix: String = b_text.chars().take(2).collect();
                a_conf.max(*b_conf) >= 0.36
                    && a_prefix == b_prefix
                    && shared_pairs(a_text, b_text) >= 2
            })
        })
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneJapaneseOptions {
    #[serde(default)]
    pub japanese_page: bool,
    #[serde(default)]
    pub support: f64,
    #[serde(default)]
    pub matched: bool,
    #[serde(default)]
    pub isolated_effect: bool,
    #[serde(default)]
    pub sfx: bool,
}

pub fn confirmed_scene_japanese(reads: &[OcrEvidenceRead], opts: SceneJapaneseOptions) -> bool {
    struct Candidate {
        content: String,
        confidence: f64,
        length: usize,
        extended: bool,
    }
    let candidates: Vec<Candidate> = reads
        .iter()
        .filter_map(|r| {
            let full = reading(&r.text, DialogueKind::FreeText);
            let value = full.trim_start_matches('ー');
            let stripped = value.trim_end_matches(['ッ', 'ー']);
            let content = if stripped.is_empty() { value } else { stripped };
            if content.is_empty() {
                None
            } else {
                Some(Candidate {
                    content: content.to_string(),
                    confidence: r.confidence,
                    length: utf16_len(value),
                    extended: r
                        .text
                        .chars()
                        .any(|c| matches!(c, '〜' | '～' | '~' | 'ー')),
                })
            }
        })
        .collect();

    for (index, a) in candidates.iter().enumerate() {
        for b in &candidates[index + 1..] {
            let weak = a.confidence.min(b.confidence);
            let strong = a.confidence.max(b.confidence);
            if a.content == b.content
                && opts.japanese_page
                && is_han_only(&a.content)
                && weak
                    >= if utf16_len(&a.content) > 1 {
                        0.87
                    } else {
                        0.97
                    }
            {
                return true;
            }
            if !has_kana(&a.content) || !has_kana(&b.content) {
                continue;
            }
            if a.content == b.content {
                if a.length.min(b.length) > 1 && weak >= 0.61 && strong >= 0.69 {
                    return true;
                }
                if (opts.support >= 0.55 || (opts.matched && opts.support >= 0.29))
                    && weak >= 0.88
                    && strong >= 0.95
                {
                    return true;
                }
                if a.extended
                    && b.extended
                    && (opts.support >= 0.42 || (opts.matched && opts.support >= 0.31))
                    && weak >= 0.74
                {
                    return true;
                }
                if opts.matched
                    && opts.isolated_effect
                    && opts.support >= 0.60
                    && a.length.min(b.length) > 1
                    && weak >= 0.51
                    && strong >= 0.67
                {
                    return true;
                }
                if opts.japanese_page
                    && opts.matched
                    && opts.isolated_effect
                    && opts.support >= 0.29
                    && weak >= 0.60
                    && strong >= 0.66
                {
                    return true;
                }
                if opts.japanese_page
                    && opts.matched
                    && opts.sfx
                    && opts.support >= 0.75
                    && a.length.min(b.length) >= 2
                    && weak >= 0.30
                    && strong >= 0.40
                {
                    return true;
                }
            }
            let a_len = utf16_len(&a.content);
            let b_len = utf16_len(&b.content);
            if a_len >= 7 && b_len >= 7 && weak >= 0.52 && strong >= 0.62 {
                let shared = shared_pairs(&a.content, &b.content);
                if shared >= 5 && (shared as f64) >= 0.34 * ((a_len.max(b_len) - 1) as f64) {
                    return true;
                }
            }
        }
    }

    if opts.japanese_page && opts.matched && opts.support >= 0.42 && candidates.len() >= 3 {
        let first = &candidates[0];
        if utf16_len(&first.content) == 1
            && has_kana(&first.content)
            && candidates.iter().all(|c| c.content == first.content)
            && candidates.iter().filter(|c| c.confidence >= 0.50).count() >= 2
            && candidates.iter().any(|c| c.confidence >= 0.75)
        {
            return true;
        }
    }

    opts.japanese_page
        && opts.matched
        && opts.support >= 0.45
        && candidates.iter().any(|c| {
            let chars: Vec<char> = c.content.chars().collect();
            c.confidence >= 0.60
                && chars.len() >= 4
                && chars.iter().all(|&ch| is_katakana_count_char(ch))
                && chars[0..2] == chars[2..4]
        })
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfirmedJapaneseOptions {
    #[serde(default)]
    pub separated: bool,
    #[serde(default)]
    pub japanese_page: bool,
    #[serde(default)]
    pub detected: bool,
    #[serde(default)]
    pub in_balloon: bool,
}

pub fn confirmed_japanese(
    reads: &[OcrEvidenceRead],
    kind: DialogueKind,
    opts: ConfirmedJapaneseOptions,
) -> bool {
    if kind == DialogueKind::Dialogue && opts.japanese_page && opts.in_balloon {
        let punctuation: Vec<String> = reads
            .iter()
            .filter(|r| r.confidence >= 0.85)
            .map(|r| balloon_punctuation(&r.text))
            .filter(|s| !s.is_empty())
            .collect();
        let unique: HashSet<&str> = punctuation.iter().map(String::as_str).collect();
        if unique.len() < punctuation.len() {
            return true;
        }
    }

    struct Candidate {
        text: String,
        confidence: f64,
        katakana: bool,
    }
    let candidates: Vec<Candidate> = reads
        .iter()
        .map(|r| Candidate {
            text: reading(&r.text, kind),
            confidence: r.confidence,
            katakana: has_two_katakana(&nfkc(&r.text)),
        })
        .collect();

    let separated_evidence = opts.separated
        && candidates.len() == 3
        && candidates.iter().all(|c| is_kana_run(&c.text))
        && candidates.iter().any(|c| c.confidence >= 0.50);

    for (index, a) in candidates.iter().enumerate() {
        if a.text.is_empty() {
            continue;
        }
        for b in &candidates[index + 1..] {
            if b.text.is_empty() {
                continue;
            }
            let weakest = a.confidence.min(b.confidence);
            let strongest = a.confidence.max(b.confidence);
            let a_len = utf16_len(&a.text);
            let b_len = utf16_len(&b.text);
            if opts.japanese_page
                && a.text == b.text
                && is_han_only(&a.text)
                && (weakest >= if a_len == 1 { 0.97 } else { 0.90 }
                    || (opts.detected && a_len > 1 && weakest >= 0.80 && strongest >= 0.94))
            {
                return true;
            }
            let a_core = a.text.trim_end_matches(['ッ', 'ー']);
            let b_core = b.text.trim_end_matches(['ッ', 'ー']);
            if !has_kana(a_core) || !has_kana(b_core) {
                continue;
            }
            if kind == DialogueKind::Dialogue && a_core == b_core && weakest >= 0.55 {
                return true;
            }
            if kind != DialogueKind::FreeText {
                continue;
            }
            if a_core == b_core
                && if a_len.min(b_len) == 1 {
                    weakest >= 0.90
                } else {
                    weakest >= 0.46 && strongest >= 0.80
                }
            {
                return true;
            }
            if weakest >= 0.46 && strongest >= 0.90 && is_kana_run(&a.text) && is_kana_run(&b.text)
            {
                return true;
            }
            let a_prefix: String = a.text.chars().take(2).collect();
            let b_prefix: String = b.text.chars().take(2).collect();
            if opts.detected
                && opts.japanese_page
                && weakest >= 0.64
                && strongest >= 0.72
                && is_kana_run(&a.text)
                && is_kana_run(&b.text)
                && a_prefix == b_prefix
            {
                return true;
            }
            if separated_evidence
                && a.katakana
                && b.katakana
                && weakest >= 0.25
                && strongest >= 0.40
                && a_prefix == b_prefix
            {
                return true;
            }
        }
    }

    kind == DialogueKind::FreeText
        && opts.detected
        && opts.japanese_page
        && candidates.iter().any(|c| {
            let chars: Vec<char> = c.text.chars().collect();
            (2..=4).contains(&chars.len())
                && *chars.last().unwrap() == 'ッ'
                && chars[..chars.len() - 1]
                    .iter()
                    .all(|&ch| is_katakana_count_char(ch))
                && chars[..chars.len() - 1]
                    .iter()
                    .any(|&ch| is_hiragana(ch) || is_katakana(ch))
                && c.confidence >= 0.82
        })
}

pub fn corroborated_outlined_japanese(
    reads: &[OcrEvidenceRead],
    isolated: &OcrEvidenceRead,
    contrast: &OcrEvidenceRead,
) -> bool {
    if isolated.confidence == 0.0 || isolated.confidence.is_nan() {
        return false;
    }
    let text = reading(&contrast.text, DialogueKind::FreeText);
    if is_kana_run(&text)
        && has_kana(text.trim_end_matches(['ッ', 'ー']))
        && contrast.confidence >= 0.52
    {
        return true;
    }
    let candidates: Vec<String> = reads
        .iter()
        .chain(std::iter::once(isolated))
        .filter(|r| r.confidence >= 0.46)
        .map(|r| reading(&r.text, DialogueKind::FreeText))
        .filter(|value| is_kana_run(value) && has_kana(value.trim_end_matches(['ッ', 'ー'])))
        .collect();
    let unique: HashSet<&str> = candidates.iter().map(String::as_str).collect();
    unique.len() < candidates.len()
}

pub fn confirmed_white_japanese(reads: &[OcrEvidenceRead]) -> bool {
    let candidates: Vec<Vec<char>> = reads
        .iter()
        .filter(|r| {
            r.confidence >= 0.40
                && !r
                    .text
                    .chars()
                    .any(|c| c.is_ascii_alphanumeric() || matches!(c, '\u{4e00}'..='\u{9faf}'))
        })
        .map(|r| {
            r.text
                .chars()
                .filter(|&c| !is_punct(c) && !is_symbol(c) && !js_is_whitespace(c))
                .collect::<Vec<char>>()
        })
        .filter(|chars| {
            chars.len() >= 3
                && chars
                    .iter()
                    .all(|&c| matches!(c, '\u{3041}'..='\u{3096}' | '\u{30A1}'..='\u{30FA}' | 'ー'))
                && chars.iter().collect::<HashSet<_>>().len() >= 3
        })
        .collect();

    if candidates.len() < 3 {
        return false;
    }
    candidates.iter().enumerate().any(|(i, a)| {
        candidates[i + 1..]
            .iter()
            .any(|b| a.windows(3).any(|tri| b.windows(3).any(|win| win == tri)))
    })
}

pub fn numeric_caption_evidence(reads: &[OcrEvidenceRead]) -> bool {
    let candidates: Vec<(Vec<String>, f64)> = reads
        .iter()
        .filter_map(|r| {
            if r.confidence < 0.35 {
                return None;
            }
            let value = nfkc(&r.text);
            let mut digits = Vec::new();
            let mut cur = String::new();
            let mut letters = 0usize;
            for c in value.chars() {
                if c.is_ascii_digit() {
                    cur.push(c);
                } else if !cur.is_empty() {
                    digits.push(std::mem::take(&mut cur));
                }
                if is_han(c) || is_hiragana(c) || is_katakana(c) {
                    letters += 1;
                }
            }
            if !cur.is_empty() {
                digits.push(cur);
            }
            (!digits.is_empty() && letters >= 4).then_some((digits, r.confidence))
        })
        .collect();

    candidates
        .iter()
        .enumerate()
        .any(|(index, (a_digits, a_conf))| {
            candidates[index + 1..].iter().any(|(b_digits, b_conf)| {
                a_conf.max(*b_conf) >= 0.60 && a_digits.iter().any(|v| b_digits.contains(v))
            })
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(text: &str, confidence: f64) -> OcrEvidenceRead {
        OcrEvidenceRead {
            text: text.to_string(),
            confidence,
        }
    }

    #[test]
    fn confirmed_japanese_cases() {
        assert!(confirmed_japanese(
            &[read("ドキッ…", 0.95), read("どき", 0.95)],
            DialogueKind::FreeText,
            Default::default()
        ));
        assert!(confirmed_japanese(
            &[read("ドキ", 0.94), read("だぞ", 0.48)],
            DialogueKind::FreeText,
            Default::default()
        ));
        assert!(!confirmed_japanese(
            &[read("ドキ", 0.79), read("だぞ", 0.48)],
            DialogueKind::FreeText,
            Default::default()
        ));
        assert!(confirmed_japanese(
            &[read("ギュ", 0.84), read("ギュ", 0.48)],
            DialogueKind::FreeText,
            Default::default()
        ));
        assert!(!confirmed_japanese(
            &[read("ギュ", 0.65), read("ギュ", 0.48)],
            DialogueKind::FreeText,
            Default::default()
        ));
        assert!(!confirmed_japanese(
            &[read("51", 0.95), read("51", 0.95)],
            DialogueKind::FreeText,
            Default::default()
        ));
        assert!(!confirmed_japanese(
            &[read("...", 0.95), read("...", 0.95)],
            DialogueKind::Dialogue,
            Default::default()
        ));
        assert!(!confirmed_japanese(
            &[read("東京", 0.95), read("東京", 0.95)],
            DialogueKind::FreeText,
            Default::default()
        ));
        assert!(confirmed_japanese(
            &[read("女子", 0.95), read("女子", 0.95)],
            DialogueKind::Dialogue,
            ConfirmedJapaneseOptions {
                japanese_page: true,
                ..Default::default()
            }
        ));
        assert!(!confirmed_japanese(
            &[read("女子", 0.88), read("女子", 0.95)],
            DialogueKind::Dialogue,
            ConfirmedJapaneseOptions {
                japanese_page: true,
                ..Default::default()
            }
        ));
        assert!(confirmed_japanese(
            &[read("3人ですね", 0.95), read("3人ですね。", 0.95)],
            DialogueKind::Dialogue,
            Default::default()
        ));
        assert!(confirmed_japanese(
            &[read("ばっ", 0.69), read("ばっ", 0.84)],
            DialogueKind::FreeText,
            Default::default()
        ));
        assert!(confirmed_japanese(
            &[read("ピッ", 0.83), read("!?", 0.95)],
            DialogueKind::FreeText,
            ConfirmedJapaneseOptions {
                japanese_page: true,
                detected: true,
                ..Default::default()
            }
        ));
        let separated = [
            read("バサー", 0.27),
            read("バサバ", 0.43),
            read("じゃあ", 0.56),
        ];
        assert!(!confirmed_japanese(
            &separated,
            DialogueKind::FreeText,
            Default::default()
        ));
        assert!(confirmed_japanese(
            &separated,
            DialogueKind::FreeText,
            ConfirmedJapaneseOptions {
                separated: true,
                ..Default::default()
            }
        ));
        assert!(!confirmed_japanese(
            &[
                read("もしかして", 0.36),
                read("......", 0.78),
                read("私はすごい", 0.44),
            ],
            DialogueKind::FreeText,
            Default::default()
        ));
        assert!(!corroborated_outlined_japanese(
            &[read("!!", 0.72)],
            &read("", 0.0),
            &read("いや", 0.60)
        ));
        assert!(corroborated_outlined_japanese(
            &[read("!!", 0.72)],
            &read("!!?", 0.60),
            &read("いや", 0.60)
        ));
        assert!(!corroborated_outlined_japanese(
            &[read("!!", 0.72)],
            &read("!!?", 0.60),
            &read("!!", 0.89)
        ));
    }

    #[test]
    fn punctuation_phrase_block_scene_white_numeric() {
        let punct = [read("......!", 0.97), read("⋮！", 0.96)];
        assert!(confirmed_japanese(
            &punct,
            DialogueKind::Dialogue,
            ConfirmedJapaneseOptions {
                japanese_page: true,
                in_balloon: true,
                ..Default::default()
            }
        ));
        assert!(!confirmed_japanese(
            &punct,
            DialogueKind::Dialogue,
            ConfirmedJapaneseOptions {
                japanese_page: true,
                in_balloon: false,
                ..Default::default()
            }
        ));

        let a = read("今の私の態度絶対よくなかったよ", 0.87);
        let b = read("今の私の態度絶対良くなかったよ", 0.87);
        assert!(corroborated_japanese_phrase(&[a.clone(), b.clone()]));
        assert!(!corroborated_japanese_phrase(&[
            a.clone(),
            read(&b.text, 0.43)
        ]));
        assert!(!corroborated_japanese_phrase(&[
            read("それは、", 0.87),
            read("それは。", 0.87)
        ]));
        assert!(!corroborated_japanese_phrase(&[
            a,
            read("それは私の番ですから", 0.87)
        ]));
        assert!(!corroborated_japanese_phrase(&[
            read("原創漫畫人物登場", 0.87),
            read("原創漫畫人物登場", 0.87)
        ]));

        let stylized = [read("パチポイ", 0.38), read("パチャポイ", 0.30)];
        assert!(corroborated_japanese_block(&stylized, 0.37));
        assert!(!corroborated_japanese_block(&stylized, 0.27));
        assert!(!corroborated_japanese_block(
            &[read("それは", 0.4), read("それは", 0.4)],
            0.77
        ));

        let repeated = [read("ぬくぬく…", 0.63), read("あああ", 0.49)];
        assert!(confirmed_scene_japanese(
            &repeated,
            SceneJapaneseOptions {
                japanese_page: true,
                support: 0.57,
                matched: true,
                ..Default::default()
            }
        ));
        assert!(!confirmed_scene_japanese(
            &repeated,
            SceneJapaneseOptions {
                japanese_page: true,
                support: 0.57,
                ..Default::default()
            }
        ));
        assert!(confirmed_scene_japanese(
            &[read("ガチャ", 0.97), read("ーガチャッ", 0.95)],
            Default::default()
        ));
        assert!(!confirmed_scene_japanese(
            &[read("bin", 0.97), read("bin", 0.95)],
            SceneJapaneseOptions {
                japanese_page: true,
                support: 0.80,
                ..Default::default()
            }
        ));
        assert!(!confirmed_scene_japanese(
            &[read("漢字", 0.97), read("漢字", 0.96)],
            Default::default()
        ));

        assert!(confirmed_white_japanese(&[
            read("やっぱりそれは", 0.55),
            read("ああ、それは", 0.55),
            read("きゃあっ", 0.55)
        ]));
        assert!(!confirmed_white_japanese(&[
            read("あああ", 0.55),
            read("あああ", 0.55),
            read("あああ", 0.55)
        ]));
        assert!(!confirmed_white_japanese(&[
            read("あいう", 0.55),
            read("かきく", 0.55),
            read("さしす", 0.55)
        ]));

        assert!(numeric_caption_evidence(&[
            read("３周年イベントまであと７日", 0.6),
            read("3周年イベントまであと7日", 0.6)
        ]));
        assert!(!numeric_caption_evidence(&[read(
            "3周年イベントまであと7日",
            0.6
        )]));
        assert!(numeric_caption_evidence(&[
            read("3周年イベントあと2日(", 0.73),
            read("3間年代にあと二日(", 0.46)
        ]));
        assert!(!numeric_caption_evidence(&[
            read("3周年イベント", 0.4),
            read("3周年イベント", 0.4)
        ]));
        assert!(!numeric_caption_evidence(&[
            read("3周年イベント", 0.6),
            read("4周年イベント", 0.6)
        ]));
        assert!(!numeric_caption_evidence(&[
            read("1234", 0.6),
            read("1234", 0.6)
        ]));
    }
}
