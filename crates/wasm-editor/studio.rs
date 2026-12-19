//! WASM bindings for `lilyzono_pipeline::studio`.

use super::imaging::{with_rgba, with_rgba_and_mask_mut};
use lilyzono_pipeline::cleanup::windows::Rect;
use lilyzono_pipeline::lettering::lobe;
use lilyzono_pipeline::studio;
use std::cell::RefCell;

#[derive(Default)]
struct State {
    input: Vec<f64>,
    text: Vec<u8>,
    output: Vec<f64>,
    rows: Vec<i32>,
    capture_w: usize,
    capture_h: usize,
    capture_owners: Vec<i32>,
    capture_layer: Vec<u8>,
    capture_out: Vec<u8>,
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

/// The other lines of the page from `prepare_studio_input`: eight values each,
/// the box of the text and the box of its balloon.
fn other_lines(input: &[f64], balloons: bool) -> Vec<Rect> {
    let at = if balloons { 4 } else { 0 };
    let (lines, _) = input.as_chunks::<8>();
    lines
        .iter()
        .map(|line| Rect::new(line[at], line[at + 1], line[at + 2], line[at + 3]))
        .collect()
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
    let others = STATE.with_borrow(|s| other_lines(&s.input, true));
    let Some(patch) = studio::balloon_contour_patch(
        Rect::new(sl, st, sr, sb),
        Rect::new(bl, bt, br, bb),
        &others,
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

/// Traces a white (or inverted dark) balloon interior on the uploaded RGBA tile,
/// keeps the part that belongs to this line, and writes `height` `[left, right]`
/// pairs to `studio_rows_output` and the room for the text to `studio_output`.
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
    page_w: f64,
    page_h: f64,
) -> usize {
    if l >= r || t >= b || r > w || b > h {
        return 0;
    }
    let found = with_rgba_and_mask_mut(|rgba, mask| {
        if rgba.len() != w.saturating_mul(h).saturating_mul(4) {
            return None;
        }
        let own = Rect::new(l as f64, t as f64, r as f64, b as f64);
        let closed = |rgba: &[u8], mask: &mut Vec<u8>| {
            super::enclosed_paper::interior(w, h, [l, t, r, b], rgba, mask).then(|| {
                mask.as_chunks::<4>()
                    .0
                    .iter()
                    .map(|p| p[3] >= 128)
                    .collect()
            })
        };
        let page_edges = [
            x <= 0,
            y <= 0,
            f64::from(x) + w as f64 >= page_w,
            f64::from(y) + h as f64 >= page_h,
        ];
        let inside: Vec<bool> = closed(rgba, mask)
            .or_else(|| lobe::open_interior(rgba, w, h, own, page_edges))
            .or_else(|| {
                studio::invert_rgb_in_place(rgba);
                closed(rgba, mask)
            })?;
        let (dx, dy) = (f64::from(x), f64::from(y));
        let others: Vec<_> = STATE
            .with_borrow(|s| other_lines(&s.input, false))
            .into_iter()
            .map(|r| Rect::new(r.left - dx, r.top - dy, r.right - dx, r.bottom - dy))
            .collect();
        let lobe = lobe::lobe(&inside, w, h, own, &others)?;
        mask.resize(rgba.len(), 0);
        for (pixel, &inside) in mask.as_chunks_mut::<4>().0.iter_mut().zip(&lobe.mask) {
            pixel[3] = if inside { 255 } else { 0 };
        }
        let room = lobe.room;
        let room = [
            room.left + dx,
            room.top + dy,
            room.right + dx,
            room.bottom + dy,
        ];
        Some((studio::contour_rows(mask, w, h, x, y), room))
    });
    let Some((rows, room)) = found else {
        return 0;
    };
    STATE.with_borrow_mut(|s| {
        s.output.clear();
        s.output.extend(room);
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

#[unsafe(no_mangle)]
pub extern "C" fn studio_alpha_crop_bounds(width: usize, height: usize) -> bool {
    let found = with_rgba(|rgba| studio::alpha_crop_bounds(rgba, width, height));
    let Some([x0, y0, x1, y1]) = found else {
        return false;
    };
    STATE.with_borrow_mut(|s| {
        s.output.clear();
        s.output
            .extend([x0 as f64, y0 as f64, x1 as f64, y1 as f64]);
    });
    true
}

#[unsafe(no_mangle)]
pub extern "C" fn studio_capture_init(width: usize, height: usize) {
    STATE.with_borrow_mut(|s| {
        s.capture_w = width;
        s.capture_h = height;
        s.capture_owners.clear();
        s.capture_owners.resize(width.saturating_mul(height), -1);
        s.capture_layer.clear();
        s.capture_out.clear();
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn studio_capture_record(
    index: i32,
    box_left: i32,
    box_top: i32,
    patch_w: usize,
    patch_h: usize,
) {
    with_rgba(|rgba| {
        STATE.with_borrow_mut(|s| {
            let (pw, ph) = (s.capture_w, s.capture_h);
            studio::capture_record(
                &mut s.capture_owners,
                pw,
                ph,
                index,
                box_left,
                box_top,
                rgba,
                patch_w,
                patch_h,
            );
        });
    });
}

/// Computes owned bounding boxes from the uploaded layer RGBA (`prepare_rgba`)
/// and snapshots the layer for block extraction. Returns `-1` on unowned pixel,
/// otherwise the number of owned blocks (`[index, l, t, r, b]` in `studio_output`).
#[unsafe(no_mangle)]
pub extern "C" fn studio_capture_finish_bounds() -> i32 {
    with_rgba(|rgba| {
        STATE.with_borrow_mut(|s| {
            let (pw, ph) = (s.capture_w, s.capture_h);
            let Some(bounds) = studio::capture_owner_bounds(&s.capture_owners, rgba, pw, ph) else {
                return -1;
            };
            s.capture_layer.clear();
            s.capture_layer.extend_from_slice(rgba);
            s.output.clear();
            for &(owner, [l, t, r, b]) in &bounds {
                s.output
                    .extend([f64::from(owner), l as f64, t as f64, r as f64, b as f64]);
            }
            bounds.len() as i32
        })
    })
}

/// Extracts `cleanup` followed by `mask` into `studio_capture_output` and
/// returns the byte length of one patch (`(r - l) * (b - t) * 4`).
#[unsafe(no_mangle)]
pub extern "C" fn studio_capture_extract_block(
    index: i32,
    left: usize,
    top: usize,
    right: usize,
    bottom: usize,
) -> usize {
    STATE.with_borrow_mut(|s| {
        let (clean, mask) = studio::capture_extract_block(
            &s.capture_owners,
            &s.capture_layer,
            s.capture_w,
            index,
            [left, top, right, bottom],
        );
        let len = clean.len();
        s.capture_out.clear();
        s.capture_out.extend_from_slice(&clean);
        s.capture_out.extend_from_slice(&mask);
        len
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn studio_capture_output() -> *const u8 {
    STATE.with_borrow(|s| s.capture_out.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn studio_capture_reset() {
    STATE.with_borrow_mut(|s| {
        s.capture_w = 0;
        s.capture_h = 0;
        s.capture_owners.clear();
        s.capture_owners.shrink_to_fit();
        s.capture_layer.clear();
        s.capture_layer.shrink_to_fit();
        s.capture_out.clear();
        s.capture_out.shrink_to_fit();
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn studio_highres_best_match(
    el: f64,
    et: f64,
    er: f64,
    eb: f64,
    candidate_count: usize,
) -> i32 {
    STATE.with_borrow(|s| {
        let Some(needed) = candidate_count.checked_mul(4) else {
            return -1;
        };
        if s.input.len() < needed {
            return -1;
        }
        let mut cands = Vec::with_capacity(candidate_count);
        for c in s.input[..needed].chunks_exact(4) {
            cands.push(Rect::new(c[0], c[1], c[2], c[3]));
        }
        studio::highres_best_match(Rect::new(el, et, er, eb), &cands).map_or(-1, |i| i as i32)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn studio_scene_artwork_region_fits(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
) -> bool {
    studio::scene_artwork_region_fits(Rect::new(left, top, right, bottom))
}

#[unsafe(no_mangle)]
pub extern "C" fn studio_scene_recover_linework_fits(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
) -> bool {
    studio::scene_recover_linework_fits(Rect::new(left, top, right, bottom))
}

#[unsafe(no_mangle)]
pub extern "C" fn studio_scene_context_neighbor(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    selected_count: usize,
) -> bool {
    STATE.with_borrow(|s| {
        let Some(needed) = selected_count.checked_mul(4) else {
            return false;
        };
        if s.input.len() < needed {
            return false;
        }
        let mut boxes = Vec::with_capacity(selected_count);
        for c in s.input[..needed].chunks_exact(4) {
            boxes.push(Rect::new(c[0], c[1], c[2], c[3]));
        }
        studio::scene_context_neighbor(Rect::new(left, top, right, bottom), &boxes)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn studio_scene_dimensions_valid(version: f64, width: f64, height: f64) -> bool {
    studio::scene_dimensions_valid(version, width, height)
}

#[unsafe(no_mangle)]
pub extern "C" fn studio_scene_asset_path_valid(path_len: usize, prefix_len: usize) -> bool {
    STATE.with_borrow(|s| {
        let Some(total) = path_len.checked_add(prefix_len) else {
            return false;
        };
        if s.text.len() < total {
            return false;
        }
        let Ok(path) = std::str::from_utf8(&s.text[..path_len]) else {
            return false;
        };
        let Ok(prefix) = std::str::from_utf8(&s.text[path_len..total]) else {
            return false;
        };
        studio::scene_asset_path_valid(path, prefix)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn studio_scene_raster_box_valid(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    page_w: f64,
    page_h: f64,
) -> bool {
    studio::scene_raster_box_valid(left, top, right, bottom, page_w, page_h)
}

#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn studio_scene_block_meta_valid(
    id_len: usize,
    status_len: usize,
    geom_len: usize,
    has_mask: bool,
    has_cleanup: bool,
    has_paper: bool,
    p0: f64,
    p1: f64,
    p2: f64,
) -> bool {
    STATE.with_borrow(|s| {
        let Some(total) = id_len.checked_add(status_len) else {
            return false;
        };
        if s.text.len() < total {
            return false;
        }
        let Ok(id) = std::str::from_utf8(&s.text[..id_len]) else {
            return false;
        };
        let Ok(status) = std::str::from_utf8(&s.text[id_len..total]) else {
            return false;
        };
        studio::scene_block_meta_valid(
            id,
            geom_len,
            status,
            has_mask,
            has_cleanup,
            has_paper,
            [p0, p1, p2],
        )
    })
}
