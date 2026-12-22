//! Whisper's input: the log-mel spectrogram of 30 seconds of sound.
//!
//! Same steps as `WhisperFeatureExtractor` in Hugging Face Transformers
//! (n_fft 400, hop 160, Slaney mel scale and norm), checked against it in the tests.

use rustfft::{FftPlanner, num_complex::Complex};
use std::f64::consts::PI;

pub const RATE: usize = 16_000;
pub const FRAMES: usize = 3000;
const WINDOW: usize = 400;
const HOP: usize = 160;
const BINS: usize = WINDOW / 2 + 1;
/// What the model hears at most.
pub const MAX_SAMPLES: usize = FRAMES * HOP;

fn hz_to_mel(hz: f64) -> f64 {
    if hz >= 1000.0 {
        15.0 + (hz / 1000.0).ln() * 27.0 / 6.4f64.ln()
    } else {
        hz * 3.0 / 200.0
    }
}

fn mel_to_hz(mel: f64) -> f64 {
    if mel >= 15.0 {
        1000.0 * ((mel - 15.0) * 6.4f64.ln() / 27.0).exp()
    } else {
        mel * 200.0 / 3.0
    }
}

/// `bands` triangular filters over the FFT bins, row by row.
fn filters(bands: usize) -> Vec<f64> {
    let nyquist = RATE as f64 / 2.0;
    let top = hz_to_mel(nyquist);
    let edges: Vec<f64> = (0..bands + 2)
        .map(|i| mel_to_hz(top * i as f64 / (bands + 1) as f64))
        .collect();
    let mut out = Vec::with_capacity(bands * BINS);
    for edge in edges.windows(3) {
        let (low, mid, high) = (edge[0], edge[1], edge[2]);
        for bin in 0..BINS {
            let hz = nyquist * bin as f64 / (BINS - 1) as f64;
            let rise = (hz - low) / (mid - low);
            let fall = (high - hz) / (high - mid);
            out.push(rise.min(fall).max(0.0) * 2.0 / (high - low));
        }
    }
    out
}

/// 16 kHz mono samples to `bands` rows of [`FRAMES`] values.
pub fn log_mel(samples: &[f32], bands: usize) -> Vec<f32> {
    let samples = &samples[..samples.len().min(MAX_SAMPLES)];
    // The signal is padded with silence to 30 s and mirrored by half a window at the start.
    let at = |i: isize| -> f64 { samples.get(i.unsigned_abs()).map_or(0.0, |v| f64::from(*v)) };
    let window: Vec<f64> = (0..WINDOW)
        .map(|i| 0.5 - 0.5 * (2.0 * PI * i as f64 / WINDOW as f64).cos())
        .collect();
    let filters = filters(bands);
    let fft = FftPlanner::new().plan_fft_forward(WINDOW);
    let mut buffer = vec![Complex::default(); WINDOW];
    // Frames past the end of the sound hold only silence, the floor of the scale.
    let mut out = vec![-10.0f64; bands * FRAMES];
    let sounding = (samples.len() + WINDOW / 2).div_ceil(HOP).min(FRAMES);
    for frame in 0..sounding {
        let start = (frame * HOP) as isize - (WINDOW / 2) as isize;
        for (i, slot) in buffer.iter_mut().enumerate() {
            *slot = Complex::new(at(start + i as isize) * window[i], 0.0);
        }
        fft.process(&mut buffer);
        for (band, filter) in filters.as_chunks::<BINS>().0.iter().enumerate() {
            let power: f64 = filter
                .iter()
                .zip(&buffer)
                .map(|(weight, bin)| weight * bin.norm_sqr())
                .sum();
            out[band * FRAMES + frame] = power.max(1e-10).log10();
        }
    }
    let floor = out.iter().copied().fold(f64::MIN, f64::max) - 8.0;
    out.iter()
        .map(|v| ((v.max(floor) + 4.0) / 4.0) as f32)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn silence_is_flat() {
        let mel = log_mel(&[0.0; 1000], 80);
        assert_eq!(mel.len(), 80 * FRAMES);
        assert!(mel.iter().all(|v| *v == -1.5));
    }

    /// Values from `WhisperFeatureExtractor(feature_size=128)`.
    #[test]
    fn matches_the_reference_extractor() {
        let samples: Vec<f32> = (0..RATE)
            .map(|i| {
                let t = i as f64 / RATE as f64;
                (0.5 * (2.0 * PI * 440.0 * t).sin() + 0.1 * (2.0 * PI * 3000.0 * t).sin()) as f32
            })
            .collect();
        let mel = log_mel(&samples, 128);
        for (band, frame, value) in MEL_REFERENCE {
            let got = mel[band * FRAMES + frame];
            assert!((got - value).abs() < 1e-3, "{band} {frame}: {got} {value}");
        }
    }

    /// (band, frame, value) from Transformers 5 for the samples above.
    const MEL_REFERENCE: [(usize, usize, f32); 11] = [
        (0, 0, 0.9130),
        (20, 0, 1.3292),
        (21, 50, -0.5146),
        (21, 99, 0.3604),
        (40, 50, -0.5146),
        (82, 50, -0.5146),
        (127, 50, -0.5146),
        (60, 99, -0.3082),
        (60, 100, 0.1921),
        (60, 101, -0.3082),
        (5, 2999, -0.5146),
    ];
}
