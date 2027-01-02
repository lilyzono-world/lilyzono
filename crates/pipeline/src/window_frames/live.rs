//! The Companion's reuse between frames, and the paint that covers text without
//! a model. Studio's fast mode uses the paint as well.

use crate::cleanup::luma;
use crate::components::parts;

fn valid(data: &[u8], w: usize, h: usize) -> bool {
    w != 0 && h != 0 && w.checked_mul(h).and_then(|n| n.checked_mul(4)) == Some(data.len())
}

/// How far a page was scrolled.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Shift {
    /// This row of the old picture is the top one now; negative when the page moved down.
    pub rows: i32,
    /// The pictures match in this many columns from the left. The scroll bar at the right is
    /// part of the picture and does not move with the page.
    pub columns: usize,
}

/// At most this wide is a scroll bar, even on a screen that shows everything twice as large.
const SCROLL_BAR: usize = 40;
/// Rows at the top and bottom that may differ: Chrome draws a line over the first row of a page.
const EDGE: usize = 4;

/// Reject uncertain shifts: an overlay aligned to the wrong speech bubble is worse than
/// another OCR pass.
pub fn displacement(old: &[u8], new: &[u8], w: usize, h: usize) -> Option<Shift> {
    if !valid(old, w, h) || old.len() != new.len() || w < 48 || !(96..=16384).contains(&h) {
        return None;
    }
    if old == new {
        return Some(Shift {
            rows: 0,
            columns: w,
        });
    }
    let page = w - SCROLL_BAR.min(w / 4);
    // Use sampled rows to rule out most offsets before verifying the full
    // overlap. Restrict reuse to at least one third of the window.
    let sample = |data: &[u8]| {
        data.chunks_exact(w * 4)
            .map(|row| {
                let mut hash = 0u32;
                let mut range = (255, 0);
                for x in (w / 32..page.min(w - w / 32)).step_by(w / 32) {
                    let green = row[4 * x + 1];
                    range = (range.0.min(green), range.1.max(green));
                    hash = hash.wrapping_mul(16777619) ^ u32::from(green);
                }
                (hash, range.1 - range.0 > 32)
            })
            .collect::<Vec<_>>()
    };
    let (a, b) = (sample(old), sample(new));
    let limit = (h * 2 / 3) as i32;
    let mut matched = None;
    for d in -limit..=limit {
        let (start, dest) = (d.max(0) as usize, (-d).max(0) as usize);
        let len = h - start - dest;
        let mut detail = 0;
        let agree = (EDGE..len - EDGE).step_by((len / 80).max(1)).all(|i| {
            detail += usize::from(a[start + i].1);
            a[start + i].0 == b[dest + i].0
        });
        if !agree || detail < 5 {
            continue;
        }
        let columns = (EDGE..len - EDGE).try_fold(w, |columns, i| {
            let row = |y: usize| y * w * 4..(y * w + columns) * 4;
            let (was, is) = (&old[row(start + i)], &new[row(dest + i)]);
            if was == is {
                return Some(columns);
            }
            let first = was.iter().zip(is).position(|(a, b)| a != b)? / 4;
            (first >= page).then_some(first)
        });
        if let Some(columns) = columns {
            if matched.is_some() {
                return None;
            }
            matched = Some(Shift { rows: d, columns });
        }
    }
    matched
}

/// Side of the squares in which `carry` looks for what was drawn.
const SQUARE: usize = 16;

/// The new picture with the translations that were shown over the old one, where they are now.
/// Lettering that reached the side where the page goes on is left out: its balloon was cut there
/// and shows more of itself now. None when nothing remains.
pub fn carry(
    old: &[u8],
    shown: &[u8],
    new: &[u8],
    w: usize,
    h: usize,
    shift: Shift,
) -> Option<Vec<u8>> {
    let sized = [old, shown, new].iter().all(|data| valid(data, w, h));
    if !sized || shift.columns > w || shift.rows.unsigned_abs() as usize >= h {
        return None;
    }
    let (across, down) = (w.div_ceil(SQUARE), h.div_ceil(SQUARE));
    let rows = |at: usize| {
        let (left, top) = (at % across * SQUARE, at / across * SQUARE);
        let right = (left + SQUARE).min(shift.columns).max(left);
        (top..(top + SQUARE).min(h)).map(move |y| (y, left, right))
    };
    let drawn: Vec<bool> = (0..across * down)
        .map(|at| {
            rows(at).any(|(y, left, right)| {
                let row = (y * w + left) * 4..(y * w + right) * 4;
                old[row.clone()] != shown[row]
            })
        })
        .collect();
    let cut = match shift.rows {
        0 => None,
        1.. => Some(down - 1),
        _ => Some(0),
    };
    let mut out = new.to_vec();
    let mut any = false;
    for part in parts(&drawn, across, down, true) {
        if part.iter().any(|at| Some(at / across) == cut) {
            continue;
        }
        for (y, left, right) in part.into_iter().flat_map(rows) {
            let Some(to) = y
                .checked_add_signed(-shift.rows as isize)
                .filter(|&to| to < h)
            else {
                continue;
            };
            out[(to * w + left) * 4..(to * w + right) * 4]
                .copy_from_slice(&shown[(y * w + left) * 4..(y * w + right) * 4]);
            any = true;
        }
    }
    any.then_some(out)
}

/// A line that is still there this far outside the box is no part of its
/// lettering, which may touch the edge of the box or stick out a little.
const REACH: usize = 5;
/// How far a channel may be from the paper before the pixel counts as drawn.
const DRAWN: u8 = 48;
/// How wide the light rim around printed letters is at most, in pixels.
const RIM_STEPS: usize = 6;

/// Which pixels of the box lie inside its balloon. The corners of a box often
/// reach over the outline: a drawn line that comes in from outside is kept, and
/// so is all that lies behind it. None when such a line runs through the
/// middle, as it does with lettering on a drawing.
fn inside(
    source: &[u8],
    w: usize,
    h: usize,
    [l, t, r, b]: [usize; 4],
    paper: [u8; 3],
) -> Option<Vec<bool>> {
    let (left, top) = (l.saturating_sub(REACH), t.saturating_sub(REACH));
    let (right, bottom) = ((r + REACH).min(w), (b + REACH).min(h));
    let (width, height) = (right - left, bottom - top);
    let drawn = |x: usize, y: usize| {
        let i = ((top + y) * w + left + x) * 4;
        (0..3).any(|c| source[i + c].abs_diff(paper[c]) > DRAWN)
    };
    // The sides of the picture itself are no outside: a glyph may be cut there.
    let outside = |x: usize, y: usize| {
        (left + x + REACH == l)
            || (top + y + REACH == t)
            || (left + x + 1 == r + REACH)
            || (top + y + 1 == b + REACH)
    };
    let around = |at: usize| {
        let (x, y) = (at % width, at / width);
        (y.saturating_sub(1)..(y + 2).min(height))
            .flat_map(move |v| (x.saturating_sub(1)..(x + 2).min(width)).map(move |u| (u, v)))
    };
    let mut line = vec![false; width * height];
    let mut next: Vec<usize> = (0..width * height)
        .filter(|at| outside(at % width, at / width) && drawn(at % width, at / width))
        .collect();
    next.iter().for_each(|&at| line[at] = true);
    while let Some(at) = next.pop() {
        for (x, y) in around(at) {
            let to = y * width + x;
            if !line[to] && drawn(x, y) {
                line[to] = true;
                next.push(to);
            }
        }
    }
    // From the middle half of the box to wherever no line is in the way.
    let (cols, rows) = (r - l, b - t);
    let middle_x = l - left + cols / 4..l - left + cols - cols / 4;
    let middle_y = t - top + rows / 4..t - top + rows - rows / 4;
    let mut found = vec![false; width * height];
    for y in middle_y {
        for x in middle_x.clone() {
            if line[y * width + x] {
                return None;
            }
            found[y * width + x] = true;
            next.push(y * width + x);
        }
    }
    while let Some(at) = next.pop() {
        let (x, y) = (at % width, at / width);
        for (dx, dy) in [(0, 1), (1, 0), (1, 2), (2, 1)] {
            let (Some(u), Some(v)) = ((x + dx).checked_sub(1), (y + dy).checked_sub(1)) else {
                continue;
            };
            if u < width && v < height && !line[v * width + u] && !found[v * width + u] {
                found[v * width + u] = true;
                next.push(v * width + u);
            }
        }
    }
    Some(
        (t..b)
            .flat_map(|y| (l..r).map(move |x| (y - top) * width + x - left))
            // The soft edge of the line stays as well.
            .map(|at| found[at] && !around(at).any(|(x, y)| line[y * width + x]))
            .collect(),
    )
}

/// How far around the box the paint looks, and reaches at most.
const PAD: usize = 12;

/// Around printed letters the drawing is kept at least this light, as a rim.
const RIM: f64 = 200.0;
/// Letters are at least this dark.
const INK: f64 = 110.0;

/// Fills the masked pixels with the tone of the ground around them. It is read
/// at points a few pixels apart, as the shade that three quarters of the unmasked
/// pixels near there reach at most: strokes of the drawing are the smaller part,
/// and a mean would carry them into the fill as stains. Between the points it
/// changes evenly.
fn melt(rgba: &mut [u8], mask: &[bool], w: usize, h: usize) {
    const STEP: usize = 12;
    const NEAR: usize = 20;
    /// Of the pixels near a point, in percent.
    const GROUND: usize = 75;
    let (cols, rows) = (w.div_ceil(STEP) + 1, h.div_ceil(STEP) + 1);
    let tone = |x: std::ops::Range<usize>, y: std::ops::Range<usize>| {
        let mut counts = [[0usize; 256]; 3];
        let mut n = 0;
        for at in y.flat_map(|y| x.clone().map(move |x| y * w + x)) {
            if !mask[at] {
                (0..3).for_each(|c| counts[c][usize::from(rgba[at * 4 + c])] += 1);
                n += 1;
            }
        }
        // Of a few pixels most may well be a stroke.
        (n > NEAR * NEAR / 2).then(|| {
            counts.map(|counts| {
                let mut below = 0;
                let found = counts.iter().position(|v| {
                    below += v;
                    below * 100 >= n * GROUND
                });
                found.unwrap_or(255) as f64
            })
        })
    };
    let all = tone(0..w, 0..h).unwrap_or([255.0; 3]);
    let grid: Vec<[f64; 3]> = (0..rows * cols)
        .map(|i| {
            let around = |at: usize, end: usize| at.saturating_sub(NEAR)..(at + NEAR).min(end);
            tone(around(i % cols * STEP, w), around(i / cols * STEP, h)).unwrap_or(all)
        })
        .collect();
    for at in (0..w * h).filter(|&at| mask[at]) {
        let (x, y) = (at % w, at / w);
        let (i, j) = (x / STEP, y / STEP);
        let (u, v) = (
            (x % STEP) as f64 / STEP as f64,
            (y % STEP) as f64 / STEP as f64,
        );
        for c in 0..3 {
            let row = |j: usize| grid[j * cols + i][c] * (1.0 - u) + grid[j * cols + i + 1][c] * u;
            rgba[at * 4 + c] = (row(j) * (1.0 - v) + row(j + 1) * v).round() as u8;
        }
    }
}

/// Paint over the letters printed on a drawing and leave the rest of the box.
/// A letter is ink that ends inside the box; the drawing goes on outside. Once
/// most of the text is found that way, letters that touch the drawing are
/// covered with the column they stand in. `false` when too little is found, as
/// with light letters on a dark drawing.
fn letters(
    source: &[u8],
    overlay: &mut [u8],
    w: usize,
    h: usize,
    [l, t, r, b]: [usize; 4],
) -> bool {
    let (left, top) = (l.saturating_sub(PAD), t.saturating_sub(PAD));
    let (width, height) = ((r + PAD).min(w) - left, (b + PAD).min(h) - top);
    let mut crop = Vec::with_capacity(width * height * 4);
    for y in top..top + height {
        crop.extend_from_slice(&source[(y * w + left) * 4..(y * w + left + width) * 4]);
    }
    let light: Vec<f64> = (0..width * height).map(|i| luma(&crop, i * 4)).collect();
    let ink: Vec<bool> = light.iter().map(|&v| v < INK).collect();
    let across = l - left..r - left;
    let down = t - top..b - top;
    let boxed = |at: usize| across.contains(&(at % width)) && down.contains(&(at / width));
    let mut mask = vec![false; ink.len()];
    // Letters in each column and row of the box: most marks are a few pixels of art.
    let (mut cols, mut rows) = (vec![0usize; width], vec![0usize; height]);
    for part in parts(&ink, width, height, true) {
        let inside = part.iter().filter(|&&at| boxed(at)).count();
        if inside * 10 < part.len() * 9 {
            continue;
        }
        for at in part {
            mask[at] = true;
            cols[at % width] += 1;
            rows[at / width] += 1;
        }
    }
    let filled = |set: &[usize], of: usize| set.iter().filter(|n| **n > 1).count() * 5 >= of * 2;
    if !filled(&cols, r - l) || !filled(&rows, b - t) {
        return false;
    }
    let enough = (b - t) / 12;
    for at in (0..mask.len()).filter(|&at| ink[at] && boxed(at)) {
        mask[at] |= cols[at % width] > enough;
    }
    // The soft edge of the letters, then the rim as far as it is light.
    let mut grow = |wanted: &dyn Fn(usize) -> bool| {
        let old = mask.clone();
        let near = |at: usize| {
            let (x, y) = (at % width, at / width);
            (y.saturating_sub(1)..(y + 2).min(height))
                .any(|v| (x.saturating_sub(1)..(x + 2).min(width)).any(|u| old[v * width + u]))
        };
        for at in (0..old.len()).filter(|&at| !old[at] && wanted(at) && near(at)) {
            mask[at] = true;
        }
    };
    grow(&|_| true);
    for _ in 0..RIM_STEPS {
        grow(&|at| light[at] >= RIM);
    }
    grow(&|at| !ink[at]);
    melt(&mut crop, &mask, width, height);
    for at in (0..mask.len()).filter(|&at| mask[at]) {
        let to = ((top + at / width) * w + left + at % width) * 4;
        overlay[to..to + 3].copy_from_slice(&crop[at * 4..at * 4 + 3]);
        overlay[to + 3] = 255;
    }
    true
}

/// Paint only the selected text box, and of that what lies in the balloon, or
/// only the letters when they are printed on a drawing. Sample the surrounding ring, not the
/// lettering itself. Medians resist isolated ink and panel lines.
pub fn paper(source: &[u8], overlay: &mut [u8], w: usize, h: usize, bounds: [usize; 4]) -> bool {
    let [l, t, r, b] = bounds;
    if !valid(source, w, h) || source.len() != overlay.len() || l >= r || t >= b || r > w || b > h {
        return false;
    }
    let mut counts = [[0usize; 256]; 3];
    let mut n = 0;
    for y in t.saturating_sub(2)..(b + 2).min(h) {
        let outer = y < t || y >= b;
        for x in l.saturating_sub(2)..(r + 2).min(w) {
            if !outer && (l..r).contains(&x) {
                continue;
            }
            let i = (y * w + x) * 4;
            for c in 0..3 {
                counts[c][source[i + c] as usize] += 1;
            }
            n += 1;
        }
    }
    if n == 0 {
        return false;
    }
    let [red, green, blue] = counts.map(|hist| {
        let mut total = 0;
        hist.iter()
            .position(|v| {
                total += v;
                total > n / 2
            })
            .unwrap_or(0) as u8
    });
    let paper = [red, green, blue];
    let even = |v: usize, c: usize| v.abs_diff(usize::from(paper[c])) <= 12;
    // The least even channel. Around lines on 14 windows of a comic, paper had
    // 0.64 and more, drawings 0.35 and less.
    let level = (0..3).map(|c| {
        let near = counts[c].iter().enumerate().filter(|(v, _)| even(*v, c));
        near.map(|(_, n)| n).sum::<usize>()
    });
    let drawing = level.min().is_some_and(|near| near * 2 < n);
    let inside = inside(source, w, h, bounds, paper);
    if (drawing || inside.is_none()) && letters(source, overlay, w, h, bounds) {
        return true;
    }
    for y in t..b {
        let row = overlay[(y * w + l) * 4..(y * w + r) * 4]
            .as_chunks_mut::<4>()
            .0;
        for (x, px) in row.iter_mut().enumerate() {
            if inside.as_ref().is_none_or(|it| it[(y - t) * (r - l) + x]) {
                px.copy_from_slice(&[red, green, blue, 255]);
            }
        }
    }
    true
}

/// What `paper` paints for one box, cut out: where it lies on the page and its
/// pixels. The page itself is only read, so boxes that overlap do not change
/// each other. None when nothing is painted.
pub fn patch(
    source: &[u8],
    w: usize,
    h: usize,
    [l, t, r, b]: [usize; 4],
) -> Option<([usize; 4], Vec<u8>)> {
    if !valid(source, w, h) || l >= r || t >= b || r > w || b > h {
        return None;
    }
    let (left, top) = (l.saturating_sub(PAD), t.saturating_sub(PAD));
    let (width, height) = ((r + PAD).min(w) - left, (b + PAD).min(h) - top);
    let cut = |from: &[u8], w: usize, [l, t, r, b]: [usize; 4]| -> Vec<u8> {
        (t..b)
            .flat_map(|y| &from[(y * w + l) * 4..(y * w + r) * 4])
            .copied()
            .collect()
    };
    let near = cut(source, w, [left, top, left + width, top + height]);
    let mut layer = vec![0; near.len()];
    let inner = [l - left, t - top, r - left, b - top];
    if !paper(&near, &mut layer, width, height, inner) {
        return None;
    }
    let mut painted = [width, height, 0, 0];
    for at in (0..width * height).filter(|at| layer[at * 4 + 3] != 0) {
        let (x, y) = (at % width, at / width);
        let [l, t, r, b] = painted;
        painted = [l.min(x), t.min(y), r.max(x + 1), b.max(y + 1)];
    }
    let [l, t, r, b] = painted;
    (l < r).then(|| {
        (
            [left + l, top + t, left + r, top + b],
            cut(&layer, width, painted),
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reuse_requires_an_unambiguous_pixel_match_in_both_directions() {
        let shifted = |rows| Some(Shift { rows, columns: 80 });
        let row = 80 * 4;
        let mut data = vec![0u8; 200 * row];
        for (i, pixel) in data.as_chunks_mut::<4>().0.iter_mut().enumerate() {
            pixel[1] = ((i % 80) * 7 + i / 80) as u8;
        }
        let a = &data[..160 * row];
        let b = &data[40 * row..];
        assert_eq!(displacement(a, b, 80, 160), shifted(40));
        assert_eq!(displacement(b, a, 80, 160), shifted(-40));
        assert_eq!(displacement(a, a, 80, 160), shifted(0));
        let mut edited = b.to_vec();
        edited[50 * row + 4] ^= 1;
        assert_eq!(displacement(a, &edited, 80, 160), None);
        let repeated = data[..row * 7].repeat(24);
        assert_eq!(
            displacement(&repeated[..160 * row], &repeated[row * 8..], 80, 160),
            None
        );
        assert_eq!(displacement(a, b, 0, 160), None);
    }
    /// 160 rows from `top` of a page 120 wide, with a scroll bar in the last 15 columns and the
    /// line of a browser in the first row.
    fn view(top: usize) -> Vec<u8> {
        (0..160 * 120)
            .flat_map(|i| {
                let (x, y) = (i % 120, i / 120 + top);
                let bar = x >= 105 && (y - top).abs_diff(top / 2 + 20) < 20;
                if y == top {
                    return [90; 4];
                }
                [0, if bar { 9 } else { (x * 7 + y * y % 251) as u8 }, 0, 255]
            })
            .collect()
    }

    #[test]
    fn what_the_browser_draws_does_not_hide_that_the_page_was_scrolled() {
        let shift = displacement(&view(0), &view(40), 120, 160).unwrap();
        assert_eq!(shift.rows, 40);
        assert!((100..=105).contains(&shift.columns), "{shift:?}");
        let mut other = view(40);
        other[(70 * 120 + 60) * 4 + 1] ^= 1;
        assert_eq!(displacement(&view(0), &other, 120, 160), None);
    }

    #[test]
    fn translations_go_with_the_page_unless_their_balloon_was_cut() {
        let (old, new) = (view(40), view(80));
        let mut shown = old.clone();
        let mut letter = |left: usize, top: usize| {
            for at in (top..top + 8).flat_map(|y| (left..left + 8).map(move |x| y * 120 + x)) {
                shown[at * 4] = 200;
            }
        };
        letter(20, 60); // stays
        letter(60, 10); // leaves
        letter(20, 150); // was cut below
        let forth = displacement(&old, &new, 120, 160).unwrap();
        let carried = carry(&old, &shown, &new, 120, 160, forth).unwrap();
        let drawn = |data: &[u8]| -> Vec<usize> {
            (0..120 * 160).filter(|at| data[at * 4] == 200).collect()
        };
        let expected: Vec<usize> = (20..28)
            .flat_map(|y| (20..28).map(move |x| y * 120 + x))
            .collect();
        assert_eq!(drawn(&carried), expected);
        // Apart from that it is the new picture, with its own scroll bar.
        let mut rest = carried;
        for at in expected {
            rest[at * 4] = 0;
        }
        assert!(rest == new);
        // The other way the one above was cut.
        let back = displacement(&old, &view(0), 120, 160).unwrap();
        let carried = carry(&old, &shown, &view(0), 120, 160, back).unwrap();
        assert!(drawn(&carried).iter().all(|at| at / 120 >= 100));
        assert_eq!(carry(&old, &old, &new, 120, 160, forth), None);
    }

    #[test]
    fn fast_paper_preserves_unselected_pixels_and_samples_colour() {
        let mut src = [244, 180, 120, 255].repeat(100);
        src[4 * 44..4 * 46].fill(0);
        let mut layer = vec![0; 400];
        assert!(paper(&src, &mut layer, 10, 10, [3, 3, 7, 7]));
        assert_eq!(&layer[4 * 44..4 * 45], &[244, 180, 120, 255]);
        assert_eq!(
            layer
                .as_chunks::<4>()
                .0
                .iter()
                .filter(|p| p[3] != 0)
                .count(),
            16
        );
        assert!(!paper(&src, &mut layer, 10, 10, [0, 0, 11, 10]));
    }

    /// The patch laid on an empty page is the layer that `paper` paints.
    fn same_as_cut_out(page: &[u8], layer: &[u8], w: usize, h: usize, bounds: [usize; 4]) {
        let ([l, t, r, b], patch) = patch(page, w, h, bounds).unwrap();
        assert_eq!(patch.len(), (r - l) * (b - t) * 4);
        let mut laid = vec![0; layer.len()];
        for (y, row) in (t..b).zip(patch.chunks_exact((r - l) * 4)) {
            laid[(y * w + l) * 4..(y * w + r) * 4].copy_from_slice(row);
        }
        assert!(laid == layer);
    }

    /// A round balloon on a black page with a word in it, and what is painted
    /// of the box around the word.
    fn balloon(also: impl Fn(usize, usize) -> bool) -> (Vec<u8>, Vec<bool>) {
        let (side, box_) = (120, [24, 24, 96, 96]);
        let mut page = Vec::new();
        for (y, x) in (0..side).flat_map(|y| (0..side).map(move |x| (y, x))) {
            let far = (x as f64 - 60.0).hypot(y as f64 - 60.0);
            let word = (24..96).contains(&x) && (56..64).contains(&y) && x % 8 < 4;
            let dark = far > 46.0 || word || also(x, y);
            page.extend(if dark {
                [0, 0, 0, 255]
            } else {
                [250, 250, 250, 255]
            });
        }
        let mut layer = vec![0; page.len()];
        assert!(paper(&page, &mut layer, side, side, box_));
        same_as_cut_out(&page, &layer, side, side, box_);
        let painted = layer.as_chunks::<4>().0.iter().map(|p| p[3] != 0);
        (page, painted.collect())
    }

    #[test]
    fn fast_paper_stays_inside_the_balloon() {
        let (_, painted) = balloon(|_, _| false);
        let at = |x: usize, y: usize| painted[y * 120 + x];
        // The corners of the box are outside.
        assert!(
            ![(24, 24), (95, 24), (24, 95), (95, 95)]
                .map(|(x, y)| at(x, y))
                .contains(&true)
        );
        // The word is covered, up to the edge of the box that it touches.
        assert!((24..96).all(|x| (56..64).all(|y| at(x, y))));
        assert!(at(60, 24) && at(60, 95));
    }

    #[test]
    fn fast_paper_keeps_the_drawing_between_printed_letters() {
        // Slanted grey strokes, and on them two columns of black squares with a light rim.
        let (w, h) = (120, 160);
        let art = |x: usize, y: usize| {
            if (x + y) % 40 < 2 {
                40
            } else {
                90 + (x + y) as u8 / 2
            }
        };
        let cell = |x: usize, y: usize, grow: usize| {
            [36, 66].iter().any(|&left| {
                (0..5).any(|row| {
                    let top = 32 + row * 20;
                    (left - grow..left + 14 + grow).contains(&x)
                        && (top - grow..top + 14 + grow).contains(&y)
                })
            })
        };
        let mut page = Vec::new();
        for (y, x) in (0..h).flat_map(|y| (0..w).map(move |x| (y, x))) {
            let v = match (cell(x, y, 0), cell(x, y, 2)) {
                (true, _) => 0,
                (_, true) => 250,
                _ => art(x, y),
            };
            page.extend([v, v, v, 255]);
        }
        let mut layer = vec![0; page.len()];
        assert!(paper(&page, &mut layer, w, h, [34, 30, 82, 128]));
        same_as_cut_out(&page, &layer, w, h, [34, 30, 82, 128]);
        // At two sides of the page too.
        let mut corner = vec![0; page.len()];
        assert!(paper(&page, &mut corner, w, h, [0, 0, 82, 128]));
        same_as_cut_out(&page, &corner, w, h, [0, 0, 82, 128]);
        let at = |x: usize, y: usize| &layer[(y * w + x) * 4..][..4];
        for (y, x) in (30..128).flat_map(|y| (34..82).map(move |x| (y, x))) {
            if cell(x, y, 0) {
                // As light as the ground there, neither black nor white.
                assert_eq!(at(x, y)[3], 255, "{x} {y}");
                assert!((90..=240).contains(&at(x, y)[0]), "{x} {y} {:?}", at(x, y));
            }
        }
        // Between the columns the drawing stays.
        let kept = (30..128).filter(|y| at(58, *y)[3] == 0).count();
        assert!(kept > 60, "{kept}");
    }

    #[test]
    fn fast_paper_covers_the_whole_box_on_a_drawing() {
        // A line through the middle: the lettering may hang on it.
        let (_, painted) = balloon(|x, y| x.abs_diff(y) < 2);
        assert_eq!(painted.iter().filter(|p| **p).count(), 72 * 72);
    }
}
