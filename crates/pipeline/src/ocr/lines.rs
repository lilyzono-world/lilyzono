//! Reading Korean and Chinese with PP-OCR, which takes one line of text at a
//! time: cutting a region into lines, laying vertical Chinese out
//! horizontally, building the model's input and decoding what it returns.
//!
//! These were in `frontend/translation/cjk-ocr.ts` and keep its f64 arithmetic
//! and JavaScript rounding. Confidence stays in TypeScript because it needs
//! `Math.exp`, whose last digits differ between browsers.
//!
//! Pixels are RGBA.

use super::js_space;
use crate::cleanup::{js_round, luma};

/// Height of the model's input.
pub const LINE_HEIGHT: usize = 48;
/// Widest input the model is given.
const MAX_WIDTH: f64 = 960.0;
/// White space around each character of a vertical line laid out horizontally.
const GAP: f64 = 4.0;
const MAX_LINES: usize = 14;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Language {
    Korean,
    Chinese,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Bounds {
    pub left: usize,
    pub top: usize,
    pub right: usize,
    pub bottom: usize,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Line {
    pub bounds: Bounds,
    /// The characters of a vertical line, top to bottom.
    pub characters: Vec<Bounds>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Lines {
    pub lines: Vec<Line>,
    /// Light text on a dark ground; the model expects the opposite.
    pub invert: bool,
}

/// One copy from the region to a line's image.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Draw {
    pub source: Bounds,
    pub left: f64,
    pub top: f64,
    pub width: f64,
    pub height: f64,
}

/// How to draw a line on white paper before it goes to the model.
#[derive(Clone, Debug, PartialEq)]
pub struct LineImage {
    pub width: f64,
    pub height: f64,
    pub draws: Vec<Draw>,
}

pub struct Tensor {
    /// Planar BGR from -1 to 1, [`LINE_HEIGHT`] px high.
    pub data: Vec<f32>,
    pub width: usize,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Decoded {
    pub text: String,
    /// Step and class of every character that was kept.
    pub kept: Vec<(usize, usize)>,
}

/// One character per line; the line number is the model's class.
pub fn parse_dictionary(raw: &str) -> Vec<String> {
    let raw = raw.strip_prefix('\u{feff}').unwrap_or(raw);
    let raw = raw
        .strip_suffix("\r\n")
        .or_else(|| raw.strip_suffix('\n'))
        .unwrap_or(raw);
    let mut lines: Vec<String> = raw.split('\n').map(str::to_owned).collect();
    let last = lines.len() - 1;
    for line in &mut lines[..last] {
        if line.ends_with('\r') {
            line.pop();
        }
    }
    lines
}

/// Greedy CTC decoding: the best class of each step, without repeats and
/// blanks (class 0). The class after the dictionary is a space.
pub fn decode(output: &[f32], classes: usize, dictionary: &[String]) -> Decoded {
    let mut raw = String::new();
    let mut kept = Vec::new();
    let mut previous = 0;
    for (step, values) in output.chunks_exact(classes.max(1)).enumerate() {
        let mut best = 0;
        let mut best_value = f32::NEG_INFINITY;
        for (class, &value) in values.iter().enumerate() {
            if value > best_value {
                best_value = value;
                best = class;
            }
        }
        if best != 0 && best != previous {
            let character = if best <= dictionary.len() {
                dictionary[best - 1].as_str()
            } else if best == dictionary.len() + 1 {
                " "
            } else {
                ""
            };
            if !character.is_empty() {
                raw.push_str(character);
                kept.push((step, best));
            }
        }
        previous = best;
    }
    let text = raw
        .split(js_space)
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    Decoded { text, kept }
}

/// Median brightness of the region's border, counting transparent pixels as
/// white.
fn background(rgba: &[u8], width: usize, height: usize) -> usize {
    let mut histogram = [0_usize; 256];
    let mut count = 0;
    let mut sample = |x: usize, y: usize| {
        let at = (y * width + x) * 4;
        let value = if rgba[at + 3] < 16 {
            255
        } else {
            js_round(luma(rgba, at)).clamp(0.0, 255.0) as usize
        };
        histogram[value] += 1;
        count += 1;
    };
    for x in 0..width {
        sample(x, 0);
        sample(x, height - 1);
    }
    for y in 1..height - 1 {
        sample(0, y);
        sample(width - 1, y);
    }
    let mut seen = 0;
    histogram
        .iter()
        .position(|&n| {
            seen += n;
            seen > count / 2
        })
        .unwrap_or(255)
}

/// Runs of `counts` at or above `threshold`, joined across gaps of up to
/// `max_gap`.
fn bands(counts: &[f32], threshold: f64, max_gap: usize) -> Vec<[usize; 2]> {
    let mut found: Vec<[usize; 2]> = Vec::new();
    let mut start = None;
    for at in 0..=counts.len() {
        if at < counts.len() && f64::from(counts[at]) >= threshold {
            start.get_or_insert(at);
        } else if let Some(start) = start.take() {
            match found.last_mut() {
                Some(last) if start - last[1] <= max_gap => last[1] = at,
                _ => found.push([start, at]),
            }
        }
    }
    found
}

/// `[1 2 1] / 4`, repeating the ends.
fn smoothed(counts: &[f32]) -> Vec<f32> {
    (0..counts.len())
        .map(|i| {
            let before = f64::from(counts[i.saturating_sub(1)]);
            let after = f64::from(counts[(i + 1).min(counts.len() - 1)]);
            ((before + 2.0 * f64::from(counts[i]) + after) / 4.0) as f32
        })
        .collect()
}

fn rounded(value: f64, minimum: usize) -> usize {
    (js_round(value) as usize).max(minimum)
}

/// A region's ink, one byte per pixel.
struct Ink<'a> {
    mask: &'a [u8],
    width: usize,
    height: usize,
}

impl Ink<'_> {
    /// Left and right ends of the ink in part of the region.
    fn columns(&self, [left, right]: [usize; 2], [top, bottom]: [usize; 2]) -> Option<[usize; 2]> {
        let mut ends: Option<[usize; 2]> = None;
        for y in top..bottom {
            let row = &self.mask[y * self.width + left..y * self.width + right];
            let Some(first) = row.iter().position(|&v| v != 0) else {
                continue;
            };
            let last = row.iter().rposition(|&v| v != 0).unwrap_or(first);
            let [from, to] = ends.unwrap_or([usize::MAX, 0]);
            ends = Some([from.min(left + first), to.max(left + last + 1)]);
        }
        ends
    }

    /// First and last row with ink between two columns.
    fn rows(&self, [left, right]: [usize; 2]) -> Option<[usize; 2]> {
        let inked = |&y: &usize| {
            self.mask[y * self.width + left..y * self.width + right]
                .iter()
                .any(|&v| v != 0)
        };
        let top = (0..self.height).find(inked)?;
        let last = (top..self.height).rev().find(inked)?;
        Some([top, last + 1])
    }

    fn padded(&self, [left, right]: [usize; 2], [top, bottom]: [usize; 2]) -> Bounds {
        const PAD: usize = 2;
        Bounds {
            left: left.saturating_sub(PAD),
            top: top.saturating_sub(PAD),
            right: self.width.min(right + PAD),
            bottom: self.height.min(bottom + PAD),
        }
    }

    /// Characters of a vertical column. Small parts are joined while the
    /// result stays about as tall as the column is wide.
    fn characters(&self, column: Bounds) -> Vec<Bounds> {
        let Bounds {
            left,
            top,
            right,
            bottom,
        } = column;
        let width = (right - left) as f64;
        let rows: Vec<f32> = (top..bottom)
            .map(|y| {
                self.mask[y * self.width + left..y * self.width + right]
                    .iter()
                    .filter(|&&v| v != 0)
                    .count() as f32
            })
            .collect();
        let parts = bands(&rows, 1.0, rounded(width * 0.12, 1));
        if parts.len() <= 1 {
            return vec![self.padded([left, right], [top, bottom])];
        }
        let tallest = rounded(width * 1.28, 10);
        let fragment = rounded(width * 0.42, 4);
        let mut joined: Vec<[usize; 2]> = Vec::new();
        for [from, to] in parts.into_iter().map(|[a, b]| [top + a, top + b]) {
            match joined.last_mut() {
                Some(last)
                    if (last[1] - last[0] < fragment || to - from < fragment)
                        && to - last[0] <= tallest =>
                {
                    last[1] = to;
                }
                _ => joined.push([from, to]),
            }
        }
        joined
            .into_iter()
            .filter(|[from, to]| to - from >= 4)
            .map(|rows| {
                let columns = self.columns([left, right], rows).unwrap_or([left, right]);
                self.padded(columns, rows)
            })
            .collect()
    }
}

/// Splits a region into lines of text. Korean vowels that sit apart from
/// their syllable stay with it. Tall Chinese regions may hold vertical
/// columns instead, read right to left.
pub fn split(rgba: &[u8], width: usize, height: usize, language: Language) -> Lines {
    if width < 4 || height < 4 {
        return Lines::default();
    }
    let ground = background(rgba, width, height);
    let invert = ground < 110;
    let mut strongest = 0.0_f64;
    let contrast: Vec<f32> = (0..width * height)
        .map(|i| {
            if rgba[i * 4 + 3] < 16 {
                return 0.0;
            }
            let difference = (luma(rgba, i * 4) - ground as f64).abs();
            strongest = strongest.max(difference);
            difference as f32
        })
        .collect();
    let threshold = (strongest * 0.30).max(26.0);
    let mask: Vec<u8> = contrast
        .iter()
        .map(|&value| u8::from(f64::from(value) >= threshold))
        .collect();
    let mut row_ink = vec![0.0_f32; height];
    let mut column_ink = vec![0.0_f32; width];
    for (y, row) in mask.chunks_exact(width).enumerate() {
        for (x, &value) in row.iter().enumerate() {
            row_ink[y] += f32::from(value);
            column_ink[x] += f32::from(value);
        }
    }
    if row_ink.iter().sum::<f32>() < 4.0 {
        return Lines {
            lines: Vec::new(),
            invert,
        };
    }
    let ink = Ink {
        mask: &mask,
        width,
        height,
    };
    let (w, h) = (width as f64, height as f64);
    let rows = bands(
        &smoothed(&row_ink),
        (w * 0.015).max(1.0),
        rounded(h * 0.032, 2),
    );
    if language == Language::Chinese
        && h > w * 1.35
        && let Some(lines) = vertical(&ink, &smoothed(&column_ink), &rows)
    {
        return Lines { lines, invert };
    }
    let mut lines = horizontal(&ink, join_syllables(rows, language));
    if lines.is_empty() && height >= 5 {
        lines.push(Line {
            bounds: Bounds {
                left: 0,
                top: 0,
                right: width,
                bottom: height,
            },
            characters: Vec::new(),
        });
    }
    Lines { lines, invert }
}

/// Up to four columns of Chinese, or None when the ink is not all in tall
/// columns. A single column also needs its rows to run together.
fn vertical(ink: &Ink, columns: &[f32], rows: &[[usize; 2]]) -> Option<Vec<Line>> {
    let (w, h) = (ink.width as f64, ink.height as f64);
    let found = bands(columns, (h * 0.018).max(1.0), rounded(w * 0.025, 1));
    let unbroken = rows.len() == 1 && (rows[0][1] - rows[0][0]) as f64 > w * 1.35;
    if !(1..=4).contains(&found.len()) || (found.len() == 1 && !unbroken) {
        return None;
    }
    found
        .into_iter()
        .rev()
        .map(|[left, right]| {
            let [top, bottom] = ink.rows([left, right])?;
            let bounds = Bounds {
                left,
                top,
                right,
                bottom,
            };
            ((bottom - top) as f64 > (right - left) as f64 * 1.55).then(|| Line {
                bounds,
                characters: ink.characters(bounds),
            })
        })
        .collect()
}

/// Joins a thin band to the line above when both fit in one line's height.
fn join_syllables(rows: Vec<[usize; 2]>, language: Language) -> Vec<[usize; 2]> {
    let Some(tallest) = rows.iter().map(|[top, bottom]| bottom - top).max() else {
        return rows;
    };
    let line = tallest as f64;
    let thin = match language {
        Language::Korean => line * 0.65,
        Language::Chinese => line * 0.56,
    };
    let limit = (line * 1.35).max(36.0);
    let gap = rounded(line * 0.35, 4);
    let mut joined: Vec<[usize; 2]> = Vec::new();
    for [top, bottom] in rows {
        match joined.last_mut() {
            Some(last)
                if ((last[1] - last[0]).min(bottom - top) as f64) < thin
                    && (bottom - last[0]) as f64 <= limit
                    && top - last[1] <= gap =>
            {
                last[1] = bottom;
            }
            _ => joined.push([top, bottom]),
        }
    }
    joined
}

fn horizontal(ink: &Ink, rows: Vec<[usize; 2]>) -> Vec<Line> {
    rows.into_iter()
        .filter_map(|[top, bottom]| {
            let [left, right] = ink.columns([0, ink.width], [top, bottom])?;
            let height = bottom - top;
            if height < 5 || right - left < 4 {
                return None;
            }
            let pad_y = rounded(height as f64 * 0.18, 2);
            let pad_x = rounded(height as f64 * 0.25, 3);
            Some(Line {
                bounds: Bounds {
                    left: left.saturating_sub(pad_x),
                    top: top.saturating_sub(pad_y),
                    right: ink.width.min(right + pad_x),
                    bottom: ink.height.min(bottom + pad_y),
                },
                characters: Vec::new(),
            })
        })
        .take(MAX_LINES)
        .collect()
}

/// A horizontal line is copied as it is. The characters of a vertical one are
/// set side by side; those past the model's width are left out.
pub fn line_image(line: &Line) -> LineImage {
    let size = |b: &Bounds| ((b.right - b.left) as f64, (b.bottom - b.top) as f64);
    if line.characters.is_empty() {
        let (width, height) = size(&line.bounds);
        return LineImage {
            width,
            height,
            draws: vec![Draw {
                source: line.bounds,
                left: 0.0,
                top: 0.0,
                width,
                height,
            }],
        };
    }
    let height = LINE_HEIGHT as f64;
    let inner = height - 2.0 * GAP;
    let widths: Vec<f64> = line
        .characters
        .iter()
        .map(|b| {
            let (wide, tall) = size(b);
            js_round(wide / tall * inner).max(12.0)
        })
        .collect();
    let total = widths.iter().fold(GAP, |sum, width| sum + width + GAP);
    let strip = total.min(MAX_WIDTH);
    let mut left = GAP;
    let mut draws = Vec::new();
    for (&source, &width) in line.characters.iter().zip(&widths) {
        if left + width > strip {
            continue;
        }
        draws.push(Draw {
            source,
            left,
            top: GAP,
            width,
            height: inner,
        });
        left += width + GAP;
    }
    LineImage {
        width: strip,
        height,
        draws,
    }
}

/// Resizes a line's image to [`LINE_HEIGHT`] px on white, at least as wide as
/// it is high.
pub fn tensor(rgba: &[u8], width: usize, height: usize, invert: bool) -> Tensor {
    let natural = width as f64 / height as f64 * LINE_HEIGHT as f64;
    let drawn = js_round(natural).clamp(1.0, MAX_WIDTH) as usize;
    let stride = natural.ceil().clamp(LINE_HEIGHT as f64, MAX_WIDTH) as usize;
    let plane = LINE_HEIGHT * stride;
    let mut data = vec![1.0_f32; 3 * plane];
    let step_x = width as f64 / drawn as f64;
    let step_y = height as f64 / LINE_HEIGHT as f64;
    // The two source pixels around a target pixel and the second one's weight.
    let around = |at: usize, step: f64, len: usize| {
        let position = ((at as f64 + 0.5) * step - 0.5).clamp(0.0, (len - 1) as f64);
        let first = position.floor() as usize;
        (first, (first + 1).min(len - 1), position - first as f64)
    };
    let columns: Vec<_> = (0..drawn).map(|x| around(x, step_x, width)).collect();
    for y in 0..LINE_HEIGHT {
        let (y0, y1, fy) = around(y, step_y, height);
        for (x, &(x0, x1, fx)) in columns.iter().enumerate() {
            let corners = [
                ((y0 * width + x0) * 4, (1.0 - fx) * (1.0 - fy)),
                ((y0 * width + x1) * 4, fx * (1.0 - fy)),
                ((y1 * width + x0) * 4, (1.0 - fx) * fy),
                ((y1 * width + x1) * 4, fx * fy),
            ];
            let mix = |channel: usize| {
                let [a, b, c, d] =
                    corners.map(|(at, weight)| f64::from(rgba[at + channel]) * weight);
                a + b + c + d
            };
            let alpha = mix(3) / 255.0;
            for (slot, channel) in [2, 1, 0].into_iter().enumerate() {
                let mut value = mix(channel) * alpha + 255.0 * (1.0 - alpha);
                if invert {
                    value = 255.0 - value;
                }
                data[slot * plane + y * stride + x] = ((value / 255.0 - 0.5) / 0.5) as f32;
            }
        }
    }
    Tensor {
        data,
        width: stride,
    }
}

/// The regions read first to tell a page's language: up to three, dialogue
/// before effects and larger before smaller. Takes `(dialogue, area)`.
pub fn language_sample(regions: &[(bool, f64)]) -> Vec<usize> {
    let mut order: Vec<usize> = (0..regions.len()).collect();
    order.sort_by(|&a, &b| {
        let ((dialogue_a, area_a), (dialogue_b, area_b)) = (regions[a], regions[b]);
        dialogue_b.cmp(&dialogue_a).then(
            area_b
                .partial_cmp(&area_a)
                .unwrap_or(std::cmp::Ordering::Equal),
        )
    });
    order.truncate(3);
    order
}

/// Whether one of the sample's regions, read with the Korean model, is
/// Korean: a confident reading with at least two Hangul syllables.
pub fn is_korean(text: &str, confidence: f64) -> bool {
    let syllables = text
        .chars()
        .filter(|ch| ('\u{ac00}'..='\u{d7a3}').contains(ch));
    confidence >= 0.76 && syllables.count() >= 2
}

#[cfg(test)]
mod tests {
    use super::*;

    fn page(width: usize, height: usize, ground: u8, ink: u8, boxes: &[[usize; 4]]) -> Vec<u8> {
        let mut rgba = [ground, ground, ground, 255].repeat(width * height);
        for &[left, top, right, bottom] in boxes {
            for y in top..bottom {
                for x in left..right {
                    rgba[(y * width + x) * 4..][..3].fill(ink);
                }
            }
        }
        rgba
    }

    #[test]
    fn dictionary_lines_keep_their_numbers() {
        assert_eq!(
            parse_dictionary("안\n녕\n하\n세\n요\r\n니\r\n"),
            ["안", "녕", "하", "세", "요", "니"]
        );
        assert_eq!(parse_dictionary("\u{feff}a\n\n b\n\n"), ["a", "", " b", ""]);
        // Only a line feed ends a line.
        assert_eq!(parse_dictionary("a\rb\nc\r"), ["a\rb", "c\r"]);
    }

    #[test]
    fn decoding_drops_blanks_and_repeats() {
        let dictionary = parse_dictionary("안\n녕\n하\n세\n요\n니");
        let mut output = vec![0.0_f32; 9 * 8];
        for (step, class) in [0, 1, 1, 0, 2, 7, 3, 4, 5].into_iter().enumerate() {
            output[step * 8 + class] = 0.95;
        }
        let decoded = decode(&output, 8, &dictionary);
        assert_eq!(decoded.text, "안녕 하세요");
        assert_eq!(decoded.kept[..3], [(1, 1), (4, 2), (5, 7)]);
        assert_eq!(decoded.kept.len(), 6);
    }

    #[test]
    fn light_korean_lines_are_split_and_inverted() {
        let rgba = page(120, 90, 20, 245, &[[20, 14, 100, 32], [24, 54, 96, 72]]);
        let found = split(&rgba, 120, 90, Language::Korean);
        assert!(found.invert);
        assert_eq!(found.lines.len(), 2);

        let dark = tensor(&rgba, 120, 90, true);
        assert!(dark.width >= 48);
        assert!(dark.data[0] > 0.8);
        let narrow = tensor(&[0; 20 * 80 * 4], 20, 80, false);
        assert_eq!(narrow.width, 48);
        assert_eq!(narrow.data[47], 1.0);
    }

    #[test]
    fn detached_korean_vowels_stay_with_their_line() {
        let rgba = page(120, 60, 255, 0, &[[20, 10, 100, 28], [20, 33, 100, 38]]);
        let found = split(&rgba, 120, 60, Language::Korean);
        assert!(!found.invert);
        assert_eq!(found.lines.len(), 1);
    }

    #[test]
    fn chinese_columns_read_right_to_left() {
        let rgba = page(
            80,
            160,
            255,
            15,
            &[
                [50, 15, 68, 42],
                [50, 62, 68, 90],
                [14, 18, 32, 46],
                [14, 65, 32, 95],
            ],
        );
        let found = split(&rgba, 80, 160, Language::Chinese);
        assert_eq!(found.lines.len(), 2);
        assert!(found.lines[0].bounds.left > found.lines[1].bounds.left);
        assert_eq!(found.lines[0].characters.len(), 2);

        let image = line_image(&found.lines[0]);
        assert_eq!((image.height, image.draws.len()), (48.0, 2));
        assert_eq!(image.draws[0].left, 4.0);
        assert_eq!(
            image.width,
            image.draws[1].left + image.draws[1].width + 4.0
        );
        // Korean never has vertical columns.
        let korean = split(&rgba, 80, 160, Language::Korean);
        assert!(korean.lines.iter().all(|line| line.characters.is_empty()));
    }

    #[test]
    fn long_columns_stop_at_the_models_width() {
        let character = |i: usize| Bounds {
            left: 0,
            top: i * 20,
            right: 20,
            bottom: i * 20 + 20,
        };
        let image = line_image(&Line {
            bounds: character(0),
            characters: (0..30).map(character).collect(),
        });
        assert_eq!(image.width, 960.0);
        assert_eq!(image.draws.len(), 21);
    }

    #[test]
    fn empty_regions_have_no_lines() {
        for (width, height) in [(3, 40), (40, 40)] {
            let rgba = vec![255; width * height * 4];
            let found = split(&rgba, width, height, Language::Korean);
            assert!(found.lines.is_empty());
        }
    }

    #[test]
    fn the_sample_prefers_large_dialogue() {
        let regions = [
            (false, 9.0),
            (true, 1.0),
            (true, 3.0),
            (true, 3.0),
            (true, 2.0),
        ];
        assert_eq!(language_sample(&regions), [2, 3, 4]);
        assert_eq!(language_sample(&regions[..2]), [1, 0]);
        assert!(is_korean("안녕", 0.76));
        assert!(!is_korean("안", 0.9));
        assert!(!is_korean("안녕", 0.75));
    }
}
