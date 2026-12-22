//! What the user says, as text, with Whisper.

use super::mel;
use ort::{
    session::{RunOptions, Session, SessionInputValue},
    value::{DynValue, TensorRef},
};
use std::{borrow::Cow, collections::HashMap};

/// Whisper's tokens below this are text; the ones from here on are commands.
const TEXT_END: usize = 50257;
const END: usize = 50257;
const START: i64 = 50258;
const ENGLISH: usize = 50259;
const VIETNAMESE: usize = 50278;
/// Fast Vietnamese takes about 7 tokens a second. Past this Whisper is
/// repeating itself, which it does until it reaches its own limit of 448.
const TOKENS_PER_SECOND: usize = 12;
const MAX_TOKENS: usize = 300;

/// Words Whisper should expect, as tokens. With them "font" is no longer heard as "phong".
/// "Lilyzono Studio: trang, thoại, bản dịch, font, cỡ chữ, lời dẫn, quét thoại,
/// xóa chữ, xuất tệp, cài đặt."
const HINT_VI: [i64; 49] = [
    24669, 89, 8957, 13500, 25, 504, 656, 11, 27899, 12745, 11, 272, 31926, 274, 46829, 11, 10703,
    11, 9613, 94, 417, 12225, 11, 287, 21024, 274, 35400, 11, 421, 4051, 27899, 12745, 11, 2031,
    812, 64, 417, 12225, 11, 41104, 12436, 256, 8471, 79, 11, 269, 21971, 2934, 38248,
];
/// "Lilyzono Studio: page, dialogue, translation, font, text size, caption, find text,
/// remove text, export, settings."
const HINT_EN: [i64; 27] = [
    24669, 89, 8957, 13500, 25, 3028, 11, 10221, 11, 12853, 11, 10703, 11, 2487, 2744, 11, 31974,
    11, 915, 2487, 11, 4159, 2487, 11, 10725, 11, 6257,
];

/// Tokens OpenAI suppresses: symbols and sound descriptions such as "(music)".
const SUPPRESSED: [usize; 81] = [
    1, 2, 7, 8, 9, 10, 14, 25, 26, 27, 28, 29, 31, 58, 59, 60, 61, 62, 63, 90, 91, 92, 93, 359,
    503, 522, 542, 873, 893, 902, 918, 922, 931, 1350, 1853, 1982, 2460, 2627, 3246, 3253, 3268,
    3536, 3846, 3961, 4183, 4667, 6585, 6647, 7273, 9061, 9383, 10428, 10929, 11938, 12033, 12331,
    12562, 13793, 14157, 14635, 15265, 15618, 16553, 16604, 18362, 18956, 20075, 21675, 22520,
    26130, 26161, 26435, 28279, 29464, 31650, 32302, 32470, 36865, 42863, 47425, 49870,
];
const SPACE: usize = 220;

/// How the two Whisper sizes differ.
#[derive(Clone, Copy)]
pub struct Shape {
    pub mel_bands: usize,
    pub layers: usize,
    pub heads: usize,
    pub width: usize,
    /// large-v3 has one more language, so its command tokens after them are one higher.
    pub shift: i64,
}

pub const TURBO: Shape = Shape {
    mel_bands: 128,
    layers: 4,
    heads: 20,
    width: 1280,
    shift: 1,
};
pub const SMALL: Shape = Shape {
    mel_bands: 80,
    layers: 12,
    heads: 12,
    width: 768,
    shift: 0,
};

/// What the decoder looks up in a recording, by the name of its input.
pub type Heard = Vec<(String, DynValue)>;

type Cache = HashMap<String, (Vec<i64>, Vec<f32>)>;

/// A model that reads tokens one after another and scores what comes next.
trait Reader {
    /// Reads `tokens` after the ones before. The scores after each of the last `count`.
    fn read(&mut self, tokens: &[i64], count: usize) -> Result<Vec<Vec<f32>>, String>;
    /// Forgets all but the first `count` tokens.
    fn keep(&mut self, count: usize);
}

struct Decoder<'a> {
    session: &'a mut Session,
    shape: Shape,
    heard: &'a Heard,
    /// What it keeps of the tokens before.
    cache: Cache,
}

impl Reader for Decoder<'_> {
    fn read(&mut self, tokens: &[i64], count: usize) -> Result<Vec<Vec<f32>>, String> {
        let shape = self.shape;
        let empty = vec![1, shape.heads as i64, 0, (shape.width / shape.heads) as i64];
        let cached = [!self.cache.is_empty()];
        let error = |e: ort::Error| e.to_string();
        let mut inputs: Vec<(Cow<str>, SessionInputValue)> = vec![
            (
                "input_ids".into(),
                TensorRef::from_array_view(([1, tokens.len()], tokens))
                    .map_err(error)?
                    .into(),
            ),
            (
                "use_cache_branch".into(),
                TensorRef::from_array_view(([1usize], &cached[..]))
                    .map_err(error)?
                    .into(),
            ),
        ];
        for layer in 0..shape.layers {
            for part in ["key", "value"] {
                let name = format!("{layer}.decoder.{part}");
                let (dims, values) = self
                    .cache
                    .get(&name)
                    .map_or((&empty, &[][..]), |(dims, values)| (dims, values));
                let tensor = TensorRef::from_array_view((dims.clone(), values)).map_err(error)?;
                inputs.push((format!("past_key_values.{name}").into(), tensor.into()));
            }
        }
        for (name, value) in self.heard {
            inputs.push((name.into(), value.into()));
        }
        let outputs = self.session.run(inputs).map_err(error)?;
        let (dims, scores) = outputs["logits"]
            .try_extract_tensor::<f32>()
            .map_err(error)?;
        let vocabulary = dims[2] as usize;
        let last = scores[scores.len() - count * vocabulary..]
            .chunks_exact(vocabulary)
            .map(<[f32]>::to_vec)
            .collect();
        let mut fresh = Cache::new();
        for (name, value) in &outputs {
            // What was heard does not change.
            let name = name.strip_prefix("present.").unwrap_or_default();
            if name.contains(".decoder.") {
                let (dims, values) = value.try_extract_tensor::<f32>().map_err(error)?;
                fresh.insert(name.to_string(), (dims.to_vec(), values.to_vec()));
            }
        }
        drop(outputs);
        self.cache = fresh;
        Ok(last)
    }

    fn keep(&mut self, count: usize) {
        if count == 0 {
            self.cache.clear();
        }
        for (dims, values) in self.cache.values_mut() {
            // Batch, heads, tokens, width.
            *values = first_tokens(values, dims[2] as usize, dims[3] as usize, count);
            dims[2] = count as i64;
        }
    }
}

/// The part of `values`, `tokens` rows of `width` for each head, about the first `count` tokens.
fn first_tokens(values: &[f32], tokens: usize, width: usize, count: usize) -> Vec<f32> {
    values
        .chunks_exact(tokens * width)
        .flat_map(|head| &head[..count * width])
        .copied()
        .collect()
}

/// The most likely next token.
fn choose(scores: &mut [f32], first: bool) -> usize {
    for token in SUPPRESSED {
        scores[token] = f32::NEG_INFINITY;
    }
    if first {
        scores[SPACE] = f32::NEG_INFINITY;
        scores[END] = f32::NEG_INFINITY;
    }
    let mut best = 0;
    for (token, score) in scores[..=END].iter().enumerate() {
        if *score > scores[best] {
            best = token;
        }
    }
    best
}

/// What the encoder makes of a recording, for [`transcribe`].
pub fn encode(
    encoder: &mut Session,
    shape: Shape,
    samples: &[f32],
    options: &RunOptions,
) -> Result<Heard, String> {
    let error = |e: ort::Error| e.to_string();
    let features = mel::log_mel(samples, shape.mel_bands);
    let input = TensorRef::from_array_view(([1, shape.mel_bands, mel::FRAMES], &features[..]))
        .map_err(error)?;
    let outputs = encoder
        .run_with_options(ort::inputs!["input_features" => input], options)
        .map_err(error)?;
    let mut heard = Vec::new();
    for (name, value) in outputs {
        let (dims, values) = value.try_extract_tensor::<f32>().map_err(error)?;
        let width = (shape.width / shape.heads) as i64;
        if dims[..] != [1, shape.heads as i64, mel::FRAMES as i64 / 2, width] {
            return Err("The speech model returned a result of the wrong size".into());
        }
        if !values.iter().all(|value| value.is_finite()) {
            return Err("The speech model returned invalid numbers".into());
        }
        heard.push((format!("past_key_values.{name}"), value));
    }
    Ok(heard)
}

/// Reads `prompt` and goes on with the most likely tokens, `limit` at most, until `stop`.
///
/// `draft` is what they may be. The model reads it together with the prompt,
/// which takes little longer than the prompt alone, and it counts for as long
/// as the model would have chosen the same: so it changes the time, not the text.
fn go_on(
    reader: &mut impl Reader,
    prompt: &[i64],
    draft: &[usize],
    limit: usize,
    stop: &dyn Fn() -> bool,
) -> Result<Vec<usize>, String> {
    let mut text: Vec<usize> = Vec::new();
    let mut guess = &draft[..draft.len().min(limit)];
    'read: loop {
        reader.keep(0);
        let mut tokens = prompt.to_vec();
        tokens.extend(text.iter().chain(guess).map(|token| *token as i64));
        let mut scores = reader.read(&tokens, guess.len() + 1)?;
        let before = text.len();
        let same = (0..guess.len())
            .take_while(|&i| choose(&mut scores[i], before + i == 0) == guess[i])
            .count();
        reader.keep(prompt.len() + before + same);
        text.extend(&guess[..same]);
        // One token of the draft was wrong, and at first those after it are in doubt.
        let rest = guess.get(same + 1..).unwrap_or_default();
        let mut scores = scores.swap_remove(same);
        let from = text.len();
        while text.len() < limit && !stop() {
            let token = choose(&mut scores, text.is_empty());
            if token == END {
                break;
            }
            text.push(token);
            if let Some(more) = again(&text[from..], rest) {
                guess = &more[..more.len().min(limit - text.len())];
                continue 'read;
            }
            scores = reader.read(&[token as i64], 1)?.swap_remove(0);
        }
        return Ok(text);
    }
}

/// Reading a draft of this many tokens takes less time than finding them one by one.
const WORTH: usize = 6;

/// What follows in the draft where it goes on like the last two tokens of `text`.
fn again<'a>(text: &[usize], draft: &'a [usize]) -> Option<&'a [usize]> {
    let last = text.last_chunk::<2>()?;
    let at = draft.windows(2).position(|pair| pair == last)?;
    Some(&draft[at + 2..]).filter(|more| more.len() >= WORTH)
}

/// The words in a recording of `samples` samples in which someone speaks
/// Vietnamese or English, as tokens.
///
/// `draft` are the words found in the beginning of the same recording. After
/// `stop` the words are only those found so far.
pub fn transcribe(
    decoder: &mut Session,
    shape: Shape,
    heard: &Heard,
    samples: usize,
    draft: &[usize],
    stop: &dyn Fn() -> bool,
) -> Result<Vec<usize>, String> {
    let mut decoder = Decoder {
        session: decoder,
        shape,
        heard,
        cache: Cache::new(),
    };
    // Only the start token first: the scores after it tell the language.
    let scores = decoder.read(&[START], 1)?.swap_remove(0);
    let (language, hint) = if scores[VIETNAMESE] >= scores[ENGLISH] {
        (VIETNAMESE, &HINT_VI[..])
    } else {
        (ENGLISH, &HINT_EN[..])
    };
    let mut prompt = vec![50361 + shape.shift];
    prompt.extend(hint);
    prompt.extend([
        START,
        language as i64,
        50359 + shape.shift,
        50363 + shape.shift,
    ]);
    let limit = (10 + samples * TOKENS_PER_SECOND / mel::RATE).min(MAX_TOKENS);
    go_on(&mut decoder, &prompt, draft, limit, stop)
}

/// The bytes each text token stands for.
pub struct Vocabulary(Vec<Vec<u8>>);

impl Vocabulary {
    /// From `vocab.json`, where GPT-2 writes every byte as a printable character.
    pub fn parse(json: &[u8]) -> Result<Vocabulary, String> {
        let entries: HashMap<String, usize> =
            serde_json::from_slice(json).map_err(|e| e.to_string())?;
        let mut byte_of = HashMap::new();
        let mut spare = 256;
        for byte in 0..=255u8 {
            let printable = matches!(byte, 33..=126 | 161..=172 | 174..=255);
            let code = if printable { u32::from(byte) } else { spare };
            spare += u32::from(!printable);
            byte_of.insert(char::from_u32(code).expect("below the surrogates"), byte);
        }
        let mut tokens = vec![Vec::new(); TEXT_END];
        for (word, id) in entries {
            if let Some(slot) = tokens.get_mut(id) {
                *slot = word
                    .chars()
                    .map(|c| byte_of.get(&c).copied())
                    .collect::<Option<_>>()
                    .ok_or("vocab.json has a character that is no byte")?;
            }
        }
        Ok(Vocabulary(tokens))
    }

    pub fn text(&self, tokens: &[usize]) -> String {
        let bytes: Vec<u8> = tokens
            .iter()
            .filter_map(|token| self.0.get(*token))
            .flatten()
            .copied()
            .collect();
        String::from_utf8_lossy(&bytes).trim().to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_become_text() {
        // " trang", "a", and "ạ" as two tokens that are no text on their own.
        let json = r#"{"Ġtrang": 0, "a": 1, "á": 2, "º¡": 3, "<|vi|>": 50278}"#;
        let words = Vocabulary::parse(json.as_bytes()).unwrap();
        assert_eq!(words.text(&[0, 1]), "tranga");
        assert_eq!(words.text(&[0, 2, 3]), "trangạ");
        assert!(Vocabulary::parse(b"[]").is_err());
    }

    /// Says `said` after a prompt of 3 tokens. After a wrong token it says something else.
    struct Parrot {
        said: Vec<usize>,
        read: Vec<i64>,
        times: usize,
    }

    impl Reader for Parrot {
        fn read(&mut self, tokens: &[i64], count: usize) -> Result<Vec<Vec<f32>>, String> {
            self.times += 1;
            self.read.extend(tokens);
            let ends = self.read.len() + 1 - count..=self.read.len();
            Ok(ends
                .map(|end| {
                    let text = &self.read[3..end];
                    let right = text.iter().zip(&self.said).all(|(a, b)| *a == *b as i64);
                    let mut scores = vec![0.0; 51866];
                    let next = self.said.get(text.len()).copied().unwrap_or(END);
                    scores[if right { next } else { 999 }] = 1.0;
                    scores
                })
                .collect())
        }

        fn keep(&mut self, count: usize) {
            self.read.truncate(count);
        }
    }

    #[test]
    fn a_draft_changes_the_time_and_not_the_text() {
        let said = vec![400, 401, 402, 403];
        let go = |draft: &[usize], limit: usize| {
            let mut parrot = Parrot {
                said: said.clone(),
                read: Vec::new(),
                times: 0,
            };
            let text = go_on(&mut parrot, &[1, 2, 3], draft, limit, &|| false).unwrap();
            (text, parrot.times)
        };
        assert_eq!(go(&[], 20), (said.clone(), 5));
        // All of it, its beginning, a wrong end, too much, and nothing right.
        assert_eq!(go(&said, 20), (said.clone(), 1));
        assert_eq!(go(&[400, 401], 20), (said.clone(), 3));
        assert_eq!(go(&[400, 401, 77, 403], 20), (said.clone(), 3));
        assert_eq!(go(&[400, 401, 402, 403, 78], 20), (said.clone(), 1));
        assert_eq!(go(&[79], 20), (said.clone(), 5));
        assert_eq!(go(&said, 2), (said[..2].to_vec(), 1));
    }

    #[test]
    fn a_draft_is_used_again_after_a_wrong_word() {
        let said: Vec<usize> = (400..420).collect();
        let mut parrot = Parrot {
            said: said.clone(),
            read: Vec::new(),
            times: 0,
        };
        // The fourth token is another one, and the draft has one more after it.
        let mut draft = said[..18].to_vec();
        draft.splice(3..4, [77, 78]);
        let text = go_on(&mut parrot, &[1, 2, 3], &draft, 50, &|| false).unwrap();
        assert_eq!(text, said);
        // The draft, three tokens until it fits again, its rest, two more and the end.
        assert_eq!(parrot.times, 1 + 2 + 1 + 2);
    }

    #[test]
    fn a_stopped_recording_keeps_the_words_so_far() {
        let mut parrot = Parrot {
            said: vec![400, 401, 402],
            read: Vec::new(),
            times: 0,
        };
        let left = std::cell::Cell::new(2);
        let stop = || {
            left.set(left.get() - 1);
            left.get() < 0
        };
        let text = go_on(&mut parrot, &[1, 2, 3], &[], 20, &stop).unwrap();
        assert_eq!(text, [400, 401]);
    }

    #[test]
    fn tokens_are_forgotten_in_every_head() {
        // Two heads of three tokens, two numbers each.
        let values: Vec<f32> = (0..12u8).map(f32::from).collect();
        let kept = first_tokens(&values, 3, 2, 2);
        assert_eq!(kept, [0.0, 1.0, 2.0, 3.0, 6.0, 7.0, 8.0, 9.0]);
    }

    #[test]
    fn symbols_and_an_early_end_are_not_chosen() {
        let mut scores = vec![0.0; 51866];
        scores[END] = 9.0;
        scores[7] = 8.0;
        scores[50300] = 20.0;
        scores[400] = 5.0;
        assert_eq!(choose(&mut scores, true), 400);
        scores[END] = 9.0;
        assert_eq!(choose(&mut scores, false), END);
    }
}
