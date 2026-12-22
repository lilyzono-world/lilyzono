//! What the user says, as text, with Whisper.

use super::mel;
use ort::{
    session::{Session, SessionInputValue},
    value::TensorRef,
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

type Cache = HashMap<String, (Vec<i64>, Vec<f32>)>;

struct Decoder<'a> {
    session: &'a mut Session,
    shape: Shape,
    heard: &'a [f32],
    cache: Cache,
}

impl Decoder<'_> {
    /// Feeds `tokens` after the ones before and returns the scores at the last of them.
    fn step(&mut self, tokens: &[i64]) -> Result<Vec<f32>, String> {
        let first = self.cache.is_empty();
        let shape = self.shape;
        let empty = vec![1, shape.heads as i64, 0, (shape.width / shape.heads) as i64];
        let cached = [!first];
        let error = |e: ort::Error| e.to_string();
        let mut inputs: Vec<(Cow<str>, SessionInputValue)> = vec![
            (
                "input_ids".into(),
                TensorRef::from_array_view(([1, tokens.len()], tokens))
                    .map_err(error)?
                    .into(),
            ),
            (
                "encoder_hidden_states".into(),
                TensorRef::from_array_view((
                    [1, self.heard.len() / shape.width, shape.width],
                    self.heard,
                ))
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
            for part in [
                "decoder.key",
                "decoder.value",
                "encoder.key",
                "encoder.value",
            ] {
                let name = format!("{layer}.{part}");
                let (dims, values) = self
                    .cache
                    .get(&name)
                    .map_or((&empty, &[][..]), |(dims, values)| (dims, values));
                let tensor = TensorRef::from_array_view((dims.clone(), values)).map_err(error)?;
                inputs.push((format!("past_key_values.{name}").into(), tensor.into()));
            }
        }
        let outputs = self.session.run(inputs).map_err(error)?;
        let (dims, scores) = outputs["logits"]
            .try_extract_tensor::<f32>()
            .map_err(error)?;
        let vocabulary = dims[2] as usize;
        let last = scores[scores.len() - vocabulary..].to_vec();
        let mut fresh = Cache::new();
        for (name, value) in &outputs {
            // What was heard does not change, and later steps return it empty.
            let Some(name) = name.strip_prefix("present.") else {
                continue;
            };
            if first || name.contains(".decoder.") {
                let (dims, values) = value.try_extract_tensor::<f32>().map_err(error)?;
                fresh.insert(name.to_string(), (dims.to_vec(), values.to_vec()));
            }
        }
        drop(outputs);
        self.cache.extend(fresh);
        Ok(last)
    }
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
pub fn encode(encoder: &mut Session, shape: Shape, samples: &[f32]) -> Result<Vec<f32>, String> {
    let features = mel::log_mel(samples, shape.mel_bands);
    let input = TensorRef::from_array_view(([1, shape.mel_bands, mel::FRAMES], &features[..]))
        .map_err(|e| e.to_string())?;
    let outputs = encoder
        .run(ort::inputs!["input_features" => input])
        .map_err(|e| e.to_string())?;
    let (_, heard) = outputs["last_hidden_state"]
        .try_extract_tensor::<f32>()
        .map_err(|e| e.to_string())?;
    if heard.is_empty() || !heard.len().is_multiple_of(shape.width) {
        return Err("The speech model returned a result of the wrong size".into());
    }
    if !heard.iter().all(|value| value.is_finite()) {
        return Err("The speech model returned invalid numbers".into());
    }
    Ok(heard.to_vec())
}

/// The text of a recording of `samples` samples in which someone speaks Vietnamese or English.
pub fn transcribe(
    decoder: &mut Session,
    shape: Shape,
    vocabulary: &Vocabulary,
    heard: &[f32],
    samples: usize,
) -> Result<String, String> {
    let mut decoder = Decoder {
        session: decoder,
        shape,
        heard,
        cache: Cache::new(),
    };
    // Only the start token first: the scores after it tell the language.
    let scores = decoder.step(&[START])?;
    let vietnamese = scores[VIETNAMESE] >= scores[ENGLISH];
    decoder.cache.clear();
    let (language, hint) = if vietnamese {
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
    let mut scores = decoder.step(&prompt)?;
    let limit = (10 + samples * TOKENS_PER_SECOND / mel::RATE).min(MAX_TOKENS);
    let mut text = Vec::new();
    while text.len() < limit {
        let token = choose(&mut scores, text.is_empty());
        if token == END {
            break;
        }
        text.push(token);
        scores = decoder.step(&[token as i64])?;
    }
    Ok(vocabulary.text(&text))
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

    fn text(&self, tokens: &[usize]) -> String {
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
