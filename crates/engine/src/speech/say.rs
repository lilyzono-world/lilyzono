//! LilyDive's answers read aloud, with Supertonic 3.
//!
//! Follows `py/helper.py` of github.com/supertone-inc/supertonic at the commit
//! named in `NOTICE.md` (MIT): text to character numbers, a length for the
//! whole sentence, then a few denoising steps and the vocoder. Characters the
//! model has no number for are left out; the original passes them on as -1.

use icu_normalizer::DecomposingNormalizerBorrowed;
use ort::{
    session::{Session, SessionOutputs},
    value::TensorRef,
};
use rand::{SeedableRng, rngs::SmallRng};
use rand_distr::{Distribution, StandardNormal};
use serde_json::Value;

/// The model speaks at 44.1 kHz. Its sound is played 5% faster, which makes
/// voice F5 a little lighter, and the model is asked to speak slower by as
/// much, so only [`SPEED`] sets the pace. [`soften`] then takes some edge off.
pub const RATE: usize = 46_305;
const STEPS: usize = 8;
/// Unhurried, for a warm and calm voice.
const SPEED: f32 = 0.95;
/// Voice F5 is quiet: this makes it 5 dB louder. Peaks stay within full scale.
const LOUDER: f32 = 1.8;
/// Latent channels: 24 dimensions, 6 frames of 512 samples folded into one.
const CHANNELS: usize = 144;
const SAMPLES: usize = 512 * 6;
/// Longest stretch read in one go, and the pause between two of them.
const MAX_CHUNK: usize = 300;
const PAUSE: f32 = 0.3;

pub struct Sessions {
    pub duration: Session,
    pub text: Session,
    pub estimator: Session,
    pub vocoder: Session,
}

/// A voice and the number the model knows each character by.
pub struct Voice {
    numbers: Vec<i64>,
    text_style: Vec<f32>,
    duration_style: Vec<f32>,
}

fn flatten(value: &Value, out: &mut Vec<f32>) {
    match value {
        Value::Array(items) => items.iter().for_each(|item| flatten(item, out)),
        other => out.extend(other.as_f64().map(|v| v as f32)),
    }
}

impl Voice {
    pub fn parse(indexer: &[u8], style: &[u8]) -> Result<Voice, String> {
        let numbers = serde_json::from_slice(indexer).map_err(|e| e.to_string())?;
        let style: Value = serde_json::from_slice(style).map_err(|e| e.to_string())?;
        let read = |name: &str, len: usize| {
            let mut out = Vec::new();
            flatten(&style[name]["data"], &mut out);
            (out.len() == len)
                .then_some(out)
                .ok_or(format!("The voice has no usable {name}"))
        };
        Ok(Voice {
            numbers,
            text_style: read("style_ttl", 50 * 256)?,
            duration_style: read("style_dp", 8 * 16)?,
        })
    }
}

/// Written the way the model was trained on.
fn prepare(text: &str, language: &str) -> String {
    let text = DecomposingNormalizerBorrowed::new_nfkd().normalize(text);
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        let c = match c {
            '–' | '‑' | '—' => '-',
            '“' | '”' => '"',
            '‘' | '’' | '´' | '`' => '\'',
            '_' | '[' | ']' | '|' | '/' | '#' | '→' | '←' => ' ',
            '♥' | '☆' | '♡' | '©' | '\\' => continue,
            '\u{1f000}'..='\u{1faff}' | '\u{2600}'..='\u{27bf}' => continue,
            c if c.is_whitespace() => ' ',
            c => c,
        };
        if c == ' ' && (out.is_empty() || out.ends_with(' ')) {
            continue;
        }
        if matches!(c, ',' | '.' | '!' | '?' | ';' | ':') && out.ends_with(' ') {
            out.pop();
        }
        out.push(c);
    }
    let text = out.trim_end();
    let stop = if text.ends_with(|c: char| ".!?;:,'\")]}…".contains(c)) {
        ""
    } else {
        "."
    };
    format!("<{language}>{text}{stop}</{language}>")
}

/// Words together up to [`MAX_CHUNK`] characters, cut at the end of a sentence where one is near.
fn chunks(text: &str) -> Vec<String> {
    let mut out = vec![String::new()];
    for word in text.split_whitespace() {
        let word: String = word.chars().take(MAX_CHUNK).collect();
        let last = out.last().expect("never empty");
        let length = last.chars().count();
        let ended = length > MAX_CHUNK / 2 && last.ends_with(['.', '!', '?', '…']);
        if ended || length + 1 + word.chars().count() > MAX_CHUNK {
            out.push(String::new());
        }
        let last = out.last_mut().expect("never empty");
        if !last.is_empty() {
            last.push(' ');
        }
        last.push_str(&word);
    }
    out.retain(|chunk| chunk.chars().any(char::is_alphanumeric));
    out
}

/// A view of `values` for one input. Made anew for every run: cloning one
/// copies it through a session of its own, which never returned here.
fn input<const N: usize>(shape: [usize; N], values: &[f32]) -> Result<TensorRef<'_, f32>, String> {
    TensorRef::from_array_view((shape, values)).map_err(|e| e.to_string())
}

fn first_output(outputs: &SessionOutputs) -> Result<Vec<f32>, String> {
    let (_, values) = outputs[0]
        .try_extract_tensor::<f32>()
        .map_err(|e| e.to_string())?;
    Ok(values.to_vec())
}

fn say_chunk(
    sessions: &mut Sessions,
    voice: &Voice,
    text: &str,
    language: &str,
    wanted: &dyn Fn() -> bool,
) -> Result<Vec<f32>, String> {
    let error = |e: ort::Error| e.to_string();
    let ids: Vec<i64> = prepare(text, language)
        .chars()
        .filter_map(|c| voice.numbers.get(c as usize).copied())
        .filter(|id| *id >= 0)
        .collect();
    let letters = ids.len();
    let text_mask = vec![1.0f32; letters];
    let seconds = {
        let outputs = sessions
            .duration
            .run(ort::inputs![
                "text_ids" => TensorRef::from_array_view(([1, letters], &ids[..])).map_err(error)?,
                "style_dp" => input([1, 8, 16], &voice.duration_style)?,
                "text_mask" => input([1, 1, letters], &text_mask)?,
            ])
            .map_err(error)?;
        let seconds = first_output(&outputs)?.first().copied();
        seconds.ok_or("The voice model returned no duration")? / SPEED
    };
    if !(0.0..=60.0).contains(&seconds) {
        return Err(format!("The voice model asked for {seconds} seconds"));
    }
    // At the rate it is played at, so the model gets 5% more time to say it.
    let samples = (seconds * RATE as f32) as usize;
    let length = samples.div_ceil(SAMPLES).max(1);
    let embedded = {
        let outputs = sessions
            .text
            .run(ort::inputs![
                "text_ids" => TensorRef::from_array_view(([1, letters], &ids[..])).map_err(error)?,
                "style_ttl" => input([1, 50, 256], &voice.text_style)?,
                "text_mask" => input([1, 1, letters], &text_mask)?,
            ])
            .map_err(error)?;
        first_output(&outputs)?
    };
    // The same sentence sounds the same every time.
    let mut random = SmallRng::seed_from_u64(1);
    let mut latent: Vec<f32> = StandardNormal
        .sample_iter(&mut random)
        .take(CHANNELS * length)
        .collect();
    let latent_mask = vec![1.0f32; length];
    for step in 0..STEPS {
        if !wanted() {
            return Ok(Vec::new());
        }
        let outputs = sessions
            .estimator
            .run(ort::inputs![
                "noisy_latent" => input([1, CHANNELS, length], &latent)?,
                "text_emb" => input([1, embedded.len() / letters, letters], &embedded)?,
                "style_ttl" => input([1, 50, 256], &voice.text_style)?,
                "latent_mask" => input([1, 1, length], &latent_mask)?,
                "text_mask" => input([1, 1, letters], &text_mask)?,
                "current_step" => input([1], &[step as f32])?,
                "total_step" => input([1], &[STEPS as f32])?,
            ])
            .map_err(error)?;
        let next = first_output(&outputs)?;
        if next.len() != latent.len() {
            return Err("The voice model returned a result of the wrong size".into());
        }
        drop(outputs);
        latent = next;
    }
    let outputs = sessions
        .vocoder
        .run(ort::inputs!["latent" => input([1, CHANNELS, length], &latent)?])
        .map_err(error)?;
    let mut sound = first_output(&outputs)?;
    sound.truncate(samples);
    Ok(sound)
}

/// Turns everything above about 2 kHz down by 4 dB: the high shelf of Robert
/// Bristow-Johnson's Audio EQ Cookbook with a slope of 1.
fn soften(sound: &mut [f32]) {
    let gain = 10f64.powf(-4.0 / 40.0);
    let (sin, cos) = (std::f64::consts::TAU * 2000.0 / RATE as f64).sin_cos();
    let slope = 2.0 * gain.sqrt() * sin / 2f64.sqrt();
    let (up, down) = (gain + 1.0, gain - 1.0);
    let b = [
        gain * (up + down * cos + slope),
        -2.0 * gain * (down + up * cos),
        gain * (up + down * cos - slope),
    ];
    let a = [
        up - down * cos + slope,
        2.0 * (down - up * cos),
        up - down * cos - slope,
    ];
    let (mut x1, mut x2, mut y1, mut y2) = (0.0, 0.0, 0.0, 0.0);
    for value in sound {
        let x = f64::from(*value);
        let y = (b[0] * x + b[1] * x1 + b[2] * x2 - a[1] * y1 - a[2] * y2) / a[0];
        (x1, x2, y1, y2) = (x, x1, y, y1);
        *value = y as f32;
    }
}

/// Mono samples at [`RATE`]; none once they are no longer `wanted`.
pub fn say(
    sessions: &mut Sessions,
    voice: &Voice,
    text: &str,
    language: &str,
    wanted: &dyn Fn() -> bool,
) -> Result<Vec<f32>, String> {
    let mut out = Vec::new();
    for chunk in chunks(text) {
        if !out.is_empty() {
            out.resize(out.len() + (PAUSE * RATE as f32) as usize, 0.0);
        }
        out.extend(say_chunk(sessions, voice, &chunk, language, wanted)?);
        if !wanted() {
            return Ok(Vec::new());
        }
    }
    soften(&mut out);
    for value in &mut out {
        *value = (*value * LOUDER).clamp(-1.0, 1.0);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_is_written_the_way_the_model_expects() {
        assert_eq!(
            prepare("Đã  dịch “trang 1” ✅ xong", "vi"),
            "<vi>Đa\u{303} di\u{323}ch \"trang 1\" xong.</vi>"
        );
        assert_eq!(prepare("Done , really !", "en"), "<en>Done, really!</en>");
    }

    #[test]
    fn long_answers_are_cut_between_sentences_and_words() {
        assert_eq!(chunks("Một. Hai."), ["Một. Hai."]);
        assert!(chunks(" … \n").is_empty());
        let long = "từ ".repeat(250);
        let parts = chunks(&long);
        assert!(parts.len() > 2);
        assert!(parts.iter().all(|p| p.chars().count() <= MAX_CHUNK));
        assert_eq!(parts.join(" "), long.trim());
    }

    #[test]
    fn only_the_high_sounds_are_turned_down() {
        let level = |hertz: f64| {
            let mut tone: Vec<f32> = (0..RATE)
                .map(|i| (std::f64::consts::TAU * hertz * i as f64 / RATE as f64).sin() as f32)
                .collect();
            soften(&mut tone);
            let power: f32 = tone[RATE / 2..].iter().map(|v| v * v).sum();
            10.0 * (power / (RATE / 4) as f32).log10()
        };
        assert!(level(200.0).abs() < 0.1);
        assert!((level(2000.0) + 2.0).abs() < 0.1);
        assert!((level(10_000.0) + 4.0).abs() < 0.1);
    }

    #[test]
    fn a_voice_of_the_wrong_size_is_refused() {
        assert!(Voice::parse(b"[0,-1]", br#"{"style_ttl":{"data":[[1.0]]}}"#).is_err());
    }
}
