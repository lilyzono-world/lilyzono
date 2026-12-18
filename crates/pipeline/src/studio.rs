//! Canvas lettering geometry, pixel contrast/contour helpers, snapping, and
//! layer-editor bounds used by Studio.

use crate::cleanup::js_round;
use crate::cleanup::windows::Rect;
use icu_properties::CodePointMapData;
use icu_properties::props::{GeneralCategory, GeneralCategoryGroup};

const CONTOUR_PATCH_PAD: f64 = 12.0;
const CONTOUR_MAX_PIXELS: f64 = 1_000_000.0;
const DISPLAY_SHORT_RATIO: f64 = 0.042;
const DISPLAY_LONG_RATIO: f64 = 0.12;
const DISPLAY_ASPECT_RATIO: f64 = 1.65;
const CONTRAST_DARK_LUMA: f64 = 120.0;
const SFX_RULE_DARK_CHANNEL: u8 = 165;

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
pub fn balloon_contour_patch(
    source: Rect,
    balloon: Rect,
    page_w: f64,
    page_h: f64,
) -> Option<ContourPatch> {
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
}
