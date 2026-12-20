//! Artwork wholly inside a HighRes proposal survives the usual check for
//! connected ink running out of the mask. Look at page ink before dilation.
use super::{Detection, InstanceMask, Rect, clip};
use crate::highres::morphology::{Connectivity, connected_components};
use image::{GrayImage, Luma, RgbImage};

/// Solid ink, and the grey left of pen strokes about a pixel wide.
const INK: u32 = 96;
const FAINT: u32 = 160;

fn darker(page: &RgbImage, x: i64, y: i64, limit: u32) -> bool {
    let [r, g, b] = page.get_pixel(x as u32, y as u32).0.map(u32::from);
    r * 77 + g * 150 + b * 29 < limit * 256
}

fn dark(page: &RgbImage, x: i64, y: i64) -> bool {
    darker(page, x, y, INK)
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

    fn ring(self, page: &RgbImage, smallest: i64) -> bool {
        let (w, h) = (self.w(), self.h());
        if w.min(h) < smallest || w.max(h) * 2 > w.min(h) * 3 || self.area * 4 > w * h * 3 {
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

    /// Whether most of this ink lies past the proposal: a piece of a balloon
    /// or of a drawing that the mask cuts through, not a glyph.
    fn runs_on(self, d: &Detection, page: &RgbImage) -> bool {
        const REACH: i64 = 48;
        let (l, t) = ((self.left - REACH).max(0), (self.top - REACH).max(0));
        let (r, b) = (
            (self.right + REACH).min(i64::from(page.width())),
            (self.bottom + REACH).min(i64::from(page.height())),
        );
        let (w, h) = ((r - l) as usize, (b - t) as usize);
        let mut seen = vec![false; w * h];
        let mut queue: Vec<usize> = (self.top..self.bottom)
            .flat_map(|y| (self.left..self.right).map(move |x| (x, y)))
            .filter(|&(x, y)| d.mask.at(x, y) != 0 && dark(page, x, y))
            .map(|(x, y)| (y - t) as usize * w + (x - l) as usize)
            .collect();
        for &i in &queue {
            seen[i] = true;
        }
        let (mut past, mut head) = (0, 0);
        while head < queue.len() {
            let (x, y) = (queue[head] % w, queue[head] / w);
            head += 1;
            if d.mask.at(l + x as i64, t + y as i64) == 0 {
                past += 1;
            }
            for yy in y.saturating_sub(1)..(y + 2).min(h) {
                for xx in x.saturating_sub(1)..(x + 2).min(w) {
                    let next = yy * w + xx;
                    if !seen[next] && dark(page, l + xx as i64, t + yy as i64) {
                        seen[next] = true;
                        queue.push(next);
                    }
                }
            }
        }
        past > self.area
    }
}

// Only short proposals need this second look. Use the undilated mask so
// that near neighbours do not vote against an otherwise clean reading.
fn parts(d: &Detection, page: &RgbImage, limit: u32) -> Vec<Part> {
    let r = d.rect;
    let (l, t) = (r.left.floor() as i64, r.top.floor() as i64);
    let (w, h) = (r.right.ceil() as i64 - l, r.bottom.ceil() as i64 - t);
    let ink = GrayImage::from_fn(w as u32, h as u32, |x, y| {
        let (x, y) = (l + i64::from(x), t + i64::from(y));
        Luma([u8::from(d.mask.at(x, y) != 0 && darker(page, x, y, limit))])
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
    if !(3..=5).contains(&stems.len()) || dots.is_empty() || dots.len() > stems.len() + 1 {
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

fn mostly_paper(r: &Rect, page: &RgbImage) -> bool {
    const PAPER: u32 = 208;
    let (xs, ys) = (
        r.left.floor() as i64..r.right.ceil() as i64,
        r.top.floor() as i64..r.bottom.ceil() as i64,
    );
    let all = (xs.end - xs.start) * (ys.end - ys.start);
    let paper = ys
        .flat_map(|y| xs.clone().map(move |x| (x, y)))
        .filter(|&(x, y)| !darker(page, x, y, PAPER))
        .count() as i64;
    paper * 2 > all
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
    let faint = parts(d, page, FAINT);
    let parts = parts(d, page, INK);
    let inside = balloons
        .iter()
        .any(|b| super::intersection(&r, &b.rect) > r.area() * 0.5);
    if inside && (strain_marks(&parts) || strain_marks(&faint)) {
        return false;
    }

    // A few strokes of a drawing on clean paper, most of them cut off by the
    // edge of the proposal. Lettering drawn over art still has whole glyphs.
    if !inside && h < side * 0.08 && parts.len() > 1 {
        let ink: i64 = parts.iter().map(|p| p.area).sum();
        let cut: i64 = parts
            .iter()
            .filter(|p| p.runs_on(d, page))
            .map(|p| p.area)
            .sum();
        if cut * 10 >= ink * 7 && mostly_paper(&r, page) {
            return false;
        }
    }
    if h <= w {
        return true;
    }
    // The balloon need not hold half the proposal. Two hollow marks below
    // its bottom, shrinking away from it, are the trail, not more dialogue.
    for pair in parts.windows(2).rev() {
        let (a, b) = (pair[0], pair[1]);
        if b.top < a.bottom || b.w() > a.w() || !a.ring(page, 7) || !b.ring(page, 5) {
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
            .filter(|p| p.bottom < edge && p.w() < p.h() * 5 && !p.runs_on(d, page))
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

/// A thin straight line of the drawing, nearly upright: where it is centred
/// on each row, and the rows on which the page shows it.
pub(super) struct Line {
    top: i64,
    /// Centre on the top row and its shift per row.
    start: f64,
    slope: f64,
    reach: i64,
    drawn: Vec<bool>,
}

/// A broken line alongside a tall effect, such as the edge of a screentone,
/// which the model takes in with the lettering. Search all thin runs of solid
/// ink for one straight line from end to end of the effect, so that neither
/// its slant, the gaps between its dashes nor glyphs touching it hide it.
pub(super) fn line_beside(rect: &Rect, page: &RgbImage) -> Option<Line> {
    // Screentone dots are lighter than this once a page is scaled.
    const SOLID: u32 = 64;
    const STEEPEST: f64 = 0.4;
    let (l, t) = (rect.left.floor() as i64, rect.top.floor() as i64);
    let (w, h) = (rect.right.ceil() as i64 - l, rect.bottom.ceil() as i64 - t);
    if w < 12 || h < 96 || 2 * h < 3 * w || w * h > 4_000_000 {
        return None;
    }
    let thin = (w / 20).clamp(2, 6);
    let mut runs = Vec::new();
    let mut ink = vec![0i64; h as usize];
    for y in t..t + h {
        let mut x = l;
        while x < l + w {
            let len = (x..l + w)
                .take_while(|&xx| darker(page, xx, y, SOLID))
                .count() as i64;
            if (1..=thin).contains(&len) {
                runs.push((y - t, x as f64 + (len - 1) as f64 / 2.0, len));
            }
            ink[(y - t) as usize] += len;
            x += len + 1;
        }
    }
    // Votes for a line by its slant and its place on the middle row.
    let steps = (STEEPEST * h as f64 / 2.0).ceil() as i64;
    let mut best = (0, 0.0, 0.0);
    let mut votes = vec![0u32; w as usize];
    for step in -steps..=steps {
        let slope = step as f64 * 2.0 / h as f64;
        votes.fill(0);
        for &(y, x, _) in &runs {
            let column = (x - slope * (y as f64 - h as f64 / 2.0)).round() as i64 - l;
            if let Some(v) = usize::try_from(column).ok().and_then(|c| votes.get_mut(c)) {
                *v += 1;
            }
        }
        let (column, &count) = votes.iter().enumerate().max_by_key(|&(_, &v)| v)?;
        if count > best.0 {
            best = (
                count,
                (l + column as i64) as f64 - slope * h as f64 / 2.0,
                slope,
            );
        }
    }
    let (_, start, slope) = best;
    let mut drawn = vec![false; h as usize];
    let mut beside = 0;
    for &(y, x, len) in &runs {
        let row = y as usize;
        if !drawn[row] && (start + slope * y as f64 - x).abs() <= 1.5 {
            drawn[row] = true;
            beside += i64::from(ink[row] - len >= thin);
        }
    }
    let count = |rows: &[bool]| rows.iter().filter(|&&d| d).count() as i64;
    // Present over most of the height and in every quarter of it.
    let quarter = (h as usize).div_ceil(4);
    if count(&drawn) * 2 < h
        || drawn
            .chunks(quarter)
            .any(|rows| count(rows) * 4 < rows.len() as i64)
    {
        return None;
    }
    // A stroke on its own is the lettering.
    (beside * 10 >= h).then_some(Line {
        top: t,
        start,
        slope,
        reach: thin / 2 + 1,
        drawn,
    })
}

impl Line {
    /// Takes the line out of a mask. Only brief contacts are bridged:
    /// clearing a continuous strip would also spare lettering that shows in
    /// the gaps between the dashes.
    pub(super) fn spare(&self, mask: &mut InstanceMask) {
        for (row, y) in (self.top..).enumerate().take(self.drawn.len()) {
            let near = row.saturating_sub(2)..(row + 3).min(self.drawn.len());
            if y < mask.top || y >= mask.bottom || !self.drawn[near].contains(&true) {
                continue;
            }
            let x = (self.start + self.slope * row as f64).round() as i64;
            for xx in mask.left.max(x - self.reach)..mask.right.min(x + self.reach + 1) {
                mask.set(xx, y, 0);
            }
        }
    }
}
