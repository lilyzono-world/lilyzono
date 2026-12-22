//! Lines already translated in a series, kept for its next chapters. A line whose original comes up
//! again is offered the translations it had. Nothing is applied here: the caller asks the user.

use icu_normalizer::ComposingNormalizerBorrowed;
use icu_properties::CodePointMapData;
use icu_properties::props::{GeneralCategory, GeneralCategoryGroup};
use lilyzono_js_text::{js_trim, utf16_len};
use serde::{Deserialize, Serialize};

/// Lines kept for one series. The ones not seen for the longest time go first.
pub const MAX_LINES: usize = 5_000;
/// The same words get another answer from another speaker, so a line keeps its latest few.
pub const MAX_TRANSLATIONS: usize = 3;
/// Longer than any line of dialogue.
const MAX_TEXT_UTF16: usize = 500;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct KeptLine {
    pub source: String,
    /// The language it was translated into.
    pub language: String,
    /// The latest first.
    pub translations: Vec<String>,
}

/// A line of an open page.
#[derive(Clone, Debug, Deserialize)]
pub struct PageLine {
    pub source: String,
    pub translation: String,
    pub language: String,
}

/// An earlier translation for a line that has another one, or none.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Offer {
    /// Position in the lines that were asked about.
    pub line: usize,
    pub translation: String,
}

/// The form lines are compared and kept in: without space around them, in NFC.
fn key(text: &str) -> String {
    ComposingNormalizerBorrowed::new_nfc()
        .normalize(js_trim(text))
        .into_owned()
}

/// The key of an original worth keeping. `……` and `！？` say nothing that has to stay the same.
fn source_key(text: &str) -> Option<String> {
    let source = key(text);
    let categories = CodePointMapData::<GeneralCategory>::new();
    let has_letter = source
        .chars()
        .any(|ch| GeneralCategoryGroup::Letter.contains(categories.get(ch)));
    (has_letter && utf16_len(&source) <= MAX_TEXT_UTF16).then_some(source)
}

fn position(memory: &[KeptLine], source: &str, language: &str) -> Option<usize> {
    memory
        .iter()
        .position(|kept| kept.source == source && kept.language == language)
}

/// Adds the translated lines of a chapter in reading order and returns how many were kept.
/// `memory` stays ordered from the line seen longest ago to the latest one.
pub fn remember(memory: &mut Vec<KeptLine>, lines: &[PageLine]) -> usize {
    let mut count = 0;
    for line in lines {
        let translation = key(&line.translation);
        let Some(source) = source_key(&line.source) else {
            continue;
        };
        if translation.is_empty()
            || translation == source
            || utf16_len(&translation) > MAX_TEXT_UTF16
        {
            continue;
        }
        let mut kept = match position(memory, &source, &line.language) {
            Some(at) => memory.remove(at),
            None => KeptLine {
                source,
                language: line.language.clone(),
                translations: Vec::new(),
            },
        };
        kept.translations.retain(|earlier| *earlier != translation);
        kept.translations.insert(0, translation);
        kept.translations.truncate(MAX_TRANSLATIONS);
        memory.push(kept);
        count += 1;
    }
    memory.drain(..memory.len().saturating_sub(MAX_LINES));
    count
}

/// The earlier translations of the lines that have none of them now.
pub fn recall(memory: &[KeptLine], lines: &[PageLine]) -> Vec<Offer> {
    lines
        .iter()
        .enumerate()
        .filter_map(|(at, line)| {
            let source = source_key(&line.source)?;
            let kept = &memory[position(memory, &source, &line.language)?];
            let now = key(&line.translation);
            (!kept.translations.contains(&now)).then(|| {
                kept.translations.iter().map(move |translation| Offer {
                    line: at,
                    translation: translation.clone(),
                })
            })
        })
        .flatten()
        .collect()
}

/// Drops one translation of a line, and the line with its last one.
pub fn forget(memory: &mut Vec<KeptLine>, line: &PageLine) {
    let Some(at) = position(memory, &key(&line.source), &line.language) else {
        return;
    };
    let translation = key(&line.translation);
    memory[at]
        .translations
        .retain(|earlier| *earlier != translation);
    if memory[at].translations.is_empty() {
        memory.remove(at);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(source: &str, translation: &str) -> PageLine {
        PageLine {
            source: source.to_string(),
            translation: translation.to_string(),
            language: "vi".to_string(),
        }
    }

    fn kept(lines: &[PageLine]) -> Vec<KeptLine> {
        let mut memory = Vec::new();
        remember(&mut memory, lines);
        memory
    }

    fn offers(memory: &[KeptLine], source: &str, translation: &str) -> Vec<String> {
        recall(memory, &[line(source, translation)])
            .into_iter()
            .map(|offer| offer.translation)
            .collect()
    }

    #[test]
    fn a_line_seen_before_is_offered_its_translation() {
        let memory = kept(&[line("行くぞ！", "Đi thôi!"), line("ドン", "Rầm")]);
        let page = [
            line("静かだ。", ""),
            line(" 行くぞ！\n", "Mình đi nào!"),
            line("ドン", ""),
        ];
        assert_eq!(
            recall(&memory, &page),
            [
                Offer {
                    line: 1,
                    translation: "Đi thôi!".to_string()
                },
                Offer {
                    line: 2,
                    translation: "Rầm".to_string()
                },
            ]
        );
        assert!(
            offers(&memory, "行くぞ", "").is_empty(),
            "another text is another line"
        );
    }

    #[test]
    fn a_line_that_already_has_an_earlier_translation_is_left_alone() {
        let memory = kept(&[line("うん", "Ừ."), line("うん", "Vâng.")]);
        assert_eq!(memory.len(), 1);
        assert!(offers(&memory, "うん", "Ừ.").is_empty());
        assert!(offers(&memory, "うん", " Vâng. ").is_empty());
        // The latest one comes first.
        assert_eq!(offers(&memory, "うん", "Được."), ["Vâng.", "Ừ."]);
    }

    #[test]
    fn composed_and_decomposed_text_are_the_same_line() {
        // が and ế, each written with separate marks.
        let memory = kept(&[line("か\u{3099}んばれ", "Cô\u{301} lên!")]);
        assert_eq!(memory[0].source, "がんばれ");
        assert_eq!(offers(&memory, "がんばれ", ""), ["Cố lên!"]);
        assert!(offers(&memory, "がんばれ", "Cố lên!").is_empty());
    }

    #[test]
    fn languages_do_not_mix() {
        let memory = kept(&[
            line("凪", "Nagi"),
            PageLine {
                language: "en".to_string(),
                ..line("凪", "Calm")
            },
        ]);
        assert_eq!(memory.len(), 2);
        assert_eq!(offers(&memory, "凪", ""), ["Nagi"]);
    }

    #[test]
    fn lines_without_words_or_a_translation_are_not_kept() {
        let long = "あ".repeat(501);
        let mut memory = Vec::new();
        let page = [
            line("……", "..."),
            line("！？", "!?"),
            line("東口", " "),
            line("", "Một câu thêm"),
            line("OK", "OK"),
            line(&long, "Dài"),
            line("行こう", "Đi thôi"),
        ];
        assert_eq!(remember(&mut memory, &page), 1);
        assert_eq!(memory.len(), 1);
    }

    #[test]
    fn the_lines_seen_longest_ago_make_room() {
        let mut memory = kept(
            &(0..MAX_LINES)
                .map(|i| line(&format!("行{i}"), "x"))
                .collect::<Vec<_>>(),
        );
        assert_eq!(
            remember(&mut memory, &[line("行0", "y"), line("新", "z")]),
            2
        );
        assert_eq!(memory.len(), MAX_LINES);
        assert_eq!(offers(&memory, "行0", ""), ["y", "x"]);
        assert!(offers(&memory, "行1", "").is_empty());
        assert_eq!(offers(&memory, "行2", ""), ["x"]);

        for text in ["a", "b", "c", "d"] {
            remember(&mut memory, &[line("新", text)]);
        }
        assert_eq!(offers(&memory, "新", ""), ["d", "c", "b"]);
    }

    #[test]
    fn a_translation_can_be_forgotten() {
        let mut memory = kept(&[line("うん", "Ừ."), line("うん", "Vânng.")]);
        forget(&mut memory, &line("うん", "Vânng."));
        assert_eq!(offers(&memory, "うん", ""), ["Ừ."]);
        forget(&mut memory, &line("はい", "Ừ."));
        forget(&mut memory, &line("うん", "Ừ."));
        assert!(memory.is_empty());
    }
}
