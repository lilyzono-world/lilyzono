use super::Rect;
use std::cell::RefCell;

/// Reject a thin detection when its dark marks share a narrow band with a
/// line entering from outside the box. Text beside a line can still be kept
/// when it occupies a distinct band.
#[unsafe(no_mangle)]
pub extern "C" fn effect_is_line(
    width: usize,
    height: usize,
    start: usize,
    end: usize,
    vertical: bool,
) -> bool {
    let (length, thickness) = if vertical {
        (height, width)
    } else {
        (width, height)
    };
    if !(6..=64).contains(&thickness)
        || start >= end
        || end > length
        || (end - start) < thickness * 3
    {
        return false;
    }
    super::imaging::with_rgba(|pixels| {
        if pixels.len() != width.saturating_mul(height).saturating_mul(4) {
            return false;
        }
        let dark = |along, across| {
            let i = if vertical {
                along * width + across
            } else {
                across * width + along
            };
            pixels[i * 4..i * 4 + 3].iter().all(|&value| value < 137)
        };
        let rows: Vec<usize> = (0..thickness)
            .map(|across| (start..end).filter(|&along| dark(along, across)).count())
            .collect();
        let total: usize = rows.iter().sum();
        let band = (thickness / 2).min(12);
        let margin = ((end - start) / 5).max(8);
        total >= 8
            && rows.windows(band).enumerate().any(|(top, rows)| {
                if rows.iter().sum::<usize>() * 100 < total * 92 {
                    return false;
                }
                let coverage = |range: std::ops::Range<usize>| {
                    range
                        .filter(|&along| (top..top + band).any(|across| dark(along, across)))
                        .count()
                };
                (start >= margin
                    && coverage(start - margin..start) * 5 >= margin * 4
                    && coverage(start..start + margin) * 3 >= margin * 2)
                    || (length - end >= margin
                        && coverage(end..end + margin) * 5 >= margin * 4
                        && coverage(end - margin..end) * 3 >= margin * 2)
            })
    })
}

/// A ruled strip of uniform tone can look like one long sound effect.
/// Verify both rails, then average over the print pattern to look for ink
/// in the interior. Real lettering interrupts that tone.
#[unsafe(no_mangle)]
pub extern "C" fn effect_is_ruled_tone(
    width: usize,
    height: usize,
    short_start: usize,
    short_end: usize,
    long_start: usize,
    long_end: usize,
    vertical: bool,
) -> bool {
    let (thickness, length) = if vertical {
        (width, height)
    } else {
        (height, width)
    };
    if short_start >= short_end
        || short_end > thickness
        || long_start >= long_end
        || long_end > length
    {
        return false;
    }
    let short = short_end - short_start;
    let long = long_end - long_start;
    if short < 20 || long < short * 2 {
        return false;
    }
    super::imaging::with_rgba(|pixels| {
        if pixels.len() != width.saturating_mul(height).saturating_mul(4) {
            return false;
        }
        let tone = |across, along| {
            let i = 4 * if vertical {
                along * width + across
            } else {
                across * width + along
            };
            (u32::from(pixels[i]) * 2 + u32::from(pixels[i + 1]) * 5 + u32::from(pixels[i + 2])) / 8
        };
        let trim = (long / 12).clamp(4, 16);
        let (top, bottom) = (long_start + trim, long_end - trim);
        let side =
            |x| (top..bottom).filter(|&y| tone(x, y) < 95).count() * 10 >= (bottom - top) * 9;
        let drift = (short / 6).clamp(3, 12);
        let left = (short_start.saturating_sub(drift)..short_start + drift)
            .rev()
            .find(|&x| side(x));
        let right = (short_end - drift..(short_end + drift).min(thickness)).find(|&x| side(x));
        let (Some(left), Some(right)) = (left, right) else {
            return false;
        };
        if right - left < short * 2 / 3 {
            return false;
        }
        let mut lightest = 0;
        let mut darkest = u32::MAX;
        for y in top..bottom {
            for x in left + 5..right - 4 {
                let value = (y - 2..=y + 2)
                    .flat_map(|row| (x - 2..=x + 2).map(move |col| tone(col, row)))
                    .sum::<u32>();
                lightest = lightest.max(value);
                darkest = darkest.min(value);
                if lightest - darkest > 14 * 25 {
                    return false;
                }
            }
        }
        true
    })
}

/// Parallel speedlines or smooth parallel artwork rails look like narrow elongated bands
/// without broken horizontal/vertical glyph strokes inside them.
#[unsafe(no_mangle)]
pub extern "C" fn effect_is_speedlines(
    width: usize,
    height: usize,
    left: usize,
    top: usize,
    right: usize,
    bottom: usize,
) -> bool {
    if left >= right || top >= bottom || right > width || bottom > height {
        return false;
    }
    let bw = right - left;
    let bh = bottom - top;
    if bw < 12 || bh < 12 || !(bh * 5 >= bw * 9 || bw * 5 >= bh * 9) {
        return false;
    }
    super::imaging::with_rgba(|pixels| {
        if pixels.len() != width.saturating_mul(height).saturating_mul(4) {
            return false;
        }
        let vertical = bh > bw;
        let (short_start, short_end, long_start, long_end) = if vertical {
            (left, right, top, bottom)
        } else {
            (top, bottom, left, right)
        };
        let long_len = long_end - long_start;
        let is_dark = |short: usize, long: usize| -> bool {
            let idx = if vertical {
                long * width + short
            } else {
                short * width + long
            };
            pixels[4 * idx..4 * idx + 3].iter().all(|&v| v < 135)
        };

        let mut total_dark = 0usize;
        let mut active_slices = 0usize;
        let mut speedline_slices = 0usize;
        let mut speedline_dark = 0usize;
        let mut broken_slices = 0usize;

        for u in short_start..short_end {
            let mut dark_count = 0usize;
            let mut transitions = 0usize;
            let mut longest_dark = 0usize;
            let mut run = 0usize;
            let mut prev = false;
            for v in long_start..long_end {
                let d = is_dark(u, v);
                if d {
                    dark_count += 1;
                    run += 1;
                    longest_dark = longest_dark.max(run);
                } else {
                    run = 0;
                }
                if v > long_start && d != prev {
                    transitions += 1;
                }
                prev = d;
            }
            total_dark += dark_count;
            if dark_count * 100 >= long_len * 8 {
                active_slices += 1;
            }
            if dark_count * 100 >= long_len * 55
                && longest_dark * 100 >= long_len * 45
                && transitions <= 4
            {
                speedline_slices += 1;
                speedline_dark += dark_count;
            }
            if dark_count * 100 >= long_len * 10 && transitions >= 8 {
                broken_slices += 1;
            }
        }

        total_dark >= 24
            && speedline_slices >= 2
            && speedline_dark * 100 >= total_dark * 65
            && active_slices > 0
            && broken_slices * 100 <= active_slices * 20
    })
}

// Detector rows: x1, y1, x2, y2, confidence, class.
thread_local! { static DETECTIONS: RefCell<Vec<f64>> = const { RefCell::new(Vec::new()) }; }

#[unsafe(no_mangle)]
pub extern "C" fn prepare_detections(n: usize) -> *mut f64 {
    DETECTIONS.with_borrow_mut(|buf| {
        buf.resize(n * 6, 0.0);
        buf.as_mut_ptr()
    })
}

#[derive(Clone, Copy)]
struct Detection {
    rect: Rect,
    score: f64,
    label: f64,
}

#[unsafe(no_mangle)]
pub extern "C" fn order_detections(width: f64, height: f64, include_balloons: bool) -> usize {
    order_detections_in_direction(width, height, include_balloons, true)
}

fn order_page_detections(mut kept: Vec<Detection>, rtl: bool) -> Vec<Detection> {
    kept.sort_by(|a, b| a.rect.top.total_cmp(&b.rect.top));
    let mut rows: Vec<Vec<Detection>> = Vec::new();
    for d in kept {
        let r = d.rect;
        if let Some(row) = rows.iter_mut().find(|row| {
            let s = row[0].rect;
            s.bottom.min(r.bottom) - s.top.max(r.top)
                > (s.bottom - s.top).min(r.bottom - r.top) * 0.5
        }) {
            row.push(d);
        } else {
            rows.push(vec![d]);
        }
    }
    for row in &mut rows {
        if rtl {
            row.sort_by(|a, b| b.rect.right.total_cmp(&a.rect.right));
        } else {
            row.sort_by(|a, b| a.rect.left.total_cmp(&b.rect.left));
        }
    }
    rows.into_iter().flatten().collect()
}

#[unsafe(no_mangle)]
pub extern "C" fn order_detections_in_direction(
    width: f64,
    height: f64,
    include_balloons: bool,
    rtl: bool,
) -> usize {
    DETECTIONS.with_borrow_mut(|buf| {
        let mut candidates = Vec::new();
        let mut balloons = Vec::new();
        for a in buf.chunks_exact(6) {
            let rect = Rect {
                left: a[0].floor().max(0.0),
                top: a[1].floor().max(0.0),
                right: a[2].ceil().min(width),
                bottom: a[3].ceil().min(height),
            };
            if !a.iter().all(|v| v.is_finite())
                || a[4] < 0.30
                || rect.right - rect.left < 5.0
                || rect.bottom - rect.top < 5.0
            {
                continue;
            }
            let det = Detection {
                rect,
                score: a[4],
                label: a[5],
            };
            match det.label {
                0.0 if include_balloons => balloons.push(det),
                1.0 | 2.0 => candidates.push(det),
                _ => (),
            }
        }
        candidates.sort_by(|a, b| b.score.total_cmp(&a.score));
        let mut kept: Vec<Detection> = Vec::new();
        for d in candidates {
            if !kept
                .iter()
                .any(|k| k.rect.overlap(d.rect) > 0.85 * k.rect.area().min(d.rect.area()))
            {
                kept.push(d);
            }
        }
        let ordered = if width > height * 1.25 {
            let mid = width * 0.5;
            let (left_page, right_page): (Vec<_>, Vec<_>) = kept
                .into_iter()
                .partition(|d| (d.rect.left + d.rect.right) * 0.5 < mid);
            let left_ordered = order_page_detections(left_page, rtl);
            let right_ordered = order_page_detections(right_page, rtl);
            if rtl {
                right_ordered.into_iter().chain(left_ordered).collect()
            } else {
                left_ordered.into_iter().chain(right_ordered).collect()
            }
        } else {
            order_page_detections(kept, rtl)
        };
        let mut count = 0;
        for d in ordered.into_iter().chain(balloons) {
            let r = d.rect;
            buf[count * 6..count * 6 + 6]
                .copy_from_slice(&[r.left, r.top, r.right, r.bottom, d.score, d.label]);
            count += 1;
        }
        count
    })
}
