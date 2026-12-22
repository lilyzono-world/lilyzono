//! What a model is told about the page it translates, and the checks of the lines it returns.

use crate::api_key::{bubble_id, is_hangul_char, is_kana_char};
use crate::jvr_manga::{
    PageSummary, clean_jvr_translation_text, has_jvr_english_leak, has_jvr_page_repetition_defect,
    has_jvr_repetition_defect, has_jvr_romaji_dialogue_leak, is_jvr_romaji_sfx_leak,
    repair_jvr_translation_text,
};
use crate::pronoun_memory::NormalizedBox;
use crate::text::{collapse_whitespace, js_trim, parse_json, utf16_len};
use icu_properties::CodePointMapData;
use icu_properties::props::{GeneralCategory, GeneralCategoryGroup};
use regex_lite::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::HashMap;
use std::sync::LazyLock;

pub type Lines = Map<String, Value>;

#[derive(Debug, Clone, Deserialize)]
pub struct PageEntry {
    #[serde(default)]
    pub ja: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub panel: Option<NormalizedBox>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageContextRequest {
    pub entries: Vec<PageEntry>,
    pub pages: Vec<PageSummary>,
    pub source_lang: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Turn {
    pub source: Lines,
    pub translations: Lines,
    pub input: String,
    pub output: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageContext {
    pub source: Lines,
    pub sfx_keys: Vec<String>,
    pub panels: String,
    pub chapter_glossary: Vec<String>,
    pub turns: Vec<Turn>,
}

pub fn page_context(req: &PageContextRequest) -> PageContext {
    let source = numbered(req.entries.iter().map(|entry| entry.ja.as_str()));
    let sfx_keys = (req.entries.iter().enumerate())
        .filter(|(_, entry)| !js_trim(&entry.ja).is_empty() && entry.kind == "free_text")
        .map(|(index, _)| bubble_id(index))
        .collect();
    PageContext {
        source,
        sfx_keys,
        panels: panel_summary(&req.entries),
        chapter_glossary: chapter_glossary(&req.pages, &req.source_lang),
        turns: previous_turns(&req.pages),
    }
}

/// The page's lines by key, `B001` being the first box. Boxes without text have no line.
fn numbered<'a>(texts: impl Iterator<Item = &'a str>) -> Lines {
    texts
        .map(js_trim)
        .enumerate()
        .filter(|(_, text)| !text.is_empty())
        .map(|(index, text)| (bubble_id(index), text.into()))
        .collect()
}

fn line<'a>(lines: &'a Lines, key: &str) -> Option<&'a str> {
    lines.get(key).and_then(Value::as_str)
}

/// Key, source and translation of each line of an earlier page.
fn page_lines(page: &PageSummary) -> impl Iterator<Item = (String, &str, &str)> {
    (page.entries.iter().enumerate())
        .map(|(index, entry)| (index, js_trim(&entry.ja), js_trim(&entry.translation)))
        .filter(|(_, ja, _)| !ja.is_empty())
        .map(|(index, ja, text)| (bubble_id(index), ja, text))
}

/// `toFixed(3)`: a tie goes away from zero, where Rust rounds it to even.
fn fixed3(value: f64) -> String {
    let value = value + 0.0;
    let tie = (value * 16.0).rem_euclid(2.0) == 1.0;
    let value = if tie {
        f64::from_bits(value.to_bits() + 1)
    } else {
        value
    };
    format!("{value:.3}")
}

fn panel_summary(entries: &[PageEntry]) -> String {
    let mut groups: Vec<([String; 4], Vec<String>)> = Vec::new();
    for (index, entry) in entries.iter().enumerate() {
        let Some(panel) = entry.panel.filter(|_| !js_trim(&entry.ja).is_empty()) else {
            continue;
        };
        let key = [panel.left, panel.top, panel.right, panel.bottom].map(fixed3);
        let id = bubble_id(index);
        match groups.iter_mut().find(|(known, _)| *known == key) {
            Some((_, ids)) => ids.push(id),
            None => groups.push((key, vec![id])),
        }
    }
    if groups.len() < 2 {
        return String::new();
    }
    let panels: Vec<_> = (groups.iter().zip(1..))
        .map(|((_, ids), number)| format!("Panel {number}: {}", ids.join(", ")))
        .collect();
    format!("Panel grouping (reading order): {}", panels.join("; "))
}

/// The last four pages as messages, newest kept first while they fit 4500 UTF-16 units.
fn previous_turns(pages: &[PageSummary]) -> Vec<Turn> {
    let mut turns = Vec::new();
    let mut size = 0;
    for page in pages.iter().rev().take(4) {
        let (mut source, mut translations) = (Lines::new(), Lines::new());
        for (key, ja, text) in page_lines(page) {
            source.insert(key.clone(), ja.into());
            translations.insert(key, if text.is_empty() { ja } else { text }.into());
        }
        if source.is_empty() {
            continue;
        }
        let input = Value::Object(source.clone()).to_string();
        let output = Value::Object(translations.clone()).to_string();
        size += utf16_len(&input) + utf16_len(&output);
        if size > 4500 {
            break;
        }
        turns.push(Turn {
            source,
            translations,
            input,
            output,
        });
    }
    turns.reverse();
    turns
}

const GLOSSARY_STOPWORDS: &[&str] = &[
    "Anh", "Bạn", "Chào", "Chị", "Chúng", "Con", "Cậu", "Em", "Gì", "Hả", "Hắn", "Không", "Khoan",
    "Mày", "Mình", "Ngài", "Ngươi", "Người", "Nhưng", "Này", "Nó", "Nói", "Ông", "Sao", "Sau",
    "Ta", "Tao", "Thật", "Thế", "Thôi", "Tôi", "Trước", "Vâng", "Và", "Về", "Xin", "Đi", "Đó",
    "Đây", "Được", "And", "Are", "But", "Come", "Did", "Does", "For", "Good", "Have", "Hey", "His",
    "Her", "How", "Just", "Look", "Not", "Now", "Oh", "Okay", "One", "Our", "Out", "Please",
    "Right", "See", "She", "So", "Stop", "That", "The", "Then", "There", "They", "This", "Wait",
    "Well", "What", "When", "Where", "Who", "Why", "Will", "With", "Yes", "You", "Your", "BOOM",
    "CRASH", "SMASH",
];

/// Matches of `[class]{min,max}`.
fn runs(text: &str, class: fn(char) -> bool, min: usize, max: usize) -> Vec<String> {
    let mut found = Vec::new();
    for run in text.split(|ch| !class(ch)) {
        let run: Vec<char> = run.chars().collect();
        found.extend(
            (run.chunks(max).filter(|part| part.len() >= min))
                .map(|part| part.iter().collect::<String>()),
        );
    }
    found
}

/// Matches of `/\b\p{Lu}[\p{L}'-]+(?:\s+\p{Lu}[\p{L}'-]+)*/gu`. JavaScript's `\b` knows ASCII
/// letters only, so a name starting with `Đ` is found only when it touches one.
fn capitalized_phrases(text: &str) -> Vec<&str> {
    let chars: Vec<(usize, char)> = text.char_indices().collect();
    let category = CodePointMapData::<GeneralCategory>::new();
    let at = |index: usize| chars.get(index).map(|&(_, ch)| ch);
    let upper =
        |index| at(index).is_some_and(|ch| category.get(ch) == GeneralCategory::UppercaseLetter);
    let word = |ch: char| ch.is_ascii_alphanumeric() || ch == '_';
    // One capitalized word from `start`; its end, or nothing when only the capital is there.
    let name = |start: usize| {
        let length = (chars.iter().skip(start + 1))
            .take_while(|&&(_, ch)| {
                matches!(ch, '\'' | '-') || GeneralCategoryGroup::Letter.contains(category.get(ch))
            })
            .count();
        (upper(start) && length > 0).then_some(start + 1 + length)
    };
    let mut found = Vec::new();
    let mut start = 0;
    while start < chars.len() {
        let boundary = start == 0 || !word(chars[start - 1].1);
        let Some(mut end) = name(start).filter(|_| boundary == word(chars[start].1)) else {
            start += 1;
            continue;
        };
        loop {
            let spaces = (chars.iter().skip(end))
                .take_while(|&&(_, ch)| crate::text::is_js_whitespace(ch))
                .count();
            match name(end + spaces) {
                Some(next) if spaces > 0 => end = next,
                _ => break,
            }
        }
        let until = chars.get(end).map_or(text.len(), |&(byte, _)| byte);
        found.push(&text[chars[start].0..until]);
        start = end;
    }
    found
}

/// Names met at least twice in the chapter and always translated with the same capitalized words.
pub fn chapter_glossary(pages: &[PageSummary], source_lang: &str) -> Vec<String> {
    let mut occurrences: Vec<(String, Vec<&str>)> = Vec::new();
    let mut known: HashMap<String, usize> = HashMap::new();
    for page in pages {
        for (_, ja, text) in page_lines(page) {
            if text.is_empty() || text == ja {
                continue;
            }
            let mut terms = runs(ja, |ch| matches!(ch, 'ァ'..='ヴ' | 'ー'), 3, usize::MAX);
            if matches!(source_lang, "ko" | "auto") {
                terms.extend(runs(ja, |ch| matches!(ch, '가'..='힣'), 2, 6));
            }
            for (index, term) in terms.iter().enumerate() {
                if terms[..index].contains(term) {
                    continue;
                }
                let at = *known.entry(term.clone()).or_insert_with(|| {
                    occurrences.push((term.clone(), Vec::new()));
                    occurrences.len() - 1
                });
                occurrences[at].1.push(text);
            }
        }
    }
    let mut pairs = Vec::new();
    for (term, translations) in occurrences.iter().filter(|(_, all)| all.len() >= 2) {
        let mut counts: Vec<(&str, usize)> = Vec::new();
        for text in translations {
            let phrases = capitalized_phrases(text);
            for (index, &phrase) in phrases.iter().enumerate() {
                if GLOSSARY_STOPWORDS.contains(&phrase) || phrases[..index].contains(&phrase) {
                    continue;
                }
                match counts.iter_mut().find(|(text, _)| *text == phrase) {
                    Some((_, count)) => *count += 1,
                    None => counts.push((phrase, 1)),
                }
            }
        }
        // The first of the equals wins, as with JavaScript's stable sort.
        let best = (counts.iter().rev())
            .filter(|(_, count)| *count >= 2)
            .max_by_key(|(phrase, count)| (*count, utf16_len(phrase)));
        if let Some((phrase, _)) = best {
            pairs.push(format!("{term} → {phrase}"));
        }
        if pairs.len() >= 12 {
            break;
        }
    }
    pairs
}

#[derive(Debug, Clone, Deserialize)]
pub struct PreviousPage {
    pub source: Lines,
    pub translations: Lines,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageReplyRequest {
    /// The JSON object the model returned.
    pub reply: String,
    pub source: Lines,
    pub source_lang: String,
    /// Vietnamese: the lines must hold no English, romaji or loops.
    pub strict: bool,
    /// Try to repair the loops of Japanese pages when the lines fail.
    pub repair: bool,
    /// Keep valid lines independently so the live caller can retry just the rest.
    #[serde(default)]
    pub companion: bool,
    #[serde(default)]
    pub previous: Option<PreviousPage>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageReply {
    pub lines: Option<Lines>,
    /// Lines that pass only after their loops were removed.
    pub repaired: Option<Lines>,
    /// The lines say what the page before said, though their source differs.
    pub repeats_previous: bool,
    pub wrong_language: bool,
}

pub fn check_page_reply(req: &PageReplyRequest) -> PageReply {
    let Some(reply) = parse_json::<Lines>(&req.reply) else {
        return PageReply::default();
    };
    if req.companion {
        let lines = req
            .source
            .iter()
            .filter_map(|(key, source)| {
                let text = js_trim(line(&reply, key)?);
                let source = source.as_str()?;
                if KEY_LEAK.is_match(text) || text.chars().any(crate::api_key::is_cjk_han_char) {
                    return None;
                }
                let cleaned = checked_line(text, source, req.strict, false, &req.source_lang)?;
                if cleaned == source && source.chars().any(char::is_alphabetic)
                    || !(req.strict && req.source_lang == "ja")
                        && has_jvr_repetition_defect(&cleaned, source)
                {
                    return None;
                }
                Some((key.clone(), cleaned.into()))
            })
            .collect();
        return PageReply {
            lines: Some(lines),
            ..Default::default()
        };
    }
    let lines = checked_lines(&reply, &req.source, req.strict, false, &req.source_lang);
    let failed = lines.is_none();
    let repaired = (failed && req.repair)
        .then(|| checked_lines(&reply, &req.source, true, true, "ja"))
        .flatten();
    let wrong_language = failed
        && req.strict
        && (reply.values().filter_map(Value::as_str))
            .any(|text| has_jvr_english_leak(text) || has_jvr_romaji_dialogue_leak(text));
    let repeats_previous = (lines
        .as_ref()
        .or(repaired.as_ref())
        .zip(req.previous.as_ref()))
    .is_some_and(|(lines, previous)| repeats(lines, &req.source, previous));
    PageReply {
        lines,
        repaired,
        repeats_previous,
        wrong_language,
    }
}

fn repeats(lines: &Lines, source: &Lines, previous: &PreviousPage) -> bool {
    let echoed = (source.iter())
        .filter(|&(key, text)| {
            previous.source.get(key) != Some(text)
                && previous.translations.get(key) == lines.get(key)
        })
        .count();
    echoed >= 2 && 2 * echoed >= source.len()
}

/// A neighbouring line's key inside a line: the model broke its own JSON.
static KEY_LEAK: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r#"(?i),["#,
        js_space!(),
        r#"]*['"]?B[0-9]{2,4}['"]?["#,
        js_space!(),
        r#"]*:|^["#,
        js_space!(),
        r#"]*B[0-9]{2,4}["#,
        js_space!(),
        r#"]*['"]?["#,
        js_space!(),
        r#"]*:"#
    ))
    .unwrap()
});

fn checked_line(
    text: &str,
    ja: &str,
    strict: bool,
    repair: bool,
    source_lang: &str,
) -> Option<String> {
    let japanese = source_lang == "ja";
    let has_han = |text: &str| text.chars().any(|ch| matches!(ch, '\u{4e00}'..='\u{9fff}'));
    let untranslated = |text: &str| {
        text.chars()
            .any(|ch| is_kana_char(ch) || is_hangul_char(ch))
    };
    if text.is_empty()
        || untranslated(text)
        || (!japanese || strict) && KEY_LEAK.is_match(text)
        || !japanese && (strict || matches!(source_lang, "zh" | "auto")) && has_han(text)
    {
        return None;
    }
    let cleaned = match (strict, repair && japanese) {
        (false, _) => collapse_whitespace(text),
        (true, false) => clean_jvr_translation_text(text),
        (true, true) => repair_jvr_translation_text(text, ja),
    };
    let failed = strict
        && (cleaned.is_empty()
            || untranslated(&cleaned)
            || has_han(&cleaned)
            || japanese
                && (has_jvr_english_leak(&cleaned)
                    || has_jvr_romaji_dialogue_leak(&cleaned)
                    || is_jvr_romaji_sfx_leak(&cleaned)
                    || has_jvr_repetition_defect(&cleaned, ja)));
    (!failed).then_some(cleaned)
}

/// One translated line for every line of the source, in its order, or nothing.
fn checked_lines(
    reply: &Lines,
    source: &Lines,
    strict: bool,
    repair: bool,
    source_lang: &str,
) -> Option<Lines> {
    let japanese = source_lang == "ja";
    if reply.len() != source.len() {
        return None;
    }
    let mut lines = Lines::new();
    for (key, ja) in source {
        let text = js_trim(line(reply, key)?);
        let ja = ja.as_str().unwrap_or_default();
        let cleaned = checked_line(text, ja, strict, repair, source_lang)?;
        lines.insert(key.clone(), cleaned.into());
    }
    let pairs = |lines: &Lines| -> Vec<(String, String)> {
        (lines.iter())
            .filter_map(|(key, text)| Some((key.clone(), text.as_str()?.to_string())))
            .collect()
    };
    let looped =
        strict && japanese && has_jvr_page_repetition_defect(&pairs(&lines), &pairs(source));
    (!looped).then_some(lines)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn lines(value: Value) -> Lines {
        value.as_object().unwrap().clone()
    }

    fn page(entries: &[(&str, &str)]) -> PageSummary {
        serde_json::from_value(json!({
            "entries": entries.iter().map(|(ja, vi)| json!({ "ja": ja, "translation": vi })).collect::<Vec<_>>()
        }))
        .unwrap()
    }

    fn check(reply: Value, source: Value, lang: &str, strict: bool) -> PageReply {
        check_page_reply(&PageReplyRequest {
            companion: false,
            reply: reply.to_string(),
            source: lines(source),
            source_lang: lang.into(),
            strict,
            repair: strict && lang == "ja",
            previous: None,
        })
    }

    #[test]
    fn companion_keeps_only_valid_requested_lines() {
        let result = crate::dispatch(21, &json!({
            "source": {"B001": "来て", "B002": "誰", "B003": "何", "B004": "いい", "B005": "悪い", "B006": "はい"},
            "reply": json!({"B001": " Come here ", "B002": "誰", "B003": " ", "B004": 4, "B005": "いい", "B999": "extra"}).to_string(),
            "sourceLang": "ja", "strict": false, "repair": false, "companion": true,
        })).unwrap();
        assert_eq!(result["lines"], json!({"B001": "Come here"}));
    }

    #[test]
    fn a_page_is_numbered_by_box_and_grouped_by_panel() {
        let panel = |left: f64| json!({ "left": left, "top": 0.0, "right": 0.95, "bottom": 0.45 });
        let req: PageContextRequest = serde_json::from_value(json!({
            "entries": [
                { "ja": " おい\n", "kind": "dialogue", "panel": panel(0.5) },
                { "ja": "\u{3000}", "kind": "free_text", "panel": panel(0.5) },
                { "ja": "ドン", "kind": "free_text", "panel": panel(0.50049) },
                { "ja": "行くぞ", "kind": "dialogue", "panel": panel(0.0625) },
                { "ja": "待て", "kind": "dialogue" },
            ],
            "pages": [],
            "sourceLang": "ja",
        }))
        .unwrap();
        let context = page_context(&req);
        let source = json!({ "B001": "おい", "B003": "ドン", "B004": "行くぞ", "B005": "待て" });
        assert_eq!(Value::Object(context.source), source);
        assert_eq!(context.sfx_keys, ["B003"]);
        assert_eq!(
            context.panels,
            "Panel grouping (reading order): Panel 1: B001, B003; Panel 2: B004"
        );
        assert_eq!(
            panel_summary(&req.entries[..3]),
            "",
            "one panel says nothing"
        );
        assert_eq!(
            [0.0625, -0.0625, -0.0, 0.0005].map(fixed3),
            ["0.063", "-0.063", "0.000", "0.001"]
        );
    }

    #[test]
    fn earlier_pages_fit_four_turns_and_4500_units() {
        let pages: Vec<_> = (0..6)
            .map(|index| page(&[(&format!("p{index}"), &format!(" t{index} ")), (" ", "x")]))
            .collect();
        let turns = previous_turns(&pages);
        let inputs: Vec<_> = turns.iter().map(|turn| turn.input.as_str()).collect();
        assert_eq!(
            inputs,
            [
                r#"{"B001":"p2"}"#,
                r#"{"B001":"p3"}"#,
                r#"{"B001":"p4"}"#,
                r#"{"B001":"p5"}"#
            ]
        );
        assert_eq!(turns[3].output, r#"{"B001":"t5"}"#);
        assert_eq!(
            previous_turns(&[page(&[("a\"", "")])])[0].output,
            r#"{"B001":"a\""}"#
        );

        // Two JSON objects around the text take 22 units.
        let fits = |units: usize| previous_turns(&[page(&[(&"あ".repeat(units), "x")])]).len();
        assert_eq!([fits(4477), fits(4478)], [1, 0]);
    }

    #[test]
    fn recurring_names_come_from_the_capitals_of_the_translations() {
        let pages = [
            page(&[
                ("フリーレンが来た", "Frieren đã tới rồi"),
                ("アウラ", "Đức Anh"),
            ]),
            page(&[
                ("フリーレン、フリーレン", "Cẩn thận đấy, Frieren"),
                ("アウラ", "Đức Anh"),
            ]),
            page(&[
                ("김민수", "Gặp Kim Min-su nhé"),
                ("김민수야", "Kim Min-su ơi"),
            ]),
            page(&[
                ("ドア", "Cửa Lớn"),
                ("ドア", "Cửa Lớn"),
                ("ゴブリン", "Goblin"),
            ]),
        ];
        let names = chapter_glossary(&pages, "ja");
        assert_eq!(names, ["フリーレン → Frieren"]);
        assert!(
            !chapter_glossary(&pages, "ko")
                .iter()
                .any(|name| name.starts_with("김민수"))
        );
        assert_eq!(
            capitalized_phrases("Đức gặp Lam  Khung Thạch, X và xĐông-A'"),
            ["Lam  Khung Thạch", "Đông-A'"]
        );
        assert_eq!(
            runs("가나다라마바사아 가", |ch| matches!(ch, '가'..='힣'), 2, 6),
            ["가나다라마바", "사아"]
        );

        let untranslated = page(&[
            ("セラー Sera", "セラー Sera"),
            ("セラー Sera", "セラー Sera"),
        ]);
        assert!(chapter_glossary(&[untranslated], "ja").is_empty());

        let many: Vec<_> = ('ァ'..='ヴ')
            .take(14)
            .map(|ch| ch.to_string().repeat(3))
            .map(|name| page(&[(&name, "gặp Sera"), (&name, "gặp Sera")]))
            .collect();
        assert_eq!(chapter_glossary(&many, "ja").len(), 12);
    }

    #[test]
    fn a_reply_needs_every_line_in_the_target_language() {
        let source = json!({ "B001": "来たの？", "B002": "うん" });
        let good = json!({ "B002": "Ừ.", "B001": " Cậu đến\n rồi chứ? " });
        let reply = check(good, source.clone(), "ja", true);
        let expected = json!({ "B001": "Cậu đến rồi chứ?", "B002": "Ừ." });
        assert_eq!(reply.lines, Some(lines(expected)));
        assert_eq!(reply.repaired, None);

        let refused = |text: Value, lang, strict| {
            let reply = check(
                json!({ "B001": text }),
                json!({ "B001": "蒼穹石だ" }),
                lang,
                strict,
            );
            reply.lines.is_none()
        };
        for text in ["", "\u{3000}", "Là かな", "Là 한국"] {
            assert!(refused(text.into(), "ja", false), "{text:?}");
        }
        assert!(refused(json!(3), "ja", false));
        assert!(
            check(json!({ "B001": "Ừ" }), source, "ja", false)
                .lines
                .is_none()
        );
        assert!(
            check_page_reply(&PageReplyRequest {
                companion: false,
                reply: "{bad".into(),
                source: Lines::new(),
                source_lang: "ja".into(),
                strict: false,
                repair: false,
                previous: None,
            })
            .lines
            .is_none()
        );

        // A neighbour's key inside a line, and Chinese left in it.
        for leak in ["Cậu đến rồi chứ?','B003':'Ừ.", " b02 \" : gì"] {
            assert!(refused(leak.into(), "ja", true) && refused(leak.into(), "zh", false));
            assert!(!refused(leak.into(), "ja", false));
        }
        let chinese = || json!("Là 蒼穹石 đấy");
        assert!(refused(chinese(), "ja", true) && refused(chinese(), "ko", true));
        assert!(refused(chinese(), "zh", false) && refused(chinese(), "auto", false));
        assert!(!refused(chinese(), "ja", false) && !refused(chinese(), "ko", false));
    }

    #[test]
    fn loops_are_repaired_and_the_wrong_language_is_named() {
        let source = json!({ "B001": "わからない" });
        let looped = check(
            json!({ "B001": "Tôi tôi tôi không biết" }),
            source.clone(),
            "ja",
            true,
        );
        assert_eq!(looped.lines, None);
        assert_eq!(
            looped.repaired,
            Some(lines(json!({ "B001": "Tôi không biết" })))
        );
        assert!(!looped.wrong_language);

        for text in [
            "The stone should be sleeping here",
            "Yaba, phải chạy nhanh lên!",
        ] {
            let reply = check(json!({ "B001": text }), source.clone(), "ja", true);
            assert!(reply.wrong_language && reply.lines.is_none() && reply.repaired.is_none());
            assert!(!check(json!({ "B001": text }), source.clone(), "ja", false).wrong_language);
        }
    }

    #[test]
    fn a_reply_that_repeats_the_page_before_is_noticed() {
        let repeats = |source: Value| {
            check_page_reply(&PageReplyRequest {
                companion: false,
                reply: json!({ "B001": "Một", "B002": "Hai", "B003": "Ba", "B004": "Khác" })
                    .to_string(),
                source: lines(source),
                source_lang: "ja".into(),
                strict: false,
                repair: false,
                previous: Some(PreviousPage {
                    source: lines(json!({ "B001": "一", "B002": "二", "B003": "三" })),
                    translations: lines(json!({ "B001": "Một", "B002": "Hai", "B003": "Ba" })),
                }),
            })
            .repeats_previous
        };
        assert!(repeats(
            json!({ "B001": "a", "B002": "b", "B003": "三", "B004": "d" })
        ));
        assert!(!repeats(
            json!({ "B001": "a", "B002": "二", "B003": "三", "B004": "d" })
        ));
    }
}
