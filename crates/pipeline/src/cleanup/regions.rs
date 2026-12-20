//! Turning a cleanup mask into the boxes LaMa redraws, and softening the
//! mask's edge before the redrawn patch is blended back.
//!
//! These were `extractMaskRegions`, `splitOversizedMaskBoxes` and
//! `featherMaskAlpha` in `frontend/local-typeset/cleanup.ts`. They keep the
//! old order of boxes and JavaScript rounding.

use super::alpha;
use super::js_round;
use super::windows::Rect;

/// Groups masked pixels into boxes. The mask is cut into square cells of
/// `cell_size` px (rounded, 4 to 64); cells with any nonzero alpha that touch,
/// diagonals included, form one box around their masked pixels, padded by
/// 2 px and kept on the page. Boxes come in the order of each group's first
/// cell, row by row.
pub fn mask_regions(mask: &[u8], width: usize, height: usize, cell_size: f64) -> Vec<Rect> {
    if width == 0 || height == 0 || mask.len() < width * height * 4 {
        return Vec::new();
    }
    let step = js_round(cell_size).clamp(4.0, 64.0);
    let step = if step.is_nan() { 4 } else { step as usize };
    let cols = width.div_ceil(step);
    let rows = height.div_ceil(step);
    let cells = cols * rows;
    let mut active = vec![false; cells];
    let mut min_x = vec![width; cells];
    let mut min_y = vec![height; cells];
    let mut max_x = vec![0usize; cells];
    let mut max_y = vec![0usize; cells];

    for y in 0..height {
        let row = (y / step) * cols;
        for x in 0..width {
            if mask[(y * width + x) * 4 + 3] == 0 {
                continue;
            }
            let cell = row + x / step;
            if !active[cell] {
                active[cell] = true;
                max_x[cell] = x;
                max_y[cell] = y;
            }
            min_x[cell] = min_x[cell].min(x);
            min_y[cell] = min_y[cell].min(y);
            max_x[cell] = max_x[cell].max(x);
            max_y[cell] = max_y[cell].max(y);
        }
    }

    let mut visited = vec![false; cells];
    let mut queue = Vec::new();
    let mut boxes = Vec::new();
    for start in 0..cells {
        if !active[start] || visited[start] {
            continue;
        }
        visited[start] = true;
        queue.clear();
        queue.push(start);
        let (mut x0, mut y0, mut x1, mut y1) = (width, height, 0, 0);
        let mut q = 0;
        while q < queue.len() {
            let cell = queue[q];
            q += 1;
            x0 = x0.min(min_x[cell]);
            y0 = y0.min(min_y[cell]);
            x1 = x1.max(max_x[cell]);
            y1 = y1.max(max_y[cell]);
            let (r, c) = (cell / cols, cell % cols);
            for nr in r.saturating_sub(1)..=(r + 1).min(rows - 1) {
                for nc in c.saturating_sub(1)..=(c + 1).min(cols - 1) {
                    let next = nr * cols + nc;
                    if active[next] && !visited[next] {
                        visited[next] = true;
                        queue.push(next);
                    }
                }
            }
        }
        boxes.push(Rect::new(
            x0.saturating_sub(2) as f64,
            y0.saturating_sub(2) as f64,
            (x1 + 3).min(width) as f64,
            (y1 + 3).min(height) as f64,
        ));
    }
    boxes
}

/// Spans along one side: the whole side when it fits in `limit`, otherwise
/// windows of `limit` px every `stride` px, the last one ending at `end`.
fn spans(start: f64, end: f64, limit: f64, stride: f64) -> Vec<(f64, f64)> {
    if end - start <= limit {
        return vec![(start, end)];
    }
    let mut out = Vec::new();
    let mut at = start;
    while at < end {
        let to = end.min(at + limit);
        let from = if to == end { start.max(to - limit) } else { at };
        out.push((from, to));
        if to >= end {
            break;
        }
        at += stride;
    }
    out
}

/// Splits boxes wider or taller than `max_span` px (rounded, at least 128)
/// into a grid of overlapping tiles, so large effects and wide captions are
/// redrawn near their own resolution. Tiles overlap by `overlap` px (rounded,
/// at most a third of the span) and step at least 64 px. Rows come first,
/// then columns; boxes that fit are kept as they are.
pub fn split_oversized(boxes: &[Rect], max_span: f64, overlap: f64) -> Vec<Rect> {
    let limit = js_round(max_span).max(128.0);
    let overlap = js_round(overlap).min((limit / 3.0).floor()).max(0.0);
    let stride = (limit - overlap).max(64.0);
    let mut out = Vec::new();
    for &rect in boxes {
        if rect.right - rect.left <= limit && rect.bottom - rect.top <= limit {
            out.push(rect);
            continue;
        }
        let columns = spans(rect.left, rect.right, limit, stride);
        for (top, bottom) in spans(rect.top, rect.bottom, limit, stride) {
            out.extend(
                columns
                    .iter()
                    .map(|&(left, right)| Rect::new(left, top, right, bottom)),
            );
        }
    }
    out
}

/// Softens the mask's edge: each alpha becomes the mean of the
/// `(2r + 1)²` square around it, with pixels past the border repeating the
/// edge. `radius` is rounded and kept to 1..=4. Pixels deep inside the mask
/// (all 255 around) or well outside it (all 0 around) are left alone, as
/// are the colour channels.
pub fn feather(rgba: &[u8], width: usize, height: usize, radius: f64) -> Vec<u8> {
    let mut out = rgba.to_vec();
    if width == 0 || height == 0 || rgba.len() < width * height * 4 {
        return out;
    }
    // The old code went wrong on NaN; a missing radius means the default.
    let r = js_round(radius).clamp(1.0, 4.0);
    let r = if r.is_nan() { 1 } else { r as usize };
    let alpha = |x: usize, y: usize| rgba[(y * width + x) * 4 + 3];
    let kernel = ((2 * r + 1) * (2 * r + 1)) as f64;
    for y in 0..height {
        let (y0, y1) = (y.saturating_sub(r), (y + r).min(height - 1));
        for x in 0..width {
            let (x0, x1) = (x.saturating_sub(r), (x + r).min(width - 1));
            let center = alpha(x, y);
            let near = || (y0..=y1).flat_map(|ky| (x0..=x1).map(move |kx| (kx, ky)));
            if center == 255 && near().all(|(kx, ky)| alpha(kx, ky) == 255) {
                continue;
            }
            if center == 0 && near().all(|(kx, ky)| alpha(kx, ky) == 0) {
                continue;
            }
            let mut sum = 0u32;
            for ky in y as isize - r as isize..=(y + r) as isize {
                let sy = ky.clamp(0, height as isize - 1) as usize;
                for kx in x as isize - r as isize..=(x + r) as isize {
                    let sx = kx.clamp(0, width as isize - 1) as usize;
                    sum += u32::from(alpha(sx, sy));
                }
            }
            out[(y * width + x) * 4 + 3] =
                js_round(f64::from(sum) / kernel).clamp(0.0, 255.0) as u8;
        }
    }
    out
}

/// Bounds `[x0, y0, x1, y1)` of pixels with any alpha.
pub fn ink_bounds(mask: &[u8], width: usize, height: usize) -> Option<[usize; 4]> {
    let (mut x0, mut y0, mut x1, mut y1) = (width, height, 0, 0);
    let mut any = false;
    for y in 0..height {
        for x in 0..width {
            if mask[(y * width + x) * 4 + 3] == 0 {
                continue;
            }
            any = true;
            x0 = x0.min(x);
            y0 = y0.min(y);
            x1 = x1.max(x + 1);
            y1 = y1.max(y + 1);
        }
    }
    any.then_some([x0, y0, x1, y1])
}

/// The mask shown to the user: pixels with alpha 16 or more become opaque
/// red (239, 68, 68), the rest transparent.
pub fn selection(mask: &[u8]) -> Vec<u8> {
    mask.as_chunks::<4>()
        .0
        .iter()
        .flat_map(|px| {
            if px[3] >= 16 {
                [239, 68, 68, 255]
            } else {
                [0; 4]
            }
        })
        .collect()
}

/// The user's selection grown or shrunk by `radius` pixels; None when nothing
/// is selected.
pub fn resize_selection(
    mask: &[u8],
    width: usize,
    height: usize,
    radius: f64,
    grow: bool,
) -> Option<Vec<u8>> {
    if mask.as_chunks::<4>().0.iter().all(|px| px[3] == 0) {
        return None;
    }
    let resize = if grow { alpha::dilate } else { alpha::erode };
    Some(selection(&resize(mask, width, height, radius)))
}

/// Squares of 48 px inside large LaMa pieces that overlap drawn artwork,
/// where at least 16 mask pixels (alpha 128 or more) fall, for restoring
/// screentone locally; at most 48, row by row in each piece, each with the
/// index of its piece. A piece counts as large from 144 px on its longer side.
pub fn tone_probes(
    mask: &[u8],
    width: usize,
    pieces: &[Rect],
    artwork: &[Rect],
) -> Vec<(usize, Rect)> {
    const STEP: f64 = 48.0;
    let mut probes = Vec::new();
    for (index, &piece) in pieces.iter().enumerate() {
        if (piece.right - piece.left).max(piece.bottom - piece.top) < 144.0
            || !artwork.iter().any(|&a| a.overlaps(piece, 0.0))
        {
            continue;
        }
        let mut top = piece.top;
        while top < piece.bottom {
            let mut left = piece.left;
            while left < piece.right {
                let right = piece.right.min(left + STEP);
                let bottom = piece.bottom.min(top + STEP);
                let mut covered = 0;
                for y in top as usize..bottom as usize {
                    for x in left as usize..right as usize {
                        if mask[(y * width + x) * 4 + 3] >= 128 {
                            covered += 1;
                        }
                    }
                }
                if covered >= 16 {
                    if probes.len() == 48 {
                        return probes;
                    }
                    probes.push((index, Rect::new(left, top, right, bottom)));
                }
                left += STEP;
            }
            top += STEP;
        }
    }
    probes
}

/// A free-text box with the parts that other kept text boxes cover above
/// or below it cut off (when more than 12 px of it stays). `others` are the
/// detected boxes with whether each was rejected; `index` is this box's.
/// None when nothing is left.
pub fn trim_free_text(mut tight: Rect, others: &[(Rect, bool)], index: usize) -> Option<Rect> {
    for (j, &(other, rejected)) in others.iter().enumerate() {
        if j == index || rejected || !tight.overlaps(other, 0.0) {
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
    (tight.right > tight.left && tight.bottom > tight.top).then_some(tight)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn paint(
        mask: &mut [u8],
        width: usize,
        xs: std::ops::RangeInclusive<usize>,
        ys: std::ops::RangeInclusive<usize>,
    ) {
        for y in ys {
            for x in xs.clone() {
                mask[(y * width + x) * 4] = 255;
                mask[(y * width + x) * 4 + 3] = 255;
            }
        }
    }

    #[test]
    fn faint_pixels_count_as_a_selection_and_are_drawn_from_alpha_16() {
        let mut mask = vec![0u8; 3 * 4];
        assert_eq!(resize_selection(&mask, 3, 1, 1.0, true), None);
        mask[7] = 15;
        assert_eq!(resize_selection(&mask, 3, 1, 0.0, true), Some(vec![0; 12]));
        mask[7] = 16;
        let red = [239, 68, 68, 255];
        assert_eq!(
            resize_selection(&mask, 3, 1, 1.0, true),
            Some([red; 3].concat())
        );
    }

    #[test]
    fn adjacent_cells_become_padded_boxes() {
        let (w, h) = (80, 80);
        let mut mask = vec![0u8; w * h * 4];
        paint(&mut mask, w, 10..=14, 10..=14);
        paint(&mut mask, w, 55..=62, 55..=60);
        assert_eq!(
            mask_regions(&mask, w, h, 16.0),
            vec![
                Rect::new(8.0, 8.0, 17.0, 17.0),
                Rect::new(53.0, 53.0, 65.0, 63.0)
            ]
        );
    }

    #[test]
    fn regions_use_any_nonzero_alpha_and_stay_on_the_page() {
        let (w, h) = (80, 20);
        let mut mask = vec![0u8; w * h * 4];
        mask[..4].copy_from_slice(&[255, 255, 255, 0]);
        assert!(mask_regions(&mask, w, h, 16.0).is_empty());
        mask[3] = 1;
        mask[7] = 255;
        let last = mask.len() - 1;
        mask[last] = 255;
        assert_eq!(
            mask_regions(&mask, w, h, 16.0),
            vec![
                Rect::new(0.0, 0.0, 4.0, 3.0),
                Rect::new(77.0, 17.0, 80.0, 20.0)
            ]
        );
    }

    #[test]
    fn wide_boxes_split_into_overlapping_tiles() {
        let tiles = split_oversized(&[Rect::new(0.0, 10.0, 900.0, 210.0)], 420.0, 48.0);
        assert!(tiles.len() >= 3);
        assert!(
            tiles
                .iter()
                .all(|t| t.right - t.left <= 420.0 && t.bottom - t.top <= 420.0)
        );
        assert_eq!(tiles[0].left, 0.0);
        assert_eq!(tiles.last().unwrap().right, 900.0);

        let tiles = split_oversized(&[Rect::new(30.0, 8.0, 1050.0, 530.0)], 420.0, 48.0);
        assert_eq!(tiles.len(), 6);
        assert_eq!(tiles[0].right - tiles[1].left, 48.0);
    }

    #[test]
    fn free_text_gives_way_to_boxes_above_and_below() {
        let tight = Rect::new(0.0, 0.0, 100.0, 100.0);
        let others = [
            (tight, false),
            (Rect::new(10.0, -10.0, 50.0, 30.0), false),
            (Rect::new(10.0, 70.0, 50.0, 140.0), false),
            (Rect::new(10.0, 40.0, 50.0, 60.0), true),
        ];
        assert_eq!(
            trim_free_text(tight, &others, 0),
            Some(Rect::new(0.0, 31.0, 100.0, 69.0))
        );
    }

    #[test]
    fn feather_keeps_the_core_and_softens_the_edge() {
        let (w, h) = (9, 9);
        let mut mask = vec![0u8; w * h * 4];
        for y in 2..=6 {
            for x in 2..=6 {
                mask[(y * w + x) * 4 + 3] = 255;
            }
        }
        let out = feather(&mask, w, h, 1.0);
        assert_eq!(out[(4 * w + 4) * 4 + 3], 255);
        assert_eq!(out[3], 0);
        let edge = out[(2 * w + 4) * 4 + 3];
        assert!(edge > 0 && edge < 255);
    }
}
