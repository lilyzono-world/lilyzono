#![allow(
    unknown_lints,
    clippy::chunks_exact_to_as_chunks,
    clippy::too_many_arguments,
    clippy::manual_is_multiple_of,
    clippy::needless_range_loop,
    clippy::filter_next
)]

mod highres;
mod ocr;
mod ocr_exports;
mod paint;
mod pdf;
mod project;
mod psd;
mod raw_zip;
mod sfx_room;

pub(crate) use lilyzono_pipeline::lettering::geometry::Rect;

/// Bounds for a lettering rectangle, in fractions of the original image.
#[unsafe(no_mangle)]
pub extern "C" fn edge(start: f64, end: f64, upper: bool) -> f64 {
    lilyzono_pipeline::lettering::geometry::edge(start, end, upper)
}

#[unsafe(no_mangle)]
pub extern "C" fn valid_box(x1: f64, y1: f64, x2: f64, y2: f64, w: f64, h: f64) -> bool {
    lilyzono_pipeline::lettering::geometry::valid_box(x1, y1, x2, y2, w, h)
}

#[unsafe(no_mangle)]
pub extern "C" fn room_shift(start: f64, end: f64, delta: f64) -> f64 {
    lilyzono_pipeline::lettering::geometry::room_shift(start, end, delta)
}

#[unsafe(no_mangle)]
pub extern "C" fn room_resize(start: f64, end: f64, target: f64, extent: f64, upper: bool) -> f64 {
    lilyzono_pipeline::lettering::geometry::room_resize(start, end, target, extent, upper)
}

thread_local! {
    static INPUT: std::cell::RefCell<Vec<f64>> = const { std::cell::RefCell::new(Vec::new()) };
}

// Five values per region (four coordinates and dialogue flag), four per balloon.
// The caller writes one batch, then reads back adjusted region coordinates.
#[unsafe(no_mangle)]
pub extern "C" fn prepare_rooms(regions: usize, balloons: usize) -> *mut f64 {
    INPUT.with_borrow_mut(|input| {
        input.resize(regions * 5 + balloons * 4, 0.0);
        input.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn assign_rooms(count: usize) {
    INPUT.with_borrow_mut(|input| {
        lilyzono_pipeline::lettering::geometry::assign_rooms_buffer(input, count);
    });
}

// Canvas supplies measured word advances; Rust chooses breaks for the balloon shape.
thread_local! { static WORDS: std::cell::RefCell<Vec<f64>> = const { std::cell::RefCell::new(Vec::new()) }; }

#[unsafe(no_mangle)]
pub extern "C" fn prepare_words(count: usize) -> *mut f64 {
    WORDS.with_borrow_mut(|words| {
        words.resize(count, 0.0);
        words.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn shaped_lines(width: f64, gap: f64, diamond: bool) -> usize {
    WORDS.with_borrow_mut(|words| {
        lilyzono_pipeline::lettering::geometry::shaped_lines_slice(words, width, gap, diamond)
    })
}

mod balloon;
mod cleanup_exports;
mod cleanup_json;
mod cleanup_ops;
mod cleanup_panel;
mod detection;
mod enclosed_paper;
mod font_profile;
mod glyph_groups;
mod glyph_protection;
mod imaging;
mod lettering;
mod lettering_ops;
mod outlined;
mod paper;
mod printed_ink;
mod scene_ink;
mod screentone;
mod tone;
mod translation;
mod translation_ops;
