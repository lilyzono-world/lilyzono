//! WASM bindings for `lilyzono_pipeline::cleanup::probes` and
//! `reading_order`. Box lists go in through `prepare_scene_input`; boxes
//! come back in `scene_output`.

use super::detection::{effect_is_line, effect_is_ruled_tone, effect_is_speedlines};
use super::scene_regions::{edges, with_input, write_output};
use lilyzono_pipeline::cleanup::probes::{self, LineKind, LineProbe};
use lilyzono_pipeline::cleanup::windows::Rect;
use lilyzono_pipeline::{reading_order, scene};
use std::cell::RefCell;

thread_local! {
    static LINES: RefCell<Vec<LineProbe>> = const { RefCell::new(Vec::new()) };
}

fn write_probe(probe: Option<Rect>) -> bool {
    probe.is_some_and(|probe| {
        write_output(edges(probe));
        true
    })
}

/// Writes the windows a long strip of text is read in and returns how many.
#[unsafe(no_mangle)]
pub extern "C" fn strip_chunks(left: f64, top: f64, right: f64, bottom: f64) -> usize {
    let chunks = probes::strip_chunks(Rect::new(left, top, right, bottom));
    let count = chunks.len();
    write_output(chunks.into_iter().flat_map(edges));
    count
}

/// The input holds the text's box, its mask's box and, if known, its panel.
#[unsafe(no_mangle)]
pub extern "C" fn text_marks_probe(page_width: f64, page_height: f64) -> bool {
    let probe = with_input(|boxes| match boxes {
        [source, region, panel @ ..] => probes::text_marks(
            *source,
            *region,
            panel.first().copied(),
            page_width,
            page_height,
        ),
        _ => None,
    });
    write_probe(probe)
}

/// The input holds the text's box and its mask's box.
#[unsafe(no_mangle)]
pub extern "C" fn keylines_probe(page_width: f64, page_height: f64) -> bool {
    let probe = with_input(|boxes| match boxes {
        [source, region] => probes::keylines(*source, *region, page_width, page_height),
        _ => None,
    });
    write_probe(probe)
}

/// The input holds the text's box and its mask's box.
#[unsafe(no_mangle)]
pub extern "C" fn background_bands_probe(page_width: f64, page_height: f64) -> bool {
    let probe = with_input(|boxes| match boxes {
        [source, region] => probes::background_bands(*source, *region, page_width, page_height),
        _ => None,
    });
    write_probe(probe)
}

/// Writes the window around a mask for following its white outline, and
/// returns how far to follow it.
#[unsafe(no_mangle)]
pub extern "C" fn outline_probe(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    page_width: f64,
    page_height: f64,
) -> f64 {
    let (reach, window) =
        probes::outline(Rect::new(left, top, right, bottom), page_width, page_height);
    write_output(edges(window));
    reach
}

#[unsafe(no_mangle)]
pub extern "C" fn scene_strokes_fit(width: f64, height: f64) -> bool {
    probes::scene_strokes_fit(width, height)
}

#[unsafe(no_mangle)]
pub extern "C" fn white_letters_fit(width: f64, height: f64) -> bool {
    probes::white_letters_fit(width, height)
}

/// Writes the windows in which a box is checked for lines and returns how
/// many. Each window's pixels then go to `line_probe_matches`.
#[unsafe(no_mangle)]
pub extern "C" fn line_probes(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    page_width: f64,
    page_height: f64,
) -> usize {
    let lines = probes::line_probes(Rect::new(left, top, right, bottom), page_width, page_height);
    write_output(lines.iter().flat_map(|line| edges(line.window)));
    let count = lines.len();
    LINES.set(lines);
    count
}

/// Whether the pixels in `prepare_rgba`, the window of line probe `index`,
/// show lines and not an effect.
#[unsafe(no_mangle)]
pub extern "C" fn line_probe_matches(index: usize) -> bool {
    let Some(line) = LINES.with_borrow(|lines| lines.get(index).copied()) else {
        return false;
    };
    let w = (line.window.right - line.window.left) as usize;
    let h = (line.window.bottom - line.window.top) as usize;
    let [left, top, right, bottom] = edges(line.inner).map(|v| v as usize);
    let (across, along) = if line.vertical {
        ((left, right), (top, bottom))
    } else {
        ((top, bottom), (left, right))
    };
    match line.kind {
        LineKind::RuledTone => {
            effect_is_ruled_tone(w, h, across.0, across.1, along.0, along.1, line.vertical)
        }
        LineKind::Line => effect_is_line(w, h, along.0, along.1, line.vertical),
        LineKind::SpeedLines => effect_is_speedlines(w, h, left, top, right, bottom),
    }
}

/// Writes the order of the input's boxes, the first `kept` in the order they
/// have and the rest put where they are read, as indices into the input.
#[unsafe(no_mangle)]
pub extern "C" fn reading_order_insert(kept: usize, rtl: bool) {
    let order = with_input(|boxes| {
        let (kept, added) = boxes.split_at(kept.min(boxes.len()));
        reading_order::insert(kept, added, rtl)
    });
    write_output(order.into_iter().map(|index| index as f64));
}

/// The input holds the boxes a scan found, `found` of them, and then the user's own. Writes which
/// of the latter the scan did not find, as indices into them, and returns how many.
#[unsafe(no_mangle)]
pub extern "C" fn boxes_not_found(found: usize) -> usize {
    let missing = with_input(|boxes| {
        let (found, own) = boxes.split_at(found.min(boxes.len()));
        scene::not_found(own, found)
    });
    let count = missing.len();
    write_output(missing.into_iter().map(|index| index as f64));
    count
}
