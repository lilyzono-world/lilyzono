//! Checking whether OCR readings across views confirm Japanese lettering.
//!
//! Ported from `frontend/translation/japanese-evidence.ts`. Strings follow
//! JavaScript's NFKC normalization, `\s` whitespace and UTF-16 code-unit
//! lengths and slices so thresholds on `.length` and `.slice(...)` behave the
//! same even when supplementary-plane characters appear.

use icu_normalizer::ComposingNormalizerBorrowed;
use icu_properties::CodePointMapData;
use icu_properties::props::{GeneralCategory, GeneralCategoryGroup, Script};
use std::collections::{HashMap, HashSet};

/// Which kind of text region is being checked.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TextKind {
    Dialogue,
    FreeText,
    Other,
}

/// One OCR reading of a crop and its confidence.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Read<'a> {
    pub text: &'a str,
    pub confidence: f64,
}

impl<'a> Read<'a> {
    pub const fn new(text: &'a str, confidence: f64) -> Self {
        Self { text, confidence }
    }
}

/// Context for `confirmed_scene_japanese`.
#[derive(Clone, Copy, Debug, Default)]
pub struct SceneOptions {
    pub japanese_page: bool,
    pub support: f64,
    pub matched: bool,
    pub isolated_effect: bool,
    pub sfx: bool,
}

/// Context for `confirmed_japanese`.
#[derive(Clone, Copy, Debug, Default)]
pub struct ConfirmOptions {
    pub separated: bool,
    pub japanese_page: bool,
    pub detected: bool,
    pub in_balloon: bool,
}

fn nfkc(text: &str) -> String {
    ComposingNormalizerBorrowed::new_nfkc()
        .normalize(text)
        .into_owned()
}

fn script(ch: char) -> Script {
    CodePointMapData::<Script>::new().get(ch)
}

fn category(ch: char) -> GeneralCategory {
    CodePointMapData::<GeneralCategory>::new().get(ch)
}

/// JavaScript's `\s`: includes U+FEFF and excludes U+0085.
fn js_space(ch: char) -> bool {
    ch == '\u{feff}' || (ch.is_whitespace() && ch != '\u{85}')
}

fn is_kana_script(ch: char) -> bool {
    matches!(script(ch), Script::Hiragana | Script::Katakana)
}

fn is_japanese_letter(ch: char) -> bool {
    matches!(
        script(ch),
        Script::Han | Script::Hiragana | Script::Katakana
    )
}

fn is_japanese_text_char(ch: char) -> bool {
    is_japanese_letter(ch) || matches!(ch, '々' | '〆' | 'ー')
}

fn is_han_only_char(ch: char) -> bool {
    script(ch) == Script::Han || ch == '々'
}

fn is_hiragana_range(ch: char) -> bool {
    ('\u{3041}'..='\u{3096}').contains(&ch)
}

fn is_katakana_range(ch: char) -> bool {
    ('\u{30a1}'..='\u{30fa}').contains(&ch)
}

/// Matches `/^[ァ-ヺ]{2,6}ー*$/u` on UTF-16 code units.
fn is_kana_run_u16(units: &[u16]) -> bool {
    let kata = units
        .iter()
        .take_while(|&&u| (0x30a1..=0x30fa).contains(&u))
        .count();
    (2..=6).contains(&kata) && units[kata..].iter().all(|&u| u == 0x30fc)
}

fn has_katakana_run(text: &str, needed: usize) -> bool {
    let mut run = 0usize;
    for ch in text.chars() {
        if is_katakana_range(ch) {
            run += 1;
            if run >= needed {
                return true;
            }
        } else {
            run = 0;
        }
    }
    false
}

/// `Math.min(a, b)` propagating NaN as JavaScript does.
pub(crate) fn js_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else {
        a.min(b)
    }
}

/// `Math.max(a, b)` propagating NaN as JavaScript does.
pub(crate) fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else {
        a.max(b)
    }
}

fn utf16(text: &str) -> Vec<u16> {
    text.encode_utf16().collect()
}

fn reading_str(text: &str, kind: TextKind) -> String {
    let normalized: String = nfkc(text)
        .chars()
        .filter(|&ch| {
            let gc = category(ch);
            !GeneralCategoryGroup::Punctuation.contains(gc)
                && !GeneralCategoryGroup::Separator.contains(gc)
                && !js_space(ch)
                && !matches!(ch, '〜' | '~' | '♪' | '♡')
        })
        .collect();
    let mut chars: Vec<char> = if kind == TextKind::Dialogue {
        let mut without_digits: Vec<char> = normalized
            .chars()
            .filter(|&ch| category(ch) != GeneralCategory::DecimalNumber)
            .collect();
        let len = without_digits.len();
        if len >= 5
            && without_digits[len - 1].is_ascii_uppercase()
            && without_digits[len - 5..len - 1]
                .iter()
                .all(|&ch| is_kana_script(ch))
        {
            without_digits.pop();
        }
        without_digits
    } else {
        normalized.chars().collect()
    };
    if chars.is_empty() || !chars.iter().all(|&ch| is_japanese_text_char(ch)) {
        return String::new();
    }
    for ch in &mut chars {
        if is_hiragana_range(*ch) {
            *ch = char::from_u32(*ch as u32 + 0x60).unwrap_or(*ch);
        }
    }
    let mut out = String::with_capacity(chars.len() * 3);
    let mut prev = None;
    let mut run = 0usize;
    for ch in chars {
        if prev == Some(ch) {
            run += 1;
        } else {
            prev = Some(ch);
            run = 1;
        }
        if is_katakana_range(ch) && run >= 3 {
            continue;
        }
        out.push(ch);
    }
    out
}

fn balloon_punctuation(text: &str) -> String {
    let mut value = String::new();
    for ch in nfkc(text).chars() {
        if js_space(ch) {
            continue;
        }
        match ch {
            '⋯' | '⋮' => value.push_str("..."),
            '・' => value.push('.'),
            other => value.push(other),
        }
    }
    let bytes = value.as_bytes();
    let dots = bytes.iter().take_while(|&&b| b == b'.').count();
    if dots >= 2 && bytes[dots..].iter().all(|&b| b == b'!' || b == b'?') {
        let mut out = String::from("…");
        out.push_str(&value[dots..]);
        return out;
    }
    if (1..=4).contains(&bytes.len()) && bytes.iter().all(|&b| b == b'!' || b == b'?') {
        return value;
    }
    String::new()
}

fn shared_pairs(a: &[u16], b: &[u16]) -> usize {
    if a.len() < 2 || b.len() < 2 {
        return 0;
    }
    let mut pairs: HashMap<(u16, u16), usize> = HashMap::with_capacity(a.len() - 1);
    for i in 1..a.len() {
        *pairs.entry((a[i - 1], a[i])).or_insert(0) += 1;
    }
    let mut count = 0usize;
    for i in 1..b.len() {
        if let Some(available) = pairs.get_mut(&(b[i - 1], b[i]))
            && *available > 0
        {
            *available -= 1;
            count += 1;
        }
    }
    count
}

/// Scene captions and handwritten balloons often keep the same words across
/// OCR views while disagreeing on individual glyphs or line breaks.
pub fn corroborated_japanese_phrase(reads: &[Read<'_>]) -> bool {
    let phrases: Vec<(Vec<u16>, f64)> = reads
        .iter()
        .filter_map(|read| {
            let value = reading_str(read.text, TextKind::Dialogue);
            let units = utf16(&value);
            (read.confidence >= 0.59 && units.len() >= 6 && value.chars().any(is_kana_script))
                .then_some((units, read.confidence))
        })
        .collect();
    phrases.iter().enumerate().any(|(index, (a, confidence))| {
        phrases[index + 1..].iter().any(|(b, other)| {
            let shared = shared_pairs(a, b);
            js_max(*confidence, *other) >= 0.73
                && shared >= 3
                && (shared as f64) >= 0.42 * ((a.len().max(b.len()) - 1) as f64)
        })
    })
}

pub fn corroborated_japanese_block(reads: &[Read<'_>], score: f64) -> bool {
    if score >= 0.80 {
        let strong = reads
            .iter()
            .filter(|read| {
                let value = reading_str(read.text, TextKind::Dialogue);
                read.confidence >= 0.55
                    && utf16(&value).len() >= 6
                    && value.chars().filter(|&ch| is_katakana_range(ch)).count() >= 3
            })
            .count();
        if strong >= 2 {
            return true;
        }
    }
    // Two detectors agree on the box. For stylized text, require two actual
    // katakana readings with a shared stem even if individual letters differ.
    if score < 0.32 {
        return false;
    }
    let readings: Vec<(Vec<u16>, f64)> = reads
        .iter()
        .filter(|read| read.confidence >= 0.28 && has_katakana_run(&nfkc(read.text), 3))
        .map(|read| {
            (
                utf16(&reading_str(read.text, TextKind::FreeText)),
                read.confidence,
            )
        })
        .filter(|(units, _)| is_kana_run_u16(units))
        .collect();
    readings.iter().enumerate().any(|(index, a)| {
        readings[index + 1..].iter().any(|b| {
            js_max(a.1, b.1) >= 0.36 && a.0[..2] == b.0[..2] && shared_pairs(&a.0, &b.0) >= 2
        })
    })
}

pub fn confirmed_scene_japanese(reads: &[Read<'_>], opts: SceneOptions) -> bool {
    struct Candidate {
        content: Vec<u16>,
        has_kana: bool,
        han_only: bool,
        katakana_4plus: bool,
        confidence: f64,
        length: usize,
        extended: bool,
    }
    let candidates: Vec<Candidate> = reads
        .iter()
        .filter_map(|read| {
            let full = reading_str(read.text, TextKind::FreeText);
            let value = full.trim_start_matches('ー');
            let trimmed = value.trim_end_matches(['ッ', 'ー']);
            let content_str = if trimmed.is_empty() { value } else { trimmed };
            if content_str.is_empty() {
                return None;
            }
            let content = utf16(content_str);
            let char_count = content_str.chars().count();
            Some(Candidate {
                has_kana: content_str.chars().any(is_kana_script),
                han_only: content_str.chars().all(is_han_only_char),
                katakana_4plus: char_count >= 4 && content_str.chars().all(is_katakana_range),
                content,
                confidence: read.confidence,
                length: utf16(value).len(),
                extended: read
                    .text
                    .chars()
                    .any(|ch| matches!(ch, '〜' | '～' | '~' | 'ー')),
            })
        })
        .collect();

    for (index, a) in candidates.iter().enumerate() {
        for b in &candidates[index + 1..] {
            let weak = js_min(a.confidence, b.confidence);
            let strong = js_max(a.confidence, b.confidence);
            if a.content == b.content
                && opts.japanese_page
                && a.han_only
                && weak >= if a.content.len() > 1 { 0.87 } else { 0.97 }
            {
                return true;
            }
            if !a.has_kana || !b.has_kana {
                continue;
            }
            if a.content == b.content {
                let min_len = a.length.min(b.length);
                if min_len > 1 && weak >= 0.61 && strong >= 0.69 {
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
                    && min_len > 1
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
                    && min_len >= 2
                    && weak >= 0.30
                    && strong >= 0.40
                {
                    return true;
                }
            }
            if a.content.len() >= 7 && b.content.len() >= 7 && weak >= 0.52 && strong >= 0.62 {
                let shared = shared_pairs(&a.content, &b.content);
                if shared >= 5
                    && (shared as f64) >= 0.34 * ((a.content.len().max(b.content.len()) - 1) as f64)
                {
                    return true;
                }
            }
        }
    }

    if opts.japanese_page && opts.matched && opts.support >= 0.42 && candidates.len() >= 3 {
        let first = &candidates[0];
        if first.content.len() == 1
            && first.has_kana
            && candidates.iter().all(|c| c.content == first.content)
            && candidates.iter().filter(|c| c.confidence >= 0.50).count() >= 2
            && candidates.iter().any(|c| c.confidence >= 0.75)
        {
            return true;
        }
    }

    // A second detector independently located the same lettering. One clear
    // repeated kana sequence can suffice when tight crops clipped the outlines.
    opts.japanese_page
        && opts.matched
        && opts.support >= 0.45
        && candidates
            .iter()
            .any(|c| c.confidence >= 0.60 && c.katakana_4plus && c.content[..2] == c.content[2..4])
}

/// Whether text read on the white-ink view is confirmed by the manga reader:
/// the readings agree once its own is added, or it is sure of itself and
/// shares a Japanese letter with them.
pub fn confirmed_white_reading(negative: &[Read<'_>], manga: Read<'_>, opts: SceneOptions) -> bool {
    let opts = SceneOptions {
        support: 0.35,
        ..opts
    };
    let all: Vec<_> = negative.iter().copied().chain([manga]).collect();
    (manga.confidence >= 0.50 && confirmed_scene_japanese(&all, opts))
        || (manga.confidence >= 0.65
            && negative
                .iter()
                .flat_map(|read| read.text.chars())
                .any(|ch| is_japanese_letter(ch) && manga.text.contains(ch)))
}

/// Whether every reading is confident and has only Latin letters, digits
/// and punctuation, so the box is not worth another look for Japanese.
pub fn latin_readings(reads: &[Read<'_>]) -> bool {
    let number = |ch| GeneralCategoryGroup::Number.contains(category(ch));
    reads.iter().all(|read| {
        let mut letters = read
            .text
            .chars()
            .map(|ch| script(ch) == Script::Latin || number(ch));
        read.confidence >= 0.70
            && letters.any(|letter| letter)
            && read.text.chars().all(|ch| {
                script(ch) == Script::Latin
                    || number(ch)
                    || GeneralCategoryGroup::Punctuation.contains(category(ch))
                    || js_space(ch)
            })
    })
}

fn sokuon_sfx(text: &str) -> bool {
    let Some(prefix) = text.strip_suffix('ッ') else {
        return false;
    };
    let count = prefix.chars().count();
    (1..=3).contains(&count)
        && prefix.chars().all(is_katakana_range)
        && prefix.chars().any(is_kana_script)
}

pub fn confirmed_japanese(reads: &[Read<'_>], kind: TextKind, opts: ConfirmOptions) -> bool {
    if kind == TextKind::Dialogue && opts.japanese_page && opts.in_balloon {
        let mut seen = HashSet::new();
        for read in reads {
            if read.confidence >= 0.85 {
                let punct = balloon_punctuation(read.text);
                if !punct.is_empty() && !seen.insert(punct) {
                    return true;
                }
            }
        }
    }

    struct Candidate {
        text: String,
        units: Vec<u16>,
        han_only: bool,
        confidence: f64,
        katakana: bool,
    }
    let candidates: Vec<Candidate> = reads
        .iter()
        .map(|read| {
            let text = reading_str(read.text, kind);
            let units = utf16(&text);
            let han_only = !text.is_empty() && text.chars().all(is_han_only_char);
            Candidate {
                text,
                units,
                han_only,
                confidence: read.confidence,
                katakana: has_katakana_run(&nfkc(read.text), 2),
            }
        })
        .collect();

    let separated_evidence = opts.separated
        && candidates.len() == 3
        && candidates.iter().all(|c| is_kana_run_u16(&c.units))
        && candidates.iter().any(|c| c.confidence >= 0.50);

    for (index, a) in candidates.iter().enumerate() {
        if a.units.is_empty() {
            continue;
        }
        for b in &candidates[index + 1..] {
            if b.units.is_empty() {
                continue;
            }
            let weakest = js_min(a.confidence, b.confidence);
            let strongest = js_max(a.confidence, b.confidence);
            if opts.japanese_page
                && a.units == b.units
                && a.han_only
                && (weakest >= if a.units.len() == 1 { 0.97 } else { 0.90 }
                    || (opts.detected && a.units.len() > 1 && weakest >= 0.80 && strongest >= 0.94))
            {
                return true;
            }
            let a_core = a.text.trim_end_matches(['ッ', 'ー']);
            let b_core = b.text.trim_end_matches(['ッ', 'ー']);
            if !a_core.chars().any(is_kana_script) || !b_core.chars().any(is_kana_script) {
                continue;
            }
            if kind == TextKind::Dialogue && a_core == b_core && weakest >= 0.55 {
                return true;
            }
            if kind != TextKind::FreeText {
                continue;
            }
            if a_core == b_core
                && if a.units.len().min(b.units.len()) == 1 {
                    weakest >= 0.90
                } else {
                    weakest >= 0.46 && strongest >= 0.80
                }
            {
                return true;
            }
            if weakest >= 0.46
                && strongest >= 0.90
                && is_kana_run_u16(&a.units)
                && is_kana_run_u16(&b.units)
            {
                return true;
            }
            if opts.detected
                && opts.japanese_page
                && weakest >= 0.64
                && strongest >= 0.72
                && is_kana_run_u16(&a.units)
                && is_kana_run_u16(&b.units)
                && a.units[..2] == b.units[..2]
            {
                return true;
            }
            if separated_evidence
                && a.katakana
                && b.katakana
                && weakest >= 0.25
                && strongest >= 0.40
                && a.units[..2] == b.units[..2]
            {
                return true;
            }
        }
    }

    kind == TextKind::FreeText
        && opts.detected
        && opts.japanese_page
        && candidates
            .iter()
            .any(|c| sokuon_sfx(&c.text) && c.confidence >= 0.82)
}

fn valid_outlined_kana(text: &str) -> Option<String> {
    let value = reading_str(text, TextKind::FreeText);
    let units = utf16(&value);
    (is_kana_run_u16(&units)
        && value
            .trim_end_matches(['ッ', 'ー'])
            .chars()
            .any(is_kana_script))
    .then_some(value)
}

pub fn corroborated_outlined_japanese(
    reads: &[Read<'_>],
    isolated: Read<'_>,
    contrast: Read<'_>,
) -> bool {
    if isolated.confidence == 0.0 || isolated.confidence.is_nan() {
        return false;
    }
    if contrast.confidence >= 0.52 && valid_outlined_kana(contrast.text).is_some() {
        return true;
    }
    let mut seen = HashSet::new();
    for read in reads.iter().chain(std::iter::once(&isolated)) {
        if read.confidence >= 0.46
            && let Some(value) = valid_outlined_kana(read.text)
            && !seen.insert(value)
        {
            return true;
        }
    }
    false
}

/// Verifies light-ink kana script across at least three views.
pub fn confirmed_white_japanese(reads: &[Read<'_>]) -> bool {
    let candidates: Vec<Vec<u16>> = reads
        .iter()
        .filter(|read| {
            read.confidence >= 0.40
                && !read
                    .text
                    .chars()
                    .any(|ch| ch.is_ascii_alphanumeric() || ('\u{4e00}'..='\u{9fef}').contains(&ch))
        })
        .filter_map(|read| {
            let cleaned: String = read
                .text
                .chars()
                .filter(|&ch| {
                    let gc = category(ch);
                    !GeneralCategoryGroup::Punctuation.contains(gc)
                        && !GeneralCategoryGroup::Symbol.contains(gc)
                        && !js_space(ch)
                })
                .collect();
            let valid = cleaned
                .chars()
                .all(|ch| is_hiragana_range(ch) || is_katakana_range(ch) || ch == 'ー');
            if !valid {
                return None;
            }
            let units = utf16(&cleaned);
            let distinct: HashSet<u16> = units.iter().copied().collect();
            (units.len() >= 3 && distinct.len() >= 3).then_some(units)
        })
        .collect();
    if candidates.len() < 3 {
        return false;
    }
    candidates.iter().enumerate().any(|(i, a)| {
        candidates[i + 1..].iter().any(|b| {
            (0..a.len() - 2).any(|j| {
                let trigram = &a[j..j + 3];
                b.windows(3).any(|w| w == trigram)
            })
        })
    })
}

/// Preserves an unverified mixed numeral/Japanese caption when OCR views share
/// a numeric anchor.
pub fn numeric_caption_evidence(reads: &[Read<'_>]) -> bool {
    let candidates: Vec<(Vec<String>, f64)> = reads
        .iter()
        .filter_map(|read| {
            if read.confidence < 0.35 || read.confidence.is_nan() {
                return None;
            }
            let value = nfkc(read.text);
            let letters = value.chars().filter(|&ch| is_japanese_letter(ch)).count();
            if letters < 4 {
                return None;
            }
            let mut digits = Vec::new();
            let mut current = String::new();
            for ch in value.chars() {
                if ch.is_ascii_digit() {
                    current.push(ch);
                } else if !current.is_empty() {
                    digits.push(std::mem::take(&mut current));
                }
            }
            if !current.is_empty() {
                digits.push(current);
            }
            (!digits.is_empty()).then_some((digits, read.confidence))
        })
        .collect();
    candidates.iter().enumerate().any(|(index, a)| {
        candidates[index + 1..]
            .iter()
            .any(|b| js_max(a.1, b.1) >= 0.60 && a.0.iter().any(|value| b.0.contains(value)))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const fn r(text: &str, confidence: f64) -> Read<'_> {
        Read::new(text, confidence)
    }

    #[test]
    fn the_manga_reader_confirms_white_ink_it_agrees_with() {
        let on_page = SceneOptions {
            japanese_page: true,
            ..SceneOptions::default()
        };
        let confirmed =
            |negative: &[Read<'_>], manga| confirmed_white_reading(negative, manga, on_page);
        let negative = [r("X夢Y", 0.2), r("12", 0.2)];
        assert!(confirmed(&negative, r("夢だ", 0.65)));
        assert!(!confirmed(&negative, r("夢だ", 0.64)));
        assert!(!confirmed(&negative, r("XY12", 0.99)));
        let agreeing = [r("ドキドキ", 0.9), r("ドキドキ", 0.9)];
        assert!(confirmed(&agreeing, r("ドキドキ", 0.50)));
        assert!(!confirmed(&agreeing, r("ドキドキ", 0.49)));
    }

    #[test]
    fn confident_latin_text_ends_the_search() {
        assert!(latin_readings(&[r("Café 24!", 0.70), r("24h…", 0.9)]));
        assert!(!latin_readings(&[r("Café 24!", 0.69)]));
        assert!(!latin_readings(&[r("!? …", 0.9)]));
        assert!(!latin_readings(&[r("", 0.9)]));
        assert!(!latin_readings(&[r("OK", 0.9), r("OK夢", 0.9)]));
        assert!(!latin_readings(&[r("A+B", 0.9)]));
    }

    #[test]
    fn consistent_japanese_readings_authorize_masks() {
        let def = ConfirmOptions::default();
        assert!(confirmed_japanese(
            &[r("ドキッ…", 0.95), r("どき", 0.95)],
            TextKind::FreeText,
            def
        ));
        assert!(confirmed_japanese(
            &[r("ドキ", 0.94), r("だぞ", 0.48)],
            TextKind::FreeText,
            def
        ));
        assert!(!confirmed_japanese(
            &[r("ドキ", 0.79), r("だぞ", 0.48)],
            TextKind::FreeText,
            def
        ));
        assert!(confirmed_japanese(
            &[r("ギュ", 0.84), r("ギュ", 0.48)],
            TextKind::FreeText,
            def
        ));
        assert!(!confirmed_japanese(
            &[r("ギュ", 0.65), r("ギュ", 0.48)],
            TextKind::FreeText,
            def
        ));
        assert!(!confirmed_japanese(
            &[r("51", 0.95), r("51", 0.95)],
            TextKind::FreeText,
            def
        ));
        assert!(!confirmed_japanese(
            &[r("...", 0.95), r("...", 0.95)],
            TextKind::Dialogue,
            def
        ));
        assert!(!confirmed_japanese(
            &[r("東京", 0.95), r("東京", 0.95)],
            TextKind::FreeText,
            def
        ));
        let ja_page = ConfirmOptions {
            japanese_page: true,
            ..def
        };
        assert!(confirmed_japanese(
            &[r("女子", 0.95), r("女子", 0.95)],
            TextKind::Dialogue,
            ja_page
        ));
        assert!(!confirmed_japanese(
            &[r("女子", 0.88), r("女子", 0.95)],
            TextKind::Dialogue,
            ja_page
        ));
        assert!(confirmed_japanese(
            &[r("3人ですね", 0.95), r("3人ですね。", 0.95)],
            TextKind::Dialogue,
            def
        ));
        assert!(confirmed_japanese(
            &[r("ばっ", 0.69), r("ばっ", 0.84)],
            TextKind::FreeText,
            def
        ));
        assert!(confirmed_japanese(
            &[r("ピッ", 0.83), r("!?", 0.95)],
            TextKind::FreeText,
            ConfirmOptions {
                japanese_page: true,
                detected: true,
                ..def
            }
        ));
        let separated = [r("バサー", 0.27), r("バサバ", 0.43), r("じゃあ", 0.56)];
        assert!(!confirmed_japanese(&separated, TextKind::FreeText, def));
        assert!(confirmed_japanese(
            &separated,
            TextKind::FreeText,
            ConfirmOptions {
                separated: true,
                ..def
            }
        ));
        assert!(!confirmed_japanese(
            &[
                r("もしかして", 0.36),
                r("......", 0.78),
                r("私はすごい", 0.44)
            ],
            TextKind::FreeText,
            def
        ));
        assert!(!corroborated_outlined_japanese(
            &[r("!!", 0.72)],
            r("", 0.0),
            r("いや", 0.60)
        ));
        assert!(corroborated_outlined_japanese(
            &[r("!!", 0.72)],
            r("!!?", 0.60),
            r("いや", 0.60)
        ));
        assert!(!corroborated_outlined_japanese(
            &[r("!!", 0.72)],
            r("!!?", 0.60),
            r("!!", 0.89)
        ));
    }

    #[test]
    fn punctuation_only_cleanup_needs_page_and_balloon() {
        let reads = [r("......!", 0.97), r("⋮！", 0.96)];
        let opts = ConfirmOptions {
            japanese_page: true,
            in_balloon: true,
            ..Default::default()
        };
        assert!(confirmed_japanese(&reads, TextKind::Dialogue, opts));
        assert!(!confirmed_japanese(
            &reads,
            TextKind::Dialogue,
            ConfirmOptions {
                in_balloon: false,
                ..opts
            }
        ));
        assert!(!confirmed_japanese(
            &reads,
            TextKind::Dialogue,
            ConfirmOptions {
                japanese_page: false,
                ..opts
            }
        ));
        assert!(!confirmed_japanese(&reads, TextKind::FreeText, opts));
        assert!(!confirmed_japanese(
            &[reads[0], r("⋮！", 0.45)],
            TextKind::Dialogue,
            opts
        ));
        assert!(!confirmed_japanese(
            &[reads[0], r("!?ッ", 0.96)],
            TextKind::Dialogue,
            opts
        ));
    }

    #[test]
    fn phrase_and_block_corroboration_tolerate_single_glyph_differences() {
        let a = r("今の私の態度絶対よくなかったよ", 0.87);
        let b = r("今の私の態度絶対良くなかったよ", 0.87);
        assert!(corroborated_japanese_phrase(&[a, b]));
        assert!(!corroborated_japanese_phrase(&[a, r(b.text, 0.43)]));
        assert!(!corroborated_japanese_phrase(&[
            r("それは、", 0.87),
            r("それは。", 0.87)
        ]));
        assert!(!corroborated_japanese_phrase(&[
            a,
            r("それは私の番ですから", 0.87)
        ]));
        assert!(!corroborated_japanese_phrase(&[
            r("原創漫畫人物登場", 0.87),
            r("原創漫畫人物登場", 0.87)
        ]));
        let stylized = [r("パチポイ", 0.38), r("パチャポイ", 0.30)];
        assert!(corroborated_japanese_block(&stylized, 0.37));
        assert!(!corroborated_japanese_block(&stylized, 0.27));
        assert!(!corroborated_japanese_block(
            &[r("それは", 0.4), r("それは", 0.4)],
            0.77
        ));
    }

    #[test]
    fn scene_white_and_numeric_caption_evidence_hold() {
        let repeated = [r("ぬくぬく…", 0.63), r("あああ", 0.49)];
        assert!(confirmed_scene_japanese(
            &repeated,
            SceneOptions {
                japanese_page: true,
                support: 0.57,
                matched: true,
                ..Default::default()
            }
        ));
        assert!(!confirmed_scene_japanese(
            &repeated,
            SceneOptions {
                japanese_page: true,
                support: 0.57,
                ..Default::default()
            }
        ));
        assert!(confirmed_scene_japanese(
            &[r("ガチャ", 0.97), r("ーガチャッ", 0.95)],
            SceneOptions::default()
        ));
        assert!(!confirmed_scene_japanese(
            &[r("bin", 0.97), r("bin", 0.95)],
            SceneOptions {
                japanese_page: true,
                support: 0.80,
                ..Default::default()
            }
        ));
        assert!(!confirmed_scene_japanese(
            &[r("漢字", 0.97), r("漢字", 0.96)],
            SceneOptions::default()
        ));
        let isolated = [r("ン", 0.70), r("ン", 0.65)];
        let base = SceneOptions {
            japanese_page: true,
            support: 0.30,
            matched: true,
            ..Default::default()
        };
        assert!(!confirmed_scene_japanese(&isolated, base));
        assert!(confirmed_scene_japanese(
            &isolated,
            SceneOptions {
                isolated_effect: true,
                ..base
            }
        ));
        let brush = [r("ザッ", 0.365), r("ザッ", 0.463)];
        assert!(confirmed_scene_japanese(
            &brush,
            SceneOptions {
                japanese_page: true,
                matched: true,
                sfx: true,
                support: 0.895,
                ..Default::default()
            }
        ));
        assert!(!confirmed_scene_japanese(
            &brush,
            SceneOptions {
                japanese_page: true,
                sfx: true,
                support: 0.3,
                ..Default::default()
            }
        ));

        assert!(confirmed_white_japanese(&[
            r("やっぱりそれは", 0.55),
            r("ああ、それは", 0.55),
            r("きゃあっ", 0.55)
        ]));
        assert!(!confirmed_white_japanese(&[
            r("あああ", 0.55),
            r("あああ", 0.55),
            r("あああ", 0.55)
        ]));
        assert!(!confirmed_white_japanese(&[
            r("...", 0.55),
            r("...", 0.55),
            r("...", 0.55)
        ]));
        assert!(!confirmed_white_japanese(&[
            r("やっぱりそれは", 0.55),
            r("ああ、それは", 0.55)
        ]));
        assert!(!confirmed_white_japanese(&[
            r("foo", 0.55),
            r("foo", 0.55),
            r("foobar", 0.55)
        ]));
        assert!(!confirmed_white_japanese(&[
            r("あいう", 0.55),
            r("かきく", 0.55),
            r("さしす", 0.55)
        ]));

        assert!(numeric_caption_evidence(&[
            r("３周年イベントまであと７日", 0.6),
            r("3周年イベントまであと7日", 0.6)
        ]));
        assert!(!numeric_caption_evidence(&[r(
            "3周年イベントまであと7日",
            0.6
        )]));
        assert!(numeric_caption_evidence(&[
            r("3周年イベントあと2日(", 0.73),
            r("3間年代にあと二日(", 0.46)
        ]));
        assert!(!numeric_caption_evidence(&[
            r("3周年イベント", 0.4),
            r("3周年イベント", 0.4)
        ]));
        assert!(!numeric_caption_evidence(&[
            r("3周年イベント", 0.6),
            r("4周年イベント", 0.6)
        ]));
        assert!(!numeric_caption_evidence(&[r("1234", 0.6), r("1234", 0.6)]));
    }
}
