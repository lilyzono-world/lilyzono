//! Canvas lettering geometry, pixel contrast/contour helpers, snapping, and
//! layer-editor bounds used by Studio.

use crate::cleanup::js_round;
use crate::cleanup::windows::Rect;
use icu_properties::CodePointMapData;
use icu_properties::props::{GeneralCategory, GeneralCategoryGroup};

const CONTOUR_PATCH_PAD: f64 = 12.0;
/// Balloons closer than this may be one balloon.
const JOINED_GAP: f64 = 6.0;
const CONTOUR_MAX_PIXELS: f64 = 1_000_000.0;
const DISPLAY_SHORT_RATIO: f64 = 0.042;
const DISPLAY_LONG_RATIO: f64 = 0.12;
const DISPLAY_ASPECT_RATIO: f64 = 1.65;
const CONTRAST_DARK_LUMA: f64 = 120.0;
const SFX_RULE_DARK_CHANNEL: u8 = 165;
const HIGHRES_MATCH_MIN_IOU: f64 = 0.5;
const SCENE_CONTEXT_RADIUS: f64 = 256.0;
const SCENE_MAX_PIXELS: f64 = 64_000_000.0;
const SCENE_MAX_ID_LEN: usize = 128;
const SCENE_MAX_GEOMETRY_LEN: usize = 256_000;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ContourPatch {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub local_source: Rect,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SfxLane {
    pub left: f64,
    pub top: f64,
    pub width: f64,
    pub height: f64,
    pub anchor: f64,
    pub orig_w: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SnapResult {
    pub box_: Rect,
    pub snap_x: Option<f64>,
    pub snap_y: Option<f64>,
}

/// Keeps one contiguous interior span (`alpha >= 128`) per raster row.
pub fn contour_rows(mask: &[u8], width: usize, height: usize, x: i32, _y: i32) -> Vec<[i32; 2]> {
    let mut rows = Vec::with_capacity(height);
    for row in 0..height {
        let mut best_left: usize = 0;
        let mut best_right: usize = 0;
        let mut start: Option<usize> = None;
        for col in 0..=width {
            let inside = col < width
                && mask
                    .get((row * width + col) * 4 + 3)
                    .is_some_and(|&a| a >= 128);
            if inside && start.is_none() {
                start = Some(col);
            }
            if !inside
                && let Some(s) = start.take()
                && col - s > best_right - best_left
            {
                best_left = s;
                best_right = col;
            }
        }
        rows.push([x + best_left as i32, x + best_right as i32]);
    }
    rows
}

/// Computes the padded patch and local source bounds for balloon contour tracing.
/// `others` are the balloons of the other lines: the outline of a joined balloon
/// goes around those it touches, so the patch covers them too when it can.
pub fn balloon_contour_patch(
    source: Rect,
    balloon: Rect,
    others: &[Rect],
    page_w: f64,
    page_h: f64,
) -> Option<ContourPatch> {
    let touches = |r: &&Rect| {
        r.left < balloon.right + JOINED_GAP
            && r.right > balloon.left - JOINED_GAP
            && r.top < balloon.bottom + JOINED_GAP
            && r.bottom > balloon.top - JOINED_GAP
    };
    let joined = others.iter().filter(touches).fold(balloon, |all, r| {
        Rect::new(
            all.left.min(r.left),
            all.top.min(r.top),
            all.right.max(r.right),
            all.bottom.max(r.bottom),
        )
    });
    contour_patch(source, joined, page_w, page_h)
        .or_else(|| contour_patch(source, balloon, page_w, page_h))
}

fn contour_patch(source: Rect, balloon: Rect, page_w: f64, page_h: f64) -> Option<ContourPatch> {
    let x = (source.left.min(balloon.left) - CONTOUR_PATCH_PAD).max(0.0);
    let y = (source.top.min(balloon.top) - CONTOUR_PATCH_PAD).max(0.0);
    let width = (source.right.max(balloon.right) + CONTOUR_PATCH_PAD).min(page_w) - x;
    let height = (source.bottom.max(balloon.bottom) + CONTOUR_PATCH_PAD).min(page_h) - y;
    if width > 0.0
        && height > 0.0
        && width * height <= CONTOUR_MAX_PIXELS
        && source.right > source.left
        && source.bottom > source.top
    {
        Some(ContourPatch {
            x,
            y,
            width,
            height,
            local_source: Rect::new(
                source.left - x,
                source.top - y,
                source.right - x,
                source.bottom - y,
            ),
        })
    } else {
        None
    }
}

/// Inverts RGB channels in place so the white-balloon interior detector can
/// read dark balloons without copying pixels back to JavaScript.
pub fn invert_rgb_in_place(rgba: &mut [u8]) {
    for px in rgba.as_chunks_mut::<4>().0 {
        px[0] = 255 - px[0];
        px[1] = 255 - px[1];
        px[2] = 255 - px[2];
    }
}

/// Whether printed characters of `size` pixels are large enough for display lettering.
pub fn is_display_size(size: f64, width: f64, height: f64) -> bool {
    size >= DISPLAY_SHORT_RATIO * width.min(height)
}

/// Decides whether an unboxed entry qualifies for automatic display lettering
/// based on pixel dimensions, Unicode glyph pitch (`[\p{L}\p{N}]`), and aspect.
pub fn is_display_lettering(
    box_norm: Rect,
    width: f64,
    height: f64,
    ja: &str,
    force_sfx: bool,
) -> bool {
    if ![
        width,
        height,
        box_norm.left,
        box_norm.top,
        box_norm.right,
        box_norm.bottom,
    ]
    .iter()
    .all(|v| v.is_finite())
        || width <= 0.0
        || height <= 0.0
        || box_norm.left < 0.0
        || box_norm.top < 0.0
        || box_norm.right > 1.0
        || box_norm.bottom > 1.0
        || box_norm.right <= box_norm.left
        || box_norm.bottom <= box_norm.top
    {
        return false;
    }
    let w = (box_norm.right - box_norm.left) * width;
    let h = (box_norm.bottom - box_norm.top) * height;
    let unit = width.min(height);
    let short = w.min(h);
    let long = w.max(h);
    if short < DISPLAY_SHORT_RATIO * unit || long < DISPLAY_LONG_RATIO * unit {
        return false;
    }
    let gc_map = CodePointMapData::<GeneralCategory>::new();
    let count = ja
        .chars()
        .filter(|&c| {
            let gc = gc_map.get(c);
            GeneralCategoryGroup::Letter.contains(gc) || GeneralCategoryGroup::Number.contains(gc)
        })
        .count();
    if count > 0 && (w * h / count as f64).sqrt() < DISPLAY_SHORT_RATIO * unit {
        return false;
    }
    long / short >= DISPLAY_ASPECT_RATIO || force_sfx
}

/// Finds the horizontal span around `anchor` between continuous dark panel rules.
pub fn sfx_panel_span(rgba: &[u8], width: usize, height: usize, anchor: usize) -> u32 {
    if height < 4
        || anchor >= width
        || width > u16::MAX as usize
        || rgba.len() != width.saturating_mul(height).saturating_mul(4)
    {
        return 0;
    }
    let is_rule = |x: usize| {
        let dark = (0..height)
            .filter(|&y| {
                let offset = 4 * (y * width + x);
                rgba[offset..offset + 3]
                    .iter()
                    .all(|&channel| channel < SFX_RULE_DARK_CHANNEL)
            })
            .count();
        dark * 5 >= height * 4
    };
    if is_rule(anchor) {
        return 0;
    }
    let left = (0..anchor).rfind(|&x| is_rule(x)).map_or(0, |x| x + 1);
    let right = (anchor + 1..width).find(|&x| is_rule(x)).unwrap_or(width);
    left as u32 | ((right as u32) << 16)
}

pub fn sfx_room_occupied_box(
    left: f64,
    width: f64,
    y: f64,
    leading: f64,
    line_count: usize,
    stroke: f64,
) -> Rect {
    let margin = (stroke / 2.0).ceil() + 2.0;
    Rect::new(
        left - margin,
        y - leading / 2.0 - margin,
        left + width + margin,
        y + (line_count as f64 - 0.5) * leading + margin,
    )
}

pub fn sfx_room_lane(
    box_: Rect,
    page_w: f64,
    page_h: f64,
    scale: f64,
    leading: f64,
) -> Option<SfxLane> {
    let orig_w = box_.right - box_.left;
    let orig_h = box_.bottom - box_.top;
    if orig_w < 8.0 || (scale == 1.0 && orig_h <= orig_w * 1.65) {
        return None;
    }
    let nominal_h = orig_h.min((orig_w * 0.56).min(page_w / 30.0).ceil());
    let line_h = leading * scale;
    let lane_h = if scale == 1.0 {
        nominal_h
    } else {
        page_h.min(nominal_h.max((line_h / 0.76).ceil() + 2.0))
    };
    let anchor = (box_.left + box_.right) / 2.0;
    let reach = (orig_w / 2.0).max((orig_w * 0.8).min(page_w * 0.06)) * scale;
    let left = (anchor - reach).floor().max(0.0);
    let right = (anchor + reach).ceil().min(page_w);
    let top = ((box_.top + box_.bottom - lane_h) / 2.0)
        .floor()
        .min(page_h - lane_h)
        .max(0.0);
    Some(SfxLane {
        left,
        top,
        width: right - left,
        height: lane_h,
        anchor,
        orig_w,
    })
}

#[allow(clippy::too_many_arguments)]
pub fn sfx_room_bounds(
    span: u32,
    left: f64,
    top: f64,
    lane_h: f64,
    anchor: f64,
    orig_w: f64,
    scale: f64,
    stroke: f64,
) -> Option<Rect> {
    let margin = ((stroke / 2.0).ceil() + 1.0).max(3.0);
    let l = left + f64::from(span & 0xffff) + margin;
    let r = left + f64::from(span >> 16) - margin;
    let drift = orig_w * if scale == 1.0 { 0.22 } else { 0.49 };
    let room = Rect::new(
        l.max((2.0 * (anchor - drift) - r).ceil()),
        top,
        r.min((2.0 * (anchor + drift) - l).floor()),
        top + lane_h,
    );
    if room.right - room.left < 8.0 {
        return None;
    }
    Some(room)
}

/// Samples BT.601 luminance inside `box_norm` to distinguish dark backgrounds
/// from light paper.
pub fn region_contrast(rgba: &[u8], width: usize, height: usize, box_norm: Rect) -> (bool, u8) {
    if width == 0 || height == 0 || rgba.len() < width.saturating_mul(height).saturating_mul(4) {
        return (false, 255);
    }
    let wf = width as f64;
    let hf = height as f64;
    let left = (box_norm.left * wf).floor().clamp(0.0, (width - 1) as f64) as usize;
    let top = (box_norm.top * hf).floor().clamp(0.0, (height - 1) as f64) as usize;
    let right = (box_norm.right * wf).ceil().min(wf).max((left + 1) as f64) as usize;
    let bottom = (box_norm.bottom * hf).ceil().min(hf).max((top + 1) as f64) as usize;
    let bw = right - left;
    let bh = bottom - top;
    let step = (((bw * bh) as f64 / 400.0).sqrt().floor() as usize).max(1);
    let mut total_luma = 0.0;
    let mut count: usize = 0;
    let mut y = top;
    while y < bottom {
        let row_off = y * width;
        let mut x = left;
        while x < right {
            let idx = (row_off + x) * 4;
            if rgba[idx + 3] >= 16 {
                total_luma += f64::from(rgba[idx]) * 0.299
                    + f64::from(rgba[idx + 1]) * 0.587
                    + f64::from(rgba[idx + 2]) * 0.114;
                count += 1;
            }
            x += step;
        }
        y += step;
    }
    if count == 0 {
        return (false, 255);
    }
    let luma = total_luma / count as f64;
    (luma < CONTRAST_DARK_LUMA, js_round(luma) as u8)
}

/// Snaps a dragged normalized box horizontally and vertically to the page
/// center (`0.5`) and peer edges/centers within `threshold`.
pub fn snap_moved_box(box_: Rect, peers: &[Rect], threshold: f64) -> SnapResult {
    let mut x_targets = Vec::with_capacity(1 + peers.len() * 3);
    let mut y_targets = Vec::with_capacity(1 + peers.len() * 3);
    x_targets.push(0.5);
    y_targets.push(0.5);
    for peer in peers {
        x_targets.extend([peer.left, (peer.left + peer.right) / 2.0, peer.right]);
        y_targets.extend([peer.top, (peer.top + peer.bottom) / 2.0, peer.bottom]);
    }
    let box_xs = [box_.left, (box_.left + box_.right) / 2.0, box_.right];
    let mut best_dx = 0.0;
    let mut best_dist_x = threshold + 1e-9;
    let mut snap_x = None;
    for bx in box_xs {
        for &tx in &x_targets {
            let dx = tx - bx;
            let dist = dx.abs();
            if dist < best_dist_x && box_.left + dx >= -1e-6 && box_.right + dx <= 1.0 + 1e-6 {
                best_dist_x = dist;
                best_dx = dx;
                snap_x = Some(tx);
            }
        }
    }
    let box_ys = [box_.top, (box_.top + box_.bottom) / 2.0, box_.bottom];
    let mut best_dy = 0.0;
    let mut best_dist_y = threshold + 1e-9;
    let mut snap_y = None;
    for by in box_ys {
        for &ty in &y_targets {
            let dy = ty - by;
            let dist = dy.abs();
            if dist < best_dist_y && box_.top + dy >= -1e-6 && box_.bottom + dy <= 1.0 + 1e-6 {
                best_dist_y = dist;
                best_dy = dy;
                snap_y = Some(ty);
            }
        }
    }
    if snap_x.is_none() && snap_y.is_none() {
        return SnapResult {
            box_,
            snap_x: None,
            snap_y: None,
        };
    }
    SnapResult {
        box_: Rect::new(
            (box_.left + best_dx).clamp(0.0, 1.0),
            (box_.top + best_dy).clamp(0.0, 1.0),
            (box_.right + best_dx).clamp(0.0, 1.0),
            (box_.bottom + best_dy).clamp(0.0, 1.0),
        ),
        snap_x,
        snap_y,
    }
}

pub fn psd_layer_font_size(height: f64, lines: usize) -> f64 {
    let count = lines.max(1) as f64;
    js_round((height / count) * 0.85).clamp(8.0, 160.0)
}

pub fn paint_segment_bounds(
    from_x: f64,
    from_y: f64,
    to_x: f64,
    to_y: f64,
    radius: f64,
    ink_w: f64,
    ink_h: f64,
) -> Option<[f64; 4]> {
    let left = (from_x.min(to_x) - radius - 1.0).floor().max(0.0);
    let top = (from_y.min(to_y) - radius - 1.0).floor().max(0.0);
    let right = (from_x.max(to_x) + radius + 1.0).ceil().min(ink_w);
    let bottom = (from_y.max(to_y) + radius + 1.0).ceil().min(ink_h);
    if right <= left || bottom <= top {
        return None;
    }
    Some([left, top, right - left, bottom - top])
}

pub fn paint_selection_bounds(points: &[[f64; 2]], ink_w: f64, ink_h: f64) -> Option<[f64; 4]> {
    if points.is_empty() {
        return None;
    }
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for &[x, y] in points {
        min_x = min_x.min(x);
        min_y = min_y.min(y);
        max_x = max_x.max(x);
        max_y = max_y.max(y);
    }
    let left = min_x.floor().max(0.0);
    let top = min_y.floor().max(0.0);
    let right = max_x.ceil().min(ink_w);
    let bottom = max_y.ceil().min(ink_h);
    if right <= left || bottom <= top {
        return None;
    }
    Some([left, top, right - left, bottom - top])
}

/// Transforms a layer's four corners with affine matrix `[a, b, c, d, e, f]`
/// and returns clamped page bounds `[x, y, width, height]`.
pub fn transformed_layer_bounds(
    matrix: [f64; 6],
    ink_w: f64,
    ink_h: f64,
    page_w: f64,
    page_h: f64,
) -> [f64; 4] {
    let [a, b, c, d, e, f] = matrix;
    let corners = [(0.0, 0.0), (ink_w, 0.0), (0.0, ink_h), (ink_w, ink_h)];
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for (cx, cy) in corners {
        let tx = a * cx + c * cy + e;
        let ty = b * cx + d * cy + f;
        min_x = min_x.min(tx);
        min_y = min_y.min(ty);
        max_x = max_x.max(tx);
        max_y = max_y.max(ty);
    }
    let x = min_x.floor().max(0.0);
    let y = min_y.floor().max(0.0);
    let right = max_x.ceil().min(page_w);
    let bottom = max_y.ceil().min(page_h);
    [x, y, (right - x).max(0.0), (bottom - y).max(0.0)]
}

/// Tight bounding box `[x0, y0, x1, y1]` of all pixels with non-zero alpha.
pub fn alpha_crop_bounds(rgba: &[u8], width: usize, height: usize) -> Option<[usize; 4]> {
    if rgba.len() < width.saturating_mul(height).saturating_mul(4) {
        return None;
    }
    let mut x0 = width;
    let mut y0 = height;
    let mut x1 = 0usize;
    let mut y1 = 0usize;
    let mut any = false;
    for y in 0..height {
        let row_off = y * width;
        for x in 0..width {
            if rgba[(row_off + x) * 4 + 3] != 0 {
                if !any {
                    x0 = x;
                    y0 = y;
                    x1 = x;
                    y1 = y;
                    any = true;
                } else {
                    x0 = x0.min(x);
                    y0 = y0.min(y);
                    x1 = x1.max(x);
                    y1 = y1.max(y);
                }
            }
        }
    }
    any.then_some([x0, y0, x1 + 1, y1 + 1])
}

/// Stamps `index` into `owners` for every non-zero alpha pixel in a patch drawn
/// at `(box_left, box_top)`.
#[allow(clippy::too_many_arguments)]
pub fn capture_record(
    owners: &mut [i32],
    page_w: usize,
    page_h: usize,
    index: i32,
    box_left: i32,
    box_top: i32,
    patch_rgba: &[u8],
    patch_w: usize,
    patch_h: usize,
) {
    if owners.len() < page_w.saturating_mul(page_h)
        || patch_rgba.len() < patch_w.saturating_mul(patch_h).saturating_mul(4)
    {
        return;
    }
    for y in 0..patch_h {
        let py = box_top + y as i32;
        if py < 0 || py >= page_h as i32 {
            continue;
        }
        let pyu = py as usize;
        for x in 0..patch_w {
            let px = box_left + x as i32;
            if px < 0 || px >= page_w as i32 {
                continue;
            }
            if patch_rgba[(y * patch_w + x) * 4 + 3] != 0 {
                owners[pyu * page_w + px as usize] = index;
            }
        }
    }
}

/// Computes per-owner tight bounding boxes `[left, top, right, bottom]` in
/// first-seen order over all painted pixels in `layer_rgba`. Returns `None`
/// when a painted pixel has no owner (`owner < 0`).
pub fn capture_owner_bounds(
    owners: &[i32],
    layer_rgba: &[u8],
    page_w: usize,
    page_h: usize,
) -> Option<Vec<(i32, [usize; 4])>> {
    if owners.len() < page_w.saturating_mul(page_h)
        || layer_rgba.len() < page_w.saturating_mul(page_h).saturating_mul(4)
    {
        return None;
    }
    let mut order: Vec<(i32, [usize; 4])> = Vec::new();
    let mut positions: std::collections::HashMap<i32, usize> = std::collections::HashMap::new();
    for y in 0..page_h {
        let row_off = y * page_w;
        for x in 0..page_w {
            let i = row_off + x;
            if layer_rgba[i * 4 + 3] == 0 {
                continue;
            }
            let owner = owners[i];
            if owner < 0 {
                return None;
            }
            if let Some(&pos) = positions.get(&owner) {
                let b = &mut order[pos].1;
                b[0] = b[0].min(x);
                b[1] = b[1].min(y);
                b[2] = b[2].max(x + 1);
                b[3] = b[3].max(y + 1);
            } else {
                positions.insert(owner, order.len());
                order.push((owner, [x, y, x + 1, y + 1]));
            }
        }
    }
    Some(order)
}

/// Extracts `(cleanup_rgba, mask_rgba)` for a single owned block `box_`
/// (`[left, top, right, bottom]`).
pub fn capture_extract_block(
    owners: &[i32],
    layer_rgba: &[u8],
    page_w: usize,
    index: i32,
    box_: [usize; 4],
) -> (Vec<u8>, Vec<u8>) {
    let [left, top, right, bottom] = box_;
    let pw = right.saturating_sub(left);
    let ph = bottom.saturating_sub(top);
    let len = pw.saturating_mul(ph).saturating_mul(4);
    let mut cleanup = vec![0u8; len];
    let mut mask = vec![0u8; len];
    for y in 0..ph {
        for x in 0..pw {
            let src = (top + y) * page_w + left + x;
            if owners.get(src).copied() != Some(index)
                || layer_rgba.get(src * 4 + 3).copied().unwrap_or(0) == 0
            {
                continue;
            }
            let dst = (y * pw + x) * 4;
            cleanup[dst..dst + 4].copy_from_slice(&layer_rgba[src * 4..src * 4 + 4]);
            mask[dst..dst + 4].fill(255);
        }
    }
    (cleanup, mask)
}

/// Finds the first candidate with highest IoU `>= 0.5` against `entry`.
pub fn highres_best_match(entry: Rect, candidates: &[Rect]) -> Option<usize> {
    let area = |r: Rect| (r.right - r.left) * (r.bottom - r.top);
    let mut best_index = None;
    let mut best_score = f64::NEG_INFINITY;
    for (idx, &cand) in candidates.iter().enumerate() {
        let overlap = (entry.right.min(cand.right) - entry.left.max(cand.left)).max(0.0)
            * (entry.bottom.min(cand.bottom) - entry.top.max(cand.top)).max(0.0);
        let denom = (area(entry) + area(cand) - overlap).max(1e-9);
        let score = overlap / denom;
        if score > best_score {
            best_score = score;
            best_index = Some(idx);
        }
    }
    (best_score >= HIGHRES_MATCH_MIN_IOU)
        .then_some(best_index)
        .flatten()
}

pub fn scene_artwork_region_fits(box_: Rect) -> bool {
    let w = box_.right - box_.left;
    let h = box_.bottom - box_.top;
    w.max(h) >= 240.0 && w.min(h) >= 100.0
}

pub fn scene_recover_linework_fits(source_norm: Rect) -> bool {
    (source_norm.right - source_norm.left) * (source_norm.bottom - source_norm.top) >= 0.30
}

pub fn scene_context_neighbor(box_: Rect, selected_boxes: &[Rect]) -> bool {
    selected_boxes.iter().any(|area| {
        box_.right > area.left - SCENE_CONTEXT_RADIUS
            && box_.left < area.right + SCENE_CONTEXT_RADIUS
            && box_.bottom > area.top - SCENE_CONTEXT_RADIUS
            && box_.top < area.bottom + SCENE_CONTEXT_RADIUS
    })
}

pub fn scene_dimensions_valid(version: f64, width: f64, height: f64) -> bool {
    version == 1.0
        && width.is_finite()
        && height.is_finite()
        && width.fract() == 0.0
        && height.fract() == 0.0
        && width >= 1.0
        && height >= 1.0
        && width * height <= SCENE_MAX_PIXELS
}

pub fn scene_asset_path_valid(path: &str, prefix: &str) -> bool {
    let Some(rest) = path
        .strip_prefix(prefix)
        .and_then(|s| s.strip_prefix("scene/"))
    else {
        return false;
    };
    let Some(digits) = rest.strip_suffix(".png") else {
        return false;
    };
    !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit())
}

pub fn scene_raster_box_valid(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    page_w: f64,
    page_h: f64,
) -> bool {
    [left, top, right, bottom]
        .iter()
        .all(|v| v.is_finite() && v.fract() == 0.0)
        && left >= 0.0
        && top >= 0.0
        && right <= page_w
        && bottom <= page_h
        && right > left
        && bottom > top
}

pub fn scene_block_meta_valid(
    id: &str,
    geom_len: usize,
    status: &str,
    has_mask: bool,
    has_cleanup: bool,
    has_paper: bool,
    paper: [f64; 3],
) -> bool {
    if id.is_empty()
        || id.len() > SCENE_MAX_ID_LEN
        || geom_len > SCENE_MAX_GEOMETRY_LEN
        || !matches!(status, "detected" | "cleaned" | "needs-mask" | "original")
        || (has_cleanup && !has_mask)
    {
        return false;
    }
    if has_paper
        && !paper
            .iter()
            .all(|&n| n.is_finite() && (0.0..=255.0).contains(&n))
    {
        return false;
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn contour_rows_never_bridge_exterior_gaps() {
        let (width, height) = (12, 3);
        let mut mask = vec![0u8; width * height * 4];
        for (row, left, right) in [(0, 1, 5), (0, 7, 10), (1, 2, 11)] {
            for x in left..right {
                mask[(row * width + x) * 4 + 3] = 255;
            }
        }
        assert_eq!(
            contour_rows(&mask, width, height, 30, 40),
            vec![[31, 35], [32, 41], [30, 30]]
        );
    }

    #[test]
    fn display_lettering_checks_size_pitch_and_aspect() {
        let source = Rect::new(0.0, 0.0, 0.07, 0.24);
        assert!(is_display_lettering(
            source,
            1000.0,
            1500.0,
            "大発見！！",
            false
        ));
        assert!(is_display_lettering(
            Rect::new(0.0, 0.0, 0.12, 0.042),
            1000.0,
            1000.0,
            "雨…２!",
            false
        ));
        assert!(!is_display_lettering(
            Rect::new(0.0, 0.0, 0.12, 0.042),
            1000.0,
            1000.0,
            "雨…２A!",
            false
        ));
        assert!(!is_display_lettering(
            source,
            1000.0,
            1500.0,
            &"あ".repeat(15),
            false
        ));
        // Square box needs an explicit SFX hint.
        let square = Rect::new(0.0, 0.0, 0.15, 0.10);
        assert!(!is_display_lettering(
            square,
            1000.0,
            1500.0,
            "大発見！！",
            false
        ));
        assert!(is_display_lettering(
            square,
            1000.0,
            1500.0,
            "大発見！！",
            true
        ));
    }

    #[test]
    fn region_contrast_distinguishes_dark_and_light_boxes() {
        let (w, h) = (16, 16);
        let box_ = Rect::new(0.25, 0.25, 0.75, 0.75);
        let mut dark = vec![255u8; w * h * 4];
        for px in dark.as_chunks_mut::<4>().0 {
            px[0] = 15;
            px[1] = 15;
            px[2] = 15;
        }
        assert_eq!(region_contrast(&dark, w, h, box_), (true, 15));

        let mut light = vec![255u8; w * h * 4];
        for px in light.as_chunks_mut::<4>().0 {
            px[0] = 250;
            px[1] = 250;
            px[2] = 250;
        }
        assert_eq!(region_contrast(&light, w, h, box_), (false, 250));
    }

    #[test]
    fn snap_moved_box_snaps_to_center_and_peer_edges() {
        let peer = Rect::new(0.2, 0.2, 0.4, 0.5);
        let near = Rect::new(0.453, 0.204, 0.553, 0.404);
        let snapped = snap_moved_box(near, &[peer], 0.008);
        assert_eq!(snapped.snap_x, Some(0.5));
        assert_eq!(snapped.snap_y, Some(0.2));
        assert!(((snapped.box_.left + snapped.box_.right) / 2.0 - 0.5).abs() < 1e-6);
        assert!((snapped.box_.top - 0.2).abs() < 1e-6);

        let far = Rect::new(0.7, 0.7, 0.85, 0.85);
        let unchanged = snap_moved_box(far, &[peer], 0.008);
        assert_eq!(unchanged.snap_x, None);
        assert_eq!(unchanged.snap_y, None);
        assert_eq!(unchanged.box_, far);
    }

    #[test]
    fn sfx_room_and_layer_pixel_bounds_hold() {
        let lane = sfx_room_lane(
            Rect::new(100.0, 100.0, 140.0, 300.0),
            1000.0,
            1500.0,
            1.0,
            24.0,
        )
        .expect("tall narrow SFX opens a lane");
        assert_eq!(lane.orig_w, 40.0);
        let span = (lane.width as u32) << 16;
        let room = sfx_room_bounds(
            span,
            lane.left,
            lane.top,
            lane.height,
            lane.anchor,
            lane.orig_w,
            1.0,
            4.0,
        )
        .expect("open span yields a valid room");
        assert!(room.right - room.left >= 8.0);
        assert_eq!(psd_layer_font_size(100.0, 2), 43.0);
        assert_eq!(
            paint_segment_bounds(10.0, 10.0, 20.0, 15.0, 3.0, 100.0, 100.0),
            Some([6.0, 6.0, 18.0, 13.0])
        );
        assert_eq!(
            transformed_layer_bounds([0.0, 1.0, -1.0, 0.0, 50.0, 10.0], 20.0, 10.0, 100.0, 100.0),
            [40.0, 10.0, 10.0, 20.0]
        );
    }

    #[test]
    fn capture_ownership_extraction_and_scene_validators_hold() {
        let (pw, ph) = (10, 10);
        let mut owners = vec![-1i32; pw * ph];
        let mut patch0 = vec![0u8; 4 * 4 * 4];
        for px in patch0.as_chunks_mut::<4>().0 {
            px.copy_from_slice(&[255, 255, 255, 255]);
        }
        capture_record(&mut owners, pw, ph, 0, 1, 1, &patch0, 4, 4);
        capture_record(&mut owners, pw, ph, 1, 3, 3, &patch0, 4, 4);
        let mut layer = vec![0u8; pw * ph * 4];
        for y in 1..7 {
            for x in 1..7 {
                if owners[y * pw + x] >= 0 {
                    layer[(y * pw + x) * 4..((y * pw + x) * 4 + 4)]
                        .copy_from_slice(&[100, 150, 200, 255]);
                }
            }
        }
        let bounds = capture_owner_bounds(&owners, &layer, pw, ph).expect("all pixels owned");
        assert_eq!(bounds, vec![(0, [1, 1, 5, 5]), (1, [3, 3, 7, 7])]);
        let (clean0, mask0) = capture_extract_block(&owners, &layer, pw, 0, bounds[0].1);
        assert_eq!(clean0.len(), 4 * 4 * 4);
        // Pixel (3,3) inside box0 was overwritten by owner 1 -> cleared in block 0.
        assert_eq!(mask0[(2 * 4 + 2) * 4 + 3], 0);
        assert_eq!(mask0[3], 255);
        assert_eq!(alpha_crop_bounds(&mask0, 4, 4), Some([0, 0, 4, 4]));

        assert!(scene_dimensions_valid(1.0, 100.0, 100.0));
        assert!(!scene_dimensions_valid(1.0, f64::INFINITY, 100.0));
        assert!(scene_asset_path_valid("pages/0/scene/12.png", "pages/0/"));
        assert!(!scene_asset_path_valid("pages/1/scene/0.png", "pages/0/"));
        assert!(scene_raster_box_valid(10.0, 10.0, 20.0, 30.0, 100.0, 100.0));
        assert!(!scene_raster_box_valid(
            10.0, 10.0, 101.0, 30.0, 100.0, 100.0
        ));
        assert!(scene_block_meta_valid(
            "blk-1",
            120,
            "cleaned",
            true,
            true,
            true,
            [255.0, 255.0, 255.0]
        ));
        assert!(!scene_block_meta_valid(
            "blk-1", 120, "cleaned", false, true, false, [0.0; 3]
        ));
    }
}
