//! Where ink meets the outline of the letters, and which way its edges run.

use super::geometry::{Point, along, dot, length, sub};
use super::page::{Page, Shades};

/// How far the red, green or blue of plain ink or paper may be off.
pub(super) const MAX_TINT: u8 = 40;
/// The longest stretch an edge is measured on, and the shortest that gives a direction.
pub(super) const TRACK: usize = 72;
pub(super) const MIN_TRACK: usize = 9;
/// Largest distance of an edge from its straight line, as a root mean square.
pub(super) const MAX_WOBBLE: f64 = 0.55;

/// Where ink begins or ends on an outline, and the straight edge that leaves from there.
#[derive(Clone, Debug)]
pub(super) struct Edge {
    pub(super) outline: usize,
    /// Position along the outline, in points.
    pub(super) at: f64,
    pub(super) p: Point,
    /// Ink follows along the outline; otherwise ink ends here.
    pub(super) begins: bool,
    /// Into the mask. Meaningless unless `measured`.
    pub(super) dir: Point,
    /// How uncertain the direction is, as a slope.
    pub(super) spread: f64,
    /// Curvature towards the normal of `dir`; 0 for a straight edge.
    pub(super) bend: f64,
    pub(super) measured: bool,
    /// The outline leaves the page here.
    pub(super) border: bool,
}

/// Where an edge meets the outline, its direction into the mask, and how sure and bent it is.
pub(super) struct Course {
    pub(super) p: Point,
    pub(super) dir: Point,
    pub(super) spread: f64,
    pub(super) bend: f64,
}

pub(super) fn find_edges(page: &Page, shades: &Shades, rings: &[Vec<Point>]) -> Vec<Edge> {
    let middle = shades.middle();
    let mut edges = Vec::new();
    for (outline, ring) in rings.iter().enumerate() {
        let n = ring.len();
        // Outside the page there is paper.
        let values: Vec<f32> = ring
            .iter()
            .map(|&p| page.sample(p).unwrap_or(shades.paper))
            .collect();
        for i in 0..n {
            let j = (i + 1) % n;
            let (a, b) = (values[i], values[j]);
            if (a < middle) == (b < middle) {
                continue;
            }
            let t = f64::from((middle - a) / (b - a));
            let p = along(ring[i], sub(ring[j], ring[i]), t);
            // Along the outline the mask is on the right, so away from it is to the left.
            let (before, after) = (ring[(i + n - 3 % n) % n], ring[(j + 3) % n]);
            let way = sub(after, before);
            let l = length(way).max(1e-9);
            let away = (way.1 / l, -way.0 / l);
            let border = !(page.on_page(ring[i]) && page.on_page(ring[j]));
            let course = (!border).then(|| measure(page, shades, p, away)).flatten();
            let measured = course.is_some();
            let course = course.unwrap_or(Course {
                p,
                dir: (-away.0, -away.1),
                spread: 1.0,
                bend: 0.0,
            });
            edges.push(Edge {
                outline,
                at: i as f64 + t,
                p: if length(sub(course.p, p)) < 2.0 {
                    course.p
                } else {
                    p
                },
                begins: b < middle,
                dir: course.dir,
                spread: course.spread,
                bend: course.bend,
                measured,
                border,
            });
        }
    }
    edges
}

/// Follows an edge away from the mask and fits a line to it, straight or slightly bent.
pub(super) fn measure(page: &Page, shades: &Shades, start: Point, away: Point) -> Option<Course> {
    let middle = shades.middle();
    // The direction of the edge near its start, from the gradients around it.
    let axis_at = |c: Point, radius: isize| -> Option<Point> {
        let (mut xx, mut yy, mut xy, mut n) = (0.0, 0.0, 0.0, 0);
        for dy in -radius..=radius {
            for dx in -radius..=radius {
                if dx * dx + dy * dy > radius * radius {
                    continue;
                }
                let q = (c.0 + dx as f64, c.1 + dy as f64);
                let (Some(l), Some(r), Some(t), Some(b)) = (
                    page.sample((q.0 - 1.0, q.1)),
                    page.sample((q.0 + 1.0, q.1)),
                    page.sample((q.0, q.1 - 1.0)),
                    page.sample((q.0, q.1 + 1.0)),
                ) else {
                    continue;
                };
                let (gx, gy) = (f64::from(r - l), f64::from(b - t));
                xx += gx * gx;
                yy += gy * gy;
                xy += gx * gy;
                n += 1;
            }
        }
        if n < 12 || xx + yy < 2000.0 {
            return None;
        }
        let angle = 0.5 * (2.0 * xy).atan2(xx - yy);
        Some((-angle.sin(), angle.cos()))
    };
    let mut dir = axis_at(along(start, away, 4.0), 5).or_else(|| axis_at(start, 4))?;
    if dot(dir, away) < 0.0 {
        dir = (-dir.0, -dir.1);
    }
    // An edge that only grazes the mask says nothing about what is under it.
    if dot(dir, away) < 0.12 {
        return None;
    }
    let normal = |d: Point| (-d.1, d.0);
    let side = {
        let n = normal(dir);
        let a = page.sample(along(along(start, dir, 1.0), n, 1.5))?;
        let b = page.sample(along(along(start, dir, 1.0), n, -1.5))?;
        if a > b { 1.0 } else { -1.0 }
    };
    let mut points: Vec<Point> = Vec::new();
    let mut origin = start;
    let mut missed = 0;
    let mut step = 0.0;
    while step <= TRACK as f64 {
        let centre = along(origin, dir, step);
        let n = normal(dir);
        // The crossing from ink to paper nearest to where the line should be.
        let mut best: Option<f64> = None;
        let mut previous: Option<(f64, f32)> = None;
        for k in -8..=8 {
            let offset = f64::from(k) * 0.25;
            let Some(value) = page.sample(along(centre, n, offset * side)) else {
                previous = None;
                continue;
            };
            if let Some((o, v)) = previous
                && v < middle
                && value >= middle
            {
                let at = o + (offset - o) * f64::from((middle - v) / (value - v));
                if best.is_none_or(|b: f64| at.abs() < b.abs()) {
                    best = Some(at);
                }
            }
            previous = Some((offset, value));
        }
        match best {
            Some(at) if at.abs() <= 1.6 => {
                points.push(along(centre, n, at * side));
                missed = 0;
            }
            _ => {
                missed += 1;
                if missed > 3 {
                    break;
                }
            }
        }
        if points.len() >= 6 && points.len().is_multiple_of(3) {
            let (p, d, _, _) = fit(&points[points.len().saturating_sub(18)..]);
            dir = if dot(d, dir) < 0.0 { (-d.0, -d.1) } else { d };
            // The line through the points, seen from the start.
            origin = along(p, dir, dot(sub(start, p), dir));
        }
        step += 1.0;
    }
    if points.len() < MIN_TRACK {
        return None;
    }
    // Drawn and compressed edges wander; the part next to the letters counts most.
    let outward = sub(points[points.len() - 1], points[0]);
    let mut kept = points.len();
    loop {
        let (p, d, wobble, spread) = fit(&points[..kept]);
        let d = if dot(d, outward) < 0.0 {
            (-d.0, -d.1)
        } else {
            d
        };
        if wobble <= MAX_WOBBLE {
            return Some(Course {
                p: along(p, d, dot(sub(start, p), d)),
                dir: (-d.0, -d.1),
                spread,
                bend: 0.0,
            });
        }
        if kept >= 2 * MIN_TRACK
            && let Some(course) = fit_bent(&points[..kept], start, d)
        {
            return Some(course);
        }
        kept = kept * 2 / 3;
        if kept < MIN_TRACK {
            return None;
        }
    }
}

/// Least squares line: a point on it, its direction, the root mean square distance and the
/// uncertainty of the slope.
pub(super) fn fit(points: &[Point]) -> (Point, Point, f64, f64) {
    let n = points.len() as f64;
    let mean = points
        .iter()
        .fold((0.0, 0.0), |s, p| (s.0 + p.0, s.1 + p.1));
    let mean = (mean.0 / n, mean.1 / n);
    let (mut xx, mut yy, mut xy) = (0.0, 0.0, 0.0);
    for &p in points {
        let d = sub(p, mean);
        xx += d.0 * d.0;
        yy += d.1 * d.1;
        xy += d.0 * d.1;
    }
    let angle = 0.5 * (2.0 * xy).atan2(xx - yy);
    let dir = (angle.cos(), angle.sin());
    let spread_along = xx * dir.0 * dir.0 + yy * dir.1 * dir.1 + 2.0 * xy * dir.0 * dir.1;
    let across = (xx + yy - spread_along).max(0.0);
    let wobble = (across / n).sqrt();
    let slope = (across.max(0.02 * n) / (n - 2.0).max(1.0) / spread_along.max(1e-6)).sqrt();
    (mean, dir, wobble, slope)
}

/// Least squares parabola over the direction `d`, read where it passes `start`.
pub(super) fn fit_bent(points: &[Point], start: Point, d: Point) -> Option<Course> {
    let n = (-d.1, d.0);
    let local: Vec<Point> = points
        .iter()
        .map(|&p| (dot(sub(p, start), d), dot(sub(p, start), n)))
        .collect();
    let mut sums = [0.0f64; 5];
    let mut rhs = [0.0f64; 3];
    for &(s, y) in &local {
        let powers = [1.0, s, s * s, s * s * s, s * s * s * s];
        for (sum, power) in sums.iter_mut().zip(powers) {
            *sum += power;
        }
        for (r, power) in rhs.iter_mut().zip(powers) {
            *r += y * power;
        }
    }
    let [s0, s1, s2, s3, s4] = sums;
    let det3 = |m: [[f64; 3]; 3]| {
        m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1])
            - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
            + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0])
    };
    let whole = det3([[s0, s1, s2], [s1, s2, s3], [s2, s3, s4]]);
    if whole.abs() < 1e-6 {
        return None;
    }
    let [r0, r1, r2] = rhs;
    let a = det3([[r0, s1, s2], [r1, s2, s3], [r2, s3, s4]]) / whole;
    let b = det3([[s0, r0, s2], [s1, r1, s3], [s2, r2, s4]]) / whole;
    let c = det3([[s0, s1, r0], [s1, s2, r1], [s2, s3, r2]]) / whole;
    let square: f64 = local
        .iter()
        .map(|&(s, y)| (y - a - b * s - c * s * s).powi(2))
        .sum();
    if (square / local.len() as f64).sqrt() > MAX_WOBBLE || c.abs() > 0.02 {
        return None;
    }
    let l = (1.0 + b * b).sqrt();
    Some(Course {
        p: along(start, n, a),
        dir: ((-d.0 - n.0 * b) / l, (-d.1 - n.1 * b) / l),
        spread: 0.01,
        // Seen from the other way, the normal points the other way too.
        bend: -2.0 * c,
    })
}

/// The next edge along the same outline.
pub(super) fn following(edges: &[Edge]) -> Vec<usize> {
    let mut first = 0;
    (0..edges.len())
        .map(|i| {
            if edges[i].outline != edges[first].outline {
                first = i;
            }
            match edges.get(i + 1) {
                Some(next) if next.outline == edges[i].outline => i + 1,
                _ => first,
            }
        })
        .collect()
}

/// Share of the outline that is plain ink or paper, or lies on the edge between them.
pub(super) fn plain_share(page: &Page, shades: &Shades, rings: &[Vec<Point>]) -> f64 {
    let (mut plain, mut all) = (0usize, 0usize);
    let same = |a: [u8; 3], b: [u8; 3]| a.iter().zip(b).all(|(&a, b)| a.abs_diff(b) <= MAX_TINT);
    for ring in rings {
        let n = ring.len();
        let values: Vec<Option<f32>> = ring.iter().map(|&p| page.sample(p)).collect();
        let side = |v: f32| v < shades.middle();
        for (i, &p) in ring.iter().enumerate() {
            let Some(v) = values[i] else { continue };
            all += 1;
            let near_edge = (1..=3).any(|k| {
                [values[(i + k) % n], values[(i + n - k % n) % n]]
                    .into_iter()
                    .flatten()
                    .any(|other| side(other) != side(v))
            });
            let rgb = page.rgb[p.1.round() as usize * page.w + p.0.round() as usize];
            let paper = v > shades.paper - 16.0 && same(rgb, shades.paper_rgb);
            let ink = v < shades.ink + 36.0 && same(rgb, shades.ink_rgb);
            plain += usize::from(near_edge || paper || ink);
        }
    }
    plain as f64 / all.max(1) as f64
}
