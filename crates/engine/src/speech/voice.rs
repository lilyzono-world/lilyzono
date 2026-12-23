//! Whether anyone speaks in a recording, with Silero VAD 5. A speech model alone
//! may make words of noise and typing.

use super::fbank::RATE;
use ort::{session::Session, value::TensorRef};
use std::ops::Range;

const FRAME: usize = 512;
/// The end of the frame before, which the model wants in front of each frame.
const CONTEXT: usize = 64;
const STATE: [usize; 3] = [2, 1, 128];
const SPEECH: f32 = 0.5;
/// About 0.2 s. "Dừng lại" alone has 15 such frames; silence, room noise, mains
/// hum and typing had none.
const MIN_FRAMES: usize = 6;
/// Kept before and after the speech, as words begin and end softer than the model notices.
const MARGIN: usize = RATE * 3 / 10;

pub struct Heard {
    pub speech: bool,
    /// Seconds since the last sound of speech, or since the start.
    pub quiet: f64,
    /// The samples with the speech in them, without the quiet before and after.
    pub part: Range<usize>,
}

/// What to keep of `len` samples with speech from `first` to `last`.
fn part(first: usize, last: usize, len: usize) -> Range<usize> {
    first.saturating_sub(MARGIN)..(last + MARGIN).min(len)
}

pub struct Detector {
    session: Session,
    /// The whole frames heard so far, and what the model made of them.
    sound: Vec<f32>,
    state: Vec<f32>,
    spoken: usize,
    first: usize,
    last: usize,
}

impl Detector {
    pub fn new(session: Session) -> Detector {
        Detector {
            session,
            sound: Vec::new(),
            state: vec![0.0; STATE.iter().product()],
            spoken: 0,
            first: 0,
            last: 0,
        }
    }

    pub fn forget(&mut self) {
        self.sound = Vec::new();
        self.state.fill(0.0);
        self.spoken = 0;
        self.first = 0;
        self.last = 0;
    }

    /// Hears a recording. Of one that goes on from the last, only what is new.
    pub fn hear(&mut self, samples: &[f32]) -> Result<Heard, String> {
        if !samples.starts_with(&self.sound) {
            self.forget();
        }
        let new = &samples[self.sound.len()..];
        for frame in new.as_chunks::<FRAME>().0 {
            let spoken = self.frame(frame).inspect_err(|_| self.forget())?;
            self.sound.extend_from_slice(frame);
            if spoken {
                if self.spoken == 0 {
                    self.first = self.sound.len() - FRAME;
                }
                self.spoken += 1;
                self.last = self.sound.len();
            }
        }
        Ok(Heard {
            speech: self.spoken >= MIN_FRAMES,
            quiet: (samples.len() - self.last) as f64 / RATE as f64,
            part: part(self.first, self.last, samples.len()),
        })
    }

    fn frame(&mut self, frame: &[f32; FRAME]) -> Result<bool, String> {
        let error = |e: ort::Error| e.to_string();
        let mut input = [0.0; CONTEXT + FRAME];
        if let Some(before) = self.sound.last_chunk::<CONTEXT>() {
            input[..CONTEXT].copy_from_slice(before);
        }
        input[CONTEXT..].copy_from_slice(frame);
        let outputs = self
            .session
            .run(ort::inputs![
                "input" => TensorRef::from_array_view(([1, input.len()], &input[..])).map_err(error)?,
                "state" => TensorRef::from_array_view((STATE, &self.state[..])).map_err(error)?,
                "sr" => TensorRef::from_array_view(([0usize; 0], &[RATE as i64][..])).map_err(error)?,
            ])
            .map_err(error)?;
        let (_, chance) = outputs["output"]
            .try_extract_tensor::<f32>()
            .map_err(error)?;
        let spoken = chance.first().is_some_and(|chance| *chance > SPEECH);
        let (_, next) = outputs["stateN"]
            .try_extract_tensor::<f32>()
            .map_err(error)?;
        if next.len() != self.state.len() {
            return Err("The voice detector returned a result of the wrong size".into());
        }
        self.state.copy_from_slice(next);
        Ok(spoken)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_quiet_around_the_speech_is_left_out() {
        let second = RATE;
        assert_eq!(
            part(3 * second, 5 * second, 7 * second),
            3 * second - MARGIN..5 * second + MARGIN
        );
        assert_eq!(part(100, 5 * second, 5 * second + 200), 0..5 * second + 200);
    }
}
