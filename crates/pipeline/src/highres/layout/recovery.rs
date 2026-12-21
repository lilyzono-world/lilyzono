//! A last check for compact lettering below the usual size or ink budget.
//! Keep these out of suppression and fitting: a broad weak mask must never
//! displace a detection or supply its own evidence for a letter.
use super::*;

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
