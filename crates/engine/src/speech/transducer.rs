//! What the user says, as text, with a Zipformer transducer from icefall.
//!
//! The encoder hears the whole recording at once. The joiner then goes through it in steps of
//! 40 ms, and at each one either writes a token or goes on; the decoder tells it the last two
//! tokens written.

use super::fbank;
use ort::{
    session::{RunOptions, Session},
    value::TensorRef,
};

const BLANK: usize = 0;
const UNKNOWN: usize = 2;
/// Before the first token. icefall's decoder takes -1 for nothing at all; with two blanks the
/// first word of a short command was often lost.
const START: [i64; 2] = [-1, BLANK as i64];

/// Quiet around the recording, as the words of a request may begin and end with it.
const PADDING: usize = fbank::RATE * 3 / 10;
/// The models were trained with recordings about this loud, and the small English one hears
/// nothing in quiet ones: of 60 it got 62% of the words wrong as they were, and 14% like this.
const LOUDNESS: f64 = 0.05;
/// Below this there is only noise to make louder.
const SILENT: f64 = 1e-5;

/// The recording as the model gets it.
fn prepare(samples: &[f32]) -> Vec<f32> {
    let power = samples.iter().map(|v| f64::from(*v).powi(2)).sum::<f64>();
    let loudness = (power / samples.len().max(1) as f64).sqrt();
    let gain = if loudness < SILENT {
        1.0
    } else {
        (LOUDNESS / loudness) as f32
    };
    let mut out = vec![0.0; PADDING];
    out.extend(samples.iter().map(|v| v * gain));
    out.resize(out.len() + PADDING, 0.0);
    out
}

/// The pieces of words that a model writes, from its `tokens.txt`.
pub struct Tokens(Vec<String>);

impl Tokens {
    pub fn parse(text: &str) -> Result<Tokens, String> {
        let mut tokens = Vec::new();
        for line in text.lines() {
            let (piece, id) = line.rsplit_once(' ').ok_or("tokens.txt is damaged")?;
            if id.parse() != Ok(tokens.len()) {
                return Err("tokens.txt is out of order".into());
            }
            tokens.push(piece.to_lowercase());
        }
        Ok(Tokens(tokens))
    }

    /// The models write capitals only. "▁" begins a word.
    pub fn text(&self, tokens: &[usize]) -> String {
        let text: String = tokens
            .iter()
            .filter_map(|token| self.0.get(*token))
            .map(String::as_str)
            .collect();
        let text = text.replace('▁', " ");
        let mut letters = text.trim().chars();
        letters.next().map_or_else(String::new, |first| {
            first.to_uppercase().chain(letters).collect()
        })
    }
}

pub struct Transducer {
    pub encoder: Session,
    pub decoder: Session,
    pub joiner: Session,
    pub tokens: Tokens,
}

/// What a model has made of a recording.
#[derive(Debug, Default)]
pub struct Said {
    pub text: String,
    /// How sure the model is, see [`sureness`].
    pub sure: f64,
}

/// For a model that wrote nothing: less than any had for what it wrote.
const NOTHING: f64 = -1.5;

/// The mean log probability of the choices at all steps, and a tenth of that at the steps with a
/// token. A model that knows the language rarely hesitates to go on, which the first tells; the
/// second tells apart short words. `tokens` and `steps` are pairs of a sum and a count.
fn sureness(steps: (f64, usize), tokens: (f64, usize)) -> f64 {
    let mean = |(sum, count): (f64, usize)| (count > 0).then_some(sum / count as f64);
    mean(steps).unwrap_or(NOTHING) + 0.1 * mean(tokens).unwrap_or(NOTHING)
}

/// The likeliest token and its log probability.
fn best(scores: &[f32]) -> (usize, f64) {
    let mut best = 0;
    for (token, score) in scores.iter().enumerate() {
        if *score > scores[best] {
            best = token;
        }
    }
    let highest = f64::from(scores[best]);
    let all: f64 = scores
        .iter()
        .map(|score| (f64::from(*score) - highest).exp())
        .sum();
    (best, -all.ln())
}

impl Transducer {
    /// The words in mono samples at [`fbank::RATE`]. `options` can end the first and longest part
    /// of the work, and `stop` the rest.
    pub fn transcribe(
        &mut self,
        samples: &[f32],
        options: &RunOptions,
        stop: &dyn Fn() -> bool,
    ) -> Result<Said, String> {
        let error = |e: ort::Error| e.to_string();
        let features = fbank::log_mel(&prepare(samples));
        let rows = features.len() / fbank::BANDS;
        let heard = self
            .encoder
            .run_with_options(
                ort::inputs![
                    "x" => TensorRef::from_array_view(([1, rows, fbank::BANDS], &features[..])).map_err(error)?,
                    "x_lens" => TensorRef::from_array_view(([1usize], &[rows as i64][..])).map_err(error)?,
                ],
                options,
            )
            .map_err(error)?;
        let (shape, steps) = heard["encoder_out"]
            .try_extract_tensor::<f32>()
            .map_err(error)?;
        let width = shape[2] as usize;
        let mut said = Vec::new();
        let (mut all, mut written) = ((0.0, 0), (0.0, 0));
        let mut last = START;
        let mut before = Self::remember(&mut self.decoder, last)?;
        for step in steps.chunks_exact(width) {
            if stop() {
                break;
            }
            let outputs = self
                .joiner
                .run(ort::inputs![
                    "encoder_out" => TensorRef::from_array_view(([1, width], step)).map_err(error)?,
                    "decoder_out" => TensorRef::from_array_view(([1, before.len()], &before[..])).map_err(error)?,
                ])
                .map_err(error)?;
            let (_, scores) = outputs["logit"]
                .try_extract_tensor::<f32>()
                .map_err(error)?;
            if !scores.iter().all(|score| score.is_finite()) {
                return Err("The speech model returned invalid numbers".into());
            }
            let (token, chance) = best(scores);
            all = (all.0 + chance, all.1 + 1);
            if token != BLANK && token != UNKNOWN {
                written = (written.0 + chance, written.1 + 1);
                said.push(token);
                last = [last[1], token as i64];
                before = Self::remember(&mut self.decoder, last)?;
            }
        }
        Ok(Said {
            text: self.tokens.text(&said),
            sure: sureness(all, written),
        })
    }

    fn remember(decoder: &mut Session, last: [i64; 2]) -> Result<Vec<f32>, String> {
        let error = |e: ort::Error| e.to_string();
        let outputs = decoder
            .run(ort::inputs!["y" => TensorRef::from_array_view(([1, last.len()], &last[..])).map_err(error)?])
            .map_err(error)?;
        let (_, values) = outputs["decoder_out"]
            .try_extract_tensor::<f32>()
            .map_err(error)?;
        Ok(values.to_vec())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_become_text() {
        let tokens =
            Tokens::parse("<blk> 0\n<sos/eos> 1\n<unk> 2\n▁DỊCH 3\n▁TR 4\nANG 5\n▁ 6\n5 7");
        let tokens = tokens.unwrap();
        assert_eq!(tokens.text(&[3, 4, 5, 6, 7]), "Dịch trang 5");
        assert_eq!(tokens.text(&[]), "");
        assert!(Tokens::parse("<blk> 0\nA 2").is_err());
        assert!(Tokens::parse("A").is_err());
    }

    #[test]
    fn the_likeliest_token_and_how_likely_it_is() {
        let (token, chance) = best(&[0.0, 1.0, 1.0]);
        assert_eq!(token, 1);
        let e = std::f64::consts::E;
        assert!((chance - (e / (1.0 + 2.0 * e)).ln()).abs() < 1e-12);
    }

    #[test]
    fn hesitating_and_doubtful_words_both_count_against_a_model() {
        assert!((sureness((-1.0, 50), (-0.6, 3)) - -0.04).abs() < 1e-12);
        assert!(sureness((-1.0, 50), (-1.2, 3)) < sureness((-1.0, 50), (-0.6, 3)));
        assert!(sureness((-0.5, 50), (0.0, 0)) < sureness((-1.0, 50), (-0.6, 3)));
    }

    #[test]
    fn a_quiet_recording_is_made_louder_and_silence_is_not() {
        let quiet = prepare(&[0.001, -0.001, 0.001, -0.001]);
        assert_eq!(quiet.len(), 2 * PADDING + 4);
        assert!((quiet[PADDING] - 0.05).abs() < 1e-6);
        assert_eq!((quiet[0], quiet[PADDING + 4]), (0.0, 0.0));
        assert_eq!(prepare(&[0.0; 4])[PADDING], 0.0);
        assert_eq!(prepare(&[]).len(), 2 * PADDING);
    }
}
