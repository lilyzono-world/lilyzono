//! Reading sound effects and lettering on art with Baberu OCR: the model's
//! input and the choice of each token.
//!
//! These were in `frontend/translation/scene-ocr.ts` and keep its f64
//! arithmetic. Confidence stays in TypeScript because it needs `Math.exp` and
//! `Math.log`, whose last digits differ between browsers.

use icu_properties::CodePointMapData;
use icu_properties::props::{GeneralCategory, GeneralCategoryGroup};

/// Side of the model's square input.
pub const SIDE: usize = 224;
const MEAN: [f64; 3] = [0.485, 0.456, 0.406];
const STD: [f64; 3] = [0.229, 0.224, 0.225];

/// Token that ends the text.
pub const END: usize = 2;
/// The vocabulary starts after the model's special tokens.
const FIRST: usize = 4;
const VOCABULARY: usize = 14_626;

/// Planar RGB, normalised. `mask` (any RGBA whose alpha covers the lettering)
/// turns what it covers into ink on white paper; `inverse` is for light
/// lettering. Both images are [`SIDE`] px square.
pub fn input(rgba: &[u8], mask: Option<&[u8]>, inverse: bool) -> Vec<f32> {
    let mut channels = Vec::with_capacity(3 * SIDE * SIDE);
    for c in 0..3 {
        channels.extend(rgba.as_chunks::<4>().0.iter().enumerate().map(|(i, px)| {
            let value = f64::from(px[c]) / 255.0;
            let on_paper = match mask {
                Some(mask) => {
                    let ink = if inverse { value } else { 1.0 - value };
                    1.0 - ink * (f64::from(mask[4 * i + 3]) / 255.0)
                }
                None if inverse => 1.0 - value,
                None => value,
            };
            ((on_paper - MEAN[c]) / STD[c]) as f32
        }));
    }
    channels
}

pub struct Vocabulary {
    tokens: Vec<String>,
    /// Tokens that are one letter or digit, which may repeat less often.
    letters: Vec<bool>,
}

impl Vocabulary {
    /// None when this is not the pinned model's vocabulary.
    pub fn new(tokens: Vec<String>) -> Option<Self> {
        if tokens.len() != VOCABULARY {
            return None;
        }
        let letters = tokens.iter().map(|token| letter(token)).collect();
        Some(Self { tokens, letters })
    }

    /// How many logits the model returns for each token.
    pub fn classes(&self) -> usize {
        self.tokens.len() + FIRST
    }

    /// How many times in a row a token may appear.
    fn cap(&self, token: usize) -> usize {
        let letter = token
            .checked_sub(FIRST)
            .and_then(|index| self.letters.get(index));
        if letter == Some(&true) { 12 } else { 16 }
    }
}

/// One character of `\p{L}` or `\p{N}`, except the long vowel mark.
fn letter(token: &str) -> bool {
    let mut characters = token.chars();
    let (Some(ch), None) = (characters.next(), characters.next()) else {
        return false;
    };
    let category = CodePointMapData::<GeneralCategory>::new().get(ch);
    ch != 'ー'
        && (GeneralCategoryGroup::Letter.contains(category)
            || GeneralCategoryGroup::Number.contains(category))
}

/// The text read so far.
#[derive(Default)]
pub struct Reading {
    tokens: Vec<usize>,
    repeated: usize,
}

impl Reading {
    /// Chooses the next token, or [`END`]. Tokens already used are less
    /// likely, and one that keeps repeating is ruled out.
    pub fn next(&mut self, vocabulary: &Vocabulary, logits: &[f32]) -> usize {
        let previous = self.tokens.last().copied().unwrap_or(0);
        let exhausted = self.repeated >= vocabulary.cap(previous);
        let mut best = END;
        let mut score = f64::from(logits[END]);
        for (token, &logit) in logits.iter().enumerate().skip(FIRST) {
            let logit = f64::from(logit);
            // Used tokens only ever score lower, so most can be passed over.
            if logit <= score || (exhausted && token == previous) {
                continue;
            }
            let value = if !self.tokens.contains(&token) {
                logit
            } else if logit < 0.0 {
                logit * 1.2
            } else {
                logit / 1.2
            };
            if value > score {
                best = token;
                score = value;
            }
        }
        if best != END {
            self.repeated = if best == previous {
                self.repeated + 1
            } else {
                1
            };
            self.tokens.push(best);
        }
        best
    }

    pub fn text(&self, vocabulary: &Vocabulary) -> String {
        self.tokens
            .iter()
            .map(|&token| vocabulary.tokens[token - FIRST].as_str())
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vocabulary() -> Vocabulary {
        let mut tokens = vec!["、".to_owned(); VOCABULARY];
        tokens[0] = "ド".to_owned();
        tokens[1] = "ー".to_owned();
        Vocabulary::new(tokens).unwrap()
    }

    fn logits(vocabulary: &Vocabulary, values: &[(usize, f32)]) -> Vec<f32> {
        let mut logits = vec![-9.0; vocabulary.classes()];
        for &(token, value) in values {
            logits[token] = value;
        }
        logits
    }

    #[test]
    fn the_vocabulary_must_be_complete() {
        assert!(Vocabulary::new(vec!["あ".to_owned()]).is_none());
        assert!(letter("あ") && letter("7") && letter("Ⅷ"));
        assert!(!letter("ー") && !letter("ああ") && !letter("!") && !letter(""));
    }

    #[test]
    fn a_letter_repeats_twelve_times_and_a_long_vowel_sixteen() {
        let vocabulary = vocabulary();
        for (token, times) in [(4, 12), (5, 16)] {
            let logits = logits(&vocabulary, &[(END, 0.5), (token, 9.0)]);
            let mut reading = Reading::default();
            for _ in 0..times {
                assert_eq!(reading.next(&vocabulary, &logits), token);
            }
            assert_eq!(reading.next(&vocabulary, &logits), END);
            assert_eq!(reading.text(&vocabulary).chars().count(), times);
        }
    }

    #[test]
    fn used_tokens_lose_close_calls() {
        let vocabulary = vocabulary();
        let mut reading = Reading::default();
        let first = logits(&vocabulary, &[(4, 2.0)]);
        assert_eq!(reading.next(&vocabulary, &first), 4);
        let close = logits(&vocabulary, &[(4, 2.2), (5, 2.0)]);
        assert_eq!(reading.next(&vocabulary, &close), 5);
        let mut negative = logits(&vocabulary, &[(END, -1.1), (4, -1.0)]);
        assert_eq!(reading.next(&vocabulary, &negative), END);
        negative[4] = -0.9;
        assert_eq!(reading.next(&vocabulary, &negative), 4);
        assert_eq!(reading.text(&vocabulary), "ドード");
    }

    #[test]
    fn masked_input_is_ink_on_paper() {
        let rgba = [0, 0, 0, 255].repeat(SIDE * SIDE);
        let mut mask = vec![0; rgba.len()];
        mask[3] = 255;
        let white = ((1.0 - MEAN[0]) / STD[0]) as f32;
        let black = ((0.0 - MEAN[0]) / STD[0]) as f32;
        let channels = input(&rgba, Some(&mask), false);
        assert_eq!(channels.len(), 3 * SIDE * SIDE);
        assert_eq!(channels[..2], [black, white]);
        assert_eq!(input(&rgba, Some(&mask), true)[0], white);
        assert_eq!(input(&rgba, None, true)[0], white);
        assert_eq!(input(&rgba, None, false)[0], black);
    }
}
