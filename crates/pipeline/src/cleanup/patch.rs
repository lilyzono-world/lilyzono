//! The pixels LaMa returns, made ready to paste over the page.

use super::{ink::match_page, tone::match_patch_tone};

/// Turns LaMa's planar RGB (0..1) into the window's pixels, with its tone
/// matched to the artwork around `mask`. `rgba` is the window LaMa was given;
/// its pixels outside the mask are kept. `None` when the output has the wrong
/// size or a value that is not a number, which some GPU drivers return.
pub fn finish(
    width: usize,
    height: usize,
    rgba: &[u8],
    mask: &[u8],
    output: &[f32],
) -> Option<Vec<u8>> {
    let area = width.checked_mul(height)?;
    let bytes = area.checked_mul(4)?;
    if area == 0
        || rgba.len() != bytes
        || mask.len() != bytes
        || output.len() != area * 3
        || !output.iter().all(|value| value.is_finite())
    {
        return None;
    }
    let mut drawn = rgba.to_vec();
    for (i, pixel) in drawn.as_chunks_mut::<4>().0.iter_mut().enumerate() {
        for (c, value) in pixel[..3].iter_mut().enumerate() {
            *value = (f64::from(output[c * area + i]) * 255.0).round_ties_even() as u8;
        }
    }
    match_patch_tone(width, height, rgba, &mut drawn, mask);
    match_page(width, height, rgba, &mut drawn, mask);
    Some(drawn)
}

/// Makes a mask's alpha all or nothing, so the soft edge of a scaled mask does
/// not let the patch bleed over the artwork.
pub fn binary_alpha(rgba: &mut [u8]) {
    for pixel in rgba.as_chunks_mut::<4>().0 {
        pixel[3] = if pixel[3] >= 128 { 255 } else { 0 };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SIDE: usize = 32;

    /// A grey page with a square of mask, and a darker drawing of it.
    fn window() -> (Vec<u8>, Vec<u8>, Vec<f32>) {
        let rgba = [220, 220, 220, 255].repeat(SIDE * SIDE);
        let mut mask = vec![0; SIDE * SIDE * 4];
        for y in 10..22 {
            for x in 10..22 {
                mask[(y * SIDE + x) * 4 + 3] = 255;
            }
        }
        (rgba, mask, vec![200.0 / 255.0; SIDE * SIDE * 3])
    }

    #[test]
    fn the_drawing_takes_the_tone_around_it() {
        let (rgba, mask, output) = window();
        assert_eq!(finish(SIDE, SIDE, &rgba, &mask, &output).unwrap(), rgba);
    }

    #[test]
    fn one_invalid_value_rejects_the_window() {
        let (rgba, mask, output) = window();
        for bad in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
            let mut output = output.clone();
            output[1234] = bad;
            assert_eq!(finish(SIDE, SIDE, &rgba, &mask, &output), None);
        }
        assert_eq!(finish(SIDE, SIDE, &rgba, &mask, &output[1..]), None);
        assert_eq!(finish(SIDE, SIDE, &rgba, &mask[4..], &output), None);
        assert_eq!(finish(0, SIDE, &[], &[], &[]), None);
    }

    #[test]
    fn windows_too_small_for_tone_are_only_decoded() {
        // 127.5 goes to the even number, as in a canvas's pixels.
        let output = [0.0, 1.0, 2.0, -1.0, 0.5, 2.0 / 255.0];
        let decoded = finish(2, 1, &[9, 9, 9, 7, 9, 9, 9, 255], &[0; 8], &output).unwrap();
        assert_eq!(decoded, [0, 255, 128, 7, 255, 0, 2, 255]);
    }

    #[test]
    fn half_covered_pixels_belong_to_the_mask() {
        let mut mask = [1, 2, 3, 127, 4, 5, 6, 128];
        binary_alpha(&mut mask);
        assert_eq!(mask, [1, 2, 3, 0, 4, 5, 6, 255]);
    }
}
