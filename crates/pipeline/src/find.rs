//! Find and replace over the lines of a project.
//!
//! Text is compared in NFC, because Vietnamese reaches a project both composed (`ế`) and
//! decomposed (`e` with two marks), and both look the same on the page. Everything outside a match
//! is copied as it was, whatever its form.

use std::ops::Range;

use icu_normalizer::ComposingNormalizerBorrowed;
use icu_normalizer::properties::CanonicalCompositionBorrowed;
use icu_properties::CodePointMapData;
use icu_properties::props::{GeneralCategory, GeneralCategoryGroup};
use lilyzono_js_text::{is_js_whitespace, utf16_len};

use crate::quality::{is_cjk, is_word_char};

/// Letters shown before and after a match, enough to recognise the line in a narrow list.
const CONTEXT_BEFORE: usize = 28;
const CONTEXT_AFTER: usize = 60;

/// What to look for in a line.
#[derive(Clone, Copy, Debug)]
pub struct Search<'a> {
    pub text: &'a str,
    pub match_case: bool,
    pub whole_word: bool,
}

/// One match, with the text around it for a list of results.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Match {
    /// Position in the line, in UTF-16 units as JavaScript counts them.
    pub start: usize,
    pub end: usize,
    pub before: String,
    pub text: String,
    pub after: String,
}

/// A letter with its marks: the smallest piece that can be matched or replaced, so that a search
/// for `e` does not take the letter away from the marks of a decomposed `ế`.
struct Letter {
    /// The letter as it is compared.
    key: String,
    /// Its bytes in the line.
    bytes: Range<usize>,
}

fn is_mark(ch: char) -> bool {
    GeneralCategoryGroup::Mark.contains(CodePointMapData::<GeneralCategory>::new().get(ch))
}

fn letters(text: &str, match_case: bool) -> Vec<Letter> {
    let nfc = ComposingNormalizerBorrowed::new_nfc();
    let composition = CanonicalCompositionBorrowed::new();
    let mut letters: Vec<Letter> = Vec::new();
    for (at, ch) in text.char_indices() {
        let end = at + ch.len_utf8();
        if !ch.is_ascii()
            && let Some(last) = letters.last_mut()
            // Korean vowels and final consonants are not marks, but compose like them.
            && (is_mark(ch)
                || (last.key.chars().next_back())
                    .is_some_and(|before| composition.compose(before, ch).is_some()))
        {
            last.key.push(ch);
            last.key = nfc.normalize(&last.key).into_owned();
            last.bytes.end = end;
            continue;
        }
        letters.push(Letter {
            key: if is_js_whitespace(ch) {
                // A line break typed into a balloon still separates two words of a phrase.
                " ".to_string()
            } else {
                nfc.normalize(ch.encode_utf8(&mut [0; 4])).into_owned()
            },
            bytes: at..end,
        });
    }
    if !match_case {
        for letter in &mut letters {
            letter.key = letter.key.to_lowercase();
        }
    }
    letters
}

/// Whether a word goes on from `left` to `right`. Chinese, Japanese and Korean put no space between
/// a name and what follows it, so a word can end next to any of their letters.
fn joined(left: &Letter, right: &Letter) -> bool {
    let first = |letter: &Letter| letter.key.chars().next();
    let (Some(left), Some(right)) = (first(left), first(right)) else {
        return false;
    };
    is_word_char(left) && is_word_char(right) && !is_cjk(left) && !is_cjk(right)
}

/// Matches from left to right that do not overlap, as positions in `line`.
fn matches(line: &[Letter], search: &Search) -> Vec<Range<usize>> {
    let wanted = letters(search.text, search.match_case);
    let mut found = Vec::new();
    if wanted.is_empty() {
        return found;
    }
    let mut start = 0;
    while start + wanted.len() <= line.len() {
        let end = start + wanted.len();
        let same = line[start..end]
            .iter()
            .zip(&wanted)
            .all(|(a, b)| a.key == b.key);
        let whole = || {
            (start == 0 || !joined(&line[start - 1], &line[start]))
                && (end == line.len() || !joined(&line[end - 1], &line[end]))
        };
        if same && (!search.whole_word || whole()) {
            found.push(start..end);
            start = end;
        } else {
            start += 1;
        }
    }
    found
}

/// Text on one row, for a list of results.
fn one_row(text: &str) -> String {
    text.chars()
        .map(|ch| if is_js_whitespace(ch) { ' ' } else { ch })
        .collect()
}

/// Every match of `search` in `text`.
pub fn find_text(text: &str, search: &Search) -> Vec<Match> {
    let line = letters(text, search.match_case);
    matches(&line, search)
        .into_iter()
        .map(|found| {
            let bytes = line[found.start].bytes.start..line[found.end - 1].bytes.end;
            let before = found.start.saturating_sub(CONTEXT_BEFORE);
            let after = (found.end + CONTEXT_AFTER).min(line.len());
            let mut around = (
                one_row(&text[line[before].bytes.start..bytes.start]),
                one_row(&text[bytes.end..line[after - 1].bytes.end]),
            );
            if before > 0 {
                around.0.insert(0, '…');
            }
            if after < line.len() {
                around.1.push('…');
            }
            let start = utf16_len(&text[..bytes.start]);
            Match {
                start,
                end: start + utf16_len(&text[bytes.clone()]),
                before: around.0,
                text: one_row(&text[bytes]),
                after: around.1,
            }
        })
        .collect()
}

/// `text` with every match replaced, or only the one that starts at `only`, and how many were.
/// `None` when there is nothing to replace.
pub fn replace_text(
    text: &str,
    search: &Search,
    replacement: &str,
    only: Option<usize>,
) -> Option<(String, usize)> {
    let line = letters(text, search.match_case);
    let mut out = String::with_capacity(text.len());
    let mut copied = 0;
    let mut count = 0;
    for found in matches(&line, search) {
        let start = line[found.start].bytes.start;
        if only.is_some_and(|wanted| wanted != utf16_len(&text[..start])) {
            continue;
        }
        out.push_str(&text[copied..start]);
        out.push_str(replacement);
        copied = line[found.end - 1].bytes.end;
        count += 1;
    }
    out.push_str(&text[copied..]);
    (count > 0).then_some((out, count))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn search(text: &str) -> Search<'_> {
        Search {
            text,
            match_case: false,
            whole_word: false,
        }
    }

    fn whole(text: &str) -> Search<'_> {
        Search {
            whole_word: true,
            ..search(text)
        }
    }

    fn count(line: &str, search: &Search) -> usize {
        find_text(line, search).len()
    }

    fn decomposed(text: &str) -> String {
        icu_normalizer::DecomposingNormalizerBorrowed::new_nfd()
            .normalize(text)
            .into_owned()
    }

    #[test]
    fn composed_and_decomposed_vietnamese_are_the_same_text() {
        let line = "Thế thì tớ về đây.";
        for text in [line.to_string(), decomposed(line)] {
            for wanted in ["thế".to_string(), decomposed("thế")] {
                assert_eq!(count(&text, &search(&wanted)), 1, "{text:?} {wanted:?}");
            }
        }
        // Marks typed in another order than NFD writes them.
        assert_eq!(count("vie\u{302}\u{323}t", &search("việt")), 1);
        assert_eq!(count("vie\u{323}\u{302}t", &search("việt")), 1);
    }

    #[test]
    fn a_letter_is_never_found_inside_a_letter_with_marks() {
        for text in ["Thế".to_string(), decomposed("Thế")] {
            assert_eq!(count(&text, &search("the")), 0, "{text:?}");
            assert_eq!(count(&text, &search("thê")), 0, "{text:?}");
        }
        assert_eq!(
            count("đi", &search("di")),
            0,
            "đ is a letter of its own, not a d"
        );
    }

    #[test]
    fn case_covers_vietnamese_capitals() {
        assert_eq!(count("ĐỨC ƠI!", &search("đức ơi")), 1);
        assert_eq!(count(&decomposed("ĐỨC ƠI!"), &search("Đức")), 1);
        let exact = Search {
            match_case: true,
            ..search("Đức")
        };
        assert_eq!(count("ĐỨC và Đức", &exact), 1);
        assert_eq!(find_text("ĐỨC và Đức", &exact)[0].start, 7);
    }

    #[test]
    fn whole_word_knows_vietnamese_letters() {
        assert_eq!(count("Thanh gọi anh, anh ơi!", &whole("anh")), 2);
        assert_eq!(count("Thanh gọi anh, anh ơi!", &search("anh")), 3);
        // JavaScript's \b takes ơ and ớ for the end of a word.
        for text in ["tới tơ".to_string(), decomposed("tới tơ")] {
            assert_eq!(count(&text, &whole("t")), 0, "{text:?}");
            assert_eq!(count(&text, &whole("tơ")), 1, "{text:?}");
        }
        assert_eq!(count("“Nagi”, Nagi’s, Nagi-chan", &whole("nagi")), 3);
        assert_eq!(count("Phòng 10, 100", &whole("10")), 1);
        // The end of the search is no letter, so there is no word to finish.
        assert_eq!(count("Nagi...ơi", &whole("nagi...")), 1);
    }

    #[test]
    fn whole_word_needs_no_space_beside_japanese_korean_and_chinese() {
        assert_eq!(count("凪は強い", &whole("凪")), 1);
        assert_eq!(count("나기는", &whole("나기")), 1);
        assert_eq!(count("JVRは", &whole("jvr")), 1);
        // Letters typed one by one make the same syllables.
        assert_eq!(
            count("\u{1102}\u{1161}\u{1100}\u{1175}", &search("나기")),
            1
        );
        assert_eq!(count("か\u{3099}", &search("が")), 1);
        assert_eq!(count("か\u{3099}", &search("か")), 0);
    }

    #[test]
    fn a_phrase_is_found_across_a_line_break() {
        assert_eq!(count("Kiếm sĩ\nbóng đêm", &search("sĩ bóng")), 1);
        assert_eq!(count("Kiếm sĩ\u{a0}bóng đêm", &search("sĩ bóng")), 1);
        assert_eq!(count("Kiếm sĩ  bóng đêm", &search("sĩ bóng")), 0);
        assert_eq!(count("Kiếm sĩ", &search("")), 0);
    }

    #[test]
    fn signs_of_a_pattern_are_ordinary_text() {
        assert_eq!(count("a.b (c) $& \\1", &search("(c) $&")), 1);
        assert_eq!(count("a.b", &search("a?b")), 0);
        assert_eq!(
            replace_text("Hả?", &search("?"), "$&\\0", None),
            Some(("Hả$&\\0".to_string(), 1))
        );
    }

    #[test]
    fn a_match_gives_its_place_in_utf16_and_the_text_around_it() {
        let line = format!("😀 {}\nNagi {}", "x".repeat(40), "y".repeat(80));
        assert_eq!(
            find_text(&line, &search("nagi")),
            [Match {
                start: 44,
                end: 48,
                before: format!("…{} ", "x".repeat(27)),
                text: "Nagi".to_string(),
                after: format!(" {}…", "y".repeat(59)),
            }]
        );
        assert_eq!(
            find_text("Nagi", &search("nagi")),
            [Match {
                start: 0,
                end: 4,
                before: String::new(),
                text: "Nagi".to_string(),
                after: String::new(),
            }]
        );
    }

    #[test]
    fn replacing_keeps_the_rest_of_the_line_byte_for_byte() {
        // Mixed forms, a line break and double spaces outside the matches stay.
        let line = format!("{}  nagi ơi,\nNAGI {}", decomposed("Thế"), "đấy");
        assert_eq!(
            replace_text(&line, &search("Nagi"), "Nagisa", None),
            Some((
                format!("{}  Nagisa ơi,\nNagisa {}", decomposed("Thế"), "đấy"),
                2
            ))
        );
        assert_eq!(
            replace_text(&decomposed("tớ, tớ"), &search("tớ"), "mình", None),
            Some(("mình, mình".to_string(), 2))
        );
        assert_eq!(
            replace_text(&line, &search("Rei"), "x", None),
            None,
            "a line without a match is not an edit"
        );
        assert_eq!(
            replace_text("ha ha ha", &search("ha "), "", None),
            Some(("ha".to_string(), 2))
        );
    }

    #[test]
    fn one_match_can_be_replaced_by_its_place() {
        let line = "😀 Nagi, Nagi!";
        let found = find_text(line, &search("nagi"));
        assert_eq!(found.len(), 2);
        assert_eq!(
            replace_text(line, &search("nagi"), "Rei", Some(found[1].start)),
            Some(("😀 Nagi, Rei!".to_string(), 1))
        );
        assert_eq!(replace_text(line, &search("nagi"), "Rei", Some(4)), None);
        // The replacement can hold the text looked for without being searched again.
        assert_eq!(
            replace_text("Nagi", &search("nagi"), "Nagi Nagi", None),
            Some(("Nagi Nagi".to_string(), 1))
        );
    }
}
