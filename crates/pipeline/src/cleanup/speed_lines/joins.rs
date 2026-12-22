//! Which edges belong together behind the letters.

use super::edges::{Edge, following};
use super::geometry::{Point, along, cross, dot, length, sub};
use super::page::{Page, REACH};

/// An edge that would have to bend further than this, in pixels, was not understood.
pub(super) const MAX_BEND: f64 = 5.0;
/// By how many pixels an edge may be off where it reaches one that cannot be measured.
const MAX_ASTRAY: f64 = 2.0;
/// A stroke that grows wider than this, as a share of its width where it is seen, is no stroke:
/// its two edges belong to different lines.
const MAX_WIDENING: f64 = 1.5;

/// How the end of an ink run is joined with the beginning of one.
#[derive(Clone, Copy, Debug)]
pub(super) enum Join {
    /// The same edge on both sides of the letters.
    Through,
    /// The two edges meet here: a stroke, or the paper between two strokes, ends.
    Tip(Point),
    /// Both edges run into the same line or off the page, here.
    Stop(Point, Point),
}

#[derive(Clone, Copy, Debug)]
pub(super) struct Match {
    pub(super) end: usize,
    pub(super) begin: usize,
    pub(super) join: Join,
    pub(super) cost: f64,
    /// By how many pixels the visible edges would have to bend for it.
    pub(super) bend: f64,
}

impl Match {
    /// The edges it draws, from the end of one ink run to the beginning of the other.
    pub(super) fn lines(&self, end: &Edge, begin: &Edge) -> Vec<(Point, Point)> {
        match self.join {
            Join::Through => {
                let way = course(end, begin);
                let from = std::iter::once(end.p).chain(way.iter().copied());
                from.zip(way.iter().copied()).collect()
            }
            Join::Tip(at) => vec![(end.p, at), (at, begin.p)],
            Join::Stop(at, from) => vec![(end.p, at), (from, begin.p)],
        }
    }
}

/// Joins the end of every ink run on the outlines of one piece with the beginning of one.
pub(super) fn join(page: &Page, edges: &[Edge]) -> Vec<Match> {
    let after = following(edges);
    let mut before = vec![0; edges.len()];
    for (i, &next) in after.iter().enumerate() {
        before[next] = i;
    }
    let mut candidates: Vec<Match> = Vec::new();
    for end in (0..edges.len()).filter(|&i| !edges[i].begins) {
        for begin in (0..edges.len()).filter(|&i| edges[i].begins) {
            if let Some(found) = through(page, &edges[end], &edges[begin]) {
                candidates.push(Match {
                    end,
                    begin,
                    ..found
                });
            }
        }
    }
    // The other edge of a stroke goes the same way.
    let pairs: std::collections::HashSet<(usize, usize)> =
        candidates.iter().map(|m| (m.end, m.begin)).collect();
    for found in &mut candidates {
        if !pairs.contains(&(after[found.begin], before[found.end])) {
            found.cost += 0.8;
        }
    }
    candidates.sort_by(|a, b| a.cost.total_cmp(&b.cost));
    let mut partner: Vec<Option<usize>> = vec![None; edges.len()];
    let mut matches = Vec::new();
    for found in candidates {
        if partner[found.end].is_none() && partner[found.begin].is_none() {
            partner[found.end] = Some(found.begin);
            partner[found.begin] = Some(found.end);
            matches.push(found);
        }
    }
    let walls: Vec<(Point, Point)> = (matches.iter())
        .flat_map(|m| m.lines(&edges[m.end], &edges[m.begin]))
        .collect();
    // The joined edges divide the hidden part; what is left closes with another edge around the
    // same part.
    let mut seen = vec![false; edges.len()];
    for start in 0..edges.len() {
        let mut around = Vec::new();
        let mut at = start;
        while !seen[at] {
            seen[at] = true;
            let edge = after[at];
            at = partner[edge].unwrap_or_else(|| {
                around.push(edge);
                edge
            });
        }
        close(page, edges, &around, &walls, &mut matches);
    }
    matches
}

/// Closes the edges around one hidden part in pairs that do not cross, with the least doubt.
pub(super) fn close(
    page: &Page,
    edges: &[Edge],
    around: &[usize],
    walls: &[(Point, Point)],
    matches: &mut Vec<Match>,
) {
    let n = around.len();
    let pair = |i: usize, j: usize| -> Option<Match> {
        let (i, j) = (around[i], around[j]);
        if edges[i].begins == edges[j].begins {
            return None;
        }
        let (end, begin) = if edges[i].begins { (j, i) } else { (i, j) };
        let (a, b) = (edges[i].p, edges[j].p);
        let found = tip(page, &edges[end], &edges[begin], walls).unwrap_or(Match {
            end,
            begin,
            join: Join::Tip(((a.0 + b.0) / 2.0, (a.1 + b.1) / 2.0)),
            cost: 20.0 + length(sub(a, b)),
            bend: length(sub(a, b)),
        });
        Some(Match {
            end,
            begin,
            ..found
        })
    };
    // Least cost for the edges `from..from + count`, and where the first of them goes.
    let mut least = vec![0.0f64; (n + 1) * (n + 1)];
    let mut choice = vec![0usize; (n + 1) * (n + 1)];
    let mut pairs: Vec<Option<Match>> = vec![None; n * n];
    for i in 0..n {
        for j in (i + 1..n).step_by(2) {
            pairs[i * n + j] = pair(i, j);
        }
    }
    let at = |from: usize, count: usize| count * (n + 1) + from;
    for count in (2..=n).step_by(2) {
        for from in 0..=n - count {
            let mut best = (f64::INFINITY, 0);
            for to in (from + 1..from + count).step_by(2) {
                let own = pairs[from * n + to].map_or(1e6, |m| m.cost);
                let cost = own
                    + least[at(from + 1, to - from - 1)]
                    + least[at(to + 1, from + count - to - 1)];
                if cost < best.0 {
                    best = (cost, to);
                }
            }
            (least[at(from, count)], choice[at(from, count)]) = best;
        }
    }
    let mut open = vec![(0, n)];
    while let Some((from, count)) = open.pop() {
        if count < 2 {
            continue;
        }
        let to = choice[at(from, count)];
        matches.extend(pairs[from * n + to]);
        open.push((from + 1, to - from - 1));
        open.push((to + 1, from + count - to - 1));
    }
}

pub(super) fn through(page: &Page, a: &Edge, b: &Edge) -> Option<Match> {
    let v = sub(b.p, a.p);
    let far = length(v);
    if a.border && b.border {
        // Black that runs off the page.
        return Some(Match {
            end: 0,
            begin: 0,
            join: Join::Through,
            cost: 0.5,
            bend: 0.0,
        });
    }
    if far < 1.0 || !(a.measured || b.measured) {
        return None;
    }
    let astray = |edge: &Edge| far * (0.012 + 2.0 * edge.spread);
    let miss = |edge: &Edge, to: Point| -> Option<f64> {
        if !edge.measured {
            return Some(0.5);
        }
        let ahead = dot(edge.dir, to);
        if ahead < far * 0.8 {
            return None;
        }
        let curve = edge.bend * ahead * ahead / 2.0;
        Some((cross(edge.dir, to) - curve).abs() / (1.1 + astray(edge) + 0.3 * curve.abs()))
    };
    let cost = miss(a, v)?.max(miss(b, (-v.0, -v.1))?);
    if cost > 1.6 || under(page, a.p, b.p) < 0.86 {
        return None;
    }
    Some(Match {
        end: 0,
        begin: 0,
        join: Join::Through,
        cost,
        // The end of a short or curved edge leads anywhere when the other one does not confirm it.
        bend: if a.measured && b.measured || astray(a).min(astray(b)) <= MAX_ASTRAY {
            0.0
        } else {
            far
        },
    })
}

pub(super) fn tip(page: &Page, a: &Edge, b: &Edge, walls: &[(Point, Point)]) -> Option<Match> {
    if !(a.measured && b.measured) || dot(a.dir, b.dir) < 0.6 {
        return None;
    }
    let bearing = {
        let d = (a.dir.0 + b.dir.0, a.dir.1 + b.dir.1);
        let l = length(d);
        (d.0 / l, d.1 / l)
    };
    let turn = cross(a.dir, b.dir);
    let v = sub(b.p, a.p);
    let reach_a = cross(v, b.dir) / turn;
    let reach_b = cross(v, a.dir) / turn;
    let meets = turn.abs() > 1e-6 && reach_a > 0.0 && reach_b > 0.0;
    let reach = if meets {
        reach_a.max(reach_b)
    } else {
        f64::INFINITY
    };
    let ways = [a, b].map(|edge| {
        let out = exit(page, edge.p, edge.dir);
        let off_page = !page.on_page(along(edge.p, edge.dir, out + 1.0));
        let stop =
            wall(edge.p, edge.dir, walls).min(if off_page { out + 2.0 } else { f64::INFINITY });
        (out.min(stop), stop)
    });
    let room = ways[0].0.min(ways[1].0).max(1.0);
    if reach <= room {
        return Some(Match {
            end: 0,
            begin: 0,
            join: Join::Tip(along(a.p, a.dir, reach_a)),
            cost: 2.0,
            bend: 0.0,
        });
    }
    if ways.iter().all(|way| way.1.is_finite()) {
        let (at, from) = (along(a.p, a.dir, ways[0].1), along(b.p, b.dir, ways[1].1));
        // Across the stroke, so that a slanting end counts as no wider.
        let width = |from: Point, to: Point| cross(sub(to, from), bearing).abs();
        let wider = width(at, from) > width(a.p, b.p) * MAX_WIDENING + 2.0;
        return Some(Match {
            end: 0,
            begin: 0,
            join: Join::Stop(at, from),
            cost: 2.2,
            bend: if wider { f64::INFINITY } else { 0.0 },
        });
    }
    // Nothing shows on the far side, so it has to end before that. How badly the edges have to
    // bend for it, in pixels, tells whether that is believable.
    let middle = ((a.p.0 + b.p.0) / 2.0, (a.p.1 + b.p.1) / 2.0);
    let width = cross(sub(b.p, a.p), bearing).abs();
    let closing = if meets {
        width * (1.0 - room / reach)
    } else {
        width
    };
    let doubt = 0.6 + room * (a.spread + b.spread + 0.004);
    Some(Match {
        end: 0,
        begin: 0,
        join: Join::Tip(along(middle, bearing, room * 0.92)),
        cost: 2.5 + closing / doubt,
        bend: closing - room * (a.spread + b.spread),
    })
}

/// Distance along a ray until it leaves the mask.
pub(super) fn exit(page: &Page, p: Point, dir: Point) -> f64 {
    let mut t = 0.0;
    let mut inside = 0.0;
    while t < 2000.0 {
        t += 1.0;
        if page.hidden(along(p, dir, t)) {
            inside = t;
        } else if t - inside > REACH as f64 + 2.0 {
            break;
        }
    }
    inside
}

/// Share of the way between two points that is under the mask.
pub(super) fn under(page: &Page, a: Point, b: Point) -> f64 {
    let v = sub(b, a);
    let steps = (length(v).ceil() as usize).max(1);
    let hidden = (0..=steps)
        .filter(|&i| {
            let q = along(a, v, i as f64 / steps as f64);
            // The outline itself runs just outside.
            page.hidden(q) || i <= 1 || i + 1 >= steps
        })
        .count();
    hidden as f64 / (steps + 1) as f64
}

/// Distance along a ray to the first joined edge that it does not merely graze.
pub(super) fn wall(p: Point, dir: Point, walls: &[(Point, Point)]) -> f64 {
    let mut nearest = f64::INFINITY;
    for &(from, to) in walls {
        let v = sub(to, from);
        let turn = cross(dir, v);
        if turn.abs() < 0.3 * length(v) {
            continue;
        }
        let w = sub(from, p);
        let (t, s) = (cross(w, v) / turn, cross(w, dir) / turn);
        if t > 1.5 && (0.0..=1.0).contains(&s) {
            nearest = nearest.min(t);
        }
    }
    nearest
}

/// The way from one edge to the other: straight, or bent as both of them ask for.
pub(super) fn course(a: &Edge, b: &Edge) -> Vec<Point> {
    let v = sub(b.p, a.p);
    let far = length(v);
    if !(a.measured && b.measured) || far < 12.0 || (a.bend == 0.0 && b.bend == 0.0) {
        return vec![b.p];
    }
    let (c, d) = (along(a.p, a.dir, far / 3.0), along(b.p, b.dir, far / 3.0));
    let steps = (far / 6.0).ceil() as usize;
    (1..=steps)
        .map(|i| {
            let t = i as f64 / steps as f64;
            let u = 1.0 - t;
            let (k0, k1, k2, k3) = (u * u * u, 3.0 * u * u * t, 3.0 * u * t * t, t * t * t);
            (
                k0 * a.p.0 + k1 * c.0 + k2 * d.0 + k3 * b.p.0,
                k0 * a.p.1 + k1 * c.1 + k2 * d.1 + k3 * b.p.1,
            )
        })
        .collect()
}

/// Share of the joined edges that cross another one.
pub(super) fn crossed_share(edges: &[Edge], matches: &[Match]) -> f64 {
    let joined: Vec<(Point, Point)> = (matches.iter())
        .filter(|m| matches!(m.join, Join::Through))
        .map(|m| (edges[m.end].p, edges[m.begin].p))
        .collect();
    let crossed = (0..joined.len())
        .filter(|&i| (0..joined.len()).any(|j| i != j && cross_over(joined[i], joined[j])))
        .count();
    crossed as f64 / joined.len().max(1) as f64
}

/// Two straight joins that cross under the letters, other than at a sharp angle, as strokes
/// running to one point do.
pub(super) fn cross_over(a: (Point, Point), b: (Point, Point)) -> bool {
    let (u, v) = (sub(a.1, a.0), sub(b.1, b.0));
    let turn = cross(u, v);
    if turn.abs() < 0.3 * length(u) * length(v) {
        return false;
    }
    let w = sub(b.0, a.0);
    let (s, t) = (cross(w, v) / turn, cross(w, u) / turn);
    (0.02..0.98).contains(&s) && (0.02..0.98).contains(&t)
}
