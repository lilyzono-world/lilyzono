//! The part of a balloon that belongs to one line of text.
//!
//! Joined balloons have one outline and several lines in it, each in its own
//! lobe. The outline is cut at the neck between two lines, and the text is
//! centred on what is left, without the balloon's tail: the place a letterer
//! would choose, rather than the middle of a rectangle around the text.

use crate::cleanup::windows::Rect;

/// The body of a lobe is at least this deep, as a share of its deepest point.
/// Tails and the thin ends between joined balloons are shallower.
const BODY: f64 = 0.35;
/// Chamfer steps to a side and to a corner, in thirds of a pixel.
const STEP: u32 = 3;
const DIAGONAL: u32 = 4;
/// Widest half gap between the strokes of an open outline, in pixels.
const OPEN_GAP: u32 = 7;
/// Darker pixels belong to the strokes of an open outline.
const OPEN_PAPER: u8 = 215;

pub struct Lobe {
    /// Pixels of the lobe, as large as the mask it was cut from.
    pub mask: Vec<bool>,
    /// Box around the body, with the same room on both sides of its centre.
    pub room: Rect,
}

#[derive(Clone, Copy)]
struct Cut {
    /// A point of the cut and the direction from this line to the other one.
    point: [f64; 2],
    normal: [f64; 2],
    cost: f64,
}

struct Interior<'a> {
    mask: &'a [bool],
    width: usize,
    height: usize,
}

impl Interior<'_> {
    fn at(&self, x: f64, y: f64) -> Option<usize> {
        (x >= 0.0 && y >= 0.0 && x < self.width as f64 && y < self.height as f64)
            .then(|| y as usize * self.width + x as usize)
            .filter(|&i| self.mask[i])
    }

    /// Pixels from `point` along the cut, both ways, until the outline.
    fn chord(&self, [x, y]: [f64; 2], [nx, ny]: [f64; 2]) -> Vec<[f64; 2]> {
        let mut points = Vec::new();
        if self.at(x, y).is_none() {
            return points;
        }
        points.push([x, y]);
        for way in [-0.5, 0.5] {
            for step in 1.. {
                let d = f64::from(step) * way;
                let next = [x - ny * d, y + nx * d];
                if self.at(next[0], next[1]).is_none() {
                    break;
                }
                points.push(next);
            }
        }
        points
    }

    /// The shortest way across the balloon between two lines.
    fn neck(&self, own: Rect, other: Rect) -> Option<Cut> {
        let (from, to) = (center(own), center(other));
        let (dx, dy) = (to[0] - from[0], to[1] - from[1]);
        let distance = dx.hypot(dy);
        if distance < 4.0 {
            return None;
        }
        let within = |[x, y]: [f64; 2], r: Rect| {
            x > r.left + 1.0 && x < r.right - 1.0 && y > r.top + 1.0 && y < r.bottom - 1.0
        };
        let steps = (distance / 2.0).ceil().clamp(8.0, 200.0) as u32;
        let mut best: Option<Cut> = None;
        for step in 0..=steps {
            let t = 0.1 + 0.8 * f64::from(step) / f64::from(steps);
            let point = [from[0] + dx * t, from[1] + dy * t];
            for degrees in (-60..=60).step_by(6) {
                let (sin, cos) = f64::from(degrees).to_radians().sin_cos();
                let normal = [
                    (dx * cos - dy * sin) / distance,
                    (dx * sin + dy * cos) / distance,
                ];
                let chord = self.chord(point, normal);
                let through = chord
                    .iter()
                    .filter(|&&p| within(p, own) || within(p, other))
                    .count();
                // Points are half a pixel apart. A cut through the text costs
                // three times its length; between equal cuts, the middle wins.
                let cost =
                    chord.len() as f64 / 2.0 + through as f64 + (t - 0.5).abs() * distance * 0.15;
                if best.is_none_or(|b| cost < b.cost) {
                    best = Some(Cut {
                        point,
                        normal,
                        cost,
                    });
                }
            }
        }
        best
    }
}

fn center(r: Rect) -> [f64; 2] {
    [(r.left + r.right) / 2.0, (r.top + r.bottom) / 2.0]
}

/// The pixel of `mask` in `area` that is nearest to its centre.
fn seed(mask: &[bool], width: usize, height: usize, area: Rect) -> Option<usize> {
    let [cx, cy] = center(area);
    let far = |x: usize, y: usize| (x as f64 + 0.5 - cx).powi(2) + (y as f64 + 0.5 - cy).powi(2);
    let columns = area.left.max(0.0) as usize..(area.right.max(0.0) as usize).min(width);
    (area.top.max(0.0) as usize..(area.bottom.max(0.0) as usize).min(height))
        .flat_map(|y| columns.clone().map(move |x| (x, y)))
        .filter(|&(x, y)| mask[y * width + x])
        .min_by(|&a, &b| far(a.0, a.1).total_cmp(&far(b.0, b.1)))
        .map(|(x, y)| y * width + x)
}

/// Pixels of `mask` connected to any of `from` by their sides.
fn flood(mask: &[bool], width: usize, from: impl IntoIterator<Item = usize>) -> Vec<bool> {
    let mut found = vec![false; mask.len()];
    let mut queue: Vec<usize> = from.into_iter().filter(|&i| mask[i]).collect();
    for &i in &queue {
        found[i] = true;
    }
    while let Some(i) = queue.pop() {
        let x = i % width;
        for next in [
            (x > 0).then(|| i - 1),
            (x + 1 < width).then(|| i + 1),
            i.checked_sub(width),
            Some(i + width).filter(|&n| n < mask.len()),
        ]
        .into_iter()
        .flatten()
        {
            if mask[next] && !found[next] {
                found[next] = true;
                queue.push(next);
            }
        }
    }
    found
}

/// Distance of every pixel to the outside of `mask`, in thirds of a pixel.
fn depths(mask: &[bool], width: usize, height: usize) -> Vec<u32> {
    // One pixel of outside all around, so the edge of the tile counts as one.
    depths_from(mask, width, height, 0)
}

/// The same, but the edge of the tile is not an outside.
fn depths_inside(mask: &[bool], width: usize, height: usize) -> Vec<u32> {
    depths_from(mask, width, height, u32::MAX / 2)
}

fn depths_from(mask: &[bool], width: usize, height: usize, edge: u32) -> Vec<u32> {
    let w = width + 2;
    let mut depth = vec![edge; w * (height + 2)];
    for (i, _) in mask.iter().enumerate().filter(|(_, inside)| !**inside) {
        depth[(i / width + 1) * w + i % width + 1] = 0;
    }
    for (i, _) in mask.iter().enumerate().filter(|(_, inside)| **inside) {
        depth[(i / width + 1) * w + i % width + 1] = u32::MAX / 2;
    }
    let inner = || (1..=height).flat_map(|y| (1..=width).map(move |x| y * w + x));
    for i in inner() {
        let near = (depth[i - 1].min(depth[i - w]) + STEP)
            .min(depth[i - w - 1].min(depth[i - w + 1]) + DIAGONAL);
        depth[i] = depth[i].min(near);
    }
    for i in inner().rev() {
        let near = (depth[i + 1].min(depth[i + w]) + STEP)
            .min(depth[i + w + 1].min(depth[i + w - 1]) + DIAGONAL);
        depth[i] = depth[i].min(near);
    }
    inner().map(|i| depth[i]).collect()
}

/// Box centred on the middle of the body of `mask`.
fn body(mask: &[bool], width: usize, height: usize) -> Option<Rect> {
    let depth = depths(mask, width, height);
    let limit = f64::from(*depth.iter().max()?) * BODY;
    let (mut x, mut y, mut count) = (0.0, 0.0, 0.0);
    let mut edge = [f64::MAX, f64::MAX, 0.0f64, 0.0f64];
    for (i, _) in depth
        .iter()
        .enumerate()
        .filter(|(_, d)| **d > 0 && f64::from(**d) >= limit)
    {
        let (px, py) = ((i % width) as f64, (i / width) as f64);
        (x, y, count) = (x + px + 0.5, y + py + 0.5, count + 1.0);
        edge = [
            edge[0].min(px),
            edge[1].min(py),
            edge[2].max(px + 1.0),
            edge[3].max(py + 1.0),
        ];
    }
    if count == 0.0 {
        return None;
    }
    let (x, y, rim) = (x / count, y / count, limit / f64::from(STEP));
    let half_width = (x - edge[0]).min(edge[2] - x) + rim;
    let half_height = (y - edge[1]).min(edge[3] - y) + rim;
    Some(Rect::new(
        (x - half_width).max(0.0),
        (y - half_height).max(0.0),
        (x + half_width).min(width as f64),
        (y + half_height).min(height as f64),
    ))
}

/// The inside of a balloon drawn with strokes that do not touch, such as the
/// spikes around a shout, or cut off by the edge of the page. The gaps are
/// closed by keeping away from the ink, as little as is needed to stay inside.
/// `page_edges` tells which sides of the tile (left, top, right, bottom) are
/// the edge of the page; reaching another side means the balloon is open there.
pub fn open_interior(
    rgba: &[u8],
    width: usize,
    height: usize,
    text: Rect,
    page_edges: [bool; 4],
) -> Option<Vec<bool>> {
    let paper: Vec<bool> = rgba
        .as_chunks::<4>()
        .0
        .iter()
        .map(|p| p[..3].iter().all(|&v| v >= OPEN_PAPER))
        .collect();
    if paper.len() != width * height {
        return None;
    }
    let depth = depths_inside(&paper, width, height);
    let side = |i: usize| {
        let (x, y) = (i % width, i / width);
        [x == 0, y == 0, x + 1 == width, y + 1 == height]
    };
    let left = text.left.max(0.0) as usize;
    let right = (text.right.max(0.0) as usize).min(width);
    let rows = text.top.max(0.0) as usize..(text.bottom.max(0.0) as usize).min(height);
    (1..=OPEN_GAP).find_map(|gap| {
        let free: Vec<bool> = depth.iter().map(|&d| d > gap * STEP).collect();
        let seeds = rows
            .clone()
            .flat_map(|y| (left..right).map(move |x| y * width + x));
        let found = flood(&free, width, seeds);
        let open = found.iter().enumerate().any(|(i, inside)| {
            *inside
                && side(i)
                    .iter()
                    .zip(page_edges)
                    .any(|(at, page)| *at && !page)
        });
        if open || !found.contains(&true) {
            return None;
        }
        // The printed text is still there: what it encloses belongs to the balloon.
        let outside: Vec<bool> = found.iter().map(|inside| !inside).collect();
        let edge = (0..outside.len()).filter(|&i| side(i).contains(&true));
        let beyond = flood(&outside, width, edge);
        let covered = rows
            .clone()
            .flat_map(|y| (left..right).map(move |x| y * width + x))
            .filter(|&i| !beyond[i])
            .count();
        // Less than that is the inside of the letters, not of a balloon.
        (covered * 5 >= (right - left) * rows.len() * 3)
            .then(|| beyond.iter().map(|beyond| !beyond).collect())
    })
}

/// Cuts the lobe around the text in `own` out of the inside of a balloon.
/// `others` are the boxes of the other lines; those outside it are ignored.
/// `None` when the text is not in the balloon or its part is too small to use.
pub fn lobe(
    mask: &[bool],
    width: usize,
    height: usize,
    own: Rect,
    others: &[Rect],
) -> Option<Lobe> {
    let interior = Interior {
        mask,
        width,
        height,
    };
    let start = seed(mask, width, height, own)?;
    let mut cut = flood(mask, width, [start]);
    let connected = cut.clone();
    for &other in others {
        // Only the corner of a neighbour's box may reach into this balloon.
        let [x, y] = center(other);
        let inside = Interior {
            mask: &connected,
            width,
            height,
        };
        let Some(end) = inside.at(x, y) else {
            continue;
        };
        let Some(Cut { point, normal, .. }) = interior.neck(own, other) else {
            continue;
        };
        let mut parted = cut.clone();
        for [x, y] in interior.chord(point, normal) {
            parted[y as usize * width + x as usize] = false;
        }
        if !parted[start] {
            continue;
        }
        let side = flood(&parted, width, [start]);
        cut = if side[end] {
            // Joined somewhere else as well: take this side of the whole line.
            for (i, inside) in parted.iter_mut().enumerate() {
                let (x, y) = ((i % width) as f64 + 0.5, (i / width) as f64 + 0.5);
                *inside &= (x - point[0]) * normal[0] + (y - point[1]) * normal[1] < 0.0;
            }
            if !parted[start] {
                continue;
            }
            flood(&parted, width, [start])
        } else {
            side
        };
    }
    let room = body(&cut, width, height)?;
    let area = cut.iter().filter(|inside| **inside).count() as f64;
    let text = (own.right - own.left) * (own.bottom - own.top);
    (area >= text * 0.5 && room.right - room.left >= 8.0 && room.bottom - room.top >= 8.0)
        .then_some(Lobe { mask: cut, room })
}

#[cfg(test)]
mod tests {
    use super::*;

    const W: usize = 200;
    const H: usize = 160;

    fn discs(discs: &[[f64; 3]]) -> Vec<bool> {
        (0..W * H)
            .map(|i| {
                let (x, y) = ((i % W) as f64 + 0.5, (i / W) as f64 + 0.5);
                discs.iter().any(|&[cx, cy, r]| (x - cx).hypot(y - cy) <= r)
            })
            .collect()
    }

    fn around(x: f64, y: f64, w: f64, h: f64) -> Rect {
        Rect::new(x - w / 2.0, y - h / 2.0, x + w / 2.0, y + h / 2.0)
    }

    fn near(room: Rect, x: f64, y: f64, by: f64) {
        let [cx, cy] = center(room);
        assert!(
            (cx - x).abs() <= by && (cy - y).abs() <= by,
            "centre {cx:.1}, {cy:.1} instead of {x}, {y}"
        );
    }

    #[test]
    fn text_goes_to_the_middle_of_its_own_lobe() {
        // A large balloon with a small one at its upper right.
        let mask = discs(&[[70.0, 90.0, 50.0], [140.0, 50.0, 32.0]]);
        // The print is off the middle of both.
        let large = around(62.0, 96.0, 40.0, 50.0);
        let small = around(146.0, 46.0, 24.0, 34.0);
        let one = lobe(&mask, W, H, large, &[small]).unwrap();
        let two = lobe(&mask, W, H, small, &[large]).unwrap();
        near(one.room, 70.0, 90.0, 4.0);
        near(two.room, 140.0, 50.0, 4.0);
        // No pixel belongs to both, and only the cut itself to neither.
        let both = (0..W * H).filter(|&i| one.mask[i] && two.mask[i]).count();
        let none = (0..W * H)
            .filter(|&i| mask[i] && !one.mask[i] && !two.mask[i])
            .count();
        assert_eq!(both, 0);
        assert!(none < 80, "{none} pixels lost");
    }

    #[test]
    fn three_lines_in_a_row_each_get_a_lobe() {
        let mask = discs(&[[40.0, 40.0, 30.0], [85.0, 80.0, 32.0], [135.0, 118.0, 32.0]]);
        let text = [
            around(40.0, 40.0, 24.0, 30.0),
            around(85.0, 80.0, 24.0, 30.0),
            around(135.0, 118.0, 24.0, 30.0),
        ];
        for (i, [x, y]) in [[40.0, 40.0], [85.0, 80.0], [135.0, 118.0]]
            .into_iter()
            .enumerate()
        {
            let others: Vec<_> = (0..3).filter(|&j| j != i).map(|j| text[j]).collect();
            near(lobe(&mask, W, H, text[i], &others).unwrap().room, x, y, 5.0);
        }
    }

    #[test]
    fn a_tail_does_not_move_the_text() {
        let mut mask = discs(&[[80.0, 70.0, 45.0]]);
        for d in 0..60 {
            for across in 0..6 {
                mask[(105 + d * 3 / 4) * W + 100 + d + across] = true;
            }
        }
        let found = lobe(&mask, W, H, around(80.0, 70.0, 40.0, 50.0), &[]).unwrap();
        near(found.room, 80.0, 70.0, 2.0);
        assert!(found.room.right < 130.0);
    }

    #[test]
    fn spikes_and_the_page_edge_close_a_balloon() {
        // Two joined rings of spikes, the left one cut by the edge of the page.
        let rings = [[30.0, 90.0, 50.0], [100.0, 60.0, 45.0]];
        let mut rgba = vec![255u8; W * H * 4];
        for (n, &[cx, cy, r]) in rings.iter().enumerate() {
            let [ox, oy, other] = rings[1 - n];
            for spike in 0..60 {
                let (sin, cos) = (f64::from(spike) * 6.0f64.to_radians()).sin_cos();
                for d in 0..40 {
                    let (x, y) = (
                        cx + cos * (r + f64::from(d) * 0.4),
                        cy + sin * (r + f64::from(d) * 0.4),
                    );
                    let hidden = (x - ox).hypot(y - oy) < other;
                    if !hidden && x >= 0.0 && y >= 0.0 && x < W as f64 && y < H as f64 {
                        rgba[(y as usize * W + x as usize) * 4..][..3].fill(30);
                    }
                }
            }
        }
        let text = [
            around(25.0, 95.0, 30.0, 50.0),
            around(105.0, 55.0, 30.0, 40.0),
        ];
        let edges = [true, false, false, false];
        assert!(open_interior(&rgba, W, H, text[0], [false; 4]).is_none());
        let inside = open_interior(&rgba, W, H, text[0], edges).unwrap();
        let right = lobe(&inside, W, H, text[1], &text[..1]).unwrap().room;
        near(right, 100.0, 60.0, 6.0);
        let left = lobe(&inside, W, H, text[0], &text[1..]).unwrap().room;
        assert!(left.right < 85.0 && left.left < 12.0, "{left:?}");
        near(left, 38.0, 90.0, 8.0);
    }

    #[test]
    fn lines_elsewhere_do_not_cut_the_balloon() {
        let mask = discs(&[[70.0, 80.0, 45.0], [170.0, 80.0, 25.0]]);
        let own = around(70.0, 80.0, 40.0, 50.0);
        let alone = lobe(&mask, W, H, own, &[]).unwrap();
        let other = around(170.0, 80.0, 20.0, 30.0);
        let corner = around(118.0, 60.0, 30.0, 60.0);
        let found = lobe(&mask, W, H, own, &[other, corner]).unwrap();
        assert!(found.mask == alone.mask);
        assert!(lobe(&mask, W, H, around(70.0, 10.0, 20.0, 10.0), &[]).is_none());
    }
}
