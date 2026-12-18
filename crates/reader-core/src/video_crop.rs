//! Phone UI bar, browser viewer chrome, and gutter crop detection for scan videos (`video-crop.ts`).

use crate::fit::detect_page_crop;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Insets {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ScanRegion {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

#[inline]
fn inset(pixels: f64, size: f64) -> i32 {
    ((1000.0 * pixels) / size).floor() as i32
}

/// JavaScript `Math.round` rounds half toward `+Infinity`.
#[inline]
fn js_round(x: f64) -> f64 {
    (x + 0.5).floor()
}

struct Band {
    depth: usize,
    base: f64,
    noise: f64,
}

struct Edge {
    depth: usize,
    base: f64,
    layers: usize,
}

#[inline]
fn rgba_tone(data: &[u8], w: usize, x: usize, y: usize) -> f64 {
    let i = (y * w + x) * 4;
    (data[i] as f64 + 2.0 * data[i + 1] as f64 + data[i + 2] as f64) / 4.0
}

fn flat_band(pixel: &dyn Fn(usize, usize) -> f64, span: usize, limit: f64) -> Option<Band> {
    let mut samples = [0.0f64; 11];
    for (i, slot) in samples.iter_mut().enumerate() {
        let pos = ((span as f64) * (i as f64 + 0.5) / 11.0).floor() as usize;
        *slot = pixel(pos, 1);
    }
    samples.sort_by(f64::total_cmp);
    let base = samples[5];
    if base > 80.0 && base < 185.0 {
        return None;
    }
    let changed = |depth: usize, tolerance: f64| -> f64 {
        let mut count = 0usize;
        for i in 0..span {
            if (pixel(i, depth) - base).abs() > tolerance {
                count += 1;
            }
        }
        (count as f64) / (span as f64)
    };
    let mut noise = 0.0f64;
    let mut depth = 0usize;
    while (depth as f64) < limit {
        let fraction = changed(depth, 22.0);
        if fraction < 0.5 {
            noise += fraction;
            depth += 1;
            continue;
        }
        if depth < 4
            || noise > (depth as f64) * 0.17
            || changed(depth + 1, 38.0) < 0.5
            || changed(depth + 2, 38.0) < 0.4
        {
            return None;
        }
        return Some(Band {
            depth,
            base,
            noise: noise / (depth as f64),
        });
    }
    None
}

struct PhoneBar {
    depth: usize,
    base: f64,
    marked: bool,
}

fn phone_bar(
    pixel: &dyn Fn(usize, usize) -> f64,
    w: usize,
    h: usize,
    bottom: bool,
) -> Option<PhoneBar> {
    let band = flat_band(pixel, w, (h as f64) * 0.12)?;
    if (band.depth as f64) < (h as f64) * 0.012 {
        return None;
    }
    let wf = w as f64;
    let mut left = 0usize;
    let mut middle = 0usize;
    let mut right = 0usize;
    let mut handle = false;
    let mut rows = 0usize;
    for d in 1..(band.depth - 1) {
        let mut run = 0usize;
        let mut ink = 0usize;
        for x in 0..w {
            if (pixel(x, d) - band.base).abs() < 55.0 {
                run = 0;
                continue;
            }
            let xf = x as f64;
            if xf < wf * 0.34 {
                left += 1;
            } else if xf >= wf * 0.66 {
                right += 1;
            } else {
                middle += 1;
            }
            run += 1;
            ink += 1;
            if (run as f64) >= wf * 0.08 && xf >= wf * 0.5 && ((x - run) as f64) < wf * 0.5 {
                handle = true;
            }
        }
        if (ink as f64) >= wf * 0.01 {
            rows += 1;
        }
    }
    if (rows as f64) > ((band.depth - 2) as f64) * 0.8 {
        return None;
    }
    let min = 2.0f64.max(wf * (band.depth as f64) * 0.001);
    let ends = (left as f64) >= min && (right as f64) >= min;
    let marked = if bottom {
        handle || (ends && (middle as f64) >= min)
    } else {
        ends && middle <= left + right
    };
    Some(PhoneBar {
        depth: band.depth,
        base: band.base,
        marked,
    })
}

fn page_edge(pixel: &dyn Fn(usize, usize) -> f64, span: usize, limit: f64) -> Option<Edge> {
    let mut points = [0usize; 48];
    for (i, slot) in points.iter_mut().enumerate() {
        *slot = ((span as f64) * (i as f64 + 0.5) / 48.0).floor() as usize;
    }
    let mut base = 0.0f64;
    let mut run = 0usize;
    let mut busy = 0usize;
    let mut layers = 0usize;
    let count = |d: usize, reference: f64, tolerance: f64| -> usize {
        let mut different = 0usize;
        for &x in &points {
            if (pixel(x, d) - reference).abs() > tolerance {
                different += 1;
            }
        }
        different
    };
    let mut depth = 0usize;
    while (depth as f64) < limit {
        let mut row = [0.0f64; 48];
        for (i, &x) in points.iter().enumerate() {
            row[i] = pixel(x, depth);
        }
        row.sort_by(f64::total_cmp);
        let median = row[24];
        let noisy = count(depth, median, 17.0);
        if run >= 3
            && count(depth, base, 22.0) >= 23
            && count(depth + 1, base, 22.0) >= 21
            && count(depth + 2, base, 22.0) >= 21
        {
            if median >= 225.0 || noisy >= 8 || count(depth + 2, median, 20.0) >= 12 {
                return Some(Edge {
                    depth,
                    base,
                    layers,
                });
            }
            layers += 1;
        }
        if noisy > 13 {
            busy += 1;
            if busy > 2 {
                return None;
            }
            depth += 1;
            continue;
        }
        busy = 0;
        if (median - base).abs() > 14.0 {
            run = 0;
            base = median;
        }
        run += 1;
        depth += 1;
    }
    None
}

fn comic_bounds(data: &[u8], w: usize, h: usize, outer: Insets) -> Insets {
    let wf = w as f64;
    let hf = h as f64;
    let top = page_edge(&|x, d| rgba_tone(data, w, x, d), w, hf * 0.35);
    let bottom = page_edge(&|x, d| rgba_tone(data, w, x, h - d - 1), w, hf * 0.35);
    let ui = outer.top != 0 || outer.bottom != 0;
    let start = top.as_ref().map_or(0, |e| e.depth);
    let end = bottom.as_ref().map_or(0, |e| e.depth);
    let height = h as isize - start as isize - end as isize;
    let padded = matches!((&top, &bottom), (Some(t), Some(b))
        if (height as f64) >= hf * 0.4
            && (t.base - b.base).abs() < 22.0
            && t.base.max(b.base) < 216.0
            && (start.min(end) as f64) >= hf * 0.065
            && (((start + end) as f64) >= hf * 0.18 || ui || t.layers != 0 || b.layers != 0));
    if !padded && !ui {
        return outer;
    }
    let a = if padded || (top.as_ref().is_some_and(|e| e.layers != 0) && (start as f64) > hf * 0.07)
    {
        start
    } else {
        js_round((outer.top as f64) * hf / 1000.0) as usize
    };
    let b =
        if padded || (bottom.as_ref().is_some_and(|e| e.layers != 0) && (end as f64) > hf * 0.07) {
            end
        } else {
            js_round((outer.bottom as f64) * hf / 1000.0) as usize
        };
    if ((h as isize - a as isize - b as isize) as f64) < hf * 0.4 {
        return outer;
    }
    let mut edges = Insets {
        top: inset(a as f64, hf),
        bottom: inset(b as f64, hf),
        ..outer
    };
    let span = h - a - b;
    let left = page_edge(&|y, d| rgba_tone(data, w, d, a + y), span, wf * 0.3);
    let right = page_edge(&|y, d| rgba_tone(data, w, w - 1 - d, a + y), span, wf * 0.3);
    if let (Some(l), Some(r)) = (left, right)
        && l.base.max(r.base) < 216.0
        && (l.base - r.base).abs() < 22.0
        && (l.depth.abs_diff(r.depth) as f64) <= wf * 0.055
        && (l.depth.min(r.depth) as f64) >= wf * 0.012
    {
        edges.left = inset(l.depth as f64, wf);
        edges.right = inset(r.depth as f64, wf);
    }
    edges
}

/// Measures outer edge insets in thousandths (`0..=1000`) for one RGBA sample frame.
pub fn measure_video_frame(data: &[u8], w: usize, h: usize) -> Insets {
    let mut edges = Insets::default();
    if w == 0 || h == 0 || data.len() != w * h * 4 {
        return edges;
    }
    let wf = w as f64;
    let hf = h as f64;
    if wf >= hf * 0.8 {
        let Some(page) = detect_page_crop(data, w, h) else {
            return edges;
        };
        let base = rgba_tone(
            data,
            w,
            (wf * 0.08).floor() as usize,
            (hf * 0.34).floor() as usize,
        );
        if base > 200.0 {
            return edges;
        }
        let enclosed = [1usize, h - 2].into_iter().all(|y| {
            for x in page.x..(page.x + page.width) {
                if (rgba_tone(data, w, x, y) - base).abs() > 22.0 {
                    return false;
                }
            }
            true
        });
        if enclosed {
            return edges;
        }
        return Insets {
            left: inset(page.x as f64, wf),
            right: inset((w - page.x - page.width) as f64, wf),
            top: inset(page.y as f64, hf),
            bottom: inset((h - page.y - page.height) as f64, hf),
        };
    }

    let top = phone_bar(&|x, d| rgba_tone(data, w, x, d), w, h, false);
    let bottom = phone_bar(&|x, d| rgba_tone(data, w, x, h - 1 - d), w, h, true);
    let matching = matches!((&top, &bottom), (Some(t), Some(b)) if (t.base - b.base).abs() < 18.0);
    let start = match (&top, &bottom) {
        (Some(t), b) if t.marked || (matching && b.as_ref().is_some_and(|x| x.marked)) => t.depth,
        _ => 0,
    };
    let end = match (&bottom, &top) {
        (Some(b), t) if b.marked || (matching && t.as_ref().is_some_and(|x| x.marked)) => b.depth,
        _ => 0,
    };
    edges.top = inset(start as f64, hf);
    edges.bottom = inset(end as f64, hf);

    let ui = start != 0 || end != 0;
    let page = comic_bounds(data, w, h, edges);
    if page.top != edges.top || page.bottom != edges.bottom || page.left != 0 {
        return page;
    }
    if !ui && (top.is_some() || bottom.is_some()) {
        return edges;
    }
    let span = h - start - end;
    let left = flat_band(&|i, d| rgba_tone(data, w, d, start + i), span, wf * 0.3);
    let right = flat_band(
        &|i, d| rgba_tone(data, w, w - 1 - d, start + i),
        span,
        wf * 0.3,
    );
    let (Some(l), Some(r)) = (left, right) else {
        return edges;
    };
    if l.base.max(r.base) > 80.0
        || (l.base - r.base).abs() > 12.0
        || l.noise.max(r.noise) > 0.04
        || (l.depth.abs_diff(r.depth) as f64) > wf * 0.025
    {
        return edges;
    }
    if (l.depth.min(r.depth) as f64) < wf * if ui { 0.05 } else { 0.12 } {
        return edges;
    }
    edges.left = inset(l.depth as f64, wf);
    edges.right = inset(r.depth as f64, wf);
    edges
}

/// Votes independently across collected frame insets to produce a common crop region.
pub fn vote_video_crop(samples: &[Insets]) -> Option<ScanRegion> {
    if samples.is_empty() {
        return None;
    }
    let common = |get: fn(&Insets) -> i32| -> i32 {
        let mut values: Vec<i32> = samples.iter().map(get).collect();
        values.sort();
        let median = values[values.len() / 2];
        let close: Vec<i32> = values
            .into_iter()
            .filter(|&v| v > 0 && (v - median).abs() <= 7)
            .collect();
        if (close.len() as f64) >= (samples.len() as f64) * 0.7 {
            close[0]
        } else {
            0
        }
    };
    let top = common(|s| s.top);
    let bottom = common(|s| s.bottom);
    let left = common(|s| s.left);
    let right = common(|s| s.right);
    if top == 0 && bottom == 0 && !(left != 0 && right != 0) {
        return None;
    }
    Some(ScanRegion {
        top,
        bottom: 1000 - bottom,
        left: if right != 0 { left } else { 0 },
        right: if left != 0 { 1000 - right } else { 1000 },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn votes_per_edge_and_rejects_intermittent_ui() {
        let samples = vec![
            Insets {
                left: 0,
                top: 50,
                right: 0,
                bottom: 40,
            },
            Insets {
                left: 0,
                top: 50,
                right: 0,
                bottom: 0,
            },
            Insets {
                left: 0,
                top: 47,
                right: 0,
                bottom: 40,
            },
            Insets {
                left: 0,
                top: 50,
                right: 0,
                bottom: 0,
            },
        ];
        assert_eq!(
            vote_video_crop(&samples),
            Some(ScanRegion {
                left: 0,
                top: 47,
                right: 1000,
                bottom: 1000
            })
        );
        let transient = vec![
            Insets {
                left: 0,
                top: 50,
                right: 0,
                bottom: 40,
            },
            Insets::default(),
        ];
        assert_eq!(vote_video_crop(&transient), None);
    }
}
