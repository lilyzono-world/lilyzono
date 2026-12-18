//! The JavaScript string rules the reader's stored names and searches were built with.

use std::borrow::Cow;

use serde::de::DeserializeOwned;
use unicode_normalization::UnicodeNormalization;

/// ECMAScript white space, as in `\s` and `String.prototype.trim`. Unlike Rust's
/// `char::is_whitespace` it includes U+FEFF and leaves out U+0085.
#[inline]
pub fn is_js_whitespace(ch: char) -> bool {
    matches!(
        ch,
        '\t' | '\n' | '\u{000B}' | '\u{000C}' | '\r' | ' ' | '\u{00A0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200A}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202F}'
                | '\u{205F}'
                | '\u{3000}'
                | '\u{FEFF}'
    )
}

/// `String.prototype.trim`.
pub fn js_trim(text: &str) -> &str {
    text.trim_matches(is_js_whitespace)
}

/// `text.trim().replace(/\s+/g, ' ')`.
pub fn collapse_whitespace(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for word in text.split(is_js_whitespace).filter(|w| !w.is_empty()) {
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(word);
    }
    out
}

/// `slice(0, max_units)`, except that it never keeps half of a surrogate pair.
pub fn utf16_slice(s: &str, max_units: usize) -> String {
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

/// `normalize('NFD').replace(/[\u0300-\u036f]/g, '')`.
pub fn strip_marks(text: &str) -> String {
    text.nfd()
        .filter(|c| !('\u{0300}'..='\u{036F}').contains(c))
        .collect()
}

pub fn nfc(text: &str) -> String {
    text.nfc().collect()
}

/// Lowercase without diacritics, with `đ` as `d`. The whole string is lowercased at once:
/// a capital sigma at the end of a word becomes `ς`, which per-character lowercasing misses.
pub fn fold_vi_lowercase(input: &str) -> String {
    strip_marks(&input.to_lowercase()).replace('đ', "d")
}

/// Parses JSON written by the browser. `JSON.stringify` writes half of a surrogate pair as an
/// escape (names used to be cut at a UTF-16 length, so one can be stored), which serde rejects.
/// Such a half becomes U+FFFD, so that one damaged name does not lose the whole library.
pub fn parse_json<T: DeserializeOwned>(raw: &str) -> Option<T> {
    serde_json::from_str(raw).ok().or_else(|| {
        let repaired = replace_lone_surrogates(raw);
        matches!(repaired, Cow::Owned(_))
            .then(|| serde_json::from_str(&repaired).ok())
            .flatten()
    })
}

fn replace_lone_surrogates(raw: &str) -> Cow<'_, str> {
    let bytes = raw.as_bytes();
    let unit = |at: usize| -> Option<u32> {
        let digits = bytes.get(at..at + 6)?;
        (digits[0] == b'\\' && digits[1] == b'u' && digits[2..].iter().all(u8::is_ascii_hexdigit))
            .then(|| u32::from_str_radix(&raw[at + 2..at + 6], 16).ok())
            .flatten()
    };
    let mut lone = Vec::new();
    let mut at = 0;
    while at < bytes.len() {
        if bytes[at] != b'\\' {
            at += 1;
            continue;
        }
        match unit(at) {
            Some(0xD800..=0xDBFF) if matches!(unit(at + 6), Some(0xDC00..=0xDFFF)) => at += 12,
            Some(0xD800..=0xDFFF) => {
                lone.push(at);
                at += 6;
            }
            _ => at += 2,
        }
    }
    if lone.is_empty() {
        return Cow::Borrowed(raw);
    }
    let mut out = raw.to_string();
    for at in lone {
        out.replace_range(at..at + 6, "\\ufffd");
    }
    Cow::Owned(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folds_vietnamese_diacritics_and_d_stroke() {
        assert_eq!(fold_vi_lowercase("Pháp Sư Tiễn Táng"), "phap su tien tang");
        assert_eq!(fold_vi_lowercase("Đảo Hải Tặc đĐ"), "dao hai tac dd");
        assert_eq!(fold_vi_lowercase("e\u{0301}A\u{0302}"), "ea");
        assert_eq!(fold_vi_lowercase("ΑΣ"), "ας");
    }

    #[test]
    fn trims_like_javascript() {
        assert_eq!(js_trim("\u{FEFF} a\u{85}\u{3000}"), "a\u{85}");
        assert_eq!(collapse_whitespace("\u{FEFF}a \t b\u{A0}"), "a b");
    }

    #[test]
    fn keeps_the_rest_when_one_name_has_half_an_emoji() {
        let parse = |raw: &str| parse_json::<Vec<String>>(raw);
        assert_eq!(
            parse(r#"["a\ud83d","\ud83d\udc4d","\\ud83d"]"#),
            Some(vec!["a\u{FFFD}".into(), "👍".into(), r"\ud83d".into()])
        );
        assert_eq!(parse(r#"["a""#), None);
    }
}
