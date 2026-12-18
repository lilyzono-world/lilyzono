use crate::cleanup::js_round;

fn to_uint8_clamp(v: f64) -> u8 {
    if !v.is_finite() || v <= 0.0 {
        return 0;
    }
    if v >= 255.0 {
        return 255;
    }
    let f = v.floor();
    let frac = v - f;
    let rounded = if frac > 0.5 || (frac == 0.5 && !(f as u64).is_multiple_of(2)) {
        f + 1.0
    } else {
        f
    };
    rounded as u8
}

fn is_js_whitespace(ch: char) -> bool {
    matches!(
        ch,
        '\u{0009}'..='\u{000d}'
            | ' '
            | '\u{00a0}'
            | '\u{1680}'
            | '\u{2000}'..='\u{200a}'
            | '\u{2028}'..='\u{2029}'
            | '\u{202f}'
            | '\u{205f}'
            | '\u{3000}'
            | '\u{feff}'
    )
}

pub fn clean_decoded_manga_ocr_text(text: &str) -> String {
    let no_ws: String = text.chars().filter(|&c| !is_js_whitespace(c)).collect();
    no_ws.trim_start_matches(['、', '，']).to_string()
}

pub fn manga_ocr_confidence(log_confidence: f64, token_count: usize) -> f64 {
    if token_count > 1 {
        (log_confidence / (token_count - 1) as f64).exp()
    } else {
        0.0
    }
}

pub fn cleanup_crop_layout(w: i32, h: i32, scale: f64, padding: f64) -> Option<[i32; 4]> {
    if w.min(h) < 3 {
        return None;
    }
    let side = w.max(h) as f64;
    let size = 512.0_f64.min((side * scale).ceil());
    let width = 1.max(js_round((w as f64 / side) * size) as i32);
    let height = 1.max(js_round((h as f64 / side) * size) as i32);
    let px = 2.max(js_round(padding * f64::from(width)) as i32);
    let py = 2.max(js_round(padding * f64::from(height)) as i32);
    Some([width, height, px, py])
}

pub fn invert_light_ink_rgba(rgba: &mut [u8]) {
    for px in rgba.as_chunks_mut::<4>().0 {
        let gray = (f64::from(px[0]) + f64::from(px[1]) + f64::from(px[2])) / 3.0;
        let v = to_uint8_clamp((215.0 - gray) * 4.0);
        px[0] = v;
        px[1] = v;
        px[2] = v;
    }
}

pub fn compose_outlined_crop(
    pixels: &[u8],
    selected: &[u8],
    width: usize,
    height: usize,
    margin: usize,
) -> Vec<u8> {
    let w = width + 2 * margin;
    let h = height + 2 * margin;
    let mut isolated = vec![255u8; w * h * 4];
    for y in 0..height {
        for x in 0..width {
            let i = (y * width + x) * 4;
            if selected[i + 3] == 0 {
                continue;
            }
            let j = ((y + margin) * w + x + margin) * 4;
            isolated[j..j + 3].copy_from_slice(&pixels[i..i + 3]);
        }
    }
    isolated
}

pub fn compose_masked_crop(
    source: &[u8],
    selected: &[u8],
    w: usize,
    h: usize,
    margin: usize,
    light_ink: bool,
) -> Vec<u8> {
    let width = w + 2 * margin;
    let height = h + 2 * margin;
    let mut pixels = vec![255u8; width * height * 4];
    for y in 0..h {
        for x in 0..w {
            let i = (y * w + x) * 4;
            let alpha = f64::from(selected[i + 3]) / 255.0;
            if alpha == 0.0 {
                continue;
            }
            let gray =
                (f64::from(source[i]) + f64::from(source[i + 1]) + f64::from(source[i + 2])) / 3.0;
            let ink = if light_ink {
                0.0_f64.max((gray - 182.0) * 3.5)
            } else {
                255.0 - gray
            };
            let v = to_uint8_clamp(255.0 - 255.0_f64.min(ink) * alpha);
            let j = ((y + margin) * width + x + margin) * 4;
            pixels[j] = v;
            pixels[j + 1] = v;
            pixels[j + 2] = v;
        }
    }
    pixels
}

pub fn clear_unmasked_to_white(rgba: &mut [u8], mask: &[u8]) {
    for (px, m) in rgba
        .as_chunks_mut::<4>()
        .0
        .iter_mut()
        .zip(mask.as_chunks::<4>().0)
    {
        if m[3] == 0 {
            px.fill(255);
        }
    }
}

pub fn masked_crop_margin(w: usize, h: usize) -> usize {
    4.max(js_round(w.min(h) as f64 * 0.12) as usize)
}

pub fn region_crop_padding(w: usize, h: usize) -> usize {
    2.max(js_round(w.min(h) as f64 * 0.08) as usize)
}
