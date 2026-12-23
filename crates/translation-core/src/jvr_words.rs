//! Hints for the JVR prompt: the Vietnamese lettering of a Japanese sound effect, and the
//! Vietnamese names of everyday words that a model often leaves in English or romaji.

use std::collections::HashMap;
use std::sync::LazyLock;

/// How a sound is lettered: once, and repeated or drawn out.
type Lettering = (&'static str, &'static str);

struct Sound {
    alone: Lettering,
    /// Among other sounds. ゴロゴロ alone is a cat or thunder, beside a clank it is a rolling
    /// wheel; a stem for a look, such as キラ, has no sound to go with others.
    among: Option<Lettering>,
}

/// By katakana stem.
static SOUNDS: LazyLock<HashMap<&str, Sound>> = LazyLock::new(|| {
    lines(include_str!("../data/jvr-sounds.txt"))
        .filter_map(|line| {
            let fields: Vec<&str> = line.split('|').collect();
            let [stem, once, repeated, rest @ ..] = &fields[..] else {
                return None;
            };
            let alone = (*once, *repeated);
            let among = match rest {
                [once, repeated] => (!once.is_empty()).then_some((*once, *repeated)),
                _ => Some(alone),
            };
            Some((*stem, Sound { alone, among }))
        })
        .collect()
});

/// The longest words first, so that 駅長 is not read as 駅.
static WORDS: LazyLock<Vec<(&str, &str)>> = LazyLock::new(|| {
    let mut words: Vec<_> = lines(include_str!("../data/jvr-words.txt"))
        .filter_map(|line| line.split_once('|'))
        .collect();
    words.sort_by_key(|(ja, _)| std::cmp::Reverse(ja.chars().count()));
    words
});

fn lines(text: &'static str) -> impl Iterator<Item = &'static str> {
    text.lines()
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
}

const MAX_WORDS: usize = 12;
const MAX_SOUNDS: usize = 4;

fn katakana(ch: char) -> char {
    match ch {
        'ぁ'..='ゖ' => char::from_u32(ch as u32 + 96).unwrap_or(ch),
        _ => ch,
    }
}

/// The shortest part of `text` whose repetition gives it.
fn unit(text: &str) -> &str {
    (text.char_indices().skip(1))
        .map(|(size, _)| &text[..size])
        .find(|unit| text.len().is_multiple_of(unit.len()) && text.replace(unit, "").is_empty())
        .unwrap_or(text)
}

/// The kana without the marks that only stretch or stop them.
fn plain_length(kana: &str) -> usize {
    kana.chars()
        .filter(|ch| !"ッーァィゥェォ".contains(*ch))
        .count()
}

/// The sound one run of kana stands for, and whether it is repeated or drawn out.
fn run_sound(run: &str) -> Option<(&'static Sound, bool)> {
    let find = |form: &str| {
        let (stem, sound) = SOUNDS.get_key_value(form)?;
        Some((sound, plain_length(run) > plain_length(stem)))
    };
    let plain = run.replace(['ッ', 'ー'], "");
    let short = plain.trim_end_matches(['ァ', 'ィ', 'ゥ', 'ェ', 'ォ']);
    let mut single: Vec<char> = short.chars().collect();
    single.dedup();
    let forms = [
        run.to_string(),
        run.trim_end_matches('ッ').to_string(),
        run.trim_end_matches(['ッ', 'ー']).to_string(),
        run.replace('ッ', ""),
        plain.clone(),
        short.to_string(),
        single.into_iter().collect(),
    ];
    forms
        .iter()
        .filter(|form| !form.is_empty())
        .find_map(|form| {
            find(form).or_else(|| {
                let unit = unit(form);
                (unit != form).then_some(())?;
                find(unit).or_else(|| find(unit.trim_end_matches(['ッ', 'ー'])))
            })
        })
}

/// How a Vietnamese comic letters this sound effect, beat for beat, or nothing when a part of it
/// is unknown.
pub fn sound_hint(ja: &str) -> Option<String> {
    let text: String = (ja.chars())
        .filter(|ch| !"!！?？「」『』()（）♪☆★♡".contains(*ch))
        .map(katakana)
        .collect();
    let is_gap = |ch: char| ch.is_whitespace() || "…‥・〜～~-、。，,".contains(ch);
    let runs: Vec<&str> = text.split(is_gap).filter(|run| !run.is_empty()).collect();
    let mixed = runs.iter().any(|run| *run != runs[0]);
    let mut lettered = Vec::new();
    for run in runs {
        if !run.chars().all(is_katakana) {
            return None;
        }
        let (sound, repeated) = run_sound(run)?;
        let (once, many) = if mixed { sound.among? } else { sound.alone };
        lettered.push(if repeated { many } else { once });
    }
    lettered.truncate(MAX_SOUNDS);
    (!lettered.is_empty()).then(|| lettered.join("... "))
}

fn is_kanji(ch: char) -> bool {
    matches!(ch, '\u{3400}'..='\u{9fff}' | '々')
}

fn is_katakana(ch: char) -> bool {
    matches!(ch, 'ァ'..='ヺ' | 'ー')
}

/// Whether the word at `at` stands on its own: 藤 is no plant in 佐藤, nor リス a squirrel in
/// リスト. Other words are long enough, or mixed enough, to be told by themselves.
fn is_whole_word(text: &str, at: usize, word: &str) -> bool {
    let is_same: fn(char) -> bool = if word.chars().all(is_katakana) {
        is_katakana
    } else if word.chars().count() == 1 && word.chars().all(is_kanji) {
        is_kanji
    } else {
        return true;
    };
    let before = text[..at].chars().next_back();
    let after = text[at + word.len()..].chars().next();
    !before.is_some_and(is_same) && !after.is_some_and(is_same)
}

/// The listed words that occur in these bubbles, each with its Vietnamese name.
pub fn word_hints<'a>(bubbles: impl Iterator<Item = &'a str>) -> Vec<(&'static str, &'static str)> {
    let mut text = bubbles.collect::<Vec<_>>().join("\n");
    let mut hints = Vec::new();
    for (ja, vi) in WORDS.iter() {
        let found: Vec<usize> = (text.match_indices(ja))
            .filter(|(at, _)| is_whole_word(&text, *at, ja))
            .map(|(at, _)| at)
            .collect();
        for at in found.iter().rev() {
            text.replace_range(*at..at + ja.len(), "\0");
        }
        if !found.is_empty() {
            hints.push((*ja, *vi));
            if hints.len() == MAX_WORDS {
                break;
            }
        }
    }
    hints
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn sounds_are_found_by_their_stem() {
        for (ja, vi) in [
            ("ドンッ!!", "RẦM"),
            ("どーん", "RẦM"),
            ("ドンドン", "RẦM RẦM"),
            ("ドン…ドン…", "RẦM... RẦM"),
            ("ガタガタッ", "LẠCH CẠCH"),
            ("ガタッ、ガタタッ", "CẠCH... LẠCH CẠCH"),
            ("ゴロゴロ", "ÙNG OÀNG"),
            ("ゴロゴロ…ガシャン", "LỤC CỤC... XOẢNG"),
            ("キラキラ", "LẤP LÁNH"),
            ("シュワワ〜", "XÈO XÈO"),
        ] {
            assert_eq!(sound_hint(ja).as_deref(), Some(vi), "{ja}");
        }
        for ja in ["", "…", "ドン太", "ヌヌネノ", "キラッ…ガシャン"] {
            assert_eq!(sound_hint(ja), None, "{ja}");
        }
    }

    #[test]
    fn the_longest_word_is_named() {
        let hints = word_hints(["駅長さん、縁側はどこ？"].into_iter());
        assert_eq!(hints, [("駅長", "trưởng ga"), ("縁側", "hiên nhà")]);
        assert!(word_hints(["ドンッ"].into_iter()).is_empty());
        let hints = word_hints(["佐藤さん、リストのリスは？", "藤が咲いた"].into_iter());
        assert_eq!(hints, [("リス", "sóc"), ("藤", "hoa tử đằng")]);
    }

    #[test]
    fn every_entry_is_vietnamese_and_listed_once() {
        let is_ja = |ch: char| matches!(ch, '\u{3040}'..='\u{30ff}' | '\u{4e00}'..='\u{9fff}');
        let data = [
            include_str!("../data/jvr-sounds.txt"),
            include_str!("../data/jvr-words.txt"),
        ];
        for text in data {
            let mut seen = HashSet::new();
            for line in lines(text) {
                let (ja, vi) = line.split_once('|').expect("ja|vi");
                assert!(
                    !ja.is_empty() && !vi.is_empty() && !vi.contains(is_ja),
                    "{line}"
                );
                assert!(seen.insert(ja), "{ja} twice");
            }
        }
        assert!(SOUNDS.len() > 700 && WORDS.len() > 400);
    }
}
