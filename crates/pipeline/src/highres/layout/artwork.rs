//! Artwork wholly inside a HighRes proposal survives the usual check for
//! connected ink running out of the mask. Look at page ink before dilation.
use super::{Detection, InstanceMask, Rect, clip};
use crate::highres::morphology::{Connectivity, connected_components};
use image::{GrayImage, Luma, RgbImage};

fn dark(page: &RgbImage, x: i64, y: i64) -> bool {
    let [r, g, b] = page.get_pixel(x as u32, y as u32).0.map(u32::from);
    r * 77 + g * 150 + b * 29 < 96 * 256
}

#[derive(Clone, Copy)]
struct Part {
    left: i64,
    top: i64,
    right: i64,
    bottom: i64,
    area: i64,
    tip: i64,
}

impl Part {
    fn w(self) -> i64 {
        self.right - self.left
    }
    fn h(self) -> i64 {
        self.bottom - self.top
    }
    fn cx(self) -> i64 {
        (self.left + self.right) / 2
    }

    fn ring(self, page: &RgbImage) -> bool {
        let (w, h) = (self.w(), self.h());
        if w.min(h) < 7 || w.max(h) * 2 > w.min(h) * 3 || self.area * 4 > w * h * 3 {
            return false;
        }
        let (x, y) = (self.cx(), (self.top + self.bottom) / 2);
        // A light centre surrounded on all four sides, not a dot or slash.
        !dark(page, x, y)
            && (self.left..x).any(|xx| dark(page, xx, y))
            && (x..self.right).any(|xx| dark(page, xx, y))
            && (self.top..y).any(|yy| dark(page, x, yy))
            && (y..self.bottom).any(|yy| dark(page, x, yy))
    }
}

// Only short proposals need this second look. Use the undilated mask so
// that near neighbours do not vote against an otherwise clean reading.
fn parts(d: &Detection, page: &RgbImage) -> Vec<Part> {
    let r = d.rect;
    let (l, t) = (r.left.floor() as i64, r.top.floor() as i64);
    let (w, h) = (r.right.ceil() as i64 - l, r.bottom.ceil() as i64 - t);
    let ink = GrayImage::from_fn(w as u32, h as u32, |x, y| {
        let (x, y) = (l + i64::from(x), t + i64::from(y));
        Luma([u8::from(d.mask.at(x, y) != 0 && dark(page, x, y))])
    });
    let labels = connected_components(&ink, Connectivity::Eight, Luma([0]));
    let mut parts = Vec::new();
    for (x, y, label) in labels.enumerate_pixels() {
        let id = label.0[0] as usize;
        if id == 0 {
            continue;
        }
        let (x, y) = (l + i64::from(x), t + i64::from(y));
        if id > parts.len() {
            parts.push(Part {
                left: x,
                top: y,
                right: x,
                bottom: y,
                area: 0,
                tip: x,
            });
        }
        let p = &mut parts[id - 1];
        p.left = p.left.min(x);
        p.right = p.right.max(x + 1);
        p.tip = if y >= p.bottom {
            x
        } else {
            (p.tip + x + 1) / 2
        };
        p.bottom = y + 1;
        p.area += 1;
    }
    parts.retain(|p| p.area >= 3);
    parts
}

// Strain lines fan out or start at different heights. Require thin strokes
// and no other substantial ink. Repeated stems with dots are punctuation,
// even when the type is italic or the dots aren't on exactly one baseline.
fn strain_marks(parts: &[Part]) -> bool {
    let height = parts.iter().map(|p| p.h()).max().unwrap_or(0);
    let mut stems = Vec::new();
    let mut dots = Vec::new();
    for &p in parts {
        if p.h() * 2 >= height && p.h() >= 2 * p.w() && p.area * 5 <= p.h() * p.h() {
            stems.push(p);
        } else if p.w().max(p.h()) * 3 <= height {
            dots.push(p);
        } else {
            return false;
        }
    }
    if !(2..=5).contains(&stems.len()) || dots.is_empty() || dots.len() > stems.len() + 1 {
        return false;
    }
    let paired = stems
        .iter()
        .filter(|s| {
            dots.iter().any(|dot| {
                dot.top >= s.bottom
                    && dot.top - s.bottom <= height / 2
                    && (dot.cx() - s.tip).abs() <= dot.w() / 2 + s.area / s.h()
            })
        })
        .count();
    paired * 2 < stems.len()
        && stems.iter().any(|s| {
            (s.top - stems[0].top).abs() > height / 5
                || (s.bottom - stems[0].bottom).abs() > height / 5
                || s.w() * 4 >= height
        })
}

pub(super) fn keep_lettering(d: &mut Detection, page: &RgbImage, balloons: &[&Detection]) -> bool {
    let r = d.rect;
    let (w, h) = (r.right - r.left, r.bottom - r.top);
    let side = f64::from(page.width().max(page.height()));
    if d.mask.pixels.is_empty()
        || w < 4.0
        || h < 4.0
        || w > side * 0.10
        || h > side * 0.16
        || w * h > 100_000.0
    {
        return true;
    }
    let parts = parts(d, page);
    let inside = balloons
        .iter()
        .any(|b| super::intersection(&r, &b.rect) > r.area() * 0.5);
    if inside && strain_marks(&parts) {
        return false;
    }

    // Solid silhouettes in a small unballooned column. Require separate
    // filled shapes, not thin strokes, counters or a solid dark background.
    if !inside
        && h > 1.5 * w
        && h < side * 0.08
        && (2..=3).contains(&parts.len())
        && parts.iter().all(|p| {
            p.w() as f64 >= 0.4 * w && p.h() <= 2 * p.w() && p.area * 4 >= 3 * p.w() * p.h()
        })
        && parts.iter().map(|p| p.area).sum::<i64>() as f64 > r.area() * 0.44
    {
        return false;
    }
    if h <= w {
        return true;
    }
    // The balloon need not hold half the proposal. Two hollow marks below
    // its bottom, shrinking away from it, are the trail, not more dialogue.
    for pair in parts.windows(2).rev() {
        let (a, b) = (pair[0], pair[1]);
        if b.top < a.bottom || b.w() > a.w() || !a.ring(page) || !b.ring(page) {
            continue;
        }
        let Some(balloon) = balloons.iter().find(|balloon| {
            let br = balloon.rect;
            br.left <= a.cx() as f64
                && br.right >= a.cx() as f64
                && br.bottom <= a.top as f64
                && a.top as f64 - br.bottom <= 2.0 * a.h() as f64
        }) else {
            continue;
        };
        let edge = balloon.rect.bottom as i64;
        let Some(last) = parts
            .iter()
            .filter(|p| p.bottom < edge && p.w() < p.h() * 5)
            .map(|p| p.bottom)
            .max()
        else {
            return false;
        };
        let bottom = (last + 2).min(edge);
        d.rect.bottom = bottom as f64;
        d.mask = clip(&d.mask, [d.mask.left, d.mask.top, d.mask.right, bottom]);
        break;
    }
    true
}

/// A broken line alongside a tall effect can join its glyphs for a few
/// rows. Fit the outermost thin run, not the whole connected component.
/// Require support over most of the height and substantial ink beside it.
pub(super) fn spare_line(mask: &mut InstanceMask, rect: &Rect, page: &RgbImage) {
    let (l, t) = (rect.left.floor() as i64, rect.top.floor() as i64);
    let (w, h) = (rect.right.ceil() as i64 - l, rect.bottom.ceil() as i64 - t);
    if w < 12 || h < 3 * w || h < 96 || w * h > 4_000_000 || mask.pixels.is_empty() {
        return;
    }
    let thin = (w / 20).clamp(2, 6);
    for (edge, step) in [(l, 1), (l + w - 1, -1)] {
        let mut runs = Vec::new();
        let mut beside = 0;
        for y in t..t + h {
            let ink = |&i: &i64| dark(page, edge + i * step, y);
            let Some(start) = (0..w / 3).find(ink) else {
                continue;
            };
            let len = (start..w).take_while(ink).count() as i64;
            if len > thin {
                continue;
            }
            if (start + len + thin..w).filter(ink).count() >= thin as usize {
                beside += 1;
            }
            runs.push((y, edge + (start + len / 2) * step));
        }
        if runs.len() as i64 * 2 < h || beside * 10 < h {
            continue;
        }
        // Median endpoints tolerate gaps and short strokes of lettering
        // that protrude past the line. Check the fit again on every row.
        let median = |rows: &[(i64, i64)]| {
            let mut xs: Vec<_> = rows.iter().map(|r| r.1).collect();
            xs.sort_unstable();
            (rows[rows.len() / 2].0, xs[xs.len() / 2])
        };
        let n = runs.len() / 3;
        let (y0, x0) = median(&runs[..n]);
        let (y1, x1) = median(&runs[runs.len() - n..]);
        let line =
            |y: i64| x0 + ((y - y0) as f64 * (x1 - x0) as f64 / (y1 - y0) as f64).round() as i64;
        let support = runs
            .iter()
            .filter(|&&(y, x)| (line(y) - x).abs() <= thin / 2)
            .count();
        if support as i64 * 2 < h {
            continue;
        }
        // Only bridge brief contacts. Clearing a continuous strip here
        // would also spare lettering in the gaps between the dashes.
        let mut supported = vec![false; h as usize];
        for (y, x) in runs {
            if (line(y) - x).abs() <= thin / 2 {
                supported[(y - t) as usize] = true;
            }
        }
        for y in mask.top.max(t)..mask.bottom.min(t + h) {
            let row = (y - t) as usize;
            if !supported[row.saturating_sub(2)..(row + 3).min(supported.len())].contains(&true) {
                continue;
            }
            let x = line(y);
            for xx in mask.left.max(x - thin)..mask.right.min(x + thin + 1) {
                mask.set(xx, y, 0);
            }
        }
    }
}
