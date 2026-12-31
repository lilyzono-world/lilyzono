//! Whether anyone speaks in a recording, with Silero VAD. A speech model alone
//! may make words of noise and typing.

use super::RATE;
use std::ops::Range;
use tinyasr::{Vad, VadState};

const FRAME: usize = 512;
const SPEECH: f32 = 0.5;
/// About 0.2 s. "No" alone has 9 such frames; silence, noise and mains hum had none.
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
    model: Vad,
    /// The whole frames heard so far, and what the model made of them.
    sound: Vec<f32>,
    state: VadState,
    spoken: usize,
    first: usize,
    last: usize,
}

impl Detector {
    pub fn new(model: Vad) -> Detector {
        Detector {
            model,
            sound: Vec::new(),
            state: VadState::new(),
            spoken: 0,
            first: 0,
            last: 0,
        }
    }

    pub fn forget(&mut self) {
        self.sound = Vec::new();
        self.state = VadState::new();
        self.spoken = 0;
        self.first = 0;
        self.last = 0;
    }

    /// Hears a recording. Of one that goes on from the last, only what is new.
    pub fn hear(&mut self, samples: &[f32]) -> Heard {
        if !samples.starts_with(&self.sound) {
            self.forget();
        }
        let new = &samples[self.sound.len()..];
        for frame in new.as_chunks::<FRAME>().0 {
            let spoken = self.model.chunk(&mut self.state, frame) > SPEECH;
            self.sound.extend_from_slice(frame);
            if spoken {
                if self.spoken == 0 {
                    self.first = self.sound.len() - FRAME;
                }
                self.spoken += 1;
                self.last = self.sound.len();
            }
        }
        Heard {
            speech: self.spoken >= MIN_FRAMES,
            quiet: (samples.len() - self.last) as f64 / RATE as f64,
            part: part(self.first, self.last, samples.len()),
        }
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
