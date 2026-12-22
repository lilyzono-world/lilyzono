//! Preparing crops for MangaOCR and cleaning the text it returns.
//!
//! These were in `frontend/translation/manga-ocr.ts` and keep its f64
//! arithmetic, JavaScript rounding and `Uint8ClampedArray` conversion, so the
//! model sees the same pixels as before. The tokenizer and the confidence stay
//! in TypeScript: the confidence uses `Math.exp` and `Math.log`, whose last
//! digits differ between browsers.
//!
//! Pixels are RGBA. Korean and Chinese are read with another model, see
//! [`lines`], and lettering on art with a third, see [`scene`].

pub mod lines;
pub mod native;
pub mod scene;

use crate::cleanup::js_round;
use crate::cleanup::windows::Rect;

/// White border around an outlined effect's isolated ink.
pub const OUTLINED_MARGIN: usize = 4;

/// How one view of a cleanup region is cut. Reading a region in several views
/// confirms that it holds Japanese.
struct View {
    padding: f64,
    scale: f64,
    /// Light lettering on a dark ground, turned dark on white.
    light_ink: bool,
    /// Pixels cut off the left and top.
    inset: f64,
}

/// Views by number. 3 is the outlined view, built by [`outlined`] instead.
const VIEWS: [Option<View>; 6] = {
    const fn view(padding: f64, scale: f64, light_ink: bool, inset: f64) -> Option<View> {
        Some(View {
            padding,
            scale,
            light_ink,
            inset,
        })
    }
    [
        view(0.05, 1.0, false, 0.0),
        view(0.18, 1.65, false, 0.0),
        view(0.10, 1.65, false, 0.0),
        None,
        view(0.12, 1.65, true, 0.0),
        view(0.12, 1.65, true, 1.0),
    ]
};

/// A crop on white paper: `source` on the page is drawn `width` × `height` px
/// at (`pad_x`, `pad_y`), with the same padding on the far sides.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CropLayout {
    pub source: Rect,
    pub width: f64,
    pub height: f64,
    pub pad_x: f64,
    pub pad_y: f64,
    pub light_ink: bool,
}

/// `Uint8ClampedArray` conversion: clamped, halves to the even number.
fn clamped(value: f64) -> u8 {
    value.clamp(0.0, 255.0).round_ties_even() as u8
}

/// Mean of a pixel's three channels.
fn gray(px: &[u8]) -> f64 {
    (f64::from(px[0]) + f64::from(px[1]) + f64::from(px[2])) / 3.0
}

/// JavaScript's `\s`. Rust's `is_whitespace` has U+0085 and lacks U+FEFF.
fn js_space(ch: char) -> bool {
    ch == '\u{feff}' || (ch.is_whitespace() && ch != '\u{85}')
}

/// Decoded text without spaces, and without commas at the start.
pub fn clean_text(decoded: &str) -> String {
    let text: String = decoded.chars().filter(|&ch| !js_space(ch)).collect();
    text.trim_start_matches(['、', '，']).to_owned()
}

/// How many tokens of a reading to keep: all of them, unless it ends in a loop. MangaOCR can lose
/// its place on a long stroke such as the `ー` of じー and write the same characters until it runs
/// out of steps. Of 16 equal characters in a row, or 8 equal groups of two to four, three stay.
pub fn before_loop<T: PartialEq>(tokens: &[T]) -> usize {
    const KEPT: usize = 3;
    (1..=4)
        .find_map(|period| {
            let run = period * if period == 1 { 16 } else { 8 };
            let start = tokens.len().checked_sub(run)?;
            let repeats = tokens[start + period..] == tokens[start..tokens.len() - period];
            repeats.then_some(start + KEPT * period)
        })
        .unwrap_or(tokens.len())
}

/// Where a cleanup region's crop comes from and how large it is drawn; the
/// longer side is at most 512 px. None for regions under 3 px and for
/// numbers that have no crop view.
pub fn crop_layout(region: Rect, view: usize) -> Option<CropLayout> {
    let view = VIEWS.get(view)?.as_ref()?;
    let source = Rect::new(
        region.left + view.inset,
        region.top + view.inset,
        region.right,
        region.bottom,
    );
    let w = source.right - source.left;
    let h = source.bottom - source.top;
    if w.min(h) < 3.0 {
        return None;
    }
    let side = w.max(h);
    let size = (side * view.scale).ceil().min(512.0);
    let width = js_round(w / side * size).max(1.0);
    let height = js_round(h / side * size).max(1.0);
    Some(CropLayout {
        source,
        width,
        height,
        pad_x: js_round(view.padding * width).max(2.0),
        pad_y: js_round(view.padding * height).max(2.0),
        light_ink: view.light_ink,
    })
}

/// Turns light lettering dark on white inside a crop `width` px wide, leaving
/// the `pad_x` and `pad_y` px of paper around it.
pub fn darken_light_ink(rgba: &mut [u8], width: usize, height: usize, pad_x: usize, pad_y: usize) {
    for y in pad_y..height.saturating_sub(pad_y) {
        for x in pad_x..width.saturating_sub(pad_x) {
            let px = &mut rgba[(y * width + x) * 4..][..4];
            let ink = clamped((215.0 - gray(px)) * 4.0);
            px[..3].fill(ink);
        }
    }
}

/// The page's pixels under `mask` (any alpha) on white paper, with
/// [`OUTLINED_MARGIN`] px around them.
pub fn outlined(page: &[u8], mask: &[u8], width: usize, height: usize) -> Vec<u8> {
    on_paper(page, mask, width, height, OUTLINED_MARGIN, |px, _| {
        [px[0], px[1], px[2]]
    })
}

/// White border around a text detector's `width` × `height` px of ink, or None
/// when the region is too small or too large to read.
pub fn masked_margin(width: f64, height: f64) -> Option<usize> {
    let short = width.min(height);
    if short < 6.0 || width * height > 500_000.0 {
        return None;
    }
    Some(js_round(short * 0.12).max(4.0) as usize)
}

/// A text detector's pixels as dark ink on white paper, `margin` px around
/// them, fading with the mask's alpha. `light_ink` is for white lettering.
pub fn ink_on_paper(
    page: &[u8],
    mask: &[u8],
    width: usize,
    height: usize,
    margin: usize,
    light_ink: bool,
) -> Vec<u8> {
    on_paper(page, mask, width, height, margin, |px, alpha| {
        let gray = gray(px);
        let ink = if light_ink {
            ((gray - 182.0) * 3.5).max(0.0)
        } else {
            255.0 - gray
        };
        [clamped(255.0 - ink.min(255.0) * (f64::from(alpha) / 255.0)); 3]
    })
}

fn on_paper(
    page: &[u8],
    mask: &[u8],
    width: usize,
    height: usize,
    margin: usize,
    ink: impl Fn(&[u8], u8) -> [u8; 3],
) -> Vec<u8> {
    let stride = width + 2 * margin;
    let mut out = vec![255; stride * (height + 2 * margin) * 4];
    for y in 0..height {
        for x in 0..width {
            let i = (y * width + x) * 4;
            let alpha = mask[i + 3];
            if alpha != 0 {
                let j = ((y + margin) * stride + x + margin) * 4;
                out[j..j + 3].copy_from_slice(&ink(&page[i..i + 4], alpha));
            }
        }
    }
    out
}

/// Whether a sound effect `width` × `height` px is small enough to isolate.
pub fn effect_fits(width: f64, height: f64) -> bool {
    width > 0.0 && height > 0.0 && width <= 512.0 && height <= 512.0
}

/// The page's pixels under `mask` (any alpha), everything else white, centred
/// on a white square as wide as the longer side.
pub fn masked_square(page: &[u8], mask: &[u8], width: usize, height: usize) -> Vec<u8> {
    let side = width.max(height);
    let (left, top) = ((side - width) / 2, (side - height) / 2);
    let mut out = vec![255; side * side * 4];
    for y in 0..height {
        for x in 0..width {
            let i = (y * width + x) * 4;
            if mask[i + 3] != 0 {
                let j = ((y + top) * side + x + left) * 4;
                out[j..j + 4].copy_from_slice(&page[i..i + 4]);
            }
        }
    }
    out
}

/// White border around a region read as it is on the page, or None when the
/// region is empty.
pub fn plain_padding(width: f64, height: f64) -> Option<f64> {
    let short = width.min(height);
    (short >= 1.0).then(|| js_round(short * 0.08).max(2.0))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_loses_spaces_and_leading_commas() {
        assert_eq!(
            clean_text(" 、，、 あ い\u{3000}、う\u{feff}\n"),
            "あい、う"
        );
        assert_eq!(clean_text("、 ，"), "");
        assert_eq!(clean_text("あ\u{85}"), "あ\u{85}");
    }

    #[test]
    fn a_reading_ends_where_it_starts_to_loop() {
        let kept = |text: &str| {
            let tokens: Vec<char> = text.chars().collect();
            tokens[..before_loop(&tokens)].iter().collect::<String>()
        };
        assert_eq!(kept(&format!("じ{}", "ー".repeat(16))), "じーーー");
        assert_eq!(kept(&format!("は{}", "ドキ".repeat(8))), "はドキドキドキ");
        assert_eq!(
            kept(&format!("えっ{}", "ゴロン、".repeat(8))),
            "えっゴロン、ゴロン、ゴロン、"
        );
        for text in [
            "",
            "うわああああああああああ!!",
            "ドドドドドドドドドド",
            "ゴロゴロゴロゴロゴロ",
        ] {
            assert_eq!(kept(text), text);
        }
    }

    #[test]
    fn views_scale_and_pad_the_region() {
        let region = Rect::new(10.0, 20.0, 110.0, 70.0);
        assert_eq!(
            crop_layout(region, 0),
            Some(CropLayout {
                source: region,
                width: 100.0,
                height: 50.0,
                pad_x: 5.0,
                // 2.5 rounds up, as Math.round does.
                pad_y: 3.0,
                light_ink: false,
            })
        );
        let inset = crop_layout(region, 5).unwrap();
        assert_eq!(inset.source, Rect::new(11.0, 21.0, 110.0, 70.0));
        assert!(inset.light_ink);
        let large = crop_layout(Rect::new(0.0, 0.0, 1000.0, 500.0), 1).unwrap();
        assert_eq!((large.width, large.height), (512.0, 256.0));
    }

    #[test]
    fn small_regions_and_other_views_have_no_crop() {
        assert!(crop_layout(Rect::new(0.0, 0.0, 2.0, 50.0), 0).is_none());
        assert!(crop_layout(Rect::new(0.0, 0.0, 3.0, 50.0), 5).is_none());
        assert!(crop_layout(Rect::new(0.0, 0.0, 50.0, 50.0), 3).is_none());
        assert!(crop_layout(Rect::new(0.0, 0.0, 50.0, 50.0), 6).is_none());
    }

    #[test]
    fn light_ink_turns_dark_inside_the_padding() {
        let mut rgba = [vec![250; 4 * 4], vec![200; 4 * 4], vec![0; 4 * 4]].concat();
        darken_light_ink(&mut rgba, 4, 3, 1, 1);
        assert_eq!(rgba[16..20], [200; 4]);
        assert_eq!(rgba[20..24], [60, 60, 60, 200]);
        assert_eq!(rgba[32..], [0; 16]);
    }

    #[test]
    fn masked_ink_sits_on_white_paper() {
        let page = [0, 0, 0, 255, 240, 240, 240, 255];
        let mask = [0, 0, 0, 255, 0, 0, 0, 128];
        let dark = ink_on_paper(&page, &mask, 2, 1, 1, false);
        assert_eq!(dark.len(), 4 * 3 * 4);
        assert_eq!(dark[..4], [255; 4]);
        assert_eq!(dark[20..28], [0, 0, 0, 255, 247, 247, 247, 255]);
        let light = ink_on_paper(&page, &mask, 2, 1, 1, true);
        assert_eq!(light[20..28], [255, 255, 255, 255, 153, 153, 153, 255]);
        assert_eq!(outlined(&page, &mask, 2, 1).len(), 10 * 9 * 4);
    }

    #[test]
    fn margins_follow_the_short_side() {
        assert_eq!(masked_margin(5.0, 100.0), None);
        assert_eq!(masked_margin(1000.0, 501.0), None);
        assert_eq!(masked_margin(6.0, 100.0), Some(4));
        assert_eq!(masked_margin(100.0, 200.0), Some(12));
        assert_eq!(plain_padding(0.0, 10.0), None);
        assert_eq!(plain_padding(10.0, 100.0), Some(2.0));
        assert_eq!(plain_padding(100.0, 200.0), Some(8.0));
    }

    #[test]
    fn effects_are_centred_on_a_white_square() {
        let page = [1, 2, 3, 255, 4, 5, 6, 255, 7, 8, 9, 255];
        let mask = [0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 255];
        let out = masked_square(&page, &mask, 3, 1);
        assert_eq!(out[..12], [255; 12]);
        assert_eq!(
            out[12..24],
            [1, 2, 3, 255, 255, 255, 255, 255, 7, 8, 9, 255]
        );
        assert_eq!(out[24..], [255; 12]);
        assert!(effect_fits(512.0, 1.0));
        assert!(!effect_fits(513.0, 1.0));
        assert!(!effect_fits(0.0, 1.0));
    }
}
