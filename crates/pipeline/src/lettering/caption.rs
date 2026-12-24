//! Placement of large captions drawn straight on the artwork: skill names,
//! titles and shouts without a balloon. The translation keeps the size of the
//! printed characters and stays centred on them. A column of Japanese is far
//! narrower than a Vietnamese word of the same height, so the lines may reach
//! past the column, but not into another panel or another line of text.

use crate::cleanup::{luma, windows::Rect};

/// Space kept clear next to panel borders and neighbouring text, in pixels.
const MARGIN: f64 = 6.0;
/// Below this size a caption is left to the ordinary fitter.
const MIN_SIZE: u32 = 5;
/// A Latin capital is about three quarters of the font size tall, a printed
/// Japanese character nearly all of it.
const LATIN_SCALE: f64 = 1.25;
/// A longer caption is narration, which the ordinary fitter handles.
pub const CAPTION_WORDS: usize = 24;
/// Dialogue printed on the picture can be a few sentences. The ordinary fitter
/// would squeeze them into the printed column.
pub const NOTE_WORDS: usize = 80;

/// Something the caption must not cover.
#[derive(Clone, Copy, Debug)]
pub struct Neighbor {
    pub area: Rect,
    /// Another caption, which may grow too: the gap between them is shared.
    pub caption: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct CaptionFit {
    pub size: u32,
    pub rows: Vec<String>,
    /// Width and height of the block of lines.
    pub width: f64,
    pub height: f64,
}

/// Height of one printed character, from the box around the text and the
/// number of characters in it. Punctuation and brackets take half a cell.
pub fn printed_size(width: f64, height: f64, text: &str) -> f64 {
    let (short, long) = (width.min(height), width.max(height));
    let cells: f64 = text
        .chars()
        .filter(|c| !c.is_whitespace())
        .map(|c| if c.is_alphanumeric() { 1.0 } else { 0.5 })
        .sum();
    if cells <= 0.0 {
        return short;
    }
    // The text may run over several columns (or rows).
    (1..=8)
        .map(f64::from)
        .map(|lines| (short / lines).min(long * lines / cells))
        .fold(0.0, f64::max)
}

/// [`printed_size`] read from the picture, for text nobody has read yet: the
/// widest column (or row) of strokes inside a box of `width` × `height` whose
/// crop in `rgba` has `margin` more pixels on each side. `None` when no strokes
/// are found, as with light text or letters too heavy to tell from the art.
///
/// Strokes are dark, thin and next to white; a dark background is not thin.
pub fn printed_cell(rgba: &[u8], width: usize, height: usize, margin: [usize; 4]) -> Option<f64> {
    /// Half the thickness at which dark is background, not a stroke.
    const THICK: usize = 4;
    /// Ink is this share of a glyph cell: printed characters do not touch.
    const CELL: f64 = 1.2;
    let [left, top, right, bottom] = margin;
    let (w, h) = (width + left + right, height + top + bottom);
    if width == 0 || height == 0 || rgba.len() != w * h * 4 {
        return None;
    }
    let grow = |mut mask: Vec<bool>, steps: usize| {
        for _ in 0..steps {
            mask = (0..w * h)
                .map(|i| {
                    let (x, y) = (i % w, i / w);
                    mask[i]
                        || x > 0 && mask[i - 1]
                        || x + 1 < w && mask[i + 1]
                        || y > 0 && mask[i - w]
                        || y + 1 < h && mask[i + w]
                })
                .collect();
        }
        mask
    };
    let light: Vec<f64> = (0..w * h).map(|i| luma(rgba, i * 4)).collect();
    let dark: Vec<bool> = light.iter().map(|&v| v < 110.0).collect();
    let thin = grow(dark.iter().map(|&dark| !dark).collect(), THICK);
    let thick = grow(thin.iter().map(|&thin| !thin).collect(), THICK + 1);
    let near_white = grow(light.iter().map(|&v| v >= 200.0).collect(), 3);
    let ink = |x: usize, y: usize| {
        let i = (y + top) * w + x + left;
        dark[i] && !thick[i] && near_white[i]
    };
    // Columns, or rows in a box that is clearly wider than tall.
    let rows = height * 2 < width;
    let (across, along) = if rows {
        (height, width)
    } else {
        (width, height)
    };
    let filled: Vec<usize> = (0..across)
        .map(|a| {
            (0..along)
                .filter(|&b| if rows { ink(b, a) } else { ink(a, b) })
                .count()
        })
        .collect();
    let mut sorted = filled.clone();
    sorted.sort_unstable();
    let full = sorted[(across - 1) * 4 / 5];
    let widest = filled
        .split(|&count| count == 0 || count * 4 <= full)
        .map(<[usize]>::len)
        .max()
        .unwrap_or(0);
    (widest > 0).then(|| (widest as f64 * CELL).min(across as f64))
}

/// Font size whose capitals look as tall as printed characters of `printed`.
pub fn target_size(printed: f64) -> f64 {
    printed * LATIN_SCALE
}

/// How far left and right lines in the middle `height` of `source` may reach.
pub fn caption_span(source: Rect, height: f64, panel: Rect, neighbors: &[Neighbor]) -> (f64, f64) {
    let middle = (source.top + source.bottom) / 2.0;
    let (top, bottom) = (middle - height / 2.0, middle + height / 2.0);
    let mut left = panel.left + MARGIN;
    let mut right = panel.right - MARGIN;
    let center = (source.left + source.right) / 2.0;
    for Neighbor { area, caption } in neighbors {
        if area.bottom <= top || area.top >= bottom {
            continue;
        }
        if (area.left + area.right) / 2.0 < center {
            let edge = if *caption {
                (area.right + source.left) / 2.0
            } else {
                area.right
            };
            left = left.max(edge + MARGIN);
        } else {
            let edge = if *caption {
                (area.left + source.right) / 2.0
            } else {
                area.left
            };
            right = right.min(edge - MARGIN);
        }
    }
    (left.min(source.left), right.max(source.right))
}

/// Words `start..end` of a paragraph.
type Row = (usize, usize, usize);

/// Rows no wider than `width`, and how many of `joins` (gaps inside a
/// two-syllable word) they break. `run` returns the width of a row.
fn wrap(
    paragraphs: &[Vec<&str>],
    width: f64,
    joins: &[usize],
    mut run: impl FnMut(Row) -> f64,
) -> Option<(Vec<Row>, usize)> {
    let mut rows = Vec::new();
    let mut splits = 0;
    let mut before = 0;
    for (paragraph, words) in paragraphs.iter().enumerate() {
        let mut start = 0;
        for word in 0..words.len() {
            if run((paragraph, start, word + 1)) <= width {
                continue;
            }
            if word == start || run((paragraph, word, word + 1)) > width {
                return None;
            }
            splits += usize::from(joins.contains(&(before + word - 1)));
            rows.push((paragraph, start, word));
            start = word;
        }
        if !words.is_empty() {
            rows.push((paragraph, start, words.len()));
        }
        before += words.len();
    }
    (!rows.is_empty()).then_some((rows, splits))
}

/// The largest size up to `target` at which `text` fits `max_width` ×
/// `max_height`, in the narrowest block that size allows. One line may be
/// taller than `max_height`: a printed row has no spare room above it.
/// `measure` returns the width of a string at a size. Texts of more than
/// `most_words` words are not fitted.
#[allow(clippy::too_many_arguments)]
pub fn fit_caption(
    text: &str,
    most_words: usize,
    target: f64,
    max_width: f64,
    max_height: f64,
    leading: f64,
    joins: &[usize],
    mut measure: impl FnMut(&str, u32) -> f64,
) -> Option<CaptionFit> {
    let paragraphs: Vec<Vec<&str>> = text
        .lines()
        .map(|line| line.split_whitespace().collect())
        .collect();
    if paragraphs.iter().map(Vec::len).sum::<usize>() > most_words {
        return None;
    }
    let text = |(paragraph, start, end): Row| paragraphs[paragraph][start..end].join(" ");
    let height = |rows: usize, size: u32| rows as f64 * (f64::from(size) * leading);
    let fits = |rows: usize, size: u32| rows == 1 || height(rows, size) <= max_height;
    let (mut low, mut high) = (MIN_SIZE, target.round() as u32);
    let mut largest = None;
    while low <= high {
        let size = low + (high - low) / 2;
        // Wider lines are never more lines, so the widest tell whether a size
        // fits. Measuring is slow: Studio asks a canvas for every width.
        let widest = wrap(&paragraphs, max_width, joins, |row| {
            measure(&text(row), size)
        });
        if widest.is_some_and(|(rows, _)| fits(rows.len(), size)) {
            largest = Some(size);
            low = size + 1;
        } else {
            high = size - 1;
        }
    }
    let size = largest?;
    // Only the width of a run of whole words can be the width of a line. The
    // runs from each word end with the first one that is too wide.
    let runs: Vec<Vec<Vec<f64>>> = (0..paragraphs.len())
        .map(|paragraph| {
            let words = paragraphs[paragraph].len();
            (0..words)
                .map(|start| {
                    let mut widths = Vec::new();
                    for end in start + 1..=words {
                        widths.push(measure(&text((paragraph, start, end)), size));
                        if widths[widths.len() - 1] > max_width {
                            break;
                        }
                    }
                    widths
                })
                .collect()
        })
        .collect();
    let mut widths: Vec<f64> = runs.iter().flatten().flatten().copied().collect();
    widths.retain(|&width| width <= max_width);
    widths.sort_by(f64::total_cmp);
    widths.dedup();
    let mut best: Option<(usize, f64, Vec<Row>)> = None;
    for width in widths {
        let run = |(paragraph, start, end): Row| runs[paragraph][start][end - start - 1];
        if let Some((rows, splits)) = wrap(&paragraphs, width, joins, run)
            && fits(rows.len(), size)
            && best.as_ref().is_none_or(|(fewest, ..)| splits < *fewest)
        {
            best = Some((splits, width, rows));
            if splits == 0 {
                break;
            }
        }
    }
    best.map(|(_, width, rows)| CaptionFit {
        size,
        width,
        height: height(rows.len(), size),
        rows: rows.into_iter().map(text).collect(),
    })
}

/// The block centred on `source`, moved as little as needed to stay between
/// `span` and inside the panel.
pub fn caption_frame(source: Rect, panel: Rect, span: (f64, f64), width: f64, height: f64) -> Rect {
    let place = |center: f64, size: f64, low: f64, high: f64| {
        (center - size / 2.0).min(high - size).max(low)
    };
    let left = place((source.left + source.right) / 2.0, width, span.0, span.1);
    let top = place(
        (source.top + source.bottom) / 2.0,
        height,
        panel.top.min(source.top),
        panel.bottom.max(source.bottom),
    );
    Rect::new(left, top, left + width, top + height)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn half(text: &str, size: u32) -> f64 {
        text.chars().count() as f64 * f64::from(size) * 0.5
    }

    #[test]
    fn printed_size_counts_columns_and_half_width_marks() {
        // One column: eight full cells and two brackets in 81 x 423.
        assert_eq!(printed_size(81.0, 423.0, "《聖騎士》スキル"), 423.0 / 7.0);
        // A column is never wider than its box.
        assert_eq!(printed_size(40.0, 900.0, "大発見"), 40.0);
        // Two columns of four characters.
        assert_eq!(printed_size(100.0, 200.0, "聖騎士団聖騎士団"), 50.0);
        // A printed row is measured the same way.
        assert_eq!(printed_size(423.0, 81.0, "《聖騎士》スキル"), 423.0 / 7.0);
        assert_eq!(printed_size(30.0, 60.0, ""), 30.0);
    }

    #[test]
    fn columns_are_told_apart_in_the_picture() {
        // Two columns of 12 px characters drawn with 2 px strokes and a white
        // outline, on white paper to the left and solid black to the right.
        let (w, h) = (48, 104);
        let mut rgba = vec![255u8; w * h * 4];
        let mut put = |x: usize, y: usize, v: u8| rgba[(y * w + x) * 4..][..3].fill(v);
        for y in 0..h {
            for x in 44..w {
                put(x, y, 0);
            }
        }
        for column in [6, 26] {
            for cell in 0..6 {
                let top = 5 + cell * 16;
                for k in 0..12 {
                    for t in 0..2 {
                        put(column + k, top + t, 10);
                        put(column + k, top + 10 + t, 10);
                        put(column + t, top + k, 10);
                        put(column + 10 + t, top + k, 10);
                    }
                }
            }
        }
        let cell = printed_cell(&rgba, 40, 96, [4; 4]).unwrap();
        assert!((12.0..17.0).contains(&cell), "{cell}");
        // Nothing but paper, or a crop of the wrong size.
        assert_eq!(printed_cell(&vec![255; 48 * 104 * 4], 40, 96, [4; 4]), None);
        assert_eq!(printed_cell(&rgba, 41, 96, [4; 4]), None);
    }

    #[test]
    fn lines_grow_past_the_column_at_the_printed_size() {
        let joins = crate::lettering::compound_gaps("KỸ NĂNG THÁNH KỴ SĨ");
        let fit = fit_caption(
            "KỸ NĂNG THÁNH KỴ SĨ",
            CAPTION_WORDS,
            60.0,
            423.0,
            423.0,
            1.1,
            &joins,
            half,
        )
        .unwrap();
        assert_eq!(fit.size, 60);
        assert!(fit.width > 81.0 && fit.height <= 423.0);
        assert_eq!(fit.rows.join(" "), "KỸ NĂNG THÁNH KỴ SĨ");
        // A narrow opening lowers the size instead of crossing its edge.
        let tight = fit_caption(
            "KỸ NĂNG THÁNH KỴ SĨ",
            CAPTION_WORDS,
            60.0,
            90.0,
            423.0,
            1.1,
            &[],
            half,
        )
        .unwrap();
        assert!(tight.size < 60 && tight.width <= 90.0);
    }

    #[test]
    fn a_compound_stays_on_one_line_when_there_is_room() {
        let fit = fit_caption(
            "AA BB CC",
            CAPTION_WORDS,
            20.0,
            200.0,
            200.0,
            1.0,
            &[0],
            half,
        )
        .unwrap();
        assert_eq!(fit.rows, ["AA BB", "CC"]);
        let free = fit_caption(
            "AA BB CC",
            CAPTION_WORDS,
            20.0,
            200.0,
            200.0,
            1.0,
            &[],
            half,
        )
        .unwrap();
        assert_eq!(free.rows, ["AA", "BB", "CC"]);
    }

    #[test]
    fn a_printed_row_takes_one_line_and_narration_is_left_alone() {
        let fit = fit_caption("AA BB", CAPTION_WORDS, 40.0, 400.0, 40.0, 1.2, &[], half).unwrap();
        assert_eq!((fit.size, fit.rows.len()), (40, 1));
        let long = "a ".repeat(25);
        assert!(fit_caption(&long, CAPTION_WORDS, 20.0, 900.0, 900.0, 1.0, &[], half).is_none());
        assert!(fit_caption(&long, NOTE_WORDS, 20.0, 900.0, 900.0, 1.0, &[], half).is_some());
    }

    #[test]
    fn a_long_note_is_measured_a_few_times_per_word() {
        // Studio measures on a canvas while the user edits the page.
        let note = "chúng mình đã đợi ở đây ".repeat(13);
        let joins = crate::lettering::compound_gaps(&note);
        let mut measured = 0;
        let fit = fit_caption(
            &note,
            NOTE_WORDS,
            30.0,
            200.0,
            400.0,
            1.1,
            &joins,
            |text, size| {
                measured += 1;
                half(text, size)
            },
        );
        assert!(fit.is_some());
        assert!(measured < 1500, "{measured}");
    }

    #[test]
    fn span_stops_at_the_panel_and_at_neighbours_on_the_same_height() {
        let source = Rect::new(400.0, 100.0, 450.0, 300.0);
        let panel = Rect::new(100.0, 0.0, 900.0, 500.0);
        let at = |left, top, caption| Neighbor {
            area: Rect::new(left, top, left + 50.0, top + 100.0),
            caption,
        };
        assert_eq!(caption_span(source, 200.0, panel, &[]), (106.0, 894.0));
        assert_eq!(
            caption_span(source, 200.0, panel, &[at(600.0, 350.0, false)]),
            (106.0, 894.0)
        );
        assert_eq!(
            caption_span(source, 200.0, panel, &[at(600.0, 200.0, false)]),
            (106.0, 594.0)
        );
        // Two captions share the gap between them.
        assert_eq!(
            caption_span(source, 200.0, panel, &[at(600.0, 200.0, true)]),
            (106.0, 519.0)
        );
        assert_eq!(
            caption_span(source, 200.0, panel, &[at(200.0, 200.0, true)]),
            (331.0, 894.0)
        );
        // A low block passes beside a neighbour that only touches the end.
        assert_eq!(
            caption_span(source, 80.0, panel, &[at(600.0, 250.0, false)]),
            (106.0, 894.0)
        );
        // Never narrower than the printed text.
        assert_eq!(
            caption_span(source, 200.0, panel, &[at(440.0, 200.0, false)]).1,
            450.0
        );
    }

    #[test]
    fn frame_is_centred_on_the_printed_text_and_moves_only_at_an_edge() {
        let source = Rect::new(400.0, 100.0, 450.0, 300.0);
        let panel = Rect::new(100.0, 0.0, 900.0, 500.0);
        let free = caption_frame(source, panel, (106.0, 894.0), 200.0, 100.0);
        assert_eq!(free, Rect::new(325.0, 150.0, 525.0, 250.0));
        let edge = caption_frame(source, panel, (106.0, 500.0), 200.0, 100.0);
        assert_eq!(edge, Rect::new(300.0, 150.0, 500.0, 250.0));
    }
}
