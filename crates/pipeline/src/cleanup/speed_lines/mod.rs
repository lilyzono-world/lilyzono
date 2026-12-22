//! Redraws ruled ink lines behind removed letters: speed lines, focus lines and rain.
//!
//! A ruled stroke has two straight edges, so what is hidden follows from what is visible. Every
//! edge that runs into the mask is measured outside it and continued inside. It either meets the
//! same edge on the other side of the letters, or closes with the edge next to it to the point
//! where the stroke ends. The strokes are then filled with the page's own ink and paper.
//!
//! LaMa has to guess the same strokes from a reduced picture, and leaves them grey, stepped or
//! broken. Where the edges do not explain what surrounds the letters, its drawing is kept.

mod edges;
mod fill;
mod geometry;
mod joins;
mod page;
#[cfg(test)]
mod tests;

use edges::{Edge, find_edges, following, plain_share};
use fill::{Fill, Trust};
use geometry::{Point, along};
use joins::{Join, MAX_BEND, Match, crossed_share, exit, join};
use page::{
    Area, BAND, PAD, Page, REACH, Shades, grow, on_dots, outlines, pieces, shades, smooth,
    spread_labels,
};

/// Surroundings of the letters that a patch needs: an edge is followed for `TRACK` pixels.
const MARGIN: usize = 96;
/// Of the outline of the letters, the share that may stay unexplained.
const MAX_UNEXPLAINED: f64 = 0.4;
/// Of the outline of the letters, the share that has to be plain ink or plain paper. Shaded art,
/// screentone and glows are LaMa's.
const MIN_PLAIN: f64 = 0.93;
/// Of the joined edges, the share that may cross another. Beyond it this is crossed hatching,
/// where strokes meet on the outline and lose their edges.
const MAX_CROSSED: f64 = 0.12;
/// A mask with fewer edges around it has no strokes behind it.
const MIN_EDGES: usize = 2;

/// Part of a page to redraw strokes in.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Patch {
    /// The part with what has to be seen around the letters, as left, top, right and bottom.
    pub page: [usize; 4],
    /// The letters' part of it, counted from the patch's corner.
    pub inner: [usize; 4],
}

/// Puts letters that lie close to each other into one patch, with the surroundings that show
/// where their strokes run. No patch cuts the letters of another.
pub fn patches(boxes: &[[usize; 4]], width: usize, height: usize) -> Vec<Patch> {
    let near = |a: &[usize; 4], b: &[usize; 4]| {
        a[0] < b[2] + 2 * PAD
            && b[0] < a[2] + 2 * PAD
            && a[1] < b[3] + 2 * PAD
            && b[1] < a[3] + 2 * PAD
    };
    let mut groups: Vec<[usize; 4]> = Vec::new();
    for &one in boxes {
        let mut group = [one[0], one[1], one[2].min(width), one[3].min(height)];
        if group[0] >= group[2] || group[1] >= group[3] {
            continue;
        }
        while let Some(i) = groups.iter().position(|other| near(other, &group)) {
            let other = groups.swap_remove(i);
            group = [
                group[0].min(other[0]),
                group[1].min(other[1]),
                group[2].max(other[2]),
                group[3].max(other[3]),
            ];
        }
        groups.push(group);
    }
    groups
        .into_iter()
        .map(|[left, top, right, bottom]| {
            let (x, y) = (left.saturating_sub(MARGIN), top.saturating_sub(MARGIN));
            Patch {
                page: [
                    x,
                    y,
                    (right + MARGIN).min(width),
                    (bottom + MARGIN).min(height),
                ],
                inner: [left - x, top - y, right - x, bottom - y],
            }
        })
        .collect()
}

/// Draws the ruled strokes that run under the letters inside a box. Both pictures are RGBA of
/// the same size, and the alpha of `mask` marks the letters, those outside the box too.
///
/// Returns a layer of that size to put over the page. Its alpha is 255 where the strokes are
/// certain, less towards places where they are not, and 0 where nothing was drawn: outside the
/// letters, and where the page is no ruled ink.
pub fn redraw(
    original: &[u8],
    mask: &[u8],
    width: usize,
    height: usize,
    [left, top, right, bottom]: [usize; 4],
) -> Option<Vec<u8>> {
    let bytes = width.checked_mul(height)?.checked_mul(4)?;
    if bytes == 0 || original.len() != bytes || mask.len() != bytes {
        return None;
    }
    let (w, h) = (width + 2 * PAD, height + 2 * PAD);
    let mut page = Page {
        w,
        h,
        gray: vec![255.0; w * h],
        rgb: vec![[255; 3]; w * h],
        covered: vec![false; w * h],
        grown: Vec::new(),
    };
    for y in 0..height {
        for x in 0..width {
            let from = (y * width + x) * 4;
            let to = (y + PAD) * w + x + PAD;
            let [r, g, b] = [original[from], original[from + 1], original[from + 2]];
            page.rgb[to] = [r, g, b];
            page.gray[to] =
                (77 * u32::from(r) + 150 * u32::from(g) + 29 * u32::from(b)) as f32 / 256.0;
            page.covered[to] = mask[from + 3] > 0;
        }
    }
    page.grown = grow(&page.covered, w, h, REACH);
    let (label, areas) = pieces(&page.grown, w, h);
    let near = spread_labels(&label, w, h, BAND);
    let mut rings: Vec<Vec<Vec<Point>>> = vec![Vec::new(); areas.len()];
    for outline in outlines(&label, w, h) {
        rings[outline.piece - 1].push(smooth(&outline.points));
    }
    let mut layer = vec![0; bytes];
    let mut drawn = false;
    for (index, (area, rings)) in areas.iter().zip(&rings).enumerate() {
        // The other letters have a patch of their own.
        if area.left >= right + PAD
            || area.top >= bottom + PAD
            || area.right <= left + PAD
            || area.bottom <= top + PAD
        {
            continue;
        }
        drawn |= redraw_piece(
            &page,
            &label,
            &near,
            index as u32 + 1,
            area,
            rings,
            &mut layer,
        );
    }
    drawn.then_some(layer)
}

/// Whether every marked pixel of `mask` inside the box is certain in the layer.
pub fn covers(
    layer: &[u8],
    mask: &[u8],
    width: usize,
    [left, top, right, bottom]: [usize; 4],
) -> bool {
    layer.len() == mask.len()
        && right <= width
        && bottom * width * 4 <= mask.len()
        && (top..bottom).all(|y| {
            (left..right).all(|x| {
                let alpha = (y * width + x) * 4 + 3;
                mask[alpha] == 0 || layer[alpha] == 255
            })
        })
}

/// Draws one piece into the layer. Returns whether anything was drawn.
fn redraw_piece(
    page: &Page,
    label: &[u32],
    near: &[u32],
    piece: u32,
    area: &Area,
    rings: &[Vec<Point>],
    layer: &mut [u8],
) -> bool {
    let Some(shades) = shades(page, near, piece, area) else {
        return false;
    };
    if on_dots(page, near, piece, area, shades.middle())
        || plain_share(page, &shades, rings) < MIN_PLAIN
    {
        return false;
    }
    let edges = find_edges(page, &shades, rings);
    if edges.len() < MIN_EDGES {
        return false;
    }
    let matches = join(page, &edges);
    if crossed_share(&edges, &matches) > MAX_CROSSED {
        return false;
    }
    let doubtful = matches.iter().filter(|m| m.bend > MAX_BEND).count() * 2;
    if doubtful as f64 > MAX_UNEXPLAINED * edges.len() as f64 {
        return false;
    }
    let trust = trust(page, &edges, &matches, area);
    let coverage = ink(&shades, page, rings, &edges, &matches, area);
    let (width, page_width) = (area.right - area.left, page.w - 2 * PAD);
    let mut drawn = false;
    for y in area.top..area.bottom {
        for x in area.left..area.right {
            let i = y * page.w + x;
            let at = (y - area.top) * width + x - area.left;
            if label[i] != piece || !page.covered[i] || trust[at] == 0.0 {
                continue;
            }
            let ink = coverage[at].min(1.0);
            let to = ((y - PAD) * page_width + x - PAD) * 4;
            for channel in 0..3 {
                let (from, dark) = (
                    f32::from(shades.paper_rgb[channel]),
                    f32::from(shades.ink_rgb[channel]),
                );
                layer[to + channel] = (from + (dark - from) * ink).round() as u8;
            }
            layer[to + 3] = (trust[at] * 255.0).round() as u8;
            drawn = true;
        }
    }
    drawn
}

/// How certain the drawing is at every pixel of the area.
fn trust(page: &Page, edges: &[Edge], matches: &[Match], area: &Area) -> Vec<f32> {
    let mut trust = Trust::new(area);
    for found in matches {
        let (end, begin) = (&edges[found.end], &edges[found.begin]);
        if found.bend > MAX_BEND {
            for edge in [end, begin] {
                let way = exit(page, edge.p, edge.dir);
                trust.mark(edge.p, along(edge.p, edge.dir, way), false);
            }
            continue;
        }
        for (from, to) in found.lines(end, begin) {
            trust.mark(from, to, true);
        }
    }
    trust.weights()
}

/// How much of every pixel of the area is ink: along the outlines while there is ink, then
/// across to the next outline.
fn ink(
    shades: &Shades,
    page: &Page,
    rings: &[Vec<Point>],
    edges: &[Edge],
    matches: &[Match],
    area: &Area,
) -> Vec<f32> {
    let mut fill = Fill::new(area);
    let after = following(edges);
    for (outline, ring) in rings.iter().enumerate() {
        if edges.iter().all(|edge| edge.outline != outline)
            && page.sample(ring[0]).is_some_and(|v| v < shades.middle())
        {
            for (i, &p) in ring.iter().enumerate() {
                fill.line(p, ring[(i + 1) % ring.len()]);
            }
        }
    }
    for (begin, edge) in edges.iter().enumerate().filter(|(_, edge)| edge.begins) {
        let ring = &rings[edge.outline];
        let end = &edges[after[begin]];
        let count = (end.at - edge.at).rem_euclid(ring.len() as f64).ceil() as usize;
        let mut previous = edge.p;
        for i in 1..count {
            let next = ring[(edge.at.floor() as usize + i) % ring.len()];
            fill.line(previous, next);
            previous = next;
        }
        fill.line(previous, end.p);
    }
    for found in matches {
        let (end, begin) = (&edges[found.end], &edges[found.begin]);
        for (from, to) in found.lines(end, begin) {
            fill.line(from, to);
        }
        if let Join::Stop(at, from) = found.join {
            fill.line(at, from);
        }
    }
    fill.coverage()
}
