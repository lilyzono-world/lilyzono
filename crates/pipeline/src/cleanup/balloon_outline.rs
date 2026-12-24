//! A white-edged note can interrupt the outline on the original page. Follow
//! the surviving stroke around the balloon, not the edges of the text mask.
use super::luma;
use crate::components::{parts, spread};
use std::f64::consts::FRAC_PI_3;

type Point = (f64, f64);

/// Darker than this is the outline.
const LINE: f64 = 155.0;
/// The balloon's paper is lighter than this.
const PAPER: f64 = 200.0;
/// Shortest and longest break that is closed.
const MIN_GAP: f64 = 5.0;
const MAX_GAP: f64 = 110.0;
/// The direction of an end is read from this much of the outline behind it.
const REACH: f64 = 14.0;
/// On average, so far behind the end.
const BEHIND: f64 = 5.0;
/// How far the direction of an end can be off, in radians.
const UNSURE: f64 = 0.12;
/// The widest outline.
const WIDEST: f64 = 8.0;
/// The outline may lie this far from where that direction puts it.
const LOOSE: f64 = 2.5;
/// The closest band used to find a stroke's contact with the mask.
const TOUCH: f32 = 2.5;

/// One end of the outline at the break: where it is, which way it leads on, its width, and the
/// pixels this was read from.
struct End {
    at: Point,
    way: Point,
    width: f64,
    ink: Vec<usize>,
}

impl End {
    /// Points next to the end on the side of the balloon's middle, where its paper has to be.
    /// Beside a line of the drawing are other lines.
    fn beside(&self, centre: Point) -> impl Iterator<Item = Point> {
        let to_centre = (centre.0 - self.at.0, centre.1 - self.at.1);
        let side = (self.way.0 * to_centre.1 - self.way.1 * to_centre.0).signum();
        let inward = (-self.way.1 * side, self.way.0 * side);
        let (at, way, edge) = (self.at, self.way, self.width / 2. + 4.);
        (2..=5).flat_map(move |back| {
            let back = f64::from(back) * 2.;
            (0..=5).map(move |away| {
                let away = edge + f64::from(away) * 2.;
                (
                    at.0 - way.0 * back + inward.0 * away,
                    at.1 - way.1 * back + inward.1 * away,
                )
            })
        })
    }
}

struct StrokeContact {
    ink: Vec<usize>,
    candidates: Vec<usize>,
}

/// Transparent overlay for one HighRes balloon with a margin around it. Only
/// the masked pixels of a supported arc replace the inpaint.
pub fn repair(page: &[u8], mask: &[u8], w: usize, h: usize) -> Option<Vec<u8>> {
    let n = w.checked_mul(h)?;
    if w.min(h) < 40 || n > 1_000_000 || page.len() != n * 4 || mask.len() != page.len() {
        return None;
    }
    let dark: Vec<bool> = (0..n).map(|i| luma(page, 4 * i) < LINE).collect();
    let masked: Vec<bool> = (0..n).map(|i| mask[4 * i + 3] >= 128).collect();
    let centre = ((w - 1) as f64 / 2., (h - 1) as f64 / 2.);
    let (mut ends, contacts) = ends(&dark, &masked, w, h);
    let paper_beside = |end: &End| {
        end.beside(centre).all(|(x, y)| {
            let (x, y) = (x.round(), y.round());
            let on_page = x >= 0. && y >= 0. && x < w as f64 && y < h as f64;
            let i = y.max(0.) as usize * w + x.max(0.) as usize;
            on_page && (masked[i] || luma(page, 4 * i) >= PAPER)
        })
    };
    ends.retain(paper_beside);
    let mut arcs = Vec::new();
    for (i, a) in ends.iter().enumerate() {
        for (j, b) in ends.iter().enumerate().skip(i + 1) {
            if let Some((curve, cost)) = bridge([a, b], centre)
                && crossed(&curve, &dark, &masked, w, h)
            {
                arcs.push((cost, i, j, curve));
            }
        }
    }
    // A line of the drawing can go on under the note too, much thinner than the outline.
    let widths = |i: usize, j: usize| ends[i].width + ends[j].width;
    let widest = (arcs.iter())
        .map(|arc| widths(arc.1, arc.2))
        .fold(0., f64::max);
    arcs.retain(|arc| widths(arc.1, arc.2) > widest * 0.6);
    arcs.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut used = vec![false; ends.len()];
    let mut out = vec![0; n * 4];
    for (_, i, j, curve) in arcs {
        if !used[i] && !used[j] {
            (used[i], used[j]) = (true, true);
            draw(&mut out, &masked, &curve, [&ends[i], &ends[j]], w);
        }
    }
    // A stroke connected to the tail can touch the mask along two different directions.
    // Try its branches only when no pair of ordinary ends could be joined.
    if !used.contains(&true) {
        let best = ends
            .iter()
            .enumerate()
            .flat_map(|(i, a)| {
                branches(a, &contacts, &masked, w, h)
                    .filter(paper_beside)
                    .filter_map(move |b| {
                        bridge([a, &b], centre).map(|(curve, cost)| (cost, i, b, curve))
                    })
            })
            .filter(|(_, _, _, curve)| crossed(curve, &dark, &masked, w, h))
            .min_by(|a, b| a.0.total_cmp(&b.0));
        if let Some((_, i, b, curve)) = best {
            draw(&mut out, &masked, &curve, [&ends[i], &b], w);
            ends.push(b);
            used[i] = true;
            used.push(true);
        }
    }
    used.contains(&true).then(|| {
        let colour = ink(page, &ends, &used);
        for pixel in out.as_chunks_mut::<4>().0.iter_mut().filter(|p| p[3] > 0) {
            pixel[..3].copy_from_slice(&colour);
        }
        out
    })
}

/// Where strokes outside the mask run into it. Under the mask the outline is repainted, so
/// what shows of it there does not count.
fn ends(dark: &[bool], masked: &[bool], w: usize, h: usize) -> (Vec<End>, Vec<StrokeContact>) {
    let distance = masked.iter().map(|&m| if m { 0. } else { f32::INFINITY });
    let away = spread(distance.collect(), w, h);
    let open: Vec<bool> = (0..w * h).map(|i| dark[i] && !masked[i]).collect();
    let mut found: Vec<End> = Vec::new();
    // Dots of a screentone and pieces of letters are smaller than this.
    let mut contacts = Vec::new();
    for part in parts(&open, w, h, true)
        .into_iter()
        .filter(|part| part.len() >= 24)
    {
        let mut long = Vec::new();
        // Beside the mask first, then where the outline fades out before it.
        for near in [TOUCH, 5.0] {
            let mut touching = vec![false; w * h];
            part.iter().for_each(|&i| touching[i] = away[i] < near);
            for tip in parts(&touching, w, h, true) {
                let sum = tip.iter().fold((0, 0), |s, i| (s.0 + i % w, s.1 + i / w));
                let count = tip.len() as f64;
                let middle = (sum.0 as f64 / count, sum.1 as f64 / count);
                let known = |e: &End| (e.at.0 - middle.0).hypot(e.at.1 - middle.1) < 8.;
                if !found.iter().any(known) {
                    found.extend(end(&part, middle, w));
                }
                // A normal contact is only a few pixels wide. A contact extending
                // beyond the fitting radius can contain a tail joined to the outline.
                if near == TOUCH
                    && tip.iter().any(|&p| {
                        ((p % w) as f64 - middle.0).hypot((p / w) as f64 - middle.1) > REACH
                    })
                {
                    long.extend(tip);
                }
            }
        }
        if !long.is_empty() {
            contacts.push(StrokeContact {
                ink: part,
                candidates: long,
            });
        }
    }
    (found, contacts)
}

/// At a long contact, look for ink trailing away from the opposite end. A tail
/// going sideways into the gap should not contribute to this direction fit.
fn branches<'a>(
    a: &'a End,
    contacts: &'a [StrokeContact],
    masked: &'a [bool],
    w: usize,
    h: usize,
) -> impl Iterator<Item = End> + 'a {
    let point = move |i: usize| ((i % w) as f64, (i / w) as f64);
    contacts.iter().flat_map(move |contact| {
        contact.candidates.iter().filter_map(move |&i| {
            let tip = point(i);
            let v = (a.at.0 - tip.0, a.at.1 - tip.1);
            let gap = v.0.hypot(v.1);
            if !(MIN_GAP..=MAX_GAP).contains(&gap) {
                return None;
            }
            let forward = (v.0 / gap, v.1 / gap);
            let behind: Vec<_> = contact
                .ink
                .iter()
                .copied()
                .filter(|&p| {
                    let p = point(p);
                    let d = (p.0 - tip.0, p.1 - tip.1);
                    d.0.hypot(d.1) <= REACH && d.0 * forward.0 + d.1 * forward.1 <= 1.
                })
                .collect();
            let b = end(&behind, tip, w)?;
            // Ignore ink that just runs along the edge of the mask.
            (2..=5)
                .all(|s| {
                    let s = f64::from(s);
                    let x = (b.at.0 + s * b.way.0).round();
                    let y = (b.at.1 + s * b.way.1).round();
                    (0. ..w as f64).contains(&x)
                        && (0. ..h as f64).contains(&y)
                        && masked[y as usize * w + x as usize]
                })
                .then_some(b)
        })
    })
}

/// An intentional opening extends beyond the mask or has no lettering at it. Requires the mask
/// all along the arc, and masked ink beside it.
fn crossed(curve: &[Point], dark: &[bool], masked: &[bool], w: usize, h: usize) -> bool {
    let index = |(x, y): Point| {
        let (u, v) = (x.round(), y.round());
        (u >= 0. && v >= 0. && u < w as f64 && v < h as f64).then(|| v as usize * w + u as usize)
    };
    let mut ink = false;
    let between = 1..curve.len().saturating_sub(1);
    let (mut under, near) = (0, 8);
    for (k, &(x, y)) in curve
        .iter()
        .enumerate()
        .filter(|(k, _)| between.contains(k))
    {
        // What is left of the outline between the letters lies on the curve too.
        let hidden = index((x, y)).is_some_and(|i| masked[i] || dark[i]);
        under += usize::from(hidden);
        // Close to the ends the outline can fade out before the mask begins.
        if !hidden && (near..curve.len().saturating_sub(near)).contains(&k) {
            return false;
        }
        let (a, b) = (curve[k - 1], curve[k + 1]);
        let l = (b.0 - a.0).hypot(b.1 - a.1).max(1e-6);
        let side = ((a.1 - b.1) / l, (b.0 - a.0) / l);
        for offset in [-5., -3., 3., 5.] {
            let j = index((x + side.0 * offset, y + side.1 * offset));
            ink |= j.is_some_and(|j| masked[j] && dark[j]);
        }
    }
    ink && under * 3 >= curve.len() * 2
}

/// Covers the masked pixels under the arc, whose width goes over from one end to the other.
fn draw(out: &mut [u8], masked: &[bool], curve: &[Point], ends: [&End; 2], w: usize) {
    let h = masked.len() / w;
    for (k, pair) in curve.windows(2).enumerate() {
        let t = k as f64 / (curve.len() - 1) as f64;
        let half = (ends[0].width * (1. - t) + ends[1].width * t) / 2.;
        let (a, b) = (pair[0], pair[1]);
        let reach = half + 1.;
        let from = |v: f64| (v - reach).floor().max(0.) as usize;
        let to = |v: f64, end: usize| ((v + reach).ceil().max(0.) as usize + 1).min(end);
        for y in from(a.1.min(b.1))..to(a.1.max(b.1), h) {
            for x in from(a.0.min(b.0))..to(a.0.max(b.0), w) {
                let i = y * w + x;
                let cover = (half + 0.5 - distance((x as f64, y as f64), a, b)).clamp(0., 1.);
                if masked[i] {
                    out[4 * i + 3] = out[4 * i + 3].max((cover * 255.).round() as u8);
                }
            }
        }
    }
}

/// The colour in the middle of the strokes that were joined.
fn ink(page: &[u8], ends: &[End], used: &[bool]) -> [u8; 3] {
    let joined = ends.iter().zip(used).filter(|(_, used)| **used);
    let mut inks: Vec<usize> = joined
        .flat_map(|(end, _)| end.ink.iter().copied())
        .collect();
    inks.sort_by(|&a, &b| luma(page, 4 * a).total_cmp(&luma(page, 4 * b)));
    let i = inks.get(inks.len() / 4).map_or(0, |i| i * 4);
    [page[i], page[i + 1], page[i + 2]]
}

/// Reads the end of a stroke at `tip` from the ink behind it. A corner, a tail or a
/// line of the drawing that joins there is no end that can be led on.
fn end(line: &[usize], tip: Point, w: usize) -> Option<End> {
    let point = |i: usize| ((i % w) as f64, (i / w) as f64);
    let far = |p: Point| (p.0 - tip.0).hypot(p.1 - tip.1);
    let ink: Vec<usize> = (line.iter().copied())
        .filter(|&i| far(point(i)) <= REACH)
        .collect();
    let mut near: Vec<Point> = ink.iter().map(|&i| point(i)).collect();
    let all = near.len();
    let (mut at, mut way, mut width) = (tip, (0., 0.), WIDEST);
    // A dot of a screentone or a thin line behind can touch the outline. It is left out, and
    // the direction read again.
    for _ in 0..4 {
        let middle = |from: f64, to: f64| -> Option<Point> {
            let found = near.iter().filter(|&&p| (from..=to).contains(&far(p)));
            let (x, y, count) = found.fold((0., 0., 0.), |s, p| (s.0 + p.0, s.1 + p.1, s.2 + 1.));
            (count > 0.).then_some((x / count, y / count))
        };
        let behind = middle(REACH - 5., REACH)?;
        at = middle(0., 3.)?;
        let length = (at.0 - behind.0).hypot(at.1 - behind.1);
        if length < REACH / 2. {
            return None;
        }
        way = ((at.0 - behind.0) / length, (at.1 - behind.1) / length);
        let on = (near.iter()).map(|p| (p.0 - at.0) * way.0 + (p.1 - at.1) * way.1);
        let (first, last) = on.fold((0f64, 0f64), |(a, b), v| (a.min(v), b.max(v)));
        width = near.len() as f64 / (last - first + 1.);
        let off = |p: &Point| ((p.0 - at.0) * way.1 - (p.1 - at.1) * way.0).abs();
        near.retain(|p| off(p) <= width / 2. + LOOSE);
    }
    (near.len() * 5 >= all * 4 && (0.7..=WIDEST).contains(&width)).then_some(End {
        at,
        way,
        width,
        ink,
    })
}

/// The arc between both ends, about one point a pixel, and how far it is from an even one. Each
/// end has to turn towards the other around the middle of the balloon.
fn bridge([a, b]: [&End; 2], centre: Point) -> Option<(Vec<Point>, f64)> {
    let chord = (b.at.0 - a.at.0, b.at.1 - a.at.1);
    let length = chord.0.hypot(chord.1);
    let widths = (a.width / b.width).max(b.width / a.width);
    if !(MIN_GAP..=MAX_GAP).contains(&length) || widths > 1.8 {
        return None;
    }
    let cross = |u: Point, v: Point| u.0 * v.1 - u.1 * v.0;
    let turn = |from: Point, to: Point| cross(from, to).atan2(from.0 * to.0 + from.1 * to.1);
    let to_centre = (centre.0 - a.at.0, centre.1 - a.at.1);
    let inside = cross(chord, to_centre).signum();
    let turns = [
        turn(a.way, chord) * inside,
        turn(chord, (-b.way.0, -b.way.1)) * inside,
    ];
    let uneven = (turns[0] - turns[1]).abs();
    // A line of the drawing goes on straight, where an outline turns about as much as the way
    // around the centre.
    let radius = to_centre.0.hypot(to_centre.1).max(1.);
    let even = (length + 2. * BEHIND) / radius;
    let bend = turns[0] + turns[1];
    if turns.iter().any(|t| !(-UNSURE..=FRAC_PI_3).contains(t))
        || uneven > 0.6
        || !(even * 0.3 - UNSURE..=even * 3.).contains(&bend)
    {
        return None;
    }
    // The directions were read a little way behind the ends, and the outline turned on since.
    let lag = bend / (length + 2. * BEHIND) * BEHIND * inside;
    let rotate = |v: Point, by: f64| {
        let (sin, cos) = by.sin_cos();
        (v.0 * cos - v.1 * sin, v.0 * sin + v.1 * cos)
    };
    let (on, back) = (rotate(a.way, lag), rotate(b.way, -lag));
    // Handles that follow a circle exactly when both ends turn alike.
    let bend = (bend - 2. * lag.abs()).max(0.05);
    let handle = length * (4. / 3. * (bend / 4.).tan()) / (2. * (bend / 2.).sin());
    let points = [
        a.at,
        (a.at.0 + on.0 * handle, a.at.1 + on.1 * handle),
        (b.at.0 + back.0 * handle, b.at.1 + back.1 * handle),
        b.at,
    ];
    let steps = length.ceil() as usize + 1;
    let at = |t: f64| {
        let s = 1. - t;
        let weights = [s * s * s, 3. * s * s * t, 3. * s * t * t, t * t * t];
        (weights.iter().zip(&points)).fold((0., 0.), |p, (k, q)| (p.0 + k * q.0, p.1 + k * q.1))
    };
    let curve = (0..=steps).map(|i| at(i as f64 / steps as f64)).collect();
    Some((curve, length * (1. + uneven)))
}

fn distance(p: Point, a: Point, b: Point) -> f64 {
    let v = (b.0 - a.0, b.1 - a.1);
    let l = v.0 * v.0 + v.1 * v.1;
    let t = if l > 0. {
        ((p.0 - a.0) * v.0 + (p.1 - a.1) * v.1) / l
    } else {
        0.
    };
    let t = t.clamp(0., 1.);
    (p.0 - a.0 - v.0 * t).hypot(p.1 - a.1 - v.1 * t)
}

#[cfg(test)]
mod tests {
    use super::*;

    const W: usize = 260;
    const H: usize = 320;
    const HALVES: Point = (108., 138.);

    /// How far a pixel lies from the outline of the drawn balloon, roughly.
    fn off(x: usize, y: usize) -> f64 {
        let (u, v) = (x as f64 - W as f64 / 2., y as f64 - H as f64 / 2.);
        let r = (u / HALVES.0).hypot(v / HALVES.1);
        let slope = (u / HALVES.0.powi(2)).hypot(v / HALVES.1.powi(2)) / r.max(1e-6);
        (r - 1.) / slope.max(1e-6)
    }

    /// An oval balloon with a note of `letters` rows of bars and a white rim over its outline.
    /// Returns the page, the mask over the note, and the page without the note.
    fn crossed(centre: (usize, usize), high: usize) -> (Vec<u8>, Vec<u8>, Vec<u8>) {
        let mut art = Vec::new();
        for i in 0..W * H {
            let v = ((off(i % W, i / W).abs() - 1.) * 255.).clamp(0., 255.) as u8;
            art.extend([v, v, v, 255]);
        }
        let (mut page, mut mask) = (art.clone(), vec![0; art.len()]);
        for y in centre.1 - high / 2..centre.1 + high / 2 {
            for x in centre.0 - 20..centre.0 + 20 {
                let i = 4 * (y * W + x);
                let inner = (centre.0 - 14..centre.0 + 14).contains(&x)
                    && (centre.1 - high / 2 + 6..centre.1 + high / 2 - 6).contains(&y);
                page[i..i + 3].fill(if inner && y % 12 < 5 { 0 } else { 255 });
                mask[i + 3] = 255;
            }
        }
        (page, mask, art)
    }

    #[test]
    fn a_long_break_follows_the_oval() {
        for (centre, high) in [
            ((222, 220), 80),
            ((60, 60), 60),
            ((130, 22), 30),
            ((25, 190), 90),
        ] {
            let (page, mask, art) = crossed(centre, high);
            let layer = repair(&page, &mask, W, H).unwrap_or_else(|| panic!("open at {centre:?}"));
            for i in 0..W * H {
                let far = off(i % W, i / W).abs();
                let alpha = layer[4 * i + 3];
                assert!(mask[4 * i + 3] > 0 || alpha == 0, "drew beside the mask");
                assert!(
                    far < 3.3 || alpha == 0,
                    "{centre:?}: ink {far} from the oval"
                );
                if mask[4 * i + 3] > 0 && art[4 * i] == 0 && far < 0.3 {
                    assert!(alpha > 100, "{centre:?}: open at {},{}", i % W, i / W);
                }
            }
        }
    }

    /// A note ends along a tail where it joins the lower-left edge of the oval.
    /// The mask touches the tail and the oval in one long connected contact.
    fn at_tail(with_letters: bool, mask_split: bool) -> (Vec<u8>, Vec<u8>) {
        let mut page = Vec::new();
        let mut mask = vec![0; W * H * 4];
        let join = (68., 273.);
        let base = (7., 289.);
        for y in 0..H {
            for x in 0..W {
                let p = (x as f64, y as f64);
                let oval = off(x, y).abs() < 2.2 && (y < 280 || !(88..=96).contains(&x));
                let tail = distance(p, base, join) < 2.2;
                let edge = if p.0 <= join.0 {
                    join.1 + (join.0 - p.0) * (base.1 - join.1) / (join.0 - base.0)
                } else {
                    join.1 + (p.0 - join.0) * 0.48
                };
                let covered = (27..105).contains(&x) && y >= 229 && p.1 < edge;
                let letter =
                    with_letters && (38..94).contains(&x) && (235..269).contains(&y) && y % 12 < 5;
                let ink = if covered { letter } else { oval || tail };
                let v = if ink { 0 } else { 255 };
                page.extend([v, v, v, 255]);
                if covered && (!mask_split || !(243..252).contains(&y)) {
                    mask[4 * (y * W + x) + 3] = 255;
                }
            }
        }
        (page, mask)
    }

    #[test]
    fn note_at_a_tail_joins_only_the_masked_outline() {
        let (page, mask) = at_tail(true, false);
        let layer = repair(&page, &mask, W, H).expect("missing arc at the tail");
        for (i, p) in layer.as_chunks::<4>().0.iter().enumerate() {
            let (x, y) = (i % W, i / W);
            if p[3] != 0 {
                assert!(mask[4 * i + 3] != 0, "painted outside the mask at {x},{y}");
                assert!(off(x, y).abs() < 4., "painted beside the oval at {x},{y}");
            }
            if (232..270).contains(&y) && x < W / 2 && off(x, y).abs() < 0.45 {
                assert!(p[3] > 100, "open arc at {x},{y}");
            }
        }
    }

    #[test]
    fn open_outline_beside_the_tail_stays_open() {
        for (page, mask) in [at_tail(false, false), at_tail(true, true)] {
            assert!(repair(&page, &mask, W, H).is_none());
        }
    }

    #[test]
    fn an_opening_without_letters_stays_open() {
        let (page, mut mask, _) = crossed((222, 220), 80);
        // The mask covers only one half of the opening.
        for i in 0..W * H {
            if i / W > 215 {
                mask[4 * i + 3] = 0;
            }
        }
        let clear = |i: usize| i / W > 215 && i / W < 262 && i % W > 200;
        let mut page = page;
        for i in (0..W * H).filter(|&i| clear(i)) {
            page[4 * i..4 * i + 3].fill(255);
        }
        assert!(repair(&page, &mask, W, H).is_none());
    }
}
