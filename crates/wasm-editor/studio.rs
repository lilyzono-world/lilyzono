//! WASM bindings for `lilyzono_pipeline::studio`.

use super::imaging::{with_rgba, with_rgba_and_mask_mut};
use lilyzono_pipeline::cleanup::windows::Rect;
use lilyzono_pipeline::studio;
use std::cell::RefCell;

#[derive(Default)]
struct State {
    input: Vec<f64>,
    text: Vec<u8>,
    output: Vec<f64>,
    rows: Vec<i32>,
}

thread_local! {
    static STATE: RefCell<State> = RefCell::default();
}

#[unsafe(no_mangle)]
pub extern "C" fn prepare_studio_input(len: usize) -> *mut f64 {
    STATE.with_borrow_mut(|s| {
        s.input.clear();
        s.input.resize(len, 0.0);
        s.input.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn prepare_studio_text(len: usize) -> *mut u8 {
    STATE.with_borrow_mut(|s| {
        s.text.clear();
        s.text.resize(len, 0);
        s.text.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn studio_output() -> *const f64 {
    STATE.with_borrow(|s| s.output.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn studio_rows_output() -> *const i32 {
    STATE.with_borrow(|s| s.rows.as_ptr())
}

/// Computes `[x, y, width, height, sl, st, sr, sb]` for balloon contour tracing.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn studio_balloon_contour_patch(
    sl: f64,
    st: f64,
    sr: f64,
    sb: f64,
    bl: f64,
    bt: f64,
    br: f64,
    bb: f64,
    page_w: f64,
    page_h: f64,
) -> bool {
    let Some(patch) = studio::balloon_contour_patch(
        Rect::new(sl, st, sr, sb),
        Rect::new(bl, bt, br, bb),
        page_w,
        page_h,
    ) else {
        return false;
    };
    STATE.with_borrow_mut(|s| {
        s.output.clear();
        s.output.extend([
            patch.x,
            patch.y,
            patch.width,
            patch.height,
            patch.local_source.left,
            patch.local_source.top,
            patch.local_source.right,
            patch.local_source.bottom,
        ]);
    });
    true
}

/// Traces a white (or inverted dark) balloon interior on the uploaded RGBA tile
/// and writes `height` `[left, right]` pairs to `studio_rows_output`.
/// Returns `height` on success, `0` if no closed balloon interior was found.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn studio_balloon_contour(
    w: usize,
    h: usize,
    l: usize,
    t: usize,
    r: usize,
    b: usize,
    x: i32,
    y: i32,
) -> usize {
    if l >= r || t >= b || r > w || b > h {
        return 0;
    }
    let found = with_rgba_and_mask_mut(|rgba, mask| {
        if rgba.len() != w.saturating_mul(h).saturating_mul(4) {
            return None;
        }
        let mut ok = super::enclosed_paper::interior(w, h, [l, t, r, b], rgba, mask);
        if !ok {
            studio::invert_rgb_in_place(rgba);
            ok = super::enclosed_paper::interior(w, h, [l, t, r, b], rgba, mask);
        }
        if !ok {
            return None;
        }
        Some(studio::contour_rows(mask, w, h, x, y))
    });
    let Some(rows) = found else {
        return 0;
    };
    STATE.with_borrow_mut(|s| {
        s.rows.clear();
        for [left, right] in &rows {
            s.rows.push(*left);
            s.rows.push(*right);
        }
        rows.len()
    })
}

/// Extracts `height` `[left, right]` contour rows directly from the uploaded
/// RGBA mask buffer (`prepare_rgba`).
#[unsafe(no_mangle)]
pub extern "C" fn studio_contour_rows(w: usize, h: usize, x: i32, y: i32) -> usize {
    let rows = with_rgba(|rgba| studio::contour_rows(rgba, w, h, x, y));
    STATE.with_borrow_mut(|s| {
        s.rows.clear();
        for [left, right] in &rows {
            s.rows.push(*left);
            s.rows.push(*right);
        }
        rows.len()
    })
}

#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn studio_is_display_lettering(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    width: f64,
    height: f64,
    ja_len: usize,
    force_sfx: bool,
) -> bool {
    STATE.with_borrow(|s| {
        let slice = s.text.get(..ja_len).unwrap_or(&[]);
        let ja = std::str::from_utf8(slice).unwrap_or("");
        studio::is_display_lettering(
            Rect::new(left, top, right, bottom),
            width,
            height,
            ja,
            force_sfx,
        )
    })
}

/// Writes `[left, top, right, bottom]` to `studio_output`.
#[unsafe(no_mangle)]
pub extern "C" fn studio_sfx_occupied_box(
    left: f64,
    width: f64,
    y: f64,
    leading: f64,
    line_count: usize,
    stroke: f64,
) -> *const f64 {
    let r = studio::sfx_room_occupied_box(left, width, y, leading, line_count, stroke);
    STATE.with_borrow_mut(|s| {
        s.output.clear();
        s.output.extend([r.left, r.top, r.right, r.bottom]);
        s.output.as_ptr()
    })
}

/// Writes `[left, top, width, height, anchor, orig_w]` to `studio_output`.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn studio_sfx_room_lane(
    bl: f64,
    bt: f64,
    br: f64,
    bb: f64,
    page_w: f64,
    page_h: f64,
    scale: f64,
    leading: f64,
) -> bool {
    let Some(lane) =
        studio::sfx_room_lane(Rect::new(bl, bt, br, bb), page_w, page_h, scale, leading)
    else {
        return false;
    };
    STATE.with_borrow_mut(|s| {
        s.output.clear();
        s.output.extend([
            lane.left,
            lane.top,
            lane.width,
            lane.height,
            lane.anchor,
            lane.orig_w,
        ]);
    });
    true
}

/// Writes `[left, top, right, bottom]` to `studio_output`.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn studio_sfx_room_bounds(
    span: u32,
    left: f64,
    top: f64,
    lane_h: f64,
    anchor: f64,
    orig_w: f64,
    scale: f64,
    stroke: f64,
) -> bool {
    let Some(room) =
        studio::sfx_room_bounds(span, left, top, lane_h, anchor, orig_w, scale, stroke)
    else {
        return false;
    };
    STATE.with_borrow_mut(|s| {
        s.output.clear();
        s.output
            .extend([room.left, room.top, room.right, room.bottom]);
    });
    true
}

/// Computes BT.601 contrast on the uploaded RGBA tile (`prepare_rgba`).
/// Returns `(dark ? 0x100 : 0) | luma`.
#[unsafe(no_mangle)]
pub extern "C" fn studio_region_contrast(
    width: usize,
    height: usize,
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
) -> u32 {
    let (dark, luma) = with_rgba(|rgba| {
        studio::region_contrast(rgba, width, height, Rect::new(left, top, right, bottom))
    });
    (if dark { 0x100 } else { 0 }) | u32::from(luma)
}

/// Snaps `box_` against `peer_count` boxes packed in `prepare_studio_input`.
/// Writes `[left, top, right, bottom, has_snap_x, snap_x, has_snap_y, snap_y]`
/// to `studio_output`.
#[unsafe(no_mangle)]
pub extern "C" fn studio_snap_moved_box(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    peer_count: usize,
    threshold: f64,
) -> *const f64 {
    STATE.with_borrow_mut(|s| {
        let needed = peer_count.saturating_mul(4).min(s.input.len());
        let mut peers = Vec::with_capacity(needed / 4);
        for c in s.input[..needed].chunks_exact(4) {
            peers.push(Rect::new(c[0], c[1], c[2], c[3]));
        }
        let res = studio::snap_moved_box(Rect::new(left, top, right, bottom), &peers, threshold);
        s.output.clear();
        s.output.extend([
            res.box_.left,
            res.box_.top,
            res.box_.right,
            res.box_.bottom,
            if res.snap_x.is_some() { 1.0 } else { 0.0 },
            res.snap_x.unwrap_or(0.0),
            if res.snap_y.is_some() { 1.0 } else { 0.0 },
            res.snap_y.unwrap_or(0.0),
        ]);
        s.output.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn studio_psd_layer_font_size(height: f64, lines: usize) -> f64 {
    studio::psd_layer_font_size(height, lines)
}

#[unsafe(no_mangle)]
pub extern "C" fn studio_paint_segment_bounds(
    from_x: f64,
    from_y: f64,
    to_x: f64,
    to_y: f64,
    radius: f64,
    ink_w: f64,
    ink_h: f64,
) -> bool {
    let Some(bounds) =
        studio::paint_segment_bounds(from_x, from_y, to_x, to_y, radius, ink_w, ink_h)
    else {
        return false;
    };
    STATE.with_borrow_mut(|s| {
        s.output.clear();
        s.output.extend(bounds);
    });
    true
}

#[unsafe(no_mangle)]
pub extern "C" fn studio_paint_selection_bounds(
    point_count: usize,
    ink_w: f64,
    ink_h: f64,
) -> bool {
    STATE.with_borrow_mut(|s| {
        let Some(needed) = point_count.checked_mul(2) else {
            return false;
        };
        if s.input.len() < needed {
            return false;
        }
        let mut points = Vec::with_capacity(point_count);
        for c in s.input[..needed].chunks_exact(2) {
            points.push([c[0], c[1]]);
        }
        let Some(bounds) = studio::paint_selection_bounds(&points, ink_w, ink_h) else {
            return false;
        };
        s.output.clear();
        s.output.extend(bounds);
        true
    })
}

#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn studio_transformed_layer_bounds(
    a: f64,
    b: f64,
    c: f64,
    d: f64,
    e: f64,
    f: f64,
    ink_w: f64,
    ink_h: f64,
    page_w: f64,
    page_h: f64,
) -> *const f64 {
    let bounds = studio::transformed_layer_bounds([a, b, c, d, e, f], ink_w, ink_h, page_w, page_h);
    STATE.with_borrow_mut(|s| {
        s.output.clear();
        s.output.extend(bounds);
        s.output.as_ptr()
    })
}
