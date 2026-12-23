//! LaMa window planning from lilyzono_pipeline::cleanup::windows.
//!
//! Regions go in through `prepare_redraw_regions` as nine numbers each:
//! left, top, right, bottom, has-panel (0 or 1), then the panel's left, top,
//! right, bottom. Results come back in `redraw_output`.

use lilyzono_pipeline::cleanup::windows::{self, Rect, Region, Window};
use std::cell::RefCell;

const REGION_FIELDS: usize = 9;

thread_local! {
    static INPUT: RefCell<Vec<f64>> = const { RefCell::new(Vec::new()) };
    static OUTPUT: RefCell<Vec<f64>> = const { RefCell::new(Vec::new()) };
}

fn regions() -> Vec<Region> {
    INPUT.with_borrow(|input| {
        input
            .chunks_exact(REGION_FIELDS)
            .map(|v| Region {
                rect: Rect::new(v[0], v[1], v[2], v[3]),
                panel: (v[4] != 0.0).then(|| Rect::new(v[5], v[6], v[7], v[8])),
            })
            .collect()
    })
}

fn put(values: impl IntoIterator<Item = f64>) -> usize {
    OUTPUT.with_borrow_mut(|out| {
        out.clear();
        out.extend(values);
        out.len()
    })
}

fn rect(r: Rect) -> [f64; 4] {
    [r.left, r.top, r.right, r.bottom]
}

#[unsafe(no_mangle)]
pub extern "C" fn prepare_redraw_regions(count: usize) -> *mut f64 {
    INPUT.with_borrow_mut(|input| {
        input.clear();
        input.resize(count.saturating_mul(REGION_FIELDS), 0.0);
        input.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn redraw_output() -> *const f64 {
    OUTPUT.with_borrow(|out| out.as_ptr())
}

/// Plans windows for the prepared regions. `kind` 0 is fixed 512 px windows
/// (`option` 1 packs distant pieces together), 1 is compact windows, 2 is
/// wide-context windows with `option` px of context. Writes the window
/// count, then per window its box, piece count and each piece as box plus
/// region index; returns how many numbers were written.
#[unsafe(no_mangle)]
pub extern "C" fn redraw_windows(kind: u32, width: f64, height: f64, option: f64) -> usize {
    let regions = regions();
    let planned: Vec<Window> = match kind {
        0 => windows::tiled(&regions, width, height, option != 0.0),
        1 => windows::compact(&regions, width, height),
        2 => windows::wide_context(&regions, width, height, option),
        _ => return 0,
    };
    let mut out = vec![planned.len() as f64];
    for window in &planned {
        out.extend(rect(window.rect));
        out.push(window.pieces.len() as f64);
        for piece in &window.pieces {
            out.extend(rect(piece.rect));
            out.push(piece.region as f64);
        }
    }
    put(out)
}

/// The prepared regions are one window's pieces, all with the window's
/// panel. Writes a 512 px window over them and returns true, or returns
/// false when that is the window given (or there are no pieces).
#[unsafe(no_mangle)]
pub extern "C" fn redraw_full_window(
    width: f64,
    height: f64,
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
) -> bool {
    let regions = regions();
    let panel = regions.first().and_then(|r| r.panel);
    let pieces: Vec<Rect> = regions.iter().map(|r| r.rect).collect();
    match windows::full(
        Rect::new(left, top, right, bottom),
        panel,
        &pieces,
        width,
        height,
    ) {
        Some(r) => put(rect(r)) == 4,
        None => false,
    }
}

/// As `redraw_full_window`, a wider context window for large lettering.
/// Returns false when there are no pieces.
#[unsafe(no_mangle)]
pub extern "C" fn redraw_context_window(width: f64, height: f64) -> bool {
    let regions = regions();
    let panel = regions.first().and_then(|r| r.panel);
    let pieces: Vec<Rect> = regions.iter().map(|r| r.rect).collect();
    windows::contextual(panel, &pieces, width, height).is_some_and(|r| put(rect(r)) == 4)
}

/// Writes the model input width and height for a window.
#[unsafe(no_mangle)]
pub extern "C" fn redraw_input_size(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    fixed: bool,
) -> *const f64 {
    let (w, h) = windows::input_size(Rect::new(left, top, right, bottom), fixed);
    put([w, h]);
    redraw_output()
}
