//! Distinguish caption boxes, speech balloons and thought clouds for lettering.

use std::f64::consts::TAU;

// Clipping a round balloon at a panel corner can make it fill nearly its whole
// bounding box. Two joined captions can fill very little of theirs. Instead,
// follow the four outside edges, ignoring letters left inside the other lobe.
fn straight_sides(pixels: &[usize], stride: usize, [left, top, right, bottom]: [usize; 4]) -> bool {
    let mut rows = vec![[right, left]; bottom - top + 1];
    let mut columns = vec![[bottom, top]; right - left + 1];
    for &pixel in pixels {
        let (x, y) = (pixel % stride, pixel / stride);
        let row = &mut rows[y - top];
        row[0] = row[0].min(x);
        row[1] = row[1].max(x);
        let column = &mut columns[x - left];
        column[0] = column[0].min(y);
        column[1] = column[1].max(y);
    }
    // Most spans of a sixth of a side should be straight. A span can cross
    // the step between two captions, so not all of them have to pass.
    [rows, columns].iter().all(|edges| {
        let span = (edges.len() / 6).max(4);
        (0..2).all(|side| {
            let windows = edges.windows(span);
            let count = windows.len();
            let straight = windows
                .filter(|window| {
                    // Allow up to about four degrees of scan skew plus one pixel
                    // of rounding. Check distance from the chord, not the axis:
                    // merely widening a horizontal band would admit curved edges.
                    let run = (span - 1) as f64;
                    let start = window[0][side] as f64;
                    let rise = window[span - 1][side] as f64 - start;
                    rise.abs() <= 1.0 + run * 0.07
                        && window.iter().enumerate().all(|(i, point)| {
                            let offset = point[side] as f64 - start;
                            (offset * run - rise * i as f64).abs() <= run
                        })
                })
                .count();
            straight * 2 > count
        })
    })
}

/// Infer the lettering role from a closed outline around the source text.
/// An open or implausibly large region is not evidence for a caption.
pub fn balloon_role(
    rgba: &[u8],
    width: usize,
    height: usize,
    [x1, y1, x2, y2]: [usize; 4],
) -> Option<&'static str> {
    if x1 >= x2
        || y1 >= y2
        || x2 > width
        || y2 > height
        || width.checked_mul(height)?.checked_mul(4)? != rgba.len()
    {
        return None;
    }
    let margin = 2 * (x2 - x1).max(y2 - y1);
    let left = x1.saturating_sub(margin);
    let top = y1.saturating_sub(margin);
    let right = (x2 + margin).min(width);
    let bottom = (y2 + margin).min(height);
    let step = (right - left).max(bottom - top).div_ceil(320).max(1);
    let w = (right - left).div_ceil(step);
    let h = (bottom - top).div_ceil(step);
    if w < 5 || h < 5 {
        return None;
    }
    let mut mask = vec![false; w * h];
    for y in 0..h {
        for x in 0..w {
            let px = left + x * step;
            let py = top + y * step;
            let p = 4 * (py * width + px);
            let text = (x1..x2).contains(&px) && (y1..y2).contains(&py);
            mask[y * w + x] = !text
                && rgba[p + 3] >= 128
                && 3 * u16::from(rgba[p]) + 6 * u16::from(rgba[p + 1]) + u16::from(rgba[p + 2])
                    < 1900;
        }
    }
    // Close small gaps in scanned outlines, then flood the interior from the OCR box.
    let mut barrier = mask.clone();
    for y in 1..h - 1 {
        for x in 1..w - 1 {
            let i = y * w + x;
            barrier[i] |= (mask[i - 1] && mask[i + 1]) || (mask[i - w] && mask[i + w]);
        }
    }
    let cx = ((x1 + x2) / 2 - left) / step;
    let cy = ((y1 + y2) / 2 - top) / step;
    let seed = cy * w + cx;
    if barrier[seed] {
        return None;
    }
    let mut inside = vec![false; w * h];
    inside[seed] = true;
    let mut queue = vec![seed];
    let mut bounds = [cx, cy, cx, cy];
    let mut next = 0;
    while let Some(&pixel) = queue.get(next) {
        next += 1;
        let x = pixel % w;
        let y = pixel / w;
        if x == 0 || y == 0 || x + 1 == w || y + 1 == h {
            return None;
        }
        bounds = [
            bounds[0].min(x),
            bounds[1].min(y),
            bounds[2].max(x),
            bounds[3].max(y),
        ];
        for neighbor in [pixel - 1, pixel + 1, pixel - w, pixel + w] {
            if !barrier[neighbor] && !inside[neighbor] {
                inside[neighbor] = true;
                queue.push(neighbor);
            }
        }
    }
    let frame_w = bounds[2] + 1 - bounds[0];
    let frame_h = bounds[3] + 1 - bounds[1];
    let text_area = ((x2 - x1) * (y2 - y1)) as f64 / (step * step) as f64;
    let area = queue.len() as f64;
    if area <= text_area * 1.15 || area > text_area * 25.0 {
        return None;
    }
    if straight_sides(&queue, w, bounds) {
        return Some("square");
    }
    // Count the repeated inward scallops that distinguish a cloud from a smooth ellipse.
    let mut radii = [0.0; 72];
    for (i, radius) in radii.iter_mut().enumerate() {
        let (dy, dx) = (TAU * i as f64 / 72.0).sin_cos();
        for distance in 1..w.max(h) {
            let x = (cx as f64 + dx * distance as f64).round() as usize;
            let y = (cy as f64 + dy * distance as f64).round() as usize;
            if x >= w || y >= h || !inside[y * w + x] {
                break;
            }
            *radius = distance as f64;
        }
    }
    let mut dents = 0;
    let mut last = None;
    let threshold = (frame_w.min(frame_h) as f64 * 0.025).max(2.0);
    for (i, r) in radii.into_iter().enumerate() {
        let before = radii[(i + 68) % 72];
        let after = radii[(i + 4) % 72];
        if before.min(after) - r > threshold && last.is_none_or(|index| i - index >= 5) {
            dents += 1;
            last = Some(i);
        }
    }
    Some(if dents >= 4 { "thought" } else { "normal" })
}
