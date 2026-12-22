//! A last check for compact lettering below the usual size or ink budget.
//! Keep these out of suppression and fitting: a broad weak mask must never
//! displace a detection or supply its own evidence for a letter.
use super::*;
use crate::components::{parts, spread};

#[derive(Clone, Debug)]
pub(super) struct Probe {
    pub candidate: Query,
    pub witness: u32,
    rect: Rect,
    extension: bool,
}

/// At most four additional pairs of mask readbacks. Use the same weak score
/// floors as ordinary recovery, but require a closer match for a new entry.
pub(super) fn probes(
    logits: &[f32],
    boxes: &[f32],
    width: u32,
    height: u32,
    detections: &[Detection],
    retained: &HashSet<u32>,
) -> Vec<Probe> {
    let side = f64::from(width.max(height));
    let mut probes = Vec::new();
    for i in 0..QUERIES {
        let query = i as u32;
        let scores = [0, 1].map(|k| sigmoid(logits[i * CLASSES + k]));
        let label = usize::from(scores[1] > scores[0]);
        let score = scores[label];
        let (rect, w, h) = query_rect(boxes, i, side);
        if retained.contains(&query)
            || score < [0.18, 0.19][label]
            || w.min(h) < 8.
            || w.min(h) > side * 0.05
            || w.max(h) > side * 0.18
            || w.max(h) > w.min(h) * 7.
            || rect.area() > 65000.
            || rect.left < 0.
            || rect.top < 0.
            || rect.right > width as f64
            || rect.bottom > height as f64
        {
            continue;
        }
        let candidate = Query {
            query,
            label: label as u8,
            score,
        };
        let anchor = detections.iter().find(|d| {
            d.label == EFFECT
                && retained.contains(&d.query)
                && intersection(&rect, &d.rect) >= 0.8 * d.rect.area()
                && rect.area() > d.rect.area() * 1.15
        });
        if let Some(d) = anchor.filter(|_| candidate.label == EFFECT) {
            probes.push(Probe {
                candidate,
                witness: d.query,
                rect,
                extension: true,
            });
            continue;
        }
        if detections.iter().any(|d| {
            d.label < BALLOON && retained.contains(&d.query) && intersection(&d.rect, &rect) > 0.
        }) {
            continue;
        }
        let witness = (0..QUERIES)
            .filter(|&j| {
                j != i
                    && !retained.contains(&(j as u32))
                    && sigmoid(logits[j * CLASSES + label]) >= 0.15
                    && overlap(&rect, &query_rect(boxes, j, side).0).0 >= 0.6
            })
            .max_by(|&a, &b| logits[a * CLASSES + label].total_cmp(&logits[b * CLASSES + label]));
        if let Some(j) = witness {
            probes.push(Probe {
                candidate,
                witness: j as u32,
                rect,
                extension: false,
            });
        }
    }
    probes.sort_by(|a, b| b.candidate.score.total_cmp(&a.candidate.score));
    let mut chosen: Vec<Probe> = Vec::new();
    for p in probes {
        if !chosen.iter().any(|q| overlap(&p.rect, &q.rect).0 >= 0.6) {
            chosen.push(p);
        }
        if chosen.len() == 4 {
            break;
        }
    }
    chosen
}

impl Probe {
    pub(super) fn apply(
        &self,
        proposal: &InstanceMask,
        witness: &InstanceMask,
        page: &RgbImage,
        detections: &mut Vec<Detection>,
    ) -> Option<u32> {
        let r = self.rect;
        if detections.iter().any(|d| {
            d.label < BALLOON
                && (!self.extension || d.query != self.witness)
                && intersection(&r, &d.rect) > 0.
        }) {
            return None;
        }
        let anchor = if self.extension {
            Some(detections.iter_mut().find(|d| d.query == self.witness)?)
        } else {
            None
        };
        let (mut left, mut top, mut right, mut bottom) = (
            round(r.left) as i64,
            round(r.top) as i64,
            round(r.right) as i64,
            round(r.bottom) as i64,
        );
        if let Some(a) = &anchor {
            // A longer proposal must also predict the original glyph, then
            // continue along its axis within three character spaces.
            let ar = a.rect;
            let w = ar.right - ar.left;
            let h = ar.bottom - ar.top;
            if shared(proposal, witness) < 0.6 {
                return None;
            }
            if h > w {
                top = ar.bottom.ceil() as i64;
                left = left.max(ar.left.floor() as i64);
                right = right.min(ar.right.ceil() as i64);
                if (bottom - top) as f64 > w * 3. {
                    return None;
                }
            } else {
                left = ar.right.ceil() as i64;
                top = top.max(ar.top.floor() as i64);
                bottom = bottom.min(ar.bottom.ceil() as i64);
                if (right - left) as f64 > h * 3. {
                    return None;
                }
            }
        }
        if right <= left || bottom <= top {
            return None;
        }
        let mut ink = InstanceMask::new(
            left,
            top,
            right,
            bottom,
            vec![0; ((right - left) * (bottom - top)) as usize],
        );
        let mut paper = 0;
        let mut colour = 0;
        for y in top..bottom {
            for x in left..right {
                let rgb = page.get_pixel(x as u32, y as u32).0;
                let min = *rgb.iter().min()?;
                paper += usize::from(min >= 215);
                colour += usize::from(rgb.iter().max()? - min >= 80 && min < 140);
            }
        }
        let area = ink.pixels.len();
        let inverse = colour * 2 > area && !self.extension;
        if !inverse && paper * 2 <= area {
            return None;
        }
        let foreground = |x: i64, y: i64| {
            page.get_pixel_checked(x as u32, y as u32).is_some_and(|p| {
                p.0.into_iter()
                    .all(|v| if inverse { v >= 225 } else { v < 125 })
            })
        };
        let mut supported = 0;
        for y in top..bottom {
            for x in left..right {
                if !foreground(x, y) {
                    continue;
                }
                // Reject cut strokes, even if both queries agree on the cut.
                if (y - 1..=y + 1).any(|yy| {
                    (x - 1..=x + 1).any(|xx| {
                        (!(left..right).contains(&xx) || !(top..bottom).contains(&yy))
                            && foreground(xx, yy)
                    })
                }) {
                    return None;
                }
                ink.set(x, y, 255);
                supported += usize::from(
                    proposal.at(x, y) != 0 && (self.extension || witness.at(x, y) != 0),
                );
            }
        }
        let count = ink.count();
        if count < 24
            || count * 20 < area
            || supported * 4 < count * 3
            || !letter_shape(&ink, self.extension, inverse)
        {
            return None;
        }
        if let Some(a) = anchor {
            // Even inside the right box a detached cluster can belong to
            // another drawing. No gap longer than half a glyph, including
            // the gap from the last confirmed letter to the first mark.
            let vertical = a.rect.bottom - a.rect.top > a.rect.right - a.rect.left;
            let (length, breadth) = if vertical {
                (bottom - top, right - left)
            } else {
                (right - left, bottom - top)
            };
            let mut gap = 0;
            for i in 0..length {
                if (0..breadth).any(|j| {
                    if vertical {
                        ink.at(left + j, top + i) != 0
                    } else {
                        ink.at(left + i, top + j) != 0
                    }
                }) {
                    if gap > breadth / 2 {
                        return None;
                    }
                    gap = 0;
                } else {
                    gap += 1;
                }
            }
            a.mask = combine(&a.mask, &ink);
            a.rect = a.rect.union(&ink.rect());
            Some(a.query)
        } else {
            let Query {
                query,
                label,
                score,
            } = self.candidate;
            detections.push(Detection {
                query,
                label,
                score,
                rect: r,
                mask: ink,
            });
            Some(query)
        }
    }
}

/// Letters with a white rim that lies over the drawing. The model may give such a small note a
/// low score in both classes, but no line of a drawing has a rim that cuts what is behind it.
#[derive(Clone, Debug)]
pub(super) struct Note {
    pub query: u32,
    label: u8,
    score: f64,
    rect: Rect,
}

/// Both scores together that a note needs before its pixels are looked at.
const NOTE_SCORE: f64 = 0.15;
/// The rim is looked for this far from the ink, and the drawing behind it this far.
const RIM: std::ops::Range<f32> = 2.0..3.6;
const BEHIND: std::ops::Range<f32> = 7.0..15.0;
/// A dot of a screentone may be this large.
const SPOT: usize = 12;
/// Another text's mask this near to the ink of a note is the note's.
const REACH: f32 = 10.0;

/// At most six weak proposals the size of a note, the best of those in one place.
pub(super) fn notes(
    logits: &[f32],
    boxes: &[f32],
    width: u32,
    height: u32,
    detections: &[Detection],
) -> Vec<Note> {
    let side = f64::from(width.max(height));
    let mut notes: Vec<Note> = (0..QUERIES)
        .filter_map(|i| {
            let scores = [0, 1].map(|k| sigmoid(logits[i * CLASSES + k]));
            let (rect, w, h) = query_rect(boxes, i, side);
            let (short, long) = (w.min(h), w.max(h));
            let fits = scores[0] + scores[1] >= NOTE_SCORE
                && (side * 0.012..side * 0.09).contains(&short)
                && long <= (side * 0.25).min(short * 7.0)
                && rect.left >= 0.0
                && rect.top >= 0.0
                && rect.right <= f64::from(width)
                && rect.bottom <= f64::from(height)
                && !detections.iter().any(|d| {
                    d.label < BALLOON && (d.query == i as u32 || overlap(&rect, &d.rect).0 >= 0.5)
                });
            fits.then_some(Note {
                query: i as u32,
                label: u8::from(scores[1] > scores[0]),
                score: scores[0] + scores[1],
                rect,
            })
        })
        .collect();
    notes.sort_by(|a, b| b.score.total_cmp(&a.score));
    let mut chosen: Vec<Note> = Vec::new();
    for note in notes {
        if chosen.len() < 6 && !chosen.iter().any(|c| overlap(&note.rect, &c.rect).0 >= 0.5) {
            chosen.push(note);
        }
    }
    chosen
}

impl Note {
    /// Adds the note where its ink stands alone in a white rim over a drawing. Letters of it that
    /// another text had taken go back to the note, so that it is removed as a whole.
    pub(super) fn apply(
        &self,
        proposal: &InstanceMask,
        seen: &GrayImage,
        page: &RgbImage,
        detections: &mut Vec<Detection>,
    ) -> bool {
        const PAD: i64 = 20;
        const SLACK: i64 = 3;
        let edge = |v: f64| round(v) as i64;
        let r = [
            edge(self.rect.left),
            edge(self.rect.top),
            edge(self.rect.right),
            edge(self.rect.bottom),
        ];
        let (left, top) = ((r[0] - PAD).max(0), (r[1] - PAD).max(0));
        let right = (r[2] + PAD).min(i64::from(page.width()));
        let bottom = (r[3] + PAD).min(i64::from(page.height()));
        let (w, h) = ((right - left) as usize, (bottom - top) as usize);
        let at = |i: usize| (left + (i % w) as i64, top + (i / w) as i64);
        let gray: Vec<u8> = (0..w * h)
            .map(|i| {
                let (x, y) = at(i);
                strokes::gray(page.get_pixel(x as u32, y as u32))
            })
            .collect();
        let distance = |set: &dyn Fn(usize) -> bool| {
            spread(
                (0..w * h)
                    .map(|i| if set(i) { 0.0 } else { f32::INFINITY })
                    .collect(),
                w,
                h,
            )
        };
        let proposed = distance(&|i| proposal.at(at(i).0, at(i).1) != 0);
        let cell = page.width().max(page.height()) as f32 / MASK_SIDE as f32;
        let mut found = Vec::new();
        let dark: Vec<bool> = gray.iter().map(|&v| v < strokes::INK).collect();
        for part in parts(&dark, w, h, true) {
            let inside = part.iter().all(|&i| {
                let (x, y) = at(i);
                x >= r[0] - SLACK && x < r[2] + SLACK && y >= r[1] - SLACK && y < r[3] + SLACK
            });
            let known = part.iter().filter(|&&i| proposed[i] <= cell + 0.5).count();
            if inside && part.len() > SPOT && known * 4 >= part.len() * 3 {
                found.push(part);
            }
        }
        // The tail or the outline of a balloon, taken with the letters, has no rim of its own.
        let mut owner = vec![0; w * h];
        for (number, part) in found.iter().enumerate() {
            part.iter().for_each(|&i| owner[i] = number + 1);
        }
        let any = distance(&|i| owner[i] != 0);
        let mut ink = vec![false; w * h];
        for (number, part) in found.iter().enumerate() {
            let near = distance(&|i| owner[i] == number + 1);
            // Beside another letter lies that letter, and not the drawing.
            let around = (0..w * h).filter(|&i| RIM.contains(&near[i]) && any[i] >= RIM.start);
            let (light, all) = around.fold((0, 0), |(light, all), i| {
                (light + usize::from(gray[i] >= strokes::PAPER), all + 1)
            });
            if light * 100 >= all * 98 {
                part.iter().for_each(|&i| ink[i] = true);
            }
        }
        let count = ink.iter().filter(|&&v| v).count();
        let near = distance(&|i| ink[i]);
        let share = |range: std::ops::Range<f32>, wanted: &dyn Fn(u8) -> bool| {
            let within = (0..w * h).filter(|&i| range.contains(&near[i]));
            let (hits, all) = within.fold((0, 0), |(hits, all), i| {
                (hits + usize::from(wanted(gray[i])), all + 1)
            });
            hits as f64 / all.max(1) as f64
        };
        if count < 40
            || share(RIM, &|v| v >= strokes::PAPER) < 0.97
            || share(BEHIND, &|v| v < strokes::FAINT) < 0.1
        {
            return false;
        }
        let whole = InstanceMask::new(
            left,
            top,
            right,
            bottom,
            ink.iter().map(|&v| if v { 255 } else { 0 }).collect(),
        );
        let Some(rect) = inked(&whole) else {
            return false;
        };
        let edges = [rect.left, rect.top, rect.right, rect.bottom].map(|v| v as i64);
        let mask = clip(&whole, edges);
        // A part of an effect or of a line that the model has seen is no note of its own.
        let known = (0..w * h)
            .filter(|&i| ink[i] && seen.get_pixel(at(i).0 as u32, at(i).1 as u32).0[0] != 0)
            .count();
        if known * 2 > count || !letter_shape(&mask, false, false) {
            return false;
        }
        // What another text has of the note, and lies nearer to it than to the text's own ink.
        detections.retain_mut(|d| {
            let taken = |i: usize| d.label < BALLOON && d.mask.at(at(i).0, at(i).1) != 0;
            if !(0..w * h).any(|i| near[i] <= REACH && taken(i)) {
                return true;
            }
            let rest = distance(&|i| dark[i] && !ink[i] && taken(i));
            let shared: Vec<(i64, i64)> = (0..w * h)
                .filter(|&i| near[i] <= REACH && near[i] < rest[i] && taken(i))
                .map(at)
                .collect();
            shared.into_iter().for_each(|(x, y)| d.mask.set(x, y, 0));
            let Some(kept) = inked(&d.mask) else {
                return false;
            };
            d.rect = Rect::new(
                d.rect.left.max(kept.left),
                d.rect.top.max(kept.top),
                d.rect.right.min(kept.right),
                d.rect.bottom.min(kept.bottom),
            );
            d.rect.right > d.rect.left && d.rect.bottom > d.rect.top
        });
        detections.push(Detection {
            query: self.query,
            label: self.label,
            score: self.score.min(1.0),
            rect,
            mask,
        });
        true
    }
}

/// Require actual stroke width, plus a turn or separated marks. Reject
/// hollow frames by looking for paper enclosed by the proposed strokes.
fn letter_shape(m: &InstanceMask, extension: bool, inverse: bool) -> bool {
    use crate::highres::morphology::{Connectivity, connected_components};
    use image::{GrayImage, Luma};
    let w = m.width() as u32;
    let h = (m.bottom - m.top) as u32;
    let on = |x: u32, y: u32| m.at(m.left + i64::from(x), m.top + i64::from(y)) != 0;
    let mut solid = 0;
    for y in 0..h {
        for x in 0..w {
            if on(x, y) && on(x + 1, y) && on(x, y + 1) && on(x + 1, y + 1) {
                solid += 1;
            }
        }
    }
    if solid * 5 < m.count() {
        return false;
    }
    let paper = GrayImage::from_fn(w + 2, h + 2, |x, y| {
        Luma([u8::from(x == 0 || y == 0 || !on(x - 1, y - 1))])
    });
    let components = connected_components(&paper, Connectivity::Four, Luma([0]));
    if components.pixels().filter(|p| p[0] > 1).count() * 2 > m.count() {
        return false;
    }
    let runs = |n: u32, along_x: bool| {
        let mut groups = 0;
        let mut prev = false;
        for i in 0..n {
            let here = if along_x {
                (0..h).any(|y| on(i, y))
            } else {
                (0..w).any(|x| on(x, i))
            };
            groups += usize::from(here && !prev);
            prev = here;
        }
        groups
    };
    let groups = runs(w, true).max(runs(h, false));
    if extension && groups >= 3 {
        // A vowel and its dots stay in one narrow lane, unlike hatching.
        let across = if h > w { w } else { h };
        let occupied = (0..across)
            .filter(|&i| {
                if h > w {
                    (0..h).any(|y| on(i, y))
                } else {
                    (0..w).any(|x| on(x, i))
                }
            })
            .count();
        if occupied as u32 * 2 <= across {
            return true;
        }
    }
    let horizontal = (0..h)
        .filter(|&y| (0..w).any(|x| (0..6).all(|i| on(x + i, y))))
        .count();
    let vertical = (0..w)
        .filter(|&x| (0..h).any(|y| (0..6).all(|i| on(x, y + i))))
        .count();
    if horizontal >= 2 && vertical >= 2 {
        return if inverse {
            groups >= 3
        } else {
            groups >= 2 || horizontal * vertical < m.count()
        };
    }
    // A trailing wave is one thick stroke that crosses to both sides
    // of its starting height and returns, unlike a strand or a rule.
    if !extension || groups != 1 {
        return false;
    }
    let (long, short) = (w.max(h), w.min(h));
    let mut centres = Vec::new();
    for i in 0..long {
        let mut stroke = (0..short).filter(|&j| if w > h { on(i, j) } else { on(j, i) });
        if let Some(start) = stroke.next() {
            let end = stroke.next_back().unwrap_or(start);
            if end - start > short / 3 {
                return false;
            }
            centres.push((end + start) / 2);
        }
    }
    centres.len() >= 12
        && centres[0].abs_diff(*centres.last().unwrap()) <= 2
        && centres.iter().any(|&v| v + 3 <= centres[0])
        && centres.iter().any(|&v| v >= centres[0] + 3)
}

#[cfg(test)]
mod note_tests {
    use super::*;
    use image::Rgb;

    const BOX: [i64; 4] = [80, 60, 100, 110];

    /// Bars of two letters, 20 pixels wide, one under the other.
    fn bars() -> [[i64; 4]; 6] {
        let letter = |y: i64| {
            [
                [80, y, 100, y + 4],
                [88, y, 92, y + 20],
                [80, y + 16, 100, y + 20],
            ]
        };
        let ([a, b, c], [d, e, f]) = (letter(60), letter(90));
        [a, b, c, d, e, f]
    }

    fn inside(x: i64, y: i64, grow: i64) -> bool {
        bars()
            .iter()
            .any(|&[l, t, r, b]| x >= l - grow && x < r + grow && y >= t - grow && y < b + grow)
    }

    /// The letters on a page of `behind`, with a white rim of `rim` pixels.
    fn page(behind: impl Fn(i64, i64) -> u8, rim: i64) -> RgbImage {
        RgbImage::from_fn(200, 170, |x, y| {
            let (x, y) = (i64::from(x), i64::from(y));
            Rgb([if inside(x, y, 0) {
                0
            } else if inside(x, y, rim) {
                255
            } else {
                behind(x, y)
            }; 3])
        })
    }

    fn tone(x: i64, y: i64) -> u8 {
        if x.rem_euclid(6) < 3 && y.rem_euclid(6) < 3 {
            40
        } else {
            255
        }
    }

    fn block([l, t, r, b]: [i64; 4]) -> InstanceMask {
        InstanceMask::new(l, t, r, b, vec![255; ((r - l) * (b - t)) as usize])
    }

    fn apply(page: &RgbImage, seen: &GrayImage, detections: &mut Vec<Detection>) -> bool {
        let note = Note {
            query: 7,
            label: EFFECT,
            score: 0.25,
            rect: block(BOX).rect(),
        };
        note.apply(&block(BOX), seen, page, detections)
    }

    #[test]
    fn letters_with_a_rim_over_a_tone_are_a_note() {
        let mut detections = Vec::new();
        assert!(apply(
            &page(tone, 5),
            &GrayImage::new(200, 170),
            &mut detections
        ));
        assert_eq!(detections.len(), 1);
        let mask = &detections[0].mask;
        assert_eq!([mask.left, mask.top, mask.right, mask.bottom], BOX);
        for y in 40..130 {
            for x in 60..120 {
                assert_eq!(mask.at(x, y) != 0, inside(x, y, 0), "{x} {y}");
            }
        }
    }

    #[test]
    fn a_line_beside_the_note_gives_its_letter_back() {
        let mut detections = vec![Detection {
            query: 1,
            label: DIALOGUE,
            score: 0.9,
            rect: block([30, 86, 104, 160]).rect(),
            mask: combine(&block([30, 100, 50, 160]), &block([76, 86, 104, 114])),
        }];
        let mut seen = GrayImage::new(200, 170);
        strokes::mark(&mut seen, &block([76, 86, 104, 114]));
        // Half of the note is known, no more: the letter above was left out.
        assert!(apply(&page(tone, 5), &seen, &mut detections));
        assert_eq!(detections.len(), 2);
        let line = &detections[0];
        assert_eq!(line.mask.count(), 20 * 60);
        assert_eq!([line.rect.left, line.rect.right], [30.0, 50.0]);
        assert_eq!([line.rect.top, line.rect.bottom], [100.0, 160.0]);
    }

    #[test]
    fn a_drawing_known_letters_and_plain_paper_are_no_note() {
        let nothing = GrayImage::new(200, 170);
        // Dots reach the ink, as they do beside every line that was drawn on them.
        assert!(!apply(&page(tone, 0), &nothing, &mut Vec::new()));
        // Nothing is behind the rim: it is only paper.
        assert!(!apply(&page(|_, _| 255, 5), &nothing, &mut Vec::new()));
        // The model has seen these letters, and other steps deal with them.
        let mut seen = GrayImage::new(200, 170);
        strokes::mark(&mut seen, &block(BOX));
        assert!(!apply(&page(tone, 5), &seen, &mut Vec::new()));
    }

    #[test]
    fn both_classes_together_make_a_candidate() {
        let logit = |p: f64| (p / (1.0 - p)).ln() as f32;
        let candidates = |scores: [f64; 2], size: [f32; 2]| {
            let mut logits = vec![logit(0.001); QUERIES * CLASSES];
            let mut boxes = vec![0.0f32; QUERIES * 4];
            logits[0] = logit(scores[0]);
            logits[1] = logit(scores[1]);
            boxes[..4].copy_from_slice(&[0.5, 0.4, size[0], size[1]]);
            notes(&logits, &boxes, 1200, 1700, &[]).len()
        };
        assert_eq!(candidates([0.08, 0.10], [0.03, 0.05]), 1);
        assert_eq!(candidates([0.05, 0.07], [0.03, 0.05]), 0);
        assert_eq!(candidates([0.08, 0.10], [0.12, 0.15]), 0, "too large");
        assert_eq!(candidates([0.08, 0.10], [0.02, 0.2]), 0, "a line");
    }
}
