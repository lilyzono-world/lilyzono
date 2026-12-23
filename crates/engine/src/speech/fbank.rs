//! The input of the speech models: 80 log-mel values for every 10 ms of sound.
//!
//! Same steps as Kaldi's filter bank with the options icefall trains with (Povey window, no
//! dither, `snip_edges` off, up to 400 Hz below half the rate), checked against
//! kaldi-native-fbank in the tests.

use rustfft::{FftPlanner, num_complex::Complex};
use std::f64::consts::PI;

pub const RATE: usize = 16_000;
pub const BANDS: usize = 80;
const WINDOW: usize = 400;
const HOP: usize = 160;
const FFT: usize = 512;
const LOWEST: f64 = 20.0;
const HIGHEST: f64 = RATE as f64 / 2.0 - 400.0;
const PREEMPHASIS: f64 = 0.97;

fn mel(hz: f64) -> f64 {
    1127.0 * (1.0 + hz / 700.0).ln()
}

/// For each band the first FFT bin it hears and the weights from there on.
fn filters() -> Vec<(usize, Vec<f64>)> {
    let low = mel(LOWEST);
    let step = (mel(HIGHEST) - low) / (BANDS + 1) as f64;
    (0..BANDS)
        .map(|band| {
            let left = low + band as f64 * step;
            let weight = |bin: usize| {
                let at = (mel(bin as f64 * RATE as f64 / FFT as f64) - left) / step;
                at.min(2.0 - at)
            };
            let first = (0..FFT / 2).find(|bin| weight(*bin) > 0.0).unwrap_or(0);
            let weights = (first..FFT / 2).map(weight).take_while(|w| *w > 0.0);
            (first, weights.collect())
        })
        .collect()
}

/// Rows of [`BANDS`] values for 16 kHz mono samples between -1 and 1.
pub fn log_mel(samples: &[f32]) -> Vec<f32> {
    if samples.is_empty() {
        return Vec::new();
    }
    let window: Vec<f64> = (0..WINDOW)
        .map(|i| (0.5 - 0.5 * (2.0 * PI * i as f64 / (WINDOW - 1) as f64).cos()).powf(0.85))
        .collect();
    // The sound is mirrored at both ends, the last sample included.
    let turn = 2 * samples.len() as isize;
    let at = |i: isize| {
        let i = i.rem_euclid(turn);
        f64::from(samples[i.min(turn - 1 - i) as usize])
    };
    let filters = filters();
    let fft = FftPlanner::new().plan_fft_forward(FFT);
    let mut frame = [0.0; WINDOW];
    let mut buffer = vec![Complex::default(); FFT];
    let mut out = Vec::new();
    for row in 0..(samples.len() + HOP / 2) / HOP {
        let start = (row * HOP + HOP / 2) as isize - (WINDOW / 2) as isize;
        for (i, slot) in frame.iter_mut().enumerate() {
            *slot = at(start + i as isize);
        }
        let mean = frame.iter().sum::<f64>() / WINDOW as f64;
        buffer.fill(Complex::default());
        for i in 0..WINDOW {
            let before = frame[i.saturating_sub(1)] - mean;
            buffer[i].re = (frame[i] - mean - PREEMPHASIS * before) * window[i];
        }
        fft.process(&mut buffer);
        out.extend(filters.iter().map(|(first, weights)| {
            let power: f64 = weights
                .iter()
                .zip(&buffer[*first..])
                .map(|(weight, bin)| weight * bin.norm_sqr())
                .sum();
            power.max(f64::from(f32::EPSILON)).ln() as f32
        }));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn silence_is_the_floor() {
        let rows = log_mel(&[0.0; 1000]);
        assert_eq!(rows.len(), 6 * BANDS);
        assert!(rows.iter().all(|v| (*v + 15.942385).abs() < 1e-5));
        assert!(log_mel(&[]).is_empty());
        // Shorter than one window.
        assert_eq!(log_mel(&[0.1; 100]).len(), BANDS);
    }

    #[test]
    fn matches_kaldi() {
        let samples: Vec<f32> = (0..8000)
            .map(|i| {
                let t = i as f64 / RATE as f64;
                (0.5 * (2.0 * PI * 440.0 * t).sin() + 0.1 * (2.0 * PI * 3000.0 * t).sin()) as f32
            })
            .collect();
        let rows = log_mel(&samples);
        assert_eq!(rows.len(), 50 * BANDS);
        for (row, band, value) in KALDI {
            let got = rows[row * BANDS + band];
            assert!((got - value).abs() < 2e-3, "{row} {band}: {got} {value}");
        }
    }

    /// (row, band, value) from kaldi-native-fbank for the samples above.
    const KALDI: [(usize, usize, f32); 12] = [
        (0, 0, -4.5648),
        (0, 17, 1.3328),
        (0, 79, -5.8054),
        (1, 40, -14.9281),
        (20, 15, 3.9100),
        (20, 16, 1.1713),
        (20, 55, -4.1343),
        (20, 56, -7.6145),
        (25, 79, -15.9424),
        (48, 3, -11.5547),
        (49, 0, -4.4451),
        (49, 17, 1.3085),
    ];
}
