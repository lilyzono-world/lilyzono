//! Artwork wholly inside a HighRes proposal survives the usual check for
//! connected ink running out of the mask. Look at page ink before dilation.
use super::{Detection, InstanceMask, Rect, clip};
use crate::highres::morphology::{Connectivity, Norm, connected_components, dilate};
use image::{GrayImage, ImageBuffer, Luma, RgbImage};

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
    let mut parts = label_parts(d, page, limit).1;
    parts.retain(|p| p.area >= 3);
    parts
}

/// Labels the dark ink in the proposal, with the parts in order of label.
fn label_parts(
    d: &Detection,
    page: &RgbImage,
    limit: u32,
) -> (ImageBuffer<Luma<u32>, Vec<u32>>, Vec<Part>) {
    let r = d.rect;
    let (l, t) = (r.left.floor() as i64, r.top.floor() as i64);
    let (w, h) = (r.right.ceil() as i64 - l, r.bottom.ceil() as i64 - t);
    let ink = GrayImage::from_fn(w as u32, h as u32, |x, y| {
        let (x, y) = (l + i64::from(x), t + i64::from(y));
        Luma([u8::from(d.mask.at(x, y) != 0 && darker(page, x, y, limit))])
    });
    let labels = connected_components(&ink, Connectivity::Eight, Luma([0]));
    let mut parts: Vec<Part> = Vec::new();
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
    (labels, parts)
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

/// In a miniature the entire balloon can fit inside the padding added to
/// dialogue. A single faint outline is not a busy texture. Look for a closed
/// pocket of paper around the lettering, even without a balloon detection.
pub(super) fn miniature_balloon(page: &RgbImage, source: Rect) -> bool {
    let scale = (f64::from(page.width().min(page.height())) / 800.0).clamp(0.5, 2.0);
    let (l, t) = (source.left.floor() as i64, source.top.floor() as i64);
    let (r, b) = (source.right.ceil() as i64, source.bottom.ceil() as i64);
    let (w, h) = (r - l, b - t);
    if w.min(h) < 3 || w.max(h) as f64 > 40.0 * scale || (w * h) as f64 > 700.0 * scale * scale {
        return false;
    }
    // Leave one pixel beyond the repair margin: paper reaching the window
    // boundary belongs to the page or a roomier balloon, not a tiny one.
    let pad = super::DILATION + 1;
    if l < pad || t < pad || r + pad > i64::from(page.width()) || b + pad > i64::from(page.height())
    {
        return false;
    }
    let (width, height) = ((w + 2 * pad) as u32, (h + 2 * pad) as u32);
    let paper = GrayImage::from_fn(width, height, |x, y| {
        Luma([u8::from(!darker(
            page,
            l - pad + i64::from(x),
            t - pad + i64::from(y),
            208,
        ))])
    });
    let labels = connected_components(&paper, Connectivity::Four, Luma([0]));
    // The same light component must surround the text on all four sides.
    // Neither a counter inside a glyph nor a pair of panel rules suffices.
    let at = |x: i64, y: i64| {
        labels
            .get_pixel((x - l + pad) as u32, (y - t + pad) as u32)
            .0[0]
    };
    let id = at(l - 1, t + h / 2);
    if id == 0 || at(r, t + h / 2) != id || at(l + w / 2, t - 1) != id || at(l + w / 2, b) != id {
        return false;
    }
    let mut inside = 0;
    for (x, y, label) in labels.enumerate_pixels() {
        if label.0[0] != id {
            continue;
        }
        if x == 0 || y == 0 || x + 1 == width || y + 1 == height {
            return false;
        }
        inside += 1;
    }
    inside >= w * h / 2
}

/// White words on black art. One dark part that runs on past the mask covers
/// most of it, and strokes stand away from every other dark part. Around dark
/// lettering with a white edge that same black leaves no white on its own.
pub(super) fn light_words(mask: &InstanceMask, page: &RgbImage) -> bool {
    /// Widest white edge of dark lettering.
    const EDGE: u8 = 8;
    let set = mask.pixels.iter().filter(|&&v| v != 0).count() as i64;
    if set == 0 {
        return false;
    }
    let d = Detection {
        query: 0,
        label: 0,
        score: 1.0,
        rect: mask.rect(),
        mask: mask.clone(),
    };
    let (labels, parts) = label_parts(&d, page, INK);
    let Some(ground) = parts
        .iter()
        .position(|p| p.area * 2 > set && p.runs_on(&d, page))
    else {
        return false;
    };
    let letters = GrayImage::from_fn(labels.width(), labels.height(), |x, y| {
        let id = labels.get_pixel(x, y).0[0] as usize;
        Luma([if id != 0 && id != ground + 1 { 255 } else { 0 }])
    });
    let near = dilate(&letters, Norm::LInf, EDGE);
    let (mut light, mut alone) = (0, 0);
    for (x, y, label) in labels.enumerate_pixels() {
        if label.0[0] == 0 && mask.at(mask.left + i64::from(x), mask.top + i64::from(y)) != 0 {
            light += 1;
            alone += i64::from(near.get_pixel(x, y).0[0] == 0);
        }
    }
    alone * 10 > light
}

/// Draws the mask of dark lettering in to its white edge where the spare room
/// around it holds artwork: stairs behind a caption, or the outline of a
/// balloon hardly larger than its words. The repair then keeps what the page
/// still shows instead of making it up.
pub(super) fn fit_lettering(mask: &mut InstanceMask, source: &Rect, page: &RgbImage) {
    // Hairlines of a miniature drawing fall apart at the usual threshold.
    const HAIRLINE: u32 = 200;
    let small = (mask.right - mask.left).max(mask.bottom - mask.top) * 10
        <= i64::from(page.width().max(page.height()));
    let fitted = fitted(mask, source, page, FAINT).or_else(|| {
        small
            .then(|| fitted(mask, source, page, HAIRLINE))
            .flatten()
    });
    if let Some(fitted) = fitted {
        *mask = fitted;
    }
}

/// `None` where no artwork would be gained.
fn fitted(mask: &InstanceMask, source: &Rect, page: &RgbImage, limit: u32) -> Option<InstanceMask> {
    const PAPER: u32 = 232;
    /// Widest white edge, and the soft rim beyond it.
    const EDGE: i64 = 8;
    /// On tone the white around letters is all theirs, also between columns.
    const TONE_EDGE: i64 = 16;
    const RIM: i64 = 2;
    /// A line that the letters touch is redrawn this far, so its ends can meet.
    const TOUCH: u8 = 4;
    const CUT: i64 = 8;
    let (w, h) = (mask.right - mask.left, mask.bottom - mask.top);
    if w <= 0 || h <= 0 || w * h > 1_000_000 || mask.pixels.is_empty() {
        return None;
    }
    // Coloured titles have their own cleanup, which needs the whole mask.
    let coloured = (mask.top..mask.bottom)
        .flat_map(|y| (mask.left..mask.right).map(move |x| (x, y)))
        .filter(|&(x, y)| {
            let [r, g, b] = page.get_pixel(x as u32, y as u32).0;
            r.max(g).max(b) - r.min(g).min(b) > 48
        })
        .count() as i64;
    if coloured * 20 > w * h {
        return None;
    }
    let d = Detection {
        query: 0,
        label: 0,
        score: 1.0,
        rect: mask.rect(),
        mask: mask.clone(),
    };
    let (labels, parts) = label_parts(&d, page, limit);
    let whole = |p: &Part| p.w() * 10 >= w * 6 && p.h() * 10 >= h * 6;
    // Half of it lies outside the box that the model drew around the text.
    let outside = |p: &Part| {
        let (dx, dy) = (
            (p.right - source.right.ceil() as i64).max(source.left as i64 - p.left),
            (p.bottom - source.bottom.ceil() as i64).max(source.top as i64 - p.top),
        );
        (dx > 4 && dx * 5 >= p.w() * 2) || (dy > 4 && dy * 5 >= p.h() * 2)
    };
    let at = |x: i64, y: i64| (y * w + x) as usize;
    // Ink that goes on where the mask ends.
    let mut cut = vec![false; parts.len()];
    for (x, y, label) in labels.enumerate_pixels() {
        if label.0[0] != 0 {
            let (x, y) = (mask.left + i64::from(x), mask.top + i64::from(y));
            cut[label.0[0] as usize - 1] |= (y - 1..=y + 1)
                .flat_map(|yy| (x - 1..=x + 1).map(move |xx| (xx, yy)))
                .any(|(xx, yy)| mask.at(xx, yy) == 0);
        }
    }
    // The model's box can end before the last stroke of a letter. A stroke that is all there and
    // half as long as those with most of the ink in the box is one of them, unlike the dots of a tone.
    let mut long: Vec<(i64, i64)> = parts
        .iter()
        .filter(|p| !outside(p) && !whole(p))
        .map(|p| (p.w().max(p.h()), p.area))
        .collect();
    long.sort_unstable();
    let ink: i64 = long.iter().map(|(_, area)| area).sum();
    let mut below = 0;
    let usual = long.iter().find_map(|&(length, area)| {
        below += area;
        (below * 2 >= ink).then_some(length)
    });
    let missed =
        |i: usize, p: &Part| !cut[i] && usual.is_some_and(|length| p.w().max(p.h()) * 2 >= length);
    let art: Vec<bool> = parts
        .iter()
        .enumerate()
        .map(|(i, p)| {
            (outside(p) && !missed(i, p))
                || (whole(p) && p.area * 5 < p.w() * p.h())
                || p.runs_on(&d, page)
        })
        .collect();
    let mut steps = vec![u8::MAX; (w * h) as usize];
    let mut queue = Vec::new();
    for (x, y, label) in labels.enumerate_pixels() {
        let id = label.0[0] as usize;
        if id != 0 && !art[id - 1] {
            steps[at(x.into(), y.into())] = 0;
            queue.push((i64::from(x), i64::from(y)));
        }
    }
    if queue.is_empty() {
        return None;
    }
    // The white edge, then its rim whatever the colour.
    let spread = |queue: &mut Vec<(i64, i64)>, steps: &mut Vec<u8>, reach: i64, paper: bool| {
        let mut head = 0;
        while head < queue.len() {
            let (x, y) = queue[head];
            head += 1;
            let step = steps[at(x, y)];
            if i64::from(step) >= reach {
                continue;
            }
            for (xx, yy) in [(x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)] {
                if xx < 0 || yy < 0 || xx >= w || yy >= h || steps[at(xx, yy)] != u8::MAX {
                    continue;
                }
                // Antialiasing separates a stroke from its edge.
                if paper && step >= 2 && darker(page, mask.left + xx, mask.top + yy, PAPER) {
                    continue;
                }
                steps[at(xx, yy)] = step + 1;
                queue.push((xx, yy));
            }
        }
    };
    let mut near = steps.clone();
    spread(&mut queue.clone(), &mut near, CUT, false);
    let mut touched = vec![false; parts.len()];
    let (mut paper, mut tone) = (0, 0);
    for (x, y, label) in labels.enumerate_pixels() {
        let (id, x, y) = (label.0[0] as usize, i64::from(x), i64::from(y));
        if id != 0 {
            touched[id - 1] |= near[at(x, y)] <= TOUCH;
        } else if mask.at(mask.left + x, mask.top + y) != 0 {
            if darker(page, mask.left + x, mask.top + y, PAPER) {
                tone += 1;
            } else {
                paper += 1;
            }
        }
    }
    let on_tone = tone * 2 > paper;
    let edge = if on_tone { TONE_EDGE } else { EDGE };
    spread(&mut queue, &mut steps, edge, true);
    for &(x, y) in &queue {
        steps[at(x, y)] = 0;
    }
    spread(&mut queue, &mut steps, RIM, false);

    // Black or a dark gradient behind the text has no lines worth keeping.
    let ground = |p: &Part| p.w().min(p.h()) >= 12 && p.area * 5 >= p.w() * p.h() * 2;
    let mut fitted = mask.clone();
    let mut kept = 0;
    for y in 0..h {
        for x in 0..w {
            if mask.at(mask.left + x, mask.top + y) == 0 {
                continue;
            }
            let id = labels.get_pixel(x as u32, y as u32).0[0] as usize;
            // Dark tone beside the white edge would keep its soft rim as a scar.
            let redrawn = (id != 0 && touched[id - 1] && near[at(x, y)] != u8::MAX)
                || (on_tone && steps[at(x, y)] != u8::MAX);
            let drawn = id != 0 && art[id - 1] && !redrawn;
            if drawn || (steps[at(x, y)] == u8::MAX && !redrawn) {
                fitted.set(mask.left + x, mask.top + y, 0);
                kept += usize::from(drawn && !ground(&parts[id - 1]));
            }
        }
    }
    (kept >= 24).then_some(fitted)
}
