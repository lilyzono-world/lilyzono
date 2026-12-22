//! Whether anyone speaks in a recording, with Silero VAD 5. Whisper cannot
//! tell: for silence and for typing it makes up sentences.

use super::mel::RATE;
use ort::{session::Session, value::TensorRef};

const FRAME: usize = 512;
/// The end of the frame before, which the model wants in front of each frame.
const CONTEXT: usize = 64;
const STATE: [usize; 3] = [2, 1, 128];
const SPEECH: f32 = 0.5;
/// About 0.2 s. "Dừng lại" alone has 15 such frames; silence, room noise, mains
/// hum and typing had none.
const MIN_FRAMES: usize = 6;

pub struct Heard {
    pub speech: bool,
    /// Seconds since the last sound of speech, or since the start.
    pub quiet: f64,
}

pub fn detect(session: &mut Session, samples: &[f32]) -> Result<Heard, String> {
    let error = |e: ort::Error| e.to_string();
    let mut state = vec![0.0f32; STATE.iter().product()];
    let mut input = vec![0.0f32; CONTEXT + FRAME];
    let mut spoken = 0;
    let mut last = 0;
    for (index, frame) in samples.as_chunks::<FRAME>().0.iter().enumerate() {
        input.copy_within(FRAME.., 0);
        input[CONTEXT..].copy_from_slice(frame);
        let outputs = session
            .run(ort::inputs![
                "input" => TensorRef::from_array_view(([1, input.len()], &input[..])).map_err(error)?,
                "state" => TensorRef::from_array_view((STATE, &state[..])).map_err(error)?,
                "sr" => TensorRef::from_array_view(([0usize; 0], &[RATE as i64][..])).map_err(error)?,
            ])
            .map_err(error)?;
        let (_, chance) = outputs["output"]
            .try_extract_tensor::<f32>()
            .map_err(error)?;
        if chance.first().is_some_and(|chance| *chance > SPEECH) {
            spoken += 1;
            last = (index + 1) * FRAME;
        }
        let (_, next) = outputs["stateN"]
            .try_extract_tensor::<f32>()
            .map_err(error)?;
        let next = next.to_vec();
        drop(outputs);
        if next.len() != state.len() {
            return Err("The voice detector returned a result of the wrong size".into());
        }
        state = next;
    }
    Ok(Heard {
        speech: spoken >= MIN_FRAMES,
        quiet: (samples.len() - last) as f64 / RATE as f64,
    })
}
