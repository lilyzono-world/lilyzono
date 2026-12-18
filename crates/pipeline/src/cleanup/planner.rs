//! Pure planning, geometry, mask-extraction, and decision logic for cleanup.
//!
//! Keeps TypeScript `cleanup.ts` focused on ONNX/WebGPU inference, OffscreenCanvas
//! rasterization, and async progress callbacks while reproducing exact f64 and
//! JavaScript rounding semantics here.

use std::cmp::Ordering;

use super::js_round;
use super::redraw_windows::{
    MODEL_SIDE, Rect, RedrawWindowPlan, compact_redraw_windows, contextual_redraw_window,
    full_redraw_window, overlaps, redraw_windows, wide_context_redraw_windows,
};

#[derive(Clone, Debug, PartialEq)]
pub struct InpaintInitialPlan {
    pub boxes: Vec<Rect>,
    pub flat_tolerance: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct InpaintWindowPlan {
    pub window: RedrawWindowPlan,
    pub inference_margin: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct InpaintWindowsPlan {
    pub windows: Vec<InpaintWindowPlan>,
    pub linework_indices: Vec<usize>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LocalScreentoneTile {
    pub piece_index: usize,
    pub box_rect: Rect,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct EntryCleanupPlanInput {
    pub source: Rect,
    pub balloon: Option<Rect>,
    pub is_dialogue: bool,
    pub is_safe_strategy: bool,
    pub live_tab: bool,
    pub keep_screentone: bool,
    pub automatic: bool,
    pub width: f64,
    pub height: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct EntryCleanupPlan {
    pub koharu_box: Rect,
    pub koharu_paper_tolerance: f64,
    pub dialogue_box: Rect,
    pub live_balloon_eligible: bool,
    pub free_text_tight: Rect,
    pub free_text_box: Rect,
    pub printed_box: Rect,
    pub contour_box: Rect,
    pub outline_size_eligible: bool,
    pub outline_redraw_box: Rect,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RemainingRegionPlanInput {
    pub source: Rect,
    pub tight: Rect,
    pub sx: f64,
    pub sy: f64,
    pub has_segmentation: bool,
    pub discover: bool,
    pub is_free_text: bool,
    pub is_polygon: bool,
    pub keep_screentone: bool,
    pub width: f64,
    pub height: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RemainingRegionPlan {
    pub box_rect: Rect,
    pub glyph_rim: f64,
    pub tolerance: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ModelRegionMeta {
    pub box_rect: Rect,
    pub panel: Option<Rect>,
    pub outlined: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct SeamWindowInput {
    pub window_index: usize,
    pub box_rect: Rect,
    pub panel: Option<Rect>,
    pub piece_boxes: Vec<Rect>,
    pub score: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SeamCandidatePlan {
    pub window_index: usize,
    pub wider_box: Rect,
    pub score: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ResidualGroupsPlan {
    pub protected_groups: Vec<usize>,
    pub model_groups: Vec<usize>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ResidualItemInput {
    pub box_rect: Rect,
    pub panel: Option<Rect>,
    pub is_free_text: bool,
    pub keep_screentone: bool,
    pub fixed_windows: bool,
    pub needs_window: bool,
    pub width: f64,
    pub height: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ResidualItemPlan {
    pub tolerance: f64,
    pub window: Option<RedrawWindowPlan>,
}

pub fn pixel_box(norm: Rect, width: f64, height: f64, padding: f64) -> Rect {
    Rect {
        left: ((norm.left * width).floor() - padding).max(0.0),
        top: ((norm.top * height).floor() - padding).max(0.0),
        right: ((norm.right * width).ceil() + padding).min(width),
        bottom: ((norm.bottom * height).ceil() + padding).min(height),
    }
}

pub fn relative_box(box_rect: Rect, width: f64, height: f64) -> Rect {
    Rect {
        left: box_rect.left / width,
        top: box_rect.top / height,
        right: box_rect.right / width,
        bottom: box_rect.bottom / height,
    }
}

/// Softens 1-bit mask edges by averaging alpha values across a small box
/// neighborhood so LaMa patches blend into screentone/halftone textures.
pub fn feather_mask_alpha(rgba: &[u8], width: usize, height: usize, radius: f64) -> Vec<u8> {
    let Some(pixels) = width.checked_mul(height) else {
        return rgba.to_vec();
    };
    let Some(byte_len) = pixels.checked_mul(4) else {
        return rgba.to_vec();
    };
    if width == 0 || height == 0 || rgba.len() < byte_len || radius.is_nan() {
        return rgba.to_vec();
    }
    let r = js_round(radius).clamp(1.0, 4.0) as usize;
    let mut out = rgba.to_vec();
    let kernel_count = ((2 * r + 1) * (2 * r + 1)) as f64;

    for y in 0..height {
        let ky0 = y.saturating_sub(r);
        let ky1 = (y + r).min(height - 1);
        for x in 0..width {
            let idx = (y * width + x) * 4 + 3;
            let center = rgba[idx];
            let kx0 = x.saturating_sub(r);
            let kx1 = (x + r).min(width - 1);
            if center == 255 {
                let mut all_solid = true;
                for ky in ky0..=ky1 {
                    let row = ky * width;
                    for kx in kx0..=kx1 {
                        if rgba[(row + kx) * 4 + 3] < 255 {
                            all_solid = false;
                            break;
                        }
                    }
                    if !all_solid {
                        break;
                    }
                }
                if all_solid {
                    continue;
                }
            }
            if center == 0 {
                let mut any_near = false;
                for ky in ky0..=ky1 {
                    let row = ky * width;
                    for kx in kx0..=kx1 {
                        if rgba[(row + kx) * 4 + 3] > 0 {
                            any_near = true;
                            break;
                        }
                    }
                    if any_near {
                        break;
                    }
                }
                if !any_near {
                    continue;
                }
            }
            let mut sum = 0u32;
            let y_isize = y as isize;
            let x_isize = x as isize;
            let r_isize = r as isize;
            let max_y = (height - 1) as isize;
            let max_x = (width - 1) as isize;
            for ky in (y_isize - r_isize)..=(y_isize + r_isize) {
                let sy = ky.clamp(0, max_y) as usize;
                let row_off = sy * width;
                for kx in (x_isize - r_isize)..=(x_isize + r_isize) {
                    let sx = kx.clamp(0, max_x) as usize;
                    sum += u32::from(rgba[(row_off + sx) * 4 + 3]);
                }
            }
            out[idx] = js_round(f64::from(sum) / kernel_count).clamp(0.0, 255.0) as u8;
        }
    }
    out
}

fn split_axis(start: f64, end: f64, limit: f64, stride: f64) -> Vec<(f64, f64)> {
    if end - start <= limit {
        return vec![(start, end)];
    }
    let mut spans = Vec::new();
    let mut pos = start;
    while pos < end {
        let hi = end.min(pos + limit);
        let lo = if hi == end {
            start.max(hi - limit)
        } else {
            pos
        };
        spans.push((lo, hi));
        if hi >= end {
            break;
        }
        pos += stride;
    }
    spans
}

/// Splits oversized mask bounding boxes into overlapping high-detail tiles.
pub fn split_oversized_mask_boxes(boxes: &[Rect], max_span: f64, overlap: f64) -> Vec<Rect> {
    let limit = if max_span.is_nan() {
        420.0
    } else {
        js_round(max_span).max(128.0)
    };
    let ov = if overlap.is_nan() {
        48.0
    } else {
        js_round(overlap).min((limit / 3.0).floor()).max(0.0)
    };
    let stride = (limit - ov).max(64.0);
    let mut result = Vec::new();

    for &box_rect in boxes {
        let w = box_rect.right - box_rect.left;
        let h = box_rect.bottom - box_rect.top;
        if w <= limit && h <= limit {
            result.push(box_rect);
            continue;
        }
        let xs = split_axis(box_rect.left, box_rect.right, limit, stride);
        let ys = split_axis(box_rect.top, box_rect.bottom, limit, stride);
        for &(top, bottom) in &ys {
            for &(left, right) in &xs {
                result.push(Rect {
                    left,
                    top,
                    right,
                    bottom,
                });
            }
        }
    }
    result
}

/// Groups non-zero alpha pixels into 8-connected cell clusters and returns padded pixel boxes.
pub fn extract_mask_regions(
    mask_data: &[u8],
    width: usize,
    height: usize,
    cell_size: f64,
) -> Vec<[u32; 4]> {
    let Some(pixels) = width.checked_mul(height) else {
        return Vec::new();
    };
    let Some(byte_len) = pixels.checked_mul(4) else {
        return Vec::new();
    };
    if width == 0 || height == 0 || mask_data.len() < byte_len {
        return Vec::new();
    }
    let step = if cell_size.is_nan() {
        16
    } else {
        js_round(cell_size).clamp(4.0, 64.0) as usize
    };
    let cols = width.div_ceil(step);
    let rows = height.div_ceil(step);
    let cell_count = cols * rows;
    let mut active = vec![0u8; cell_count];
    let mut cell_min_x = vec![width; cell_count];
    let mut cell_min_y = vec![height; cell_count];
    let mut cell_max_x = vec![-1isize; cell_count];
    let mut cell_max_y = vec![-1isize; cell_count];

    for y in 0..height {
        let cr = y / step;
        let row_off = y * width;
        for x in 0..width {
            if mask_data[(row_off + x) * 4 + 3] == 0 {
                continue;
            }
            let cell = cr * cols + (x / step);
            active[cell] = 1;
            if x < cell_min_x[cell] {
                cell_min_x[cell] = x;
            }
            if y < cell_min_y[cell] {
                cell_min_y[cell] = y;
            }
            let xi = x as isize;
            let yi = y as isize;
            if xi > cell_max_x[cell] {
                cell_max_x[cell] = xi;
            }
            if yi > cell_max_y[cell] {
                cell_max_y[cell] = yi;
            }
        }
    }

    let mut visited = vec![0u8; cell_count];
    let mut boxes = Vec::new();
    let mut queue = Vec::new();

    for idx in 0..cell_count {
        if active[idx] == 0 || visited[idx] != 0 {
            continue;
        }
        visited[idx] = 1;
        queue.clear();
        queue.push(idx);
        let mut min_x = width;
        let mut min_y = height;
        let mut max_x = -1isize;
        let mut max_y = -1isize;

        let mut q = 0;
        while q < queue.len() {
            let cur = queue[q];
            q += 1;
            if cell_min_x[cur] < min_x {
                min_x = cell_min_x[cur];
            }
            if cell_min_y[cur] < min_y {
                min_y = cell_min_y[cur];
            }
            if cell_max_x[cur] > max_x {
                max_x = cell_max_x[cur];
            }
            if cell_max_y[cur] > max_y {
                max_y = cell_max_y[cur];
            }
            let cr = (cur / cols) as isize;
            let cc = (cur % cols) as isize;
            for dr in -1isize..=1 {
                let nr = cr + dr;
                if nr < 0 || nr >= rows as isize {
                    continue;
                }
                for dc in -1isize..=1 {
                    let nc = cc + dc;
                    if nc < 0 || nc >= cols as isize {
                        continue;
                    }
                    let n_idx = (nr as usize) * cols + (nc as usize);
                    if active[n_idx] != 0 && visited[n_idx] == 0 {
                        visited[n_idx] = 1;
                        queue.push(n_idx);
                    }
                }
            }
        }

        if max_x >= min_x as isize && max_y >= min_y as isize {
            let left = min_x.saturating_sub(2) as u32;
            let top = min_y.saturating_sub(2) as u32;
            let right = ((max_x as usize) + 3).min(width) as u32;
            let bottom = ((max_y as usize) + 3).min(height) as u32;
            boxes.push([left, top, right, bottom]);
        }
    }
    boxes
}

/// Converts dilated alpha mask into the red RGBA overlay used by `detectMask`.
pub fn colorize_detected_mask(rgba: &mut [u8]) {
    for px in rgba.as_chunks_mut::<4>().0 {
        if px[3] >= 16 {
            px[0] = 239;
            px[1] = 68;
            px[2] = 68;
            px[3] = 255;
        } else {
            px[0] = 0;
            px[1] = 0;
            px[2] = 0;
            px[3] = 0;
        }
    }
}

pub fn has_mask_alpha(rgba: &[u8], threshold: u8) -> bool {
    rgba.as_chunks::<4>().0.iter().any(|px| px[3] >= threshold)
}

pub fn paper_fill_margin(box_rect: Rect, enclosed: bool) -> Option<f64> {
    let w = box_rect.right - box_rect.left;
    let h = box_rect.bottom - box_rect.top;
    if w <= 0.0 || h <= 0.0 || w * h > 1_200_000.0 || w.max(h) > 4096.0 {
        return None;
    }
    let mut margin = if enclosed {
        (w.max(h) * 1.5).ceil().min(256.0)
    } else {
        4.0
    };
    while enclosed && margin > 12.0 && (w + 2.0 * margin) * (h + 2.0 * margin) > 1_600_000.0 {
        margin = (margin * 0.75).floor().max(12.0);
    }
    Some(margin)
}

pub fn screentone_sample_box(
    box_rect: Rect,
    panel: Option<Rect>,
    canvas_width: f64,
    canvas_height: f64,
) -> Option<Rect> {
    if box_rect.right - box_rect.left > MODEL_SIDE || box_rect.bottom - box_rect.top > MODEL_SIDE {
        return None;
    }
    let margin = 20.0;
    let mut x = (box_rect.left - margin).max(0.0);
    let mut y = (box_rect.top - margin).max(0.0);
    let mut end_x = (box_rect.right + margin).min(canvas_width);
    let mut end_y = (box_rect.bottom + margin).min(canvas_height);
    if let Some(p) = panel {
        let inset_left = p.left + 2.0;
        let inset_top = p.top + 2.0;
        let inset_right = p.right - 2.0;
        let inset_bottom = p.bottom - 2.0;
        let use_inset = inset_left <= box_rect.left
            && inset_top <= box_rect.top
            && inset_right >= box_rect.right
            && inset_bottom >= box_rect.bottom;
        x = x.max(if use_inset { inset_left } else { p.left });
        y = y.max(if use_inset { inset_top } else { p.top });
        end_x = end_x.min(if use_inset { inset_right } else { p.right });
        end_y = end_y.min(if use_inset { inset_bottom } else { p.bottom });
    }
    let width = end_x - x;
    let height = end_y - y;
    if width < 20.0 || height < 20.0 || width * height > 512.0 * 512.0 {
        return None;
    }
    Some(Rect {
        left: x,
        top: y,
        right: end_x,
        bottom: end_y,
    })
}

pub fn margin_fill_edges(source: Rect, width: f64, height: f64) -> Vec<u8> {
    let box_w = source.right - source.left;
    let box_h = source.bottom - source.top;
    let distances = [
        source.left,
        width - source.right,
        source.top,
        height - source.bottom,
    ];
    let min_dist = distances.iter().copied().fold(f64::INFINITY, f64::min);
    if min_dist > 12.0 || box_w * box_h > 1_200_000.0 || box_w.max(box_h) > 4096.0 {
        return Vec::new();
    }
    distances
        .iter()
        .enumerate()
        .filter_map(|(edge, &d)| if d <= 12.0 { Some(edge as u8) } else { None })
        .collect()
}

pub fn telea_sample_box(box_rect: Rect, canvas_width: f64, canvas_height: f64) -> Option<Rect> {
    let cw = box_rect.right - box_rect.left;
    let ch = box_rect.bottom - box_rect.top;
    if cw <= 0.0 || ch <= 0.0 || cw.min(ch) > 210.0 || cw * ch > 45_000.0 {
        return None;
    }
    let pad = 4.0;
    let left = (box_rect.left - pad).max(0.0);
    let top = (box_rect.top - pad).max(0.0);
    let right = (box_rect.right + pad).min(canvas_width);
    let bottom = (box_rect.bottom + pad).min(canvas_height);
    let w = right - left;
    let h = bottom - top;
    if w < 6.0 || h < 6.0 || w.min(h) > 220.0 {
        return None;
    }
    Some(Rect {
        left,
        top,
        right,
        bottom,
    })
}

pub fn window_sample_box(box_rect: Rect, width: f64, height: f64) -> Rect {
    Rect {
        left: (box_rect.left - 3.0).max(0.0),
        top: (box_rect.top - 3.0).max(0.0),
        right: (box_rect.right + 3.0).min(width),
        bottom: (box_rect.bottom + 3.0).min(height),
    }
}

pub fn plan_inpaint_initial(boxes: &[Rect], keep_screentone: bool) -> InpaintInitialPlan {
    InpaintInitialPlan {
        boxes: split_oversized_mask_boxes(boxes, 420.0, 48.0),
        flat_tolerance: if keep_screentone { 14.0 } else { 24.0 },
    }
}

pub fn plan_inpaint_windows(
    pieces: &[(Rect, Option<Rect>)],
    artwork_regions: &[Rect],
    width: f64,
    height: f64,
    fixed_windows: bool,
    recover_linework: bool,
) -> InpaintWindowsPlan {
    let raw_windows = if fixed_windows {
        redraw_windows(pieces, width, height, true)
    } else {
        wide_context_redraw_windows(pieces, width, height, 192.0)
    };
    let windows = raw_windows
        .into_iter()
        .map(|window| {
            let wide_lettering = artwork_regions.iter().any(|&region| {
                window
                    .pieces
                    .iter()
                    .any(|p| overlaps(region, p.box_rect, 0.0))
            });
            InpaintWindowPlan {
                window,
                inference_margin: if wide_lettering { 10.0 } else { 0.0 },
            }
        })
        .collect();
    let linework_indices = if recover_linework {
        pieces
            .iter()
            .enumerate()
            .filter_map(|(i, &(b, _))| {
                if (b.right - b.left).max(b.bottom - b.top) >= 56.0 {
                    Some(i)
                } else {
                    None
                }
            })
            .collect()
    } else {
        Vec::new()
    };
    InpaintWindowsPlan {
        windows,
        linework_indices,
    }
}

/// Plans 48x48 local screentone tiles over large LaMa pieces intersecting artwork regions.
pub fn local_screentone_tiles(
    mask_rgba: &[u8],
    width: usize,
    height: usize,
    pieces: &[Rect],
    artwork_regions: &[Rect],
) -> Vec<LocalScreentoneTile> {
    if artwork_regions.is_empty() || width == 0 || height == 0 {
        return Vec::new();
    }
    let Some(byte_len) = width.checked_mul(height).and_then(|p| p.checked_mul(4)) else {
        return Vec::new();
    };
    if mask_rgba.len() < byte_len {
        return Vec::new();
    }
    let step = 48.0;
    let mut probes = 0usize;
    let mut tiles = Vec::new();

    for (piece_index, &b) in pieces.iter().enumerate() {
        if (b.right - b.left).max(b.bottom - b.top) < 144.0
            || !artwork_regions.iter().any(|&r| overlaps(r, b, 0.0))
        {
            continue;
        }
        let mut top = b.top;
        while top < b.bottom {
            let mut left = b.left;
            while left < b.right {
                let right = b.right.min(left + step);
                let bottom = b.bottom.min(top + step);
                let y0 = (top.max(0.0) as usize).min(height);
                let y1 = (bottom.max(0.0) as usize).min(height);
                let x0 = (left.max(0.0) as usize).min(width);
                let x1 = (right.max(0.0) as usize).min(width);
                let mut covered = 0usize;
                for y in y0..y1 {
                    let row = y * width;
                    for x in x0..x1 {
                        if mask_rgba[(row + x) * 4 + 3] >= 128 {
                            covered += 1;
                        }
                    }
                }
                if covered >= 16 {
                    probes += 1;
                    if probes > 48 {
                        return tiles;
                    }
                    tiles.push(LocalScreentoneTile {
                        piece_index,
                        box_rect: Rect {
                            left,
                            top,
                            right,
                            bottom,
                        },
                    });
                }
                left += step;
            }
            top += step;
        }
    }
    tiles
}

pub fn plan_koharu_extra_entries(
    raw_boxes: &[Rect],
    existing_sources: &[Rect],
    width: f64,
    height: f64,
) -> Vec<Rect> {
    if width <= 0.0 || height <= 0.0 {
        return Vec::new();
    }
    let extras = split_oversized_mask_boxes(raw_boxes, 420.0, 48.0);
    let mut added = Vec::new();
    for b in extras {
        if added.len() >= 24 {
            break;
        }
        if b.right - b.left < 12.0 || b.bottom - b.top < 12.0 {
            continue;
        }
        let norm = relative_box(b, width, height);
        if !existing_sources
            .iter()
            .any(|&existing| overlaps(existing, norm, 0.0))
        {
            added.push(norm);
        }
    }
    added
}

pub fn tighten_free_text_box(
    index: usize,
    mut tight: Rect,
    others: &[(usize, Rect)],
) -> Option<Rect> {
    for &(j, other) in others {
        if j == index || !overlaps(tight, other, 0.0) {
            continue;
        }
        if other.top <= tight.top && other.bottom < tight.bottom - 12.0 && other.bottom > tight.top
        {
            tight.top = other.bottom + 1.0;
        } else if other.bottom >= tight.bottom
            && other.top > tight.top + 12.0
            && other.top < tight.bottom
        {
            tight.bottom = other.top - 1.0;
        }
    }
    if tight.right > tight.left && tight.bottom > tight.top {
        Some(tight)
    } else {
        None
    }
}

pub fn plan_entry_cleanup(input: &EntryCleanupPlanInput) -> EntryCleanupPlan {
    let span_w = js_round((input.source.right - input.source.left) * input.width);
    let span_h = js_round((input.source.bottom - input.source.top) * input.height);
    let koharu_pad = js_round(span_w.max(span_h) * 0.04).clamp(4.0, 12.0);
    let koharu_box = pixel_box(input.source, input.width, input.height, koharu_pad);
    let koharu_paper_tolerance = if input.keep_screentone { 14.0 } else { 24.0 };

    let dialogue_box = pixel_box(input.source, input.width, input.height, 4.0);
    let live_balloon_eligible = if input.live_tab && input.is_safe_strategy {
        input.balloon.is_some_and(|raw_balloon| {
            let b = pixel_box(raw_balloon, input.width, input.height, 0.0);
            dialogue_box.left >= b.left + 2.0
                && dialogue_box.top >= b.top + 2.0
                && dialogue_box.right <= b.right - 2.0
                && dialogue_box.bottom <= b.bottom - 2.0
        })
    } else {
        false
    };

    let free_text_tight = pixel_box(input.source, input.width, input.height, 0.0);
    let free_text_box = pixel_box(input.source, input.width, input.height, 6.0);
    let printed_padding = if input.is_dialogue {
        0.0
    } else if input.automatic {
        2.0
    } else {
        24.0
    };
    let printed_box = pixel_box(input.source, input.width, input.height, printed_padding);
    let contour_box = pixel_box(input.source, input.width, input.height, 2.0);
    let outline_limit = (MODEL_SIDE / 2.0).min((MODEL_SIDE / 4.0).max(input.width * 0.15));
    let outline_size_eligible = (contour_box.right - contour_box.left) <= outline_limit
        && (contour_box.bottom - contour_box.top) <= outline_limit;
    let outline_redraw_box = pixel_box(input.source, input.width, input.height, 3.0);

    EntryCleanupPlan {
        koharu_box,
        koharu_paper_tolerance,
        dialogue_box,
        live_balloon_eligible,
        free_text_tight,
        free_text_box,
        printed_box,
        contour_box,
        outline_size_eligible,
        outline_redraw_box,
    }
}

pub fn plan_remaining_region(input: &RemainingRegionPlanInput) -> RemainingRegionPlan {
    let scale = input.sx.min(input.sy);
    let span = (input.tight.right - input.tight.left).min(input.tight.bottom - input.tight.top);
    let rim = js_round((span * scale) / 14.0).clamp(3.0, 6.0);
    let padding = if input.discover && input.is_free_text {
        ((rim + 1.0) / scale).ceil()
    } else {
        6.0
    };
    let box_pad = if input.is_polygon {
        0.0
    } else if input.has_segmentation {
        padding
    } else {
        2.0
    };
    let box_rect = pixel_box(input.source, input.width, input.height, box_pad);
    let glyph_rim = if input.discover { rim } else { 4.0 };
    let tolerance = if input.is_free_text {
        4.0
    } else if input.keep_screentone {
        14.0
    } else {
        26.0
    };
    RemainingRegionPlan {
        box_rect,
        glyph_rim,
        tolerance,
    }
}

pub fn plan_model_redraw_windows(
    regions: &[ModelRegionMeta],
    width: f64,
    height: f64,
    fixed_windows: bool,
) -> Vec<RedrawWindowPlan> {
    let pairs: Vec<(Rect, Option<Rect>)> = regions.iter().map(|r| (r.box_rect, r.panel)).collect();
    let windows = if fixed_windows {
        redraw_windows(&pairs, width, height, true)
    } else {
        wide_context_redraw_windows(&pairs, width, height, 192.0)
    };
    windows
        .into_iter()
        .map(|window| {
            let needs_contextual = window.pieces.iter().any(|piece| {
                let r = regions[piece.region_index];
                r.outlined
                    && (r.box_rect.right - r.box_rect.left).max(r.box_rect.bottom - r.box_rect.top)
                        >= 160.0
            });
            if !needs_contextual {
                return window;
            }
            let panel = window.panel_index.and_then(|pi| regions[pi].panel);
            let piece_boxes: Vec<Rect> = window.pieces.iter().map(|p| p.box_rect).collect();
            match contextual_redraw_window(panel, &piece_boxes, width, height) {
                Some(box_rect) => RedrawWindowPlan { box_rect, ..window },
                None => window,
            }
        })
        .collect()
}

pub fn plan_seam_review_candidates(
    windows: &[SeamWindowInput],
    has_budget: bool,
    fixed_windows: bool,
    width: f64,
    height: f64,
) -> Vec<SeamCandidatePlan> {
    if !has_budget || fixed_windows {
        return Vec::new();
    }
    let mut candidates: Vec<SeamCandidatePlan> = windows
        .iter()
        .filter_map(|win| {
            let span = (win.box_rect.right - win.box_rect.left)
                .max(win.box_rect.bottom - win.box_rect.top);
            if span > MODEL_SIDE || win.score < 6.0 {
                return None;
            }
            let wider_box =
                full_redraw_window(win.box_rect, win.panel, &win.piece_boxes, width, height)?;
            Some(SeamCandidatePlan {
                window_index: win.window_index,
                wider_box,
                score: win.score,
            })
        })
        .collect();
    // Reproduce ES2019+ stable descending sort on f64 score (preserving insertion order on ties).
    candidates.sort_by(|a, b| {
        if a.score.is_nan() || b.score.is_nan() {
            Ordering::Equal
        } else {
            b.score.total_cmp(&a.score)
        }
    });
    candidates.truncate(3);
    candidates
}

pub fn should_accept_seam_alternative(alternative_score: f64, score: f64) -> bool {
    alternative_score < score * 0.88
}

pub fn plan_residual_groups(
    entries_outlined_effect: &[bool],
    model_regions: &[(usize, bool)],
    verified_indices: &[usize],
    rejected_indices: &[usize],
) -> ResidualGroupsPlan {
    let mut protected_groups = Vec::new();
    for &(index, outlined) in model_regions {
        if outlined && entries_outlined_effect.get(index).copied().unwrap_or(false) {
            protected_groups.push(index);
        }
    }
    protected_groups.extend_from_slice(verified_indices);
    protected_groups.extend_from_slice(rejected_indices);
    protected_groups.sort_unstable();
    protected_groups.dedup();

    let mut model_groups: Vec<usize> = model_regions.iter().map(|&(idx, _)| idx).collect();
    model_groups.sort_unstable();
    model_groups.dedup();

    ResidualGroupsPlan {
        protected_groups,
        model_groups,
    }
}

pub fn plan_residual_item(input: &ResidualItemInput) -> ResidualItemPlan {
    let tolerance = if input.is_free_text {
        4.0
    } else if input.keep_screentone {
        14.0
    } else {
        26.0
    };
    let window = if input.needs_window {
        let mut list = if input.fixed_windows {
            redraw_windows(
                &[(input.box_rect, input.panel)],
                input.width,
                input.height,
                false,
            )
        } else {
            compact_redraw_windows(&[(input.box_rect, input.panel)], input.width, input.height)
        };
        list.drain(..).next()
    } else {
        None
    };
    ResidualItemPlan { tolerance, window }
}

pub fn should_accept_residual_repair(improved: bool, before_seam: f64, after_seam: f64) -> bool {
    improved && after_seam <= before_seam + 1.5
}

pub fn finalize_skipped_indices(skipped: &[usize]) -> Vec<usize> {
    let mut out = skipped.to_vec();
    out.sort_unstable();
    out.dedup();
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(left: f64, top: f64, right: f64, bottom: f64) -> Rect {
        Rect {
            left,
            top,
            right,
            bottom,
        }
    }

    #[test]
    fn feather_mask_alpha_preserves_solid_core_and_softens_boundary() {
        let w = 9;
        let h = 9;
        let mut src = vec![0u8; w * h * 4];
        for y in 2..=6 {
            for x in 2..=6 {
                src[(y * w + x) * 4 + 3] = 255;
            }
        }
        let feathered = feather_mask_alpha(&src, w, h, 1.0);
        assert_eq!(feathered[(4 * w + 4) * 4 + 3], 255);
        assert_eq!(feathered[3], 0);
        let edge_alpha = feathered[(2 * w + 4) * 4 + 3];
        assert!(edge_alpha > 0 && edge_alpha < 255);
        assert_eq!(edge_alpha, 170);
    }

    #[test]
    fn split_oversized_mask_boxes_subdivides_with_overlap() {
        let boxes = split_oversized_mask_boxes(&[rect(0.0, 10.0, 900.0, 210.0)], 420.0, 48.0);
        assert!(boxes.len() >= 3);
        for b in &boxes {
            assert!(b.right - b.left <= 420.0);
            assert!(b.bottom - b.top <= 420.0);
        }
        assert_eq!(boxes[0].left, 0.0);
        assert_eq!(boxes.last().unwrap().right, 900.0);

        // Matches restore.test.cts oversized selection case: 1020x522 splits into 3x2 = 6 tiles
        let big = split_oversized_mask_boxes(&[rect(30.0, 8.0, 1050.0, 530.0)], 420.0, 48.0);
        assert_eq!(big.len(), 6);
        assert_eq!(big[0].right - big[1].left, 48.0);
    }

    #[test]
    fn extract_mask_regions_groups_adjacent_cells_with_padding() {
        let w = 80;
        let h = 80;
        let mut rgba = vec![0u8; w * h * 4];
        for y in 10..=14 {
            for x in 10..=14 {
                let i = (y * w + x) * 4;
                rgba[i] = 255;
                rgba[i + 3] = 255;
            }
        }
        for y in 55..=60 {
            for x in 55..=62 {
                let i = (y * w + x) * 4;
                rgba[i] = 255;
                rgba[i + 3] = 255;
            }
        }
        let boxes = extract_mask_regions(&rgba, w, h, 16.0);
        assert_eq!(boxes, vec![[8, 8, 17, 17], [53, 53, 65, 63]]);
    }

    #[test]
    fn paper_screentone_margin_and_telea_bounds_match_contract() {
        assert_eq!(
            paper_fill_margin(rect(0.0, 0.0, 100.0, 80.0), false),
            Some(4.0)
        );
        assert_eq!(
            paper_fill_margin(rect(0.0, 0.0, 100.0, 80.0), true),
            Some(150.0)
        );
        assert_eq!(paper_fill_margin(rect(0.0, 0.0, 0.0, 80.0), false), None);

        let panel = rect(20.0, 20.0, 150.0, 150.0);
        assert_eq!(
            screentone_sample_box(rect(40.0, 40.0, 80.0, 80.0), Some(panel), 500.0, 500.0),
            Some(rect(22.0, 22.0, 100.0, 100.0))
        );
        assert_eq!(
            screentone_sample_box(rect(0.0, 0.0, 15.0, 15.0), None, 25.0, 25.0),
            Some(rect(0.0, 0.0, 25.0, 25.0))
        );
        assert_eq!(
            screentone_sample_box(rect(0.0, 0.0, 10.0, 10.0), None, 18.0, 18.0),
            None
        );

        assert_eq!(
            margin_fill_edges(rect(5.0, 20.0, 100.0, 100.0), 400.0, 400.0),
            vec![0]
        );
        assert_eq!(
            margin_fill_edges(rect(50.0, 50.0, 100.0, 100.0), 400.0, 400.0),
            Vec::<u8>::new()
        );

        assert_eq!(
            telea_sample_box(rect(10.0, 10.0, 60.0, 60.0), 200.0, 200.0),
            Some(rect(6.0, 6.0, 64.0, 64.0))
        );
        assert_eq!(
            telea_sample_box(rect(0.0, 0.0, 220.0, 220.0), 500.0, 500.0),
            None
        );
    }

    #[test]
    fn model_windows_upgrade_large_outlined_and_seam_review_picks_top_3() {
        let regions = vec![ModelRegionMeta {
            box_rect: rect(850.0, 650.0, 950.0, 1030.0),
            panel: Some(rect(100.0, 600.0, 1100.0, 1500.0)),
            outlined: true,
        }];
        let plans = plan_model_redraw_windows(&regions, 1411.0, 2000.0, false);
        assert_eq!(plans.len(), 1);
        assert!(plans[0].box_rect.right - plans[0].box_rect.left >= 768.0);

        let seam_inputs = vec![
            SeamWindowInput {
                window_index: 0,
                box_rect: rect(100.0, 100.0, 388.0, 388.0),
                panel: None,
                piece_boxes: vec![rect(200.0, 200.0, 250.0, 250.0)],
                score: 7.0,
            },
            SeamWindowInput {
                window_index: 1,
                box_rect: rect(400.0, 100.0, 688.0, 388.0),
                panel: None,
                piece_boxes: vec![rect(500.0, 200.0, 550.0, 250.0)],
                score: 12.0,
            },
            SeamWindowInput {
                window_index: 2,
                box_rect: rect(100.0, 400.0, 388.0, 688.0),
                panel: None,
                piece_boxes: vec![rect(200.0, 500.0, 250.0, 550.0)],
                score: 5.5,
            },
            SeamWindowInput {
                window_index: 3,
                box_rect: rect(400.0, 400.0, 688.0, 688.0),
                panel: None,
                piece_boxes: vec![rect(500.0, 500.0, 550.0, 550.0)],
                score: 9.0,
            },
            SeamWindowInput {
                window_index: 4,
                box_rect: rect(700.0, 400.0, 988.0, 688.0),
                panel: None,
                piece_boxes: vec![rect(800.0, 500.0, 850.0, 550.0)],
                score: 8.0,
            },
        ];
        let picked = plan_seam_review_candidates(&seam_inputs, true, false, 1200.0, 1200.0);
        assert_eq!(picked.len(), 3);
        assert_eq!(picked[0].window_index, 1);
        assert_eq!(picked[1].window_index, 3);
        assert_eq!(picked[2].window_index, 4);
        assert!(should_accept_seam_alternative(8.7, 10.0));
        assert!(!should_accept_seam_alternative(8.8, 10.0));
    }

    #[test]
    fn koharu_extra_entries_and_local_screentone_tiles_work() {
        let extras = plan_koharu_extra_entries(
            &[
                rect(0.0, 0.0, 5.0, 5.0),
                rect(10.0, 10.0, 50.0, 50.0),
                rect(100.0, 100.0, 140.0, 140.0),
            ],
            &[rect(0.05, 0.05, 0.30, 0.30)],
            200.0,
            200.0,
        );
        assert_eq!(extras, vec![rect(0.5, 0.5, 0.7, 0.7)]);

        let w = 200;
        let h = 200;
        let mut mask = vec![0u8; w * h * 4];
        for y in 20..40 {
            for x in 20..40 {
                mask[(y * w + x) * 4 + 3] = 255;
            }
        }
        let tiles = local_screentone_tiles(
            &mask,
            w,
            h,
            &[rect(0.0, 0.0, 150.0, 150.0)],
            &[rect(10.0, 10.0, 60.0, 60.0)],
        );
        assert_eq!(tiles.len(), 1);
        assert_eq!(tiles[0].piece_index, 0);
        assert_eq!(tiles[0].box_rect, rect(0.0, 0.0, 48.0, 48.0));
    }

    #[test]
    fn entry_remaining_residual_and_colorize_planners_work() {
        let entry_plan = plan_entry_cleanup(&EntryCleanupPlanInput {
            source: rect(0.1, 0.2, 0.3, 0.4),
            balloon: Some(rect(0.08, 0.18, 0.32, 0.42)),
            is_dialogue: true,
            is_safe_strategy: true,
            live_tab: true,
            keep_screentone: true,
            automatic: true,
            width: 1000.0,
            height: 1200.0,
        });
        assert!(entry_plan.live_balloon_eligible);
        assert_eq!(entry_plan.koharu_paper_tolerance, 14.0);
        assert_eq!(entry_plan.dialogue_box, rect(96.0, 236.0, 304.0, 484.0));
        assert!(!entry_plan.outline_size_eligible);
        let small_outline = plan_entry_cleanup(&EntryCleanupPlanInput {
            source: rect(0.1, 0.1, 0.15, 0.15),
            balloon: None,
            is_dialogue: false,
            is_safe_strategy: true,
            live_tab: false,
            keep_screentone: true,
            automatic: true,
            width: 1000.0,
            height: 1200.0,
        });
        assert!(small_outline.outline_size_eligible);

        assert_eq!(
            tighten_free_text_box(
                0,
                rect(100.0, 100.0, 200.0, 200.0),
                &[(1, rect(110.0, 90.0, 190.0, 130.0))],
            ),
            Some(rect(100.0, 131.0, 200.0, 200.0))
        );

        let rem = plan_remaining_region(&RemainingRegionPlanInput {
            source: rect(0.1, 0.2, 0.3, 0.4),
            tight: rect(100.0, 240.0, 300.0, 480.0),
            sx: 0.5,
            sy: 0.5,
            has_segmentation: true,
            discover: true,
            is_free_text: true,
            is_polygon: false,
            keep_screentone: true,
            width: 1000.0,
            height: 1200.0,
        });
        assert_eq!(rem.glyph_rim, 6.0);
        assert_eq!(rem.tolerance, 4.0);
        assert_eq!(rem.box_rect, rect(86.0, 226.0, 314.0, 494.0));

        let init = plan_inpaint_initial(&[rect(0.0, 0.0, 100.0, 100.0)], false);
        assert_eq!(init.flat_tolerance, 24.0);
        assert_eq!(init.boxes.len(), 1);

        let win_plan = plan_inpaint_windows(
            &[(rect(10.0, 10.0, 80.0, 80.0), None)],
            &[rect(20.0, 20.0, 50.0, 50.0)],
            400.0,
            400.0,
            false,
            true,
        );
        assert_eq!(win_plan.windows.len(), 1);
        assert_eq!(win_plan.windows[0].inference_margin, 10.0);
        assert_eq!(win_plan.linework_indices, vec![0]);

        let groups = plan_residual_groups(&[false, true], &[(1, true), (0, false)], &[3], &[4]);
        assert_eq!(groups.protected_groups, vec![1, 3, 4]);
        assert_eq!(groups.model_groups, vec![0, 1]);

        let res_item = plan_residual_item(&ResidualItemInput {
            box_rect: rect(20.0, 20.0, 80.0, 80.0),
            panel: None,
            is_free_text: false,
            keep_screentone: false,
            fixed_windows: false,
            needs_window: true,
            width: 400.0,
            height: 400.0,
        });
        assert_eq!(res_item.tolerance, 26.0);
        assert!(res_item.window.is_some());
        assert!(should_accept_residual_repair(true, 4.0, 5.5));
        assert!(!should_accept_residual_repair(true, 4.0, 5.6));
        assert_eq!(finalize_skipped_indices(&[5, 2, 5, 1]), vec![1, 2, 5]);

        let mut rgba = vec![0, 0, 0, 15, 10, 20, 30, 16];
        assert!(has_mask_alpha(&rgba, 16));
        assert!(!has_mask_alpha(&rgba, 17));
        colorize_detected_mask(&mut rgba);
        assert_eq!(rgba, vec![0, 0, 0, 0, 239, 68, 68, 255]);
        assert_eq!(
            window_sample_box(rect(1.0, 2.0, 10.0, 12.0), 11.0, 20.0),
            rect(0.0, 0.0, 11.0, 15.0)
        );
    }
}
