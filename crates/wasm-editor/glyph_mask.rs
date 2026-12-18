//! Reading the glyph model's mask through lilyzono_pipeline::cleanup::glyphs.
//!
//! The mask stays here between calls: Studio copies it in once with
//! `prepare_glyph_mask` and then asks about boxes on it. Boxes go in through
//! `prepare_glyph_boxes` (four numbers each) and block rows through
//! `prepare_glyph_blocks` (seven each). Results come back as numbers in
//! `glyph_output`.

use lilyzono_pipeline::cleanup::glyphs::{self, BandMerge};
use lilyzono_pipeline::cleanup::windows::Rect;
use std::cell::RefCell;

#[derive(Default)]
struct State {
    mask: Vec<u8>,
    width: usize,
    height: usize,
    boxes: Vec<f64>,
    blocks: Vec<f32>,
    band: Vec<u8>,
    band_seeds: Vec<u8>,
    band_size: (usize, usize),
    merge: Option<BandMerge>,
    output: Vec<f64>,
}

thread_local! {
    static STATE: RefCell<State> = RefCell::default();
}

fn rect(left: f64, top: f64, right: f64, bottom: f64) -> Rect {
    Rect::new(left, top, right, bottom)
}

fn put(state: &mut State, values: impl IntoIterator<Item = f64>) -> usize {
    state.output.clear();
    state.output.extend(values);
    state.output.len()
}

fn put_rects(state: &mut State, rects: &[Rect]) -> usize {
    put(
        state,
        rects
            .iter()
            .flat_map(|r| [r.left, r.top, r.right, r.bottom]),
    );
    rects.len()
}

fn boxes(state: &State) -> Vec<Rect> {
    state
        .boxes
        .chunks_exact(4)
        .map(|b| rect(b[0], b[1], b[2], b[3]))
        .collect()
}

#[unsafe(no_mangle)]
pub extern "C" fn glyph_output() -> *const f64 {
    STATE.with_borrow(|s| s.output.as_ptr())
}

/// Room for a `width` × `height` RGBA glyph mask.
#[unsafe(no_mangle)]
pub extern "C" fn prepare_glyph_mask(width: usize, height: usize) -> *mut u8 {
    STATE.with_borrow_mut(|s| {
        s.width = width;
        s.height = height;
        s.mask.clear();
        s.mask
            .resize(width.saturating_mul(height).saturating_mul(4), 0);
        s.mask.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn prepare_glyph_boxes(count: usize) -> *mut f64 {
    STATE.with_borrow_mut(|s| {
        s.boxes.clear();
        s.boxes.resize(count.saturating_mul(4), 0.0);
        s.boxes.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn prepare_glyph_blocks(count: usize) -> *mut f32 {
    STATE.with_borrow_mut(|s| {
        s.blocks.clear();
        s.blocks.resize(count.saturating_mul(7), 0.0);
        s.blocks.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn glyph_rim(span: f64) -> f64 {
    glyphs::rim(span)
}

/// Whether the page box holds glyphs on the mask; when it does, writes the
/// mask window `[x0, y0, x1, y1]`.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn glyph_window(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    sx: f64,
    sy: f64,
    free_text: bool,
) -> bool {
    STATE.with_borrow_mut(|s| {
        let found = glyphs::glyph_window(
            &s.mask,
            s.width,
            s.height,
            rect(left, top, right, bottom),
            sx,
            sy,
            free_text,
        );
        found.is_some_and(|window| put(s, window) == 4)
    })
}

/// Lines of a wide caption as page boxes; returns how many.
#[unsafe(no_mangle)]
pub extern "C" fn glyph_lines(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    sx: f64,
    sy: f64,
) -> usize {
    STATE.with_borrow_mut(|s| {
        let lines = glyphs::horizontal_lines(
            &s.mask,
            s.width,
            s.height,
            rect(left, top, right, bottom),
            sx,
            sy,
        );
        put_rects(s, &lines)
    })
}

/// The two halves of a wide glyph group, in mask pixels; returns 0 or 2.
#[unsafe(no_mangle)]
pub extern "C" fn glyph_columns(left: f64, top: f64, right: f64, bottom: f64) -> usize {
    STATE.with_borrow_mut(|s| {
        let fits =
            right <= s.width as f64 && bottom <= s.height as f64 && left >= 0.0 && top >= 0.0;
        let halves = if fits {
            glyphs::glyph_columns(&s.mask, s.width, rect(left, top, right, bottom))
        } else {
            Vec::new()
        };
        put_rects(s, &halves)
    })
}

/// Writes a glyph group's page box, padded box and rim (nine numbers).
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn glyph_candidate(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    split: bool,
    sx: f64,
    sy: f64,
    page_width: f64,
    page_height: f64,
) {
    let c = glyphs::candidate(
        rect(left, top, right, bottom),
        split,
        sx,
        sy,
        page_width,
        page_height,
    );
    STATE.with_borrow_mut(|s| {
        put_rects(s, &[c.source, c.padded]);
        s.output.push(c.rim);
    });
}

/// Writes the page box a region's glyph mask is read from.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn glyph_region_box(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    sx: f64,
    sy: f64,
    page_width: f64,
    page_height: f64,
    rim: f64,
) {
    let found = glyphs::region_box(
        rect(left, top, right, bottom),
        sx,
        sy,
        page_width,
        page_height,
        rim,
    );
    STATE.with_borrow_mut(|s| put_rects(s, &[found]));
}

/// Text blocks from the prepared block rows, leaving out the prepared
/// boxes. Writes five numbers each (box, score) and returns the count, or
/// -1 when a row holds a value that is not a finite number.
#[unsafe(no_mangle)]
pub extern "C" fn glyph_block_proposals(
    sx: f64,
    sy: f64,
    page_width: f64,
    page_height: f64,
    limit: usize,
) -> i32 {
    STATE.with_borrow_mut(|s| {
        let claimed = boxes(s);
        match glyphs::block_proposals(&s.blocks, sx, sy, &claimed, page_width, page_height, limit) {
            Ok(found) => {
                put(
                    s,
                    found.iter().flat_map(|p| {
                        [
                            p.source.left,
                            p.source.top,
                            p.source.right,
                            p.source.bottom,
                            p.score,
                        ]
                    }),
                );
                found.len() as i32
            }
            Err(_) => -1,
        }
    })
}

/// Index of the first prepared box matching the given box, or -1.
#[unsafe(no_mangle)]
pub extern "C" fn glyph_matching_block(left: f64, top: f64, right: f64, bottom: f64) -> i32 {
    STATE.with_borrow(|s| {
        glyphs::matching_block(&boxes(s), rect(left, top, right, bottom)).map_or(-1, |i| i as i32)
    })
}

/// Where the prepared boxes sit in the model input; returns how many.
#[unsafe(no_mangle)]
pub extern "C" fn glyph_atlas_slots() -> usize {
    STATE.with_borrow_mut(|s| {
        let slots = glyphs::atlas_slots(&boxes(s));
        put_rects(s, &slots)
    })
}

/// Crops for reading a large caption again; 0 when it does not need it.
#[unsafe(no_mangle)]
pub extern "C" fn glyph_caption_crops(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    page_width: f64,
    page_height: f64,
) -> usize {
    let crops = glyphs::caption_crops(rect(left, top, right, bottom), page_width, page_height);
    STATE.with_borrow_mut(|s| put_rects(s, &crops.unwrap_or_default()))
}

/// Starts merging bands into a `width` × `height` mask.
#[unsafe(no_mangle)]
pub extern "C" fn glyph_merge_begin(width: usize, height: usize) {
    STATE.with_borrow_mut(|s| s.merge = Some(BandMerge::new(width, height)));
}

/// Room for one band's mask; its seeds go to `glyph_band_seeds`.
#[unsafe(no_mangle)]
pub extern "C" fn prepare_glyph_band(width: usize, height: usize) -> *mut u8 {
    STATE.with_borrow_mut(|s| {
        let len = width.saturating_mul(height).saturating_mul(4);
        s.band_size = (width, height);
        s.band.clear();
        s.band.resize(len, 0);
        s.band_seeds.clear();
        s.band_seeds.resize(len, 0);
        s.band.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn glyph_band_seeds() -> *mut u8 {
    STATE.with_borrow_mut(|s| s.band_seeds.as_mut_ptr())
}

/// Adds the prepared band, which covers `top..top + span` of the page.
#[unsafe(no_mangle)]
pub extern "C" fn glyph_merge_band(top: f64, span: f64, page_height: f64) -> bool {
    STATE.with_borrow_mut(|s| {
        let State {
            band,
            band_seeds,
            band_size: (width, height),
            merge,
            ..
        } = s;
        merge.as_mut().is_some_and(|m| {
            m.add(band, band_seeds, *width, *height, top, span, page_height);
            true
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn glyph_merged() -> *const u8 {
    STATE.with_borrow(|s| {
        s.merge
            .as_ref()
            .map_or(std::ptr::null(), |m| m.rgba.as_ptr())
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn glyph_merged_seeds() -> *const u8 {
    STATE.with_borrow(|s| {
        s.merge
            .as_ref()
            .map_or(std::ptr::null(), |m| m.seeds.as_ptr())
    })
}
