//! The page around the letters: what is covered, the outline of it, and the shades of ink and paper.

use super::geometry::Point;

/// How far outside the mask the page is read. The letters' own soft edge ends before it.
pub(super) const REACH: usize = 3;
/// A page border, so that strokes leaving the page can be followed around it.
pub(super) const PAD: usize = REACH + 5;
/// Pixels this far from the mask tell the shades of ink and paper.
pub(super) const BAND: usize = 24;
/// This many pixels of each have to be there, and ink and paper have to be this far apart.
pub(super) const MIN_SHADE: usize = 12;
pub(super) const MIN_CONTRAST: f32 = 110.0;

/// The page with a border around it: grey values, and which pixels are letters.
pub(super) struct Page {
    pub(super) w: usize,
    pub(super) h: usize,
    pub(super) gray: Vec<f32>,
    pub(super) rgb: Vec<[u8; 3]>,
    pub(super) covered: Vec<bool>,
    /// The mask grown by `REACH`.
    pub(super) grown: Vec<bool>,
}

impl Page {
    pub(super) fn at(&self, x: isize, y: isize) -> Option<usize> {
        (x >= 0 && y >= 0 && (x as usize) < self.w && (y as usize) < self.h)
            .then(|| y as usize * self.w + x as usize)
    }

    pub(super) fn on_page(&self, p: Point) -> bool {
        let pad = PAD as f64;
        p.0 >= pad
            && p.1 >= pad
            && p.0 < self.w as f64 - pad - 1.0
            && p.1 < self.h as f64 - pad - 1.0
    }

    /// Grey value between pixel centres, or `None` over letters and outside the page.
    pub(super) fn sample(&self, p: Point) -> Option<f32> {
        if !self.on_page(p) {
            return None;
        }
        let (x, y) = (p.0.floor(), p.1.floor());
        let (u, v) = ((p.0 - x) as f32, (p.1 - y) as f32);
        let i = y as usize * self.w + x as usize;
        let corners = [i, i + 1, i + self.w, i + self.w + 1];
        if corners.iter().any(|&c| self.covered[c]) {
            return None;
        }
        let [a, b, c, d] = corners.map(|c| self.gray[c]);
        Some((a * (1.0 - u) + b * u) * (1.0 - v) + (c * (1.0 - u) + d * u) * v)
    }

    pub(super) fn hidden(&self, p: Point) -> bool {
        self.at(p.0.round() as isize, p.1.round() as isize)
            .is_some_and(|i| self.grown[i])
    }
}

/// Grows a mask by a disc.
pub(super) fn grow(mask: &[bool], w: usize, h: usize, radius: usize) -> Vec<bool> {
    let r = radius as isize;
    let limit = (radius as f64 + 0.5) * (radius as f64 + 0.5);
    let spans: Vec<(isize, isize)> = (-r..=r)
        .map(|dy| (dy, (limit - (dy * dy) as f64).max(0.0).sqrt() as isize))
        .collect();
    let mut grown = mask.to_vec();
    for y in 0..h {
        for x in 0..w {
            if !mask[y * w + x] {
                continue;
            }
            // Inner pixels add nothing that the edge of the mask does not.
            if x > 0
                && y > 0
                && x + 1 < w
                && y + 1 < h
                && mask[y * w + x - 1]
                && mask[y * w + x + 1]
                && mask[(y - 1) * w + x]
                && mask[(y + 1) * w + x]
            {
                continue;
            }
            for &(dy, span) in &spans {
                let yy = y as isize + dy;
                if yy < 0 || yy >= h as isize {
                    continue;
                }
                let from = (x as isize - span).max(0) as usize;
                let to = (x as isize + span).min(w as isize - 1) as usize;
                grown[yy as usize * w + from..=yy as usize * w + to].fill(true);
            }
        }
    }
    grown
}

/// The box around a piece of the mask.
#[derive(Clone, Copy)]
pub(super) struct Area {
    pub(super) left: usize,
    pub(super) top: usize,
    pub(super) right: usize,
    pub(super) bottom: usize,
}

/// Pieces of the grown mask: a number for every pixel, 0 outside, and the box of each piece.
pub(super) fn pieces(mask: &[bool], w: usize, h: usize) -> (Vec<u32>, Vec<Area>) {
    let mut label = vec![0u32; mask.len()];
    let mut areas: Vec<Area> = Vec::new();
    let mut stack = Vec::new();
    for start in 0..mask.len() {
        if !mask[start] || label[start] != 0 {
            continue;
        }
        let number = areas.len() as u32 + 1;
        let mut area = Area {
            left: w,
            top: h,
            right: 0,
            bottom: 0,
        };
        label[start] = number;
        stack.push(start);
        while let Some(i) = stack.pop() {
            let (x, y) = (i % w, i / w);
            area.left = area.left.min(x);
            area.top = area.top.min(y);
            area.right = area.right.max(x + 1);
            area.bottom = area.bottom.max(y + 1);
            // The page has a border, so there is a pixel on every side.
            for j in [i - 1, i + 1, i - w, i + w] {
                if mask[j] && label[j] == 0 {
                    label[j] = number;
                    stack.push(j);
                }
            }
        }
        areas.push(area);
    }
    (label, areas)
}

/// The nearest piece for pixels up to `reach` away, by steps to the side.
pub(super) fn spread_labels(label: &[u32], w: usize, h: usize, reach: usize) -> Vec<u32> {
    let mut near = label.to_vec();
    let mut front: Vec<usize> = (0..label.len()).filter(|&i| label[i] != 0).collect();
    for _ in 0..reach {
        let mut next = Vec::new();
        for &i in &front {
            let (x, y) = (i % w, i / w);
            let mut visit = |j: usize| {
                if near[j] == 0 {
                    near[j] = near[i];
                    next.push(j);
                }
            };
            if x > 0 {
                visit(i - 1);
            }
            if x + 1 < w {
                visit(i + 1);
            }
            if y > 0 {
                visit(i - w);
            }
            if y + 1 < h {
                visit(i + w);
            }
        }
        front = next;
    }
    near
}

/// One closed line around a piece of the mask, a point a pixel, with the mask on its right.
pub(super) struct Outline {
    pub(super) piece: usize,
    pub(super) points: Vec<Point>,
}

/// Walks the pixel edges between a piece and what is outside it.
pub(super) fn outlines(label: &[u32], w: usize, h: usize) -> Vec<Outline> {
    // Directions right, down, left, up along pixel edges; the mask lies on the right hand.
    const STEP: [(isize, isize); 4] = [(1, 0), (0, 1), (-1, 0), (0, -1)];
    let get = |x: isize, y: isize| -> u32 {
        if x < 0 || y < 0 || x >= w as isize || y >= h as isize {
            0
        } else {
            label[y as usize * w + x as usize]
        }
    };
    // The pixels right and left of an edge that starts at corner (x, y).
    let sides = |x: isize, y: isize, dir: usize| -> [(isize, isize); 2] {
        match dir {
            0 => [(x, y), (x, y - 1)],
            1 => [(x - 1, y), (x, y)],
            2 => [(x - 1, y - 1), (x - 1, y)],
            _ => [(x, y - 1), (x - 1, y - 1)],
        }
    };
    let mut seen = vec![0u8; (w + 1) * (h + 1)];
    let mut found = Vec::new();
    for y in 0..h as isize {
        for x in 0..w as isize {
            let piece = get(x, y);
            // Every outline has a top edge, walked to the right.
            if piece == 0
                || get(x, y - 1) == piece
                || seen[y as usize * (w + 1) + x as usize] & 1 != 0
            {
                continue;
            }
            let (mut cx, mut cy, mut dir) = (x, y, 0usize);
            let mut points: Vec<Point> = Vec::new();
            loop {
                let corner = cy as usize * (w + 1) + cx as usize;
                if seen[corner] & (1 << dir) != 0 {
                    break;
                }
                seen[corner] |= 1 << dir;
                let outside = sides(cx, cy, dir)[1];
                points.push((outside.0 as f64, outside.1 as f64));
                cx += STEP[dir].0;
                cy += STEP[dir].1;
                // Turn right, go straight or turn left, whichever keeps the mask on the right.
                for turn in [1, 0, 3, 2] {
                    let next = (dir + turn) % 4;
                    let [right, left] = sides(cx, cy, next);
                    if get(right.0, right.1) == piece && get(left.0, left.1) != piece {
                        dir = next;
                        break;
                    }
                }
            }
            found.push(Outline {
                piece: piece as usize,
                points,
            });
        }
    }
    found
}

/// A running mean, so that the outline does not step with the pixels.
pub(super) fn smooth(points: &[Point]) -> Vec<Point> {
    let n = points.len();
    if n < 8 {
        return points.to_vec();
    }
    (0..n)
        .map(|i| {
            let mut sum = (0.0, 0.0);
            for k in 0..5 {
                let p = points[(i + n + k - 2) % n];
                sum = (sum.0 + p.0, sum.1 + p.1);
            }
            (sum.0 / 5.0, sum.1 / 5.0)
        })
        .collect()
}

/// A dot of a screentone is no larger than this, and nearly as wide as it is high.
const DOT: usize = 9;
/// Drops and sparks beside a drawing are fewer than this.
const MIN_DOTS: usize = 12;

/// Whether a screentone lies around a piece. Its dots are no strokes, and between light ones the
/// outline of the letters meets hardly anything but paper.
pub(super) fn on_dots(page: &Page, near: &[u32], piece: u32, area: &Area, middle: f32) -> bool {
    let (left, top) = (
        area.left.saturating_sub(BAND),
        area.top.saturating_sub(BAND),
    );
    let w = (area.right + BAND).min(page.w) - left;
    let h = (area.bottom + BAND).min(page.h) - top;
    let at = |i: usize| (top + i / w) * page.w + left + i % w;
    let dark: Vec<bool> = (0..w * h).map(|i| page.gray[at(i)] < middle).collect();
    let mut dots = 0;
    for part in crate::components::parts(&dark, w, h, true) {
        let (mut x0, mut y0, mut x1, mut y1) = (w, h, 0, 0);
        for &i in &part {
            (x0, y0) = (x0.min(i % w), y0.min(i / w));
            (x1, y1) = (x1.max(i % w), y1.max(i / w));
        }
        let (wide, high) = (x1 + 1 - x0, y1 + 1 - y0);
        let whole = part
            .iter()
            .all(|&i| near[at(i)] == piece && !page.grown[at(i)]);
        if whole
            && part.len() >= 4
            && wide.max(high) <= DOT
            && wide.max(high) * 2 <= wide.min(high) * 3
            && part.len() * 5 >= wide * high * 3
        {
            dots += 1;
        }
    }
    dots >= MIN_DOTS
}

pub(super) struct Shades {
    pub(super) ink: f32,
    pub(super) paper: f32,
    pub(super) ink_rgb: [u8; 3],
    pub(super) paper_rgb: [u8; 3],
}

impl Shades {
    pub(super) fn middle(&self) -> f32 {
        (self.ink + self.paper) / 2.0
    }
}

/// Typical ink and paper around a piece, when both are there.
pub(super) fn shades(page: &Page, near: &[u32], piece: u32, area: &Area) -> Option<Shades> {
    // Grey, red, green and blue of the dark and of the light pixels.
    let mut dark = vec![[0usize; 256]; 4];
    let mut light = dark.clone();
    let around = (area.top.saturating_sub(BAND)..(area.bottom + BAND).min(page.h)).flat_map(|y| {
        let row = y * page.w;
        row + area.left.saturating_sub(BAND)..row + (area.right + BAND).min(page.w)
    });
    for i in around {
        if near[i] != piece
            || page.grown[i]
            || !page.on_page(((i % page.w) as f64, (i / page.w) as f64))
        {
            continue;
        }
        let side = match page.gray[i] {
            v if v < 96.0 => &mut dark,
            v if v >= 160.0 => &mut light,
            _ => continue,
        };
        let [r, g, b] = page.rgb[i];
        for (channel, value) in [page.gray[i] as u8, r, g, b].into_iter().enumerate() {
            side[channel][usize::from(value)] += 1;
        }
    }
    let median = |histogram: &[usize; 256]| -> Option<u8> {
        let count: usize = histogram.iter().sum();
        let mut left = count / 2;
        for (value, &here) in histogram.iter().enumerate() {
            if left < here {
                return (count >= MIN_SHADE).then_some(value as u8);
            }
            left -= here;
        }
        None
    };
    let typical = |side: &[[usize; 256]]| -> Option<(f32, [u8; 3])> {
        let rgb = [median(&side[1])?, median(&side[2])?, median(&side[3])?];
        Some((f32::from(median(&side[0])?), rgb))
    };
    let ((ink, ink_rgb), (paper, paper_rgb)) = (typical(&dark)?, typical(&light)?);
    (paper - ink >= MIN_CONTRAST).then_some(Shades {
        ink,
        paper,
        ink_rgb,
        paper_rgb,
    })
}
