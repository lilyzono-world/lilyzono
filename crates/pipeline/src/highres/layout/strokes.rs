//! Narrows a mask to the strokes of its letters and their white rim.
//!
//! The steps before this one join strokes into patches and grow them, which takes in the art that
//! shows between the strokes. That art is the original and better than any repair, so it stays.
//! What is lettering is read from the model's own masks: they follow the strokes closely but are
//! coarse, so they only tell which ink on the page is meant.

use super::InstanceMask;
use crate::components::{parts, spread};
use image::{GrayImage, Luma, Rgb, RgbImage};

/// Darker than this is ink, and lighter than that is paper.
pub(super) const INK: u8 = 112;
/// The middle of a stroke printed in black, however small.
const BLACK: u8 = 50;
pub(super) const PAPER: u8 = 235;
/// Small print is thinner than a pixel in places, so its ink is not black.
const SMALL_INK: u8 = 150;
pub(super) const FAINT: u8 = 205;
/// The page around the mask that is looked at.
const PAD: i64 = 64;
/// The widest rim that is looked for, in pixels.
const MAX_RIM: usize = 12;
/// Letters on plain paper: nothing this close to them can be harmed.
const PLAIN_RIM: f32 = 3.0;
/// The soft edge of a stroke or of its rim.
const SOFT: f32 = 1.5;
/// How much lighter a pixel that is part of the rim is than the picture after it.
const BLEND: u8 = 8;
/// Ink thinner than this part of a letter's stroke is not its body.
const BODY: f32 = 0.6;
/// How far a stroke may bend where it is followed out of the mask, as a cosine.
const STRAIGHT: f32 = 0.94;
/// A screentone has at least this many dots, each narrower than so many pixels.
const MIN_DOTS: usize = 24;
const DOT: usize = 9;
/// A white speck beside the letters that is no part of the drawing.
const SPECK: usize = 14;
/// The channels of a printed colour lie at least this far apart.
const COLOUR: u8 = 40;

struct Patch {
    w: usize,
    h: usize,
    gray: Vec<u8>,
    mask: Vec<bool>,
    ink: Vec<bool>,
    /// Where the model saw letters, and the same with a cell of its mask around it.
    seen: Vec<bool>,
    close: Vec<bool>,
}

impl Patch {
    /// Pixels the model saw as letters, for the greater part.
    fn lettering(&self, pixels: &[usize]) -> bool {
        pixels.iter().filter(|&&i| self.close[i]).count() * 2 >= pixels.len()
    }

    /// A spot as small and compact as a dot of screentone, which the model did not see as a letter.
    fn dot(&self, pixels: &[usize]) -> bool {
        let extent = |at: fn(usize, usize) -> usize| {
            let at = pixels.iter().map(|&i| at(i, self.w));
            at.clone().max().unwrap_or(0) - at.min().unwrap_or(0)
        };
        pixels.iter().filter(|&&i| self.seen[i]).count() * 2 < pixels.len()
            && extent(|i, w| i % w) < DOT
            && extent(|i, w| i / w) < DOT
    }

    /// Distance of every pixel to the nearest one in `set`.
    fn from(&self, set: &[bool]) -> Vec<f32> {
        spread(
            (set.iter().map(|&s| if s { 0.0 } else { f32::INFINITY })).collect(),
            self.w,
            self.h,
        )
    }

    fn parts(&self, set: &[bool], corners: bool) -> Vec<Vec<usize>> {
        parts(set, self.w, self.h, corners)
    }
}

/// Distance to the nearest pixel that is not set, by steps to the eight neighbours.
fn depth(set: &[bool], w: usize, h: usize) -> Vec<f32> {
    let start: Vec<f32> = (set.iter().map(|&s| if s { f32::INFINITY } else { 0.0 })).collect();
    spread(start, w, h)
}

/// Half the width of the letters' strokes.
fn stroke(patch: &Patch) -> f32 {
    let depth = depth(&patch.ink, patch.w, patch.h);
    let (w, h) = (patch.w, patch.h);
    let mut ridge: Vec<f32> = Vec::new();
    for y in 1..h - 1 {
        for x in 1..w - 1 {
            let i = y * w + x;
            if patch.mask[i]
                && patch.ink[i]
                && patch.close[i]
                && [
                    i - 1,
                    i + 1,
                    i - w,
                    i + w,
                    i - w - 1,
                    i - w + 1,
                    i + w - 1,
                    i + w + 1,
                ]
                .iter()
                .all(|&j| depth[j] <= depth[i])
            {
                ridge.push(depth[i]);
            }
        }
    }
    ridge.sort_by(f32::total_cmp);
    let total: f32 = ridge.iter().map(|d| d * d).sum();
    let mut sum = 0.0;
    for &d in &ridge {
        sum += d * d;
        if sum >= total * 0.5 {
            return d;
        }
    }
    0.0
}

/// Ink that is as thick as the letters, and the thinner ends of it that the model saw as well;
/// then ink that is as thick but goes past the letters. On a `screen` single dots are not ink.
fn body(patch: &Patch, half: f32, screen: bool) -> (Vec<bool>, Vec<bool>) {
    let depth = depth(&patch.ink, patch.w, patch.h);
    let least = (half * BODY).max(1.0);
    let start = (0..depth.len())
        .map(|i| {
            if patch.mask[i] && patch.ink[i] && depth[i] >= least {
                -depth[i]
            } else {
                f32::INFINITY
            }
        })
        .collect();
    let reach = spread(start, patch.w, patch.h);
    let thick: Vec<bool> = (0..depth.len())
        .map(|i| patch.ink[i] && patch.mask[i] && reach[i] <= 1.0)
        .collect();
    let mut beyond = vec![0; depth.len()];
    for part in patch.parts(&patch.ink, true) {
        let outside = part.iter().filter(|&&i| !patch.mask[i]).count();
        part.into_iter().for_each(|i| beyond[i] = outside);
    }
    let mut letters = vec![false; depth.len()];
    let mut art = vec![false; depth.len()];
    for part in patch.parts(&thick, true) {
        let seen = part.iter().filter(|&&i| patch.seen[i]).count() * 100 / part.len();
        // An outline that a letter touches goes on without it, and the model sees less of it.
        let runs_by = beyond[part[0]] * 2 > part.len() && seen < 65;
        let set = if runs_by {
            &mut art
        } else if patch.lettering(&part) && !(screen && patch.dot(&part)) {
            &mut letters
        } else {
            continue;
        };
        part.into_iter().for_each(|i| set[i] = true);
    }
    let near = patch.from(&letters);
    let thin: Vec<bool> = (0..depth.len())
        .map(|i| patch.ink[i] && patch.mask[i] && patch.seen[i] && !letters[i] && !art[i])
        .collect();
    for part in patch.parts(&thin, true) {
        if part.iter().any(|&i| near[i] <= SOFT) {
            part.into_iter().for_each(|i| letters[i] = true);
        }
    }
    (letters, art)
}

/// Readings beside the letters: small, alone on white, and grey at this size. The model does not
/// see all of them. The others are told by their shape, since they are printed about half as
/// large as the letters and in proportion to them; dots of a screentone lie closer together.
fn readings(patch: &Patch, near: &[f32], half: f32, screen: bool) -> Vec<usize> {
    let faint: Vec<bool> = (0..near.len())
        .map(|i| patch.gray[i] < FAINT && near[i] > SOFT + 1.0)
        .collect();
    let gap = patch.from(&faint);
    let pieces = |within: f32| {
        let close: Vec<bool> = gap.iter().map(|&d| d <= within).collect();
        patch.parts(&close, false).into_iter().filter(|part| {
            part.iter().all(|&i| patch.mask[i] || !faint[i])
                && part.iter().filter(|&&i| patch.gray[i] < SMALL_INK).count() >= 6
        })
    };
    let seen = pieces(1.0).filter(|part| patch.lettering(part) && !(screen && patch.dot(part)));
    let shaped = pieces(2.5).filter(|part| {
        let ink = || part.iter().filter(|&&i| faint[i]);
        let extent = |at: fn(usize, usize) -> usize| {
            let at = ink().map(|&i| at(i, patch.w));
            (at.clone().max().unwrap_or(0) - at.min().unwrap_or(0) + 1) as f32
        };
        let size = extent(|i, w| i % w).max(extent(|i, w| i / w));
        size <= half * 5.0 && size >= half * 2.0 && ink().count() as f32 >= size * half * 0.4
    });
    seen.chain(shaped).flatten().filter(|&i| faint[i]).collect()
}

/// Where a letter's stroke leaves the mask, the ink that carries it on: as wide as before and
/// straight, with a white rim on a grey picture, up to its end or to the line it runs into. On
/// white paper there is no telling a stroke from a drawn line.
fn runs_on(patch: &Patch, letters: &[bool], half: f32) -> Vec<usize> {
    let (w, h) = (patch.w as f32, patch.h as f32);
    let index = |x: f32, y: f32| {
        let inside = x >= 0.0 && y >= 0.0 && x < w - 0.5 && y < h - 0.5;
        inside.then(|| y.round() as usize * patch.w + x.round() as usize)
    };
    let ink = |x: f32, y: f32| index(x, y).is_some_and(|i| patch.ink[i]);
    let near = patch.from(letters);
    let leaving: Vec<bool> = (0..near.len())
        .map(|i| patch.ink[i] && !patch.mask[i] && near[i] <= SOFT)
        .collect();
    let middle = |pixels: &mut dyn Iterator<Item = usize>| {
        let (mut x, mut y, mut n) = (0.0, 0.0, 0.0f32);
        pixels.for_each(|i| {
            (x, y, n) = (x + (i % patch.w) as f32, y + (i / patch.w) as f32, n + 1.0);
        });
        (x / n.max(1.0), y / n.max(1.0))
    };
    let mut found = Vec::new();
    for exit in patch.parts(&leaving, true) {
        let mut at = middle(&mut exit.into_iter());
        let ahead = half * 4.0 + 4.0;
        let to = middle(&mut (0..letters.len()).filter(|&i| {
            let (dx, dy) = ((i % patch.w) as f32 - at.0, (i / patch.w) as f32 - at.1);
            patch.ink[i] && !patch.mask[i] && dx * dx + dy * dy <= ahead * ahead
        }));
        let unit = |x: f32, y: f32| {
            let length = (x * x + y * y).sqrt().max(1e-3);
            (x / length, y / length)
        };
        let mut along = unit(to.0 - at.0, to.1 - at.1);
        // A line of the drawing ends at the side of a stroke, which then goes on both ways.
        let meets_a_side = (1..=ahead as usize).any(|back| {
            let back = back as f32;
            let (x, y) = (at.0 - along.0 * back, at.1 - along.1 * back);
            let runs = |sign: f32| {
                (0..=(half * 3.0 + 2.0) as usize)
                    .all(|d| ink(x - along.1 * sign * d as f32, y + along.0 * sign * d as f32))
            };
            runs(1.0) && runs(-1.0)
        });
        if meets_a_side {
            continue;
        }
        let mut stretch = Vec::new();
        let mut start = along;
        let (mut steps, mut rim, mut tone) = (0, 0, 0);
        let ended = loop {
            let across = (-along.1, along.0);
            let side = |sign: f32| {
                let mut d = 0.0;
                while d <= half * 4.0 + 2.0
                    && ink(at.0 + across.0 * sign * d, at.1 + across.1 * sign * d)
                {
                    d += 0.5;
                }
                d
            };
            if index(at.0, at.1).is_none()
                || (steps > 16 && along.0 * start.0 + along.1 * start.1 < STRAIGHT)
            {
                break false;
            }
            if !ink(at.0, at.1) {
                break true;
            }
            let (right, left) = (side(1.0), side(-1.0));
            let width = right + left;
            if width > half * 3.2 + 1.0 {
                break true;
            }
            if width < half {
                break steps > 0;
            }
            for (sign, edge) in [(1.0, right), (-1.0, left)] {
                let shade = |d: f32| {
                    let d = sign * (edge + d);
                    index(at.0 + across.0 * d, at.1 + across.1 * d).map_or(0, |i| patch.gray[i])
                };
                rim += usize::from(shade(1.5) >= FAINT);
                tone += usize::from((INK..FAINT).contains(&shade(5.0)));
            }
            let mut d = -left;
            while d <= right {
                stretch.extend(index(at.0 + across.0 * d, at.1 + across.1 * d));
                d += 0.5;
            }
            let shift = (right - left) / 2.0;
            let turn = shift * 0.1;
            along = unit(along.0 + across.0 * turn, along.1 + across.1 * turn);
            at = (
                at.0 + along.0 * 0.5 + across.0 * shift * 0.3,
                at.1 + along.1 * 0.5 + across.1 * shift * 0.3,
            );
            steps += 1;
            // The first steps still find the middle of the stroke.
            if steps == 16 {
                start = along;
            }
            if steps > 2 * (patch.w + patch.h) {
                break false;
            }
        };
        // Of the two sides of every step.
        if ended && rim * 4 >= steps * 6 && tone * 3 >= steps {
            found.extend(stretch.into_iter().filter(|&i| patch.ink[i]));
        }
    }
    found
}

/// White letters on black: light where the model saw them, and dark just outside. They are
/// measured in negative. Black letters with a wide rim look the same from outside, but the rim
/// holds more black than the insides of white letters do.
fn light(patch: &Patch) -> bool {
    let around = patch.from(&patch.close);
    let share = |of: &dyn Fn(usize) -> bool, bright: bool| {
        let of = (0..patch.gray.len()).filter(|&i| of(i));
        let (hits, all) = of.fold((0, 0), |(hits, all), i| {
            (
                hits + usize::from((patch.gray[i] >= 128) == bright),
                all + 1,
            )
        });
        hits * 2 > all
    };
    if !share(&|i| patch.mask[i] && patch.seen[i], true)
        || !share(&|i| around[i] > 0.0 && around[i] <= MAX_RIM as f32, false)
    {
        return false;
    }
    let dark: Vec<bool> = patch.gray.iter().map(|&v| v < 128).collect();
    let held: usize = (patch.parts(&dark, true).iter())
        .filter(|part| part.iter().all(|&i| patch.close[i]))
        .map(Vec::len)
        .sum();
    let bright = (0..dark.len()).filter(|&i| patch.mask[i] && patch.seen[i] && !dark[i]);
    held * 3 < bright.count()
}

/// How far the white rim reaches around the letters, or `None` on plain paper. What the letters
/// enclose does not count.
fn rim(patch: &Patch, near: &[f32], enclosed: &[bool]) -> Option<f32> {
    let mut white = [0usize; MAX_RIM + 6];
    let mut all = [0usize; MAX_RIM + 6];
    for (i, &d) in near.iter().enumerate() {
        if d > 0.0 && (d as usize) < all.len() && !enclosed[i] {
            all[d as usize] += 1;
            white[d as usize] += usize::from(patch.gray[i] >= PAPER);
        }
    }
    let share = |from: usize, to: usize| {
        let all = all[from..to].iter().sum::<usize>().max(1);
        white[from..to].iter().sum::<usize>() as f32 / all as f32
    };
    let beyond = share(MAX_RIM, MAX_RIM + 6);
    if beyond >= 0.9 {
        return None;
    }
    let needed = ((1.0 + beyond) / 2.0).max(0.6);
    // The first pixel is the letters' own soft edge.
    let end = (2..MAX_RIM)
        .find(|&d| share(d, d + 1) < needed)
        .unwrap_or(MAX_RIM);
    Some((end - 1) as f32)
}

/// Whether everything that the model saw as lettering is printed in black on paper: each spot
/// holds ink, little in it is of another shade, and much of it is black through and through. The
/// strokes of small handwriting are too soft for that, and lose their ends when followed.
fn printed(patch: &Patch) -> bool {
    let seen: Vec<bool> = (patch.seen.iter().zip(&patch.mask))
        .map(|(&seen, &mask)| seen && mask)
        .collect();
    let near = patch.from(&patch.ink);
    let count = |part: &[usize], test: &dyn Fn(u8, f32) -> bool| {
        (part.iter())
            .filter(|&&i| test(patch.gray[i], near[i]))
            .count()
    };
    let parts = patch.parts(&seen, true);
    let all = parts.concat();
    (parts.iter()).all(|part| {
        count(part, &|v, _| v < INK) * 8 >= part.len()
            && count(part, &|v, near| near > SOFT && v < PAPER) * 8 <= part.len()
    }) && count(&all, &|v, _| v < BLACK) * 4 > count(&all, &|v, _| v < FAINT)
}

/// The letters' ink with everything printed on them, or `None` where it cannot be told from
/// the art.
fn lettering(patch: &Patch, typeset: bool) -> Option<Vec<bool>> {
    let marked = patch.mask.iter().filter(|&&m| m).count();
    let dark = (0..patch.ink.len())
        .filter(|&i| patch.mask[i] && patch.ink[i])
        .count();
    // Without paper in sight, a stroke has no edge to measure to.
    if dark < 24 || patch.ink.iter().all(|&ink| ink) {
        return None;
    }
    // Little ink is a line of the art behind pale letters, or thin and short letters in a wide
    // mask, such as a word that trails off in dots. Those have ink in every spot the model saw.
    if dark * 12 < marked && !(typeset && dark * 24 >= marked && printed(patch)) {
        return None;
    }
    let half = stroke(patch);
    let dots = (patch.parts(&patch.ink, true).iter())
        .filter(|part| patch.dot(part) && !part.iter().any(|&i| patch.close[i]))
        .count();
    let screen = dots >= MIN_DOTS;
    let (mut letters, art) = body(patch, half, screen);
    let near = patch.from(&letters);
    let rest: Vec<bool> = (0..letters.len())
        .map(|i| patch.ink[i] && !letters[i] && !art[i])
        .collect();
    for part in patch.parts(&rest, true) {
        if patch.lettering(&part) && !(screen && patch.dot(&part)) {
            part.into_iter()
                .filter(|&i| patch.mask[i])
                .for_each(|i| letters[i] = true);
        }
    }
    if typeset {
        readings(patch, &near, half, screen)
            .into_iter()
            .for_each(|i| letters[i] = true);
    }
    runs_on(patch, &letters, half)
        .into_iter()
        .for_each(|i| letters[i] = true);
    let missed =
        |i: usize| patch.ink[i] && patch.mask[i] && patch.seen[i] && !letters[i] && !art[i];
    let missed = (0..letters.len()).filter(|&i| missed(i)).count();
    let found = letters.iter().filter(|&&l| l).count();
    (found > 0 && missed * 4 <= found).then_some(letters)
}

pub(super) fn gray(pixel: &Rgb<u8>) -> u8 {
    let [r, g, b] = pixel.0.map(u32::from);
    ((77 * r + 150 * g + 29 * b) >> 8) as u8
}

/// Lettering printed in colour on a picture without any, such as a title. Its colours are too
/// light to count as ink, so only black parts of it, or of the picture, would be followed.
/// Where the picture has colours too, they say nothing about the letters.
fn spot_colour(mask: &InstanceMask, page: &RgbImage, [left, top, right, bottom]: [i64; 4]) -> bool {
    // Pixels in colour and all pixels, first outside the mask and then inside.
    let mut counts = [[0usize; 2]; 2];
    for y in top..bottom {
        for x in left..right {
            let [r, g, b] = page.get_pixel(x as u32, y as u32).0;
            let count = &mut counts[usize::from(mask.at(x, y) != 0)];
            count[0] += usize::from(r.max(g).max(b) - r.min(g).min(b) >= COLOUR);
            count[1] += 1;
        }
    }
    let [[outside, picture], [inside, marked]] = counts;
    inside >= 32 && inside * 8 >= marked && outside * 8 < picture
}

/// Adds the pixels of `mask` to `seen`.
pub fn mark(seen: &mut GrayImage, mask: &InstanceMask) {
    for y in mask.top.max(0)..mask.bottom.min(i64::from(seen.height())) {
        for x in mask.left.max(0)..mask.right.min(i64::from(seen.width())) {
            if mask.at(x, y) != 0 {
                seen.put_pixel(x as u32, y as u32, Luma([255]));
            }
        }
    }
}

/// `mask` narrowed to the letters that the model has `seen` in it, or `None` where they cannot
/// be told from the art and the mask should stay as it is. Only `typeset` text has readings.
pub fn keep_to_strokes(
    mask: &InstanceMask,
    seen: &GrayImage,
    page: &RgbImage,
    typeset: bool,
) -> Option<InstanceMask> {
    let (left, top) = ((mask.left - PAD).max(0), (mask.top - PAD).max(0));
    let right = (mask.right + PAD).min(i64::from(page.width()));
    let bottom = (mask.bottom + PAD).min(i64::from(page.height()));
    if right - left < 8 || bottom - top < 8 || spot_colour(mask, page, [left, top, right, bottom]) {
        return None;
    }
    let (w, h) = ((right - left) as usize, (bottom - top) as usize);
    let at = |i: usize| (left + (i % w) as i64, top + (i / w) as i64);
    let gray = |i: usize| {
        let (x, y) = at(i);
        self::gray(page.get_pixel(x as u32, y as u32))
    };
    let mut patch = Patch {
        w,
        h,
        gray: (0..w * h).map(gray).collect(),
        mask: (0..w * h)
            .map(at)
            .map(|(x, y)| mask.at(x, y) != 0)
            .collect(),
        ink: Vec::new(),
        seen: (0..w * h)
            .map(at)
            .map(|(x, y)| seen.get_pixel(x as u32, y as u32).0[0] != 0)
            .collect(),
        close: Vec::new(),
    };
    let cell = page.width().max(page.height()) as f32 / super::MASK_SIDE as f32;
    patch.close = patch
        .from(&patch.seen)
        .iter()
        .map(|&d| d <= cell + 0.5)
        .collect();
    let inverted = light(&patch);
    if inverted {
        patch.gray.iter_mut().for_each(|v| *v = 255 - *v);
    }
    patch.ink = patch.gray.iter().map(|&v| v < INK).collect();
    let letters = lettering(&patch, typeset)?;
    // The inside of an outlined letter belongs to it where the model saw it as one; otherwise
    // the art shows through there.
    let open: Vec<bool> = letters.iter().map(|&l| !l).collect();
    let mut enclosed = vec![false; w * h];
    for part in patch.parts(&open, false) {
        if part.iter().all(|&i| patch.mask[i]) && patch.lettering(&part) {
            part.into_iter().for_each(|i| enclosed[i] = true);
        }
    }
    let near = patch.from(&letters);
    let rim = rim(&patch, &near, &enclosed);
    let reach = rim.unwrap_or(PLAIN_RIM) + SOFT;
    let mut kept: Vec<bool> = (0..w * h)
        .map(|i| {
            enclosed[i]
                || near[i] <= SOFT
                || near[i] <= reach && (patch.mask[i] || patch.gray[i] >= FAINT)
        })
        .collect();
    // A line of the drawing that comes this close to the letters has no rim over it.
    let art: Vec<bool> = (0..w * h).map(|i| patch.ink[i] && !letters[i]).collect();
    for part in patch.parts(&art, true) {
        if part.iter().filter(|&&i| near[i] > reach).count() * 3 >= part.len() {
            part.into_iter()
                .filter(|&i| near[i] > SOFT + 1.0 && !enclosed[i])
                .for_each(|i| kept[i] = false);
        }
    }
    // The outer pixel of a rim is part white, part picture: lighter than what comes after it. Left
    // on the page, it shows as a bright thread, and the repair draws it on.
    if rim.is_some() {
        let white: Vec<bool> = (0..w * h)
            .map(|i| kept[i] && patch.gray[i] >= FAINT)
            .collect();
        let edge: Vec<usize> = (patch.from(&white).iter().enumerate())
            .filter(|&(i, &d)| d <= SOFT && !kept[i] && !patch.ink[i] && near[i] <= reach + SOFT)
            .map(|(i, _)| i)
            .collect();
        for i in edge {
            let (x, y) = (i % w, i / w);
            let after = (y.saturating_sub(1)..(y + 2).min(h))
                .flat_map(|y| (x.saturating_sub(1)..(x + 2).min(w)).map(move |x| y * w + x))
                .filter(|&j| near[j] > near[i])
                .map(|j| patch.gray[j])
                .min();
            if after.is_some_and(|after| after.saturating_add(BLEND) <= patch.gray[i]) {
                kept[i] = true;
            }
        }
    }
    // Corners of the rim reach farther than its sides and would stay as white specks.
    let white: Vec<bool> = (0..w * h)
        .map(|i| patch.gray[i] >= PAPER && !kept[i])
        .collect();
    let covered = patch.from(&kept);
    for part in patch.parts(&white, true) {
        if part.len() <= SPECK && part.iter().any(|&i| covered[i] <= SOFT) {
            part.into_iter().for_each(|i| kept[i] = true);
        }
    }
    let printed_shade = |i| {
        if inverted {
            255 - patch.gray[i]
        } else {
            patch.gray[i]
        }
    };
    finish_light_tips(&patch, &mut kept, &covered, printed_shade);
    if rim.is_some() && !inverted {
        finish_dark_blends(&patch, &mut kept);
    }
    let used = |i: &usize| kept[*i];
    let columns = (0..w * h).filter(used).map(|i| i % w);
    let (x0, x1) = (columns.clone().min()?, columns.max()? + 1);
    let (y0, y1) = ((0..w * h).find(used)? / w, (0..w * h).rfind(used)? / w + 1);
    let pixels = (y0..y1)
        .flat_map(|y| (x0..x1).map(move |x| y * w + x))
        .map(|i| if kept[i] { 255 } else { 0 })
        .collect();
    let edge = |v: usize, from: i64| from + v as i64;
    Some(InstanceMask::new(
        edge(x0, left),
        edge(y0, top),
        edge(x1, left),
        edge(y1, top),
        pixels,
    ))
}

const EDGE_DIRECTIONS: [(isize, isize); 8] = [
    (-1, 0),
    (1, 0),
    (0, -1),
    (0, 1),
    (-1, -1),
    (1, -1),
    (-1, 1),
    (1, 1),
];

fn neighbour(w: usize, h: usize, i: usize, dx: isize, dy: isize) -> Option<usize> {
    let x = (i % w).wrapping_add_signed(dx);
    let y = (i / w).wrapping_add_signed(dy);
    (x < w && y < h).then(|| y * w + x)
}

/// A near-white tip truncated by a mask edge. Only a complete, short piece
/// attached to the selected white ink is allowed: not a sheet of paper, a
/// line of the drawing or a detached glint.
fn finish_light_tips(
    patch: &Patch,
    kept: &mut [bool],
    covered: &[f32],
    shade: impl Fn(usize) -> u8,
) {
    let (w, h) = (patch.w, patch.h);
    let white: Vec<_> = (0..kept.len())
        .map(|i| !kept[i] && shade(i) >= FAINT)
        .collect();
    let around = |i| {
        EDGE_DIRECTIONS
            .into_iter()
            .filter_map(move |(dx, dy)| neighbour(w, h, i, dx, dy))
    };
    let bounds = kept.iter().enumerate().filter(|&(_, &used)| used).fold(
        [w, h, 0, 0],
        |[left, top, right, bottom], (i, _)| {
            let (x, y) = (i % w, i / w);
            [left.min(x), top.min(y), right.max(x), bottom.max(y)]
        },
    );
    let mut tips = Vec::new();
    for part in patch.parts(&white, true) {
        const SIDE: usize = 9;
        if part.len() > SIDE * SIDE || !part.iter().any(|&i| shade(i) >= PAPER) {
            continue;
        }
        let extent = |axis: fn(usize, usize) -> usize| {
            let pos = part.iter().map(|&i| axis(i, w));
            pos.clone().max().unwrap_or(0) - pos.min().unwrap_or(0) + 1
        };
        if extent(|i, w| i % w) > SIDE || extent(|i, w| i / w) > SIDE {
            continue;
        }
        let (mut joins, mut dark, mut outer) = (0, 0, 0);
        for &i in &part {
            joins += usize::from(around(i).any(|j| kept[j] && shade(j) >= FAINT));
            for j in around(i).filter(|&j| !kept[j] && !white[j]) {
                outer += 1;
                dark += usize::from(shade(j) < FAINT - 24);
            }
        }
        if joins < 3 || dark * 2 <= outer || !part.iter().all(|&i| covered[i] <= 5.0) {
            continue;
        }
        let [left, top, right, bottom] = bounds;
        let beyond = |i| {
            let (x, y) = (i % w, i / w);
            [x < left, y < top, x > right, y > bottom]
        };
        // A cut tip extends past an edge, rather than into the art between
        // letters. It has toned paper beyond its end, not a black stroke.
        if [(-1, 0), (0, -1), (1, 0), (0, 1)]
            .into_iter()
            .enumerate()
            .any(|(side, (dx, dy))| {
                let points = part.iter().copied().filter(|&i| beyond(i)[side]);
                let (mut samples, mut toned) = (0, 0);
                for j in points.filter_map(|i| neighbour(w, h, i, dx * 3, dy * 3)) {
                    if !kept[j] && !white[j] {
                        samples += 1;
                        toned += usize::from((60..FAINT - 24).contains(&shade(j)));
                    }
                }
                samples >= 3 && toned * 4 >= samples * 3
            })
        {
            tips.extend(part);
        }
    }
    for i in tips {
        kept[i] = true;
    }
}

/// On dark art a blend of the white rim and the picture can be below INK.
/// Recover just its outer pixel, with the white rim on one side and a darker,
/// consistent background on the other. Never chain from a newly added pixel.
fn finish_dark_blends(patch: &Patch, kept: &mut [bool]) {
    let (w, h) = (patch.w, patch.h);
    let mut edge = Vec::new();
    let gray = &patch.gray;
    for i in (0..kept.len()).filter(|&i| !kept[i] && gray[i] < INK) {
        if EDGE_DIRECTIONS.into_iter().any(|(dx, dy)| {
            let at = |d| neighbour(w, h, i, dx * d, dy * d);
            let (Some(inside), Some(outside), Some(further)) = (at(-1), at(1), at(2)) else {
                return false;
            };
            kept[inside]
                && gray[inside] >= FAINT
                && !kept[outside]
                && !kept[further]
                && gray[outside].abs_diff(gray[further]) <= 24
                && gray[outside].max(gray[further]).saturating_add(16) <= gray[i]
                // Two dark samples can be dots or black drawing ink. A
                // rim blend needs a field of dark gray beyond them.
                && (-1..=1).all(|y| (-1..=1).all(|x| {
                    neighbour(w, h, i, dx * 3 + x, dy * 3 + y).is_some_and(|j| {
                        !kept[j] && (16..60).contains(&gray[j])
                    })
                }))
        }) {
            edge.push(i);
        }
    }
    for i in edge {
        kept[i] = true;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const W: u32 = 200;
    const H: u32 = 160;

    fn paint(page: &mut RgbImage, area: [u32; 4], gray: u8) {
        for y in area[1]..area[3] {
            for x in area[0]..area[2] {
                page.put_pixel(x, y, Rgb([gray; 3]));
            }
        }
    }

    /// The mask over `area` narrowed to what lies in the boxes that the model has seen.
    fn narrowed(page: &RgbImage, area: [i64; 4], seen: &[[i64; 4]]) -> Option<InstanceMask> {
        let all = |[l, t, r, b]: [i64; 4]| {
            InstanceMask::new(l, t, r, b, vec![255; ((r - l) * (b - t)) as usize])
        };
        let mut marks = GrayImage::new(page.width(), page.height());
        seen.iter().for_each(|&area| mark(&mut marks, &all(area)));
        keep_to_strokes(&all(area), &marks, page, true)
    }

    /// Two upright strokes with a rim on a grey picture.
    fn strokes(picture: u8) -> RgbImage {
        let mut page = RgbImage::from_pixel(W, H, Rgb([picture; 3]));
        for x in [60, 100] {
            paint(&mut page, [x - 3, 37, x + 13, 103], 255);
            paint(&mut page, [x, 40, x + 10, 100], 0);
        }
        page
    }
    const STROKES: [[i64; 4]; 2] = [[60, 40, 70, 100], [100, 40, 110, 100]];

    #[test]
    fn the_picture_between_two_strokes_stays() {
        let mut page = strokes(180);
        paint(&mut page, [20, 70, 57, 72], 0);
        paint(&mut page, [73, 70, 97, 72], 0);
        paint(&mut page, [113, 70, 160, 72], 0);
        let mask = narrowed(&page, [40, 30, 130, 110], &STROKES).unwrap();
        for y in 0..i64::from(H) {
            for x in 0..i64::from(W) {
                let near = |[l, t, r, b]: [i64; 4], by: i64| {
                    (l - by..r + by).contains(&x) && (t - by..b + by).contains(&y)
                };
                if STROKES.iter().any(|&s| near(s, 2)) {
                    assert_ne!(mask.at(x, y), 0, "stroke or rim at {x},{y}");
                } else if !STROKES.iter().any(|&s| near(s, 5)) {
                    assert_eq!(mask.at(x, y), 0, "picture at {x},{y}");
                }
            }
        }
    }

    /// A small word that trails off in dots, in a mask that takes in a line of the art.
    #[test]
    fn a_word_with_little_ink_is_still_told_from_the_art() {
        let (area, dots) = ([28, 44, 155, 66], [60, 80, 100, 120]);
        let mut seen = vec![[34, 50, 46, 62]];
        seen.extend(dots.map(|x| [x - 1, 54, x + 5, 60].map(i64::from)));
        let page = |ink: u8| {
            let mut page = RgbImage::from_pixel(W, H, Rgb([255; 3]));
            paint(&mut page, [36, 52, 44, 60], ink);
            paint(&mut page, [39, 55, 41, 57], 255);
            dots.iter()
                .for_each(|&x| paint(&mut page, [x, 55, x + 4, 59], ink));
            paint(&mut page, [150, 0, 153, H], 0);
            page
        };
        let mask = narrowed(&page(0), area, &seen).unwrap();
        for y in 44..66 {
            assert_eq!(mask.at(151, y), 0, "the line at {y}");
        }
        for x in dots {
            assert_ne!(mask.at(i64::from(x) + 1, 56), 0, "the dot at {x}");
        }
        // Written by hand, soft and grey.
        assert!(narrowed(&page(80), area, &seen).is_none());
        // In a pale colour, the only ink is that of the line.
        assert!(narrowed(&page(170), area, &seen).is_none());
    }

    #[test]
    fn the_soft_outer_edge_of_a_rim_goes_with_it() {
        let mut page = strokes(180);
        for x in [60, 100] {
            for (at, gray) in [(x - 4, 200), (x + 13, 200)] {
                paint(&mut page, [at, 37, at + 1, 103], gray);
            }
        }
        // As light, but a line of its own and not a passage into the picture.
        paint(&mut page, [84, 20, 86, 140], 200);
        let mask = narrowed(&page, [40, 30, 130, 110], &STROKES).unwrap();
        for x in [56, 73, 96, 113] {
            assert_ne!(mask.at(x, 70), 0, "edge {x}");
        }
        for x in [54, 75, 84, 85, 94, 115] {
            assert_eq!(mask.at(x, 70), 0, "picture {x}");
        }
    }

    #[test]
    fn a_rim_on_dark_art_keeps_its_blended_edge() {
        let mut page = strokes(27);
        paint(&mut page, [56, 42, 57, 98], 88);
        paint(&mut page, [113, 42, 114, 98], 88);
        // A short panel detail, darker than the background, isn't a white rim.
        paint(&mut page, [55, 55, 56, 85], 8);
        let mask = narrowed(&page, [40, 30, 130, 110], &STROKES).unwrap();
        assert_ne!(mask.at(56, 70), 0);
        assert_ne!(mask.at(113, 70), 0);
        assert_eq!(mask.at(55, 70), 0);
        assert_eq!(mask.at(114, 70), 0);
    }

    #[test]
    fn two_screentone_dots_do_not_witness_a_dark_background() {
        let (w, h) = (16, 12);
        let mut patch = Patch {
            w,
            h,
            gray: vec![240; w * h],
            mask: vec![],
            ink: vec![],
            seen: vec![],
            close: vec![],
        };
        let mut kept = vec![false; w * h];
        let row = w * 6;
        kept[row + 5] = true;
        patch.gray[row + 6] = 90;
        patch.gray[row + 7..row + 9].fill(20);
        finish_dark_blends(&patch, &mut kept);
        assert!(!kept[row + 6], "the darker samples are dots on paper");
    }

    #[test]
    fn a_short_light_tip_goes_with_its_letter_but_a_line_stays() {
        let mut page = strokes(132);
        paint(&mut page, [62, 103, 68, 108], 250);
        // The other stroke meets a long white line and a detached highlight.
        paint(&mut page, [104, 103, 106, 151], 250);
        paint(&mut page, [87, 104, 91, 108], 250);
        let mask = narrowed(&page, [40, 30, 130, 103], &STROKES).unwrap();
        assert_eq!(mask.at(65, 107), 255, "short connected tip");
        assert_eq!(mask.at(104, 110), 0, "long line");
        assert_eq!(mask.at(88, 106), 0, "detached highlight");
    }

    #[test]
    fn an_outline_and_dots_beside_a_letter_stay() {
        let mut page = RgbImage::from_pixel(W, H, Rgb([255; 3]));
        for y in (2..H - 6).step_by(9) {
            for x in (2..58).step_by(9) {
                paint(&mut page, [x, y, x + 4, y + 4], 0);
            }
        }
        for [l, t, r, b] in STROKES {
            paint(
                &mut page,
                [l as u32 - 4, t as u32 - 4, r as u32 + 4, b as u32 + 4],
                255,
            );
            paint(&mut page, [l as u32, t as u32, r as u32, b as u32], 0);
        }
        // As thick as the letters, and half of it inside the mask was taken for one.
        paint(&mut page, [120, 0, 126, H], 0);
        let seen = [STROKES[0], STROKES[1], [120, 40, 126, 80]];
        let mask = narrowed(&page, [40, 30, 130, 110], &seen).unwrap();
        assert_ne!(mask.at(62, 70), 0);
        assert_ne!(mask.at(108, 70), 0);
        assert_eq!(mask.at(122, 70), 0, "outline");
        for y in (38..100).step_by(9) {
            assert_eq!(mask.at(49, y + 2), 0, "dot {y}");
        }
    }

    #[test]
    fn white_letters_on_black_are_followed_too() {
        let mut page = RgbImage::from_pixel(W, H, Rgb([10; 3]));
        for [l, t, r, b] in STROKES {
            paint(&mut page, [l as u32, t as u32, r as u32, b as u32], 250);
        }
        paint(&mut page, [84, 60, 87, 63], 250); // A star.
        let mask = narrowed(&page, [40, 30, 130, 110], &STROKES).unwrap();
        assert_ne!(mask.at(65, 70), 0);
        assert_ne!(mask.at(61, 99), 0);
        assert_eq!(mask.at(85, 61), 0);
        assert_eq!(mask.at(78, 90), 0);

        // Black inside a letter does not make it a black one.
        paint(&mut page, [60, 40, 90, 100], 250);
        paint(&mut page, [70, 50, 80, 65], 10);
        paint(&mut page, [70, 75, 80, 90], 10);
        let seen = [[60, 40, 90, 100], STROKES[1]];
        let mask = narrowed(&page, [40, 30, 130, 110], &seen).unwrap();
        assert_ne!(mask.at(62, 70), 0);
        assert_eq!(mask.at(95, 70), 0);
    }

    #[test]
    fn black_letters_with_a_wide_rim_on_black_are_not_taken_for_white_ones() {
        // Night on the left, a grey wall on the right that the rim runs into.
        let mut page = RgbImage::from_pixel(W, H, Rgb([10; 3]));
        paint(&mut page, [104, 0, W, H], 200);
        let letters = [[60, 40, 66, 100], [100, 40, 106, 100]];
        for [l, t, r, b] in letters {
            paint(&mut page, [l - 5, t - 5, r + 5, b + 5], 255);
            paint(&mut page, [l, t, r, b], 0);
        }
        let seen = letters.map(|[l, t, r, b]| [l - 4, t - 4, r + 4, b + 4].map(i64::from));
        let mask = narrowed(&page, [40, 30, 130, 110], &seen).unwrap();
        for [l, t, r, b] in letters.map(|area| area.map(i64::from)) {
            for (x, y) in (t - 3..b + 3).flat_map(|y| (l - 3..r + 3).map(move |x| (x, y))) {
                assert_ne!(mask.at(x, y), 0, "letter or rim at {x},{y}");
            }
        }
        assert_eq!(mask.at(83, 70), 0, "night");
        assert_eq!(mask.at(120, 70), 0, "wall");
    }

    #[test]
    fn the_inside_of_an_outlined_letter_goes_where_the_model_saw_it() {
        let mut page = RgbImage::from_pixel(W, H, Rgb([180; 3]));
        paint(&mut page, [50, 30, 120, 110], 0);
        paint(&mut page, [56, 36, 114, 104], 255);
        let area = [40, 20, 130, 120];
        let whole = narrowed(&page, area, &[[50, 30, 120, 110]]).unwrap();
        assert_ne!(whole.at(85, 70), 0);
        let sides = [
            [50, 30, 120, 36],
            [50, 104, 120, 110],
            [50, 30, 56, 110],
            [114, 30, 120, 110],
        ];
        let outline = narrowed(&page, area, &sides).unwrap();
        assert_ne!(outline.at(52, 70), 0);
        assert_eq!(outline.at(85, 70), 0);
    }

    #[test]
    fn black_letters_on_a_picture_in_colour_are_followed() {
        let mut page = strokes(180);
        for pixel in page.pixels_mut().filter(|p| p.0 == [180; 3]) {
            *pixel = Rgb([240, 190, 120]);
        }
        let mask = narrowed(&page, [40, 30, 130, 110], &STROKES).unwrap();
        assert_ne!(mask.at(65, 70), 0);
        assert_eq!(mask.at(85, 70), 0);
    }

    #[test]
    fn a_reading_goes_with_its_letters() {
        let mut page = strokes(255);
        // Half as large as the letters, and missed by the model.
        paint(&mut page, [118, 50, 120, 62], 90);
        paint(&mut page, [118, 60, 128, 62], 90);
        paint(&mut page, [118, 55, 128, 57], 90);
        // A drawn line as thin as this is not one.
        paint(&mut page, [80, 45, 81, 90], 90);
        let mask = narrowed(&page, [40, 30, 140, 110], &STROKES).unwrap();
        assert_ne!(mask.at(119, 58), 0);
        assert_ne!(mask.at(126, 61), 0);
        assert_eq!(mask.at(80, 70), 0);
    }

    #[test]
    fn a_stroke_is_followed_out_of_the_mask_on_a_grey_picture() {
        for (picture, followed) in [(180, true), (255, false)] {
            let mut page = strokes(picture);
            paint(&mut page, [97, 100, 113, 140], 255);
            paint(&mut page, [100, 100, 110, 140], 0);
            paint(&mut page, [0, 140, W, 143], 0); // The frame it runs into.
            let mask = narrowed(&page, [40, 30, 130, 104], &STROKES).unwrap();
            assert_eq!(mask.at(105, 130) != 0, followed);
            assert_eq!(mask.at(20, 141), 0);
        }
    }

    #[test]
    fn letters_that_cannot_be_told_from_the_picture_keep_their_mask() {
        let area = [40, 30, 130, 110];
        let blank = RgbImage::from_pixel(W, H, Rgb([255; 3]));
        assert_eq!(narrowed(&blank, area, &STROKES), None);

        // White on a colour that counts as ink next to it.
        let mut orange = RgbImage::from_pixel(W, H, Rgb([245, 125, 30]));
        for [l, t, r, b] in STROKES {
            paint(&mut orange, [l as u32, t as u32, r as u32, b as u32], 255);
        }
        assert_eq!(narrowed(&orange, area, &STROKES), None);

        // A title in pink and orange with black parts, on a grey picture.
        for part in [[246, 53, 132], [255, 144, 18]] {
            let mut title = strokes(180);
            for y in 40..75 {
                (60..70).for_each(|x| title.put_pixel(x, y, Rgb(part)));
                (100..110).for_each(|x| title.put_pixel(x, y, Rgb(part)));
            }
            assert_eq!(narrowed(&title, area, &STROKES), None);
        }

        // Fine lines that run on past them, where the model saw more letters than the stroke.
        let mut lines = RgbImage::from_pixel(W, H, Rgb([255; 3]));
        (40..100)
            .step_by(5)
            .for_each(|y| paint(&mut lines, [0, y, W, y + 1], 0));
        paint(&mut lines, [60, 40, 66, 80], 0);
        assert_eq!(narrowed(&lines, area, &[[60, 40, 110, 100]]), None);
    }
}
