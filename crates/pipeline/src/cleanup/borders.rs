//! Adjusting a cleanup mask against the page under it: keep it off balloon
//! outlines and panel borders, and grow it over the halos around lettering.

use super::{alpha, luma};

/// Unmasks dark pixels in the outer 3 px rim of the mask when they connect
/// to a dark line outside it, so a mask that overhangs a balloon outline or
/// panel border does not erase it. `page` and `mask` are RGBA; only the
/// mask's alpha changes.
pub fn guard(page: &[u8], mask: &[u8], width: usize, height: usize) -> Vec<u8> {
    let mut out = mask.to_vec();
    let total = width * height;
    if total == 0 || page.len() < total * 4 || mask.len() < total * 4 {
        return out;
    }
    let (w, h) = (width as isize, height as isize);
    let at = |x: isize, y: isize| (y * w + x) as usize * 4;
    let dark_outside = |ux: isize, uy: isize| {
        let mut count = 0;
        for yy in (uy - 2..=uy + 2).filter(|&yy| yy >= 0 && yy < h) {
            for xx in (ux - 2..=ux + 2).filter(|&xx| xx >= 0 && xx < w) {
                let n = at(xx, yy);
                if mask[n + 3] < 16 && luma(page, n) < 75.0 {
                    count += 1;
                    if count >= 3 {
                        return true;
                    }
                }
            }
        }
        false
    };
    for y in 0..h {
        for x in 0..w {
            let i = at(x, y);
            if mask[i + 3] < 16 || luma(page, i) >= 65.0 {
                continue;
            }
            let rim = (y - 3..=y + 3).any(|yy| {
                yy < 0
                    || yy >= h
                    || (x - 3..=x + 3).any(|xx| xx < 0 || xx >= w || mask[at(xx, yy) + 3] < 16)
            });
            if !rim {
                continue;
            }
            let connected = (y - 3..=y + 3).filter(|&yy| yy >= 0 && yy < h).any(|yy| {
                (x - 3..=x + 3).filter(|&xx| xx >= 0 && xx < w).any(|xx| {
                    let n = at(xx, yy);
                    mask[n + 3] < 16 && luma(page, n) < 65.0 && dark_outside(xx, yy)
                })
            });
            if connected {
                out[i + 3] = 0;
            }
        }
    }
    out
}

/// Dilates the mask by `base_radius`, then for up to `max_extra` passes adds
/// unmasked pixels next to it that look like a halo: bright (luma ≥ 215)
/// within 3 px of dark masked ink, or dark (luma ≤ 70) within 3 px of bright
/// masked ink. Dark pixels with five or more dark unmasked neighbours are
/// left alone, since they are more likely a border. Added pixels are the
/// mask colour (239, 68, 68).
pub fn halo_dilation(
    page: &[u8],
    mask: &[u8],
    width: usize,
    height: usize,
    base_radius: f64,
    max_extra: f64,
) -> Vec<u8> {
    let mut cur = alpha::dilate(mask, width, height, base_radius);
    if max_extra <= 0.0 || page.len() < width * height * 4 {
        return cur;
    }
    let (w, h) = (width as isize, height as isize);
    let at = |x: isize, y: isize| (y * w + x) as usize * 4;
    let mut pass = 0.0;
    while pass < max_extra {
        pass += 1.0;
        let mut next = cur.clone();
        let mut grew = false;
        for y in 1..h - 1 {
            for x in 1..w - 1 {
                let i = at(x, y);
                if cur[i + 3] >= 16 {
                    continue;
                }
                let lum = luma(page, i);
                let (white, dark) = (lum >= 215.0, lum <= 70.0);
                if !white && !dark {
                    continue;
                }
                if ![(-1, 0), (1, 0), (0, -1), (0, 1)]
                    .iter()
                    .any(|&(dx, dy)| cur[at(x + dx, y + dy) + 3] >= 16)
                {
                    continue;
                }
                let core = (y - 3..=y + 3).filter(|&yy| yy >= 0 && yy < h).any(|yy| {
                    (x - 3..=x + 3).filter(|&xx| xx >= 0 && xx < w).any(|xx| {
                        let n = at(xx, yy);
                        if cur[n + 3] < 16 {
                            return false;
                        }
                        let near = luma(page, n);
                        (white && near <= 115.0) || (dark && near >= 175.0)
                    })
                });
                if !core {
                    continue;
                }
                if dark {
                    let mut outside = 0;
                    for yy in (y - 2..=y + 2).filter(|&yy| yy >= 0 && yy < h) {
                        for xx in (x - 2..=x + 2).filter(|&xx| xx >= 0 && xx < w) {
                            let o = at(xx, yy);
                            if cur[o + 3] < 16 && luma(page, o) <= 70.0 {
                                outside += 1;
                            }
                        }
                    }
                    if outside >= 5 {
                        continue;
                    }
                }
                next[i..i + 4].copy_from_slice(&[239, 68, 68, 255]);
                grew = true;
            }
        }
        cur = next;
        if !grew {
            break;
        }
    }
    cur
}

const STRONG_COLOUR: u8 = 40;
/// Widest white edge printed around coloured lettering, in pixels.
const KEYLINE: usize = 4;

fn chroma(pixel: &[u8]) -> u8 {
    let [r, g, b] = [pixel[0], pixel[1], pixel[2]];
    r.max(g).max(b) - r.min(g).min(b)
}

/// A few coloured specks in a neutral mask are not evidence of coloured lettering.
pub fn coloured_lettering(page: &[u8], mask: &[u8]) -> bool {
    let (mut selected, mut coloured) = (0usize, 0usize);
    for (pixel, m) in page.as_chunks::<4>().0.iter().zip(mask.as_chunks::<4>().0) {
        if m[3] >= 16 {
            selected += 1;
            coloured += usize::from(chroma(pixel) >= STRONG_COLOUR);
        }
    }
    coloured >= 32 && coloured * 8 >= selected
}

/// On a monochrome picture colour is a better boundary than brightness. The
/// white gaps between strokes can be a lattice, not a white printed outline.
fn coloured_outline(page: &[u8], mask: &mut [u8], width: usize, height: usize) -> bool {
    let total = width * height;
    if !coloured_lettering(page, mask) {
        return false;
    }
    let colour = |i: usize| chroma(&page[4 * i..]);
    let edge = |i: usize| {
        i < width || i >= total - width || i.is_multiple_of(width) || i % width == width - 1
    };
    let mut ink = vec![false; total];
    let mut seeds = Vec::new();
    let (mut left, mut top, mut right, mut bottom) = (width, height, 0, 0);
    for i in 0..total {
        if mask[4 * i + 3] >= 16 && colour(i) >= STRONG_COLOUR {
            seeds.push(i);
            ink[i] = true;
            left = left.min(i % width);
            right = right.max(i % width + 1);
            top = top.min(i / width);
            bottom = bottom.max(i / width + 1);
        }
    }
    // A coloured illustration at one end of a longer neutral line must not
    // replace that line's mask.
    let Some([x0, y0, x1, y1]) = super::regions::ink_bounds(mask, width, height) else {
        return false;
    };
    if (right - left) * 2 < x1 - x0 || (bottom - top) * 2 < y1 - y0 {
        return false;
    }
    let flood = |seen: &mut [bool], mut queue: Vec<usize>, accept: &dyn Fn(usize) -> bool| {
        let mut next = 0;
        while let Some(&i) = queue.get(next) {
            next += 1;
            let (x, y) = (i % width, i / width);
            for yy in y.saturating_sub(1)..=(y + 1).min(height - 1) {
                for xx in x.saturating_sub(1)..=(x + 1).min(width - 1) {
                    let n = yy * width + xx;
                    if !seen[n] && accept(n) {
                        seen[n] = true;
                        queue.push(n);
                    }
                }
            }
        }
        queue.len()
    };
    // Follow softer edges and changes of hue, but never jump a neutral gap.
    let hits = seeds.len();
    let size = flood(&mut ink, seeds, &|i| colour(i) >= 16);
    let rim: Vec<_> = (0..total).filter(|&i| edge(i)).collect();
    let cut = rim.iter().filter(|&&i| ink[i]).count();
    let other = (0..total)
        .filter(|&i| !ink[i] && colour(i) >= STRONG_COLOUR)
        .count();
    if cut * 4 >= rim.len() || other * 20 > total - size {
        return false; // Colour picture, not spot colour on monochrome art.
    }
    // Much more than the lettering that was found is a drawing in colour.
    if size > hits * 4 {
        return false;
    }
    // Lettering that runs out of the sample keeps what was selected, with the
    // colour joined to it. Its light gaps can't be told from a backing's letters.
    if cut != 0 {
        for i in (0..total).filter(|&i| ink[i]) {
            mask[4 * i..][..4].copy_from_slice(&[239, 68, 68, 255]);
        }
        return false;
    }
    // Only a dense backing needs its white lettering included. Leave the
    // counters of coloured heading letters open to the original screen.
    let mut outside = vec![true; total];
    if hits * 2 >= (right - left) * (bottom - top) {
        outside.fill(false);
        for &i in &rim {
            outside[i] = true;
        }
        flood(&mut outside, rim, &|i| !ink[i]);
    }
    for i in 0..total {
        if ink[i] || (!outside[i] && luma(page, 4 * i) >= 200.0) {
            mask[4 * i..][..4].copy_from_slice(&[239, 68, 68, 255]);
        } else {
            mask[4 * i + 3] = 0;
        }
    }
    // The letters may have a white keyline, which would stay as their ghost.
    // Wider white is the picture between them.
    let mut front: Vec<_> = (0..total).filter(|&i| mask[4 * i + 3] != 0).collect();
    for _ in 0..KEYLINE {
        let mut next = Vec::new();
        for i in front {
            let (x, y) = (i % width, i / width);
            for yy in y.saturating_sub(1)..=(y + 1).min(height - 1) {
                for xx in x.saturating_sub(1)..=(x + 1).min(width - 1) {
                    let n = yy * width + xx;
                    if mask[4 * n + 3] == 0 && luma(page, 4 * n) >= 200.0 {
                        mask[4 * n..][..4].copy_from_slice(&[239, 68, 68, 255]);
                        next.push(n);
                    }
                }
            }
        }
        front = next;
    }
    true
}

/// Grows a mask over the white outline printed around lettering on a dark or
/// toned picture. What is left of such an outline is copied into the repaired
/// background as a white blot. `reach` is the widest outline in pixels.
///
/// White that goes on further than that is paper and is left alone, as is
/// everything within `reach` of it.
pub fn cover_outline(
    page: &[u8],
    mask: &[u8],
    width: usize,
    height: usize,
    reach: usize,
) -> Vec<u8> {
    let mut out = mask.to_vec();
    let total = width * height;
    if total == 0 || page.len() < total * 4 || mask.len() < total * 4 {
        return out;
    }
    if coloured_outline(page, &mut out, width, height) {
        return out;
    }
    let mask = &out.clone();
    let white: Vec<bool> = (0..total)
        .map(|i| mask[i * 4 + 3] < 16 && luma(page, i * 4) >= 200.0)
        .collect();
    let around = |i: usize| {
        let (x, y) = (i % width, i / width);
        (y.saturating_sub(1)..=(y + 1).min(height - 1)).flat_map(move |yy| {
            (x.saturating_sub(1)..=(x + 1).min(width - 1)).map(move |xx| yy * width + xx)
        })
    };
    // Steps through white pixels from the mask, then back from where they go on.
    let spread = |start: Vec<usize>, steps: usize| {
        let mut seen = vec![false; total];
        let mut front = start;
        for &i in &front {
            seen[i] = true;
        }
        for _ in 0..steps {
            let mut next = Vec::new();
            for i in front {
                for n in around(i) {
                    if white[n] && !seen[n] {
                        seen[n] = true;
                        next.push(n);
                    }
                }
            }
            front = next;
        }
        (seen, front)
    };
    let masked = (0..total).filter(|&i| mask[i * 4 + 3] >= 16).collect();
    let (near, further) = spread(masked, reach + 1);
    let (paper, _) = spread(further, reach);
    let outline: Vec<usize> = (0..total)
        .filter(|&i| white[i] && near[i] && !paper[i])
        .collect();
    for i in outline {
        // Its soft edge is neither white nor background, and image compression
        // leaves a dark line beyond that.
        for n in around(i).flat_map(around).filter(|&n| !paper[n]) {
            out[n * 4..][..4].copy_from_slice(&[239, 68, 68, 255]);
        }
    }
    uncover_background(page, &mut out, width, height);
    out
}

/// Darkest shade that is not solid black.
const INK: f64 = 60.0;

/// The mask a repair model is given: `radius` wider than `mask`, so it does not
/// copy the bright edges of letters, but not over solid black, which shows it
/// what the picture is like there. Black thinner than 7 px may be a line that
/// goes on under the text, and an end of it left in sight would be drawn on.
/// A radius of zero means to grow only around evidence of a white keyline.
pub fn repair_mask(page: &[u8], mask: &[u8], width: usize, height: usize, radius: f64) -> Vec<u8> {
    if radius == 0.0 {
        return scene_keyline_mask(page, mask, width, height);
    }
    let mut out = super::alpha::dilate(mask, width, height, radius);
    if width < 3 || height < 3 || page.len() != width * height * 4 || out.len() != page.len() {
        return out;
    }
    const CORE: usize = 3;
    let total = width * height;
    let dark: Vec<bool> = (0..total).map(|i| luma(page, i * 4) < INK).collect();
    let margin = |i: usize| mask[i * 4 + 3] == 0 && out[i * 4 + 3] > 0;
    let mut shown = Vec::new();
    for y in CORE..height.saturating_sub(CORE) {
        for x in CORE..width.saturating_sub(CORE) {
            let solid = (y - CORE..=y + CORE).all(|yy| {
                dark[yy * width + x - CORE..=yy * width + x + CORE]
                    .iter()
                    .all(|&d| d)
            });
            if solid {
                // All but its last pixel, where image compression shows.
                for yy in y + 1 - CORE..y + CORE {
                    let row = yy * width;
                    shown.extend((row + x + 1 - CORE..row + x + CORE).filter(|&i| margin(i)));
                }
            }
        }
    }
    for i in shown {
        out[i * 4 + 3] = 0;
    }
    out
}

/// Hides the fringe of an automatically selected white-outlined glyph from
/// the repair model. The separate paste mask is never widened by this rule.
fn scene_keyline_mask(page: &[u8], mask: &[u8], width: usize, height: usize) -> Vec<u8> {
    const MARGIN: f64 = 6.0;
    const DIRECTIONS: [(isize, isize); 8] = [
        (-1, 0),
        (1, 0),
        (0, -1),
        (0, 1),
        (-1, -1),
        (1, -1),
        (-1, 1),
        (1, 1),
    ];
    let mut out = mask.to_vec();
    let Some(area) = width.checked_mul(height) else {
        return out;
    };
    if width < 3
        || height < 3
        || area.checked_mul(4) != Some(page.len())
        || page.len() != mask.len()
    {
        return out;
    }
    let offset = |i: usize, dx: isize, dy: isize| {
        let x = (i % width).checked_add_signed(dx)?;
        let y = (i / width).checked_add_signed(dy)?;
        (x < width && y < height).then(|| y * width + x)
    };
    let masked = |i: usize| mask[i * 4 + 3] >= 128;
    let shade = |i: usize| luma(page, i * 4);
    let bright = |i: usize| {
        let p = &page[i * 4..][..4];
        p[3] == 255 && p[..3].iter().all(|&v| v >= 180) && shade(i) >= 196.0
    };
    let keyline = |i, dx: isize, dy: isize| {
        // Look across the same edge: dark painted ink on the inside,
        // a light rim, then darker artwork outside the mask.
        [0, 1]
            .into_iter()
            .any(|d| offset(i, dx * d, dy * d).is_some_and(bright))
            && (1..=4).any(|d| {
                offset(i, -dx * d, -dy * d).is_some_and(|n| masked(n) && shade(n) <= 142.0)
            })
            && (1..=4)
                .any(|d| offset(i, dx * d, dy * d).is_some_and(|n| !masked(n) && shade(n) <= 158.0))
    };
    let on_gray = |i, dx: isize, dy: isize| {
        // A single dark sample may be a halftone dot or black ink. The rim
        // must border a small field of uninterrupted gray artwork instead.
        (3..=6).any(|d| {
            let (mut low, mut high) = (180.0_f64, 16.0_f64);
            (-1..=1).all(|y| {
                (-1..=1).all(|x| {
                    offset(i, dx * d + x, dy * d + y).is_some_and(|n| {
                        let v = shade(n);
                        low = low.min(v);
                        high = high.max(v);
                        !masked(n) && (16.0..=180.0).contains(&v) && high - low <= 24.0
                    })
                })
            })
        })
    };

    let covered: Vec<_> = (0..area).map(masked).collect();
    let mut seeds = vec![0; mask.len()];
    let mut found = false;
    for component in crate::components::parts(&covered, width, height, true) {
        let (mut boundary, mut evidence, mut gray_edges) = (0, 0, 0);
        for &i in &component {
            if !DIRECTIONS
                .into_iter()
                .any(|(dx, dy)| offset(i, dx, dy).is_none_or(|n| !covered[n]))
            {
                continue;
            }
            boundary += 1;
            let mut edges = DIRECTIONS
                .into_iter()
                .filter(|&(dx, dy)| keyline(i, dx, dy));
            if let Some(edge) = edges.next() {
                evidence += 1;
                if gray_edges < 4
                    && std::iter::once(edge)
                        .chain(edges)
                        .any(|(dx, dy)| on_gray(i, dx, dy))
                {
                    gray_edges += 1;
                }
            }
        }
        if gray_edges >= 4 && evidence >= 8 && evidence * 12 >= boundary {
            found = true;
            for i in component {
                seeds[i * 4 + 3] = 255;
            }
        }
    }
    if !found {
        return out;
    }
    let wide = alpha::dilate(&seeds, width, height, MARGIN);
    let continuing_line = |i| {
        // Do not hide the visible approach to a long, thin paper division.
        // A gently sloping line still has evidence at each interval, unlike
        // a detached specular dot or the short rim of a letter.
        [0, 2, 3, 4, 6, 8].into_iter().any(|rise| {
            [-1, 1].into_iter().any(|major| {
                [-1, 1].into_iter().any(|minor| {
                    [false, true].into_iter().any(|swap| {
                        [4, 8, 12, 16].into_iter().all(|step| {
                            let a = major * step;
                            let b = minor * ((rise * step + 4) / 8);
                            (-1..=1).any(|j| {
                                let (dx, dy) = if swap { (b + j, a) } else { (a, b + j) };
                                // A drawing runs out of the repair margin; a long
                                // keyline parallel to the letter stays within it.
                                offset(i, dx, dy).is_some_and(|n| {
                                    !masked(n) && bright(n) && (step != 16 || wide[n * 4 + 3] < 128)
                                })
                            })
                        })
                    })
                })
            })
        })
    };
    for i in 0..area {
        let a = i * 4 + 3;
        if wide[a] >= 128 && !masked(i) && !(bright(i) && continuing_line(i)) {
            out[a] = 255;
        }
    }
    out
}

/// The connected pieces of `ink` that are not strokes of a letter: those at
/// least `half` deep somewhere, and thinner ones that are compact. A stroke is
/// long for its thickness.
fn background_pieces<I: Iterator<Item = usize>>(
    ink: &[usize],
    depth: &[usize],
    beside: &impl Fn(usize) -> I,
    half: usize,
) -> Vec<usize> {
    /// Most pixels of a compact piece, in squares of its thickness.
    const COMPACT: usize = 4;
    let mut left: std::collections::HashSet<usize> = ink.iter().copied().collect();
    let mut found = Vec::new();
    for &start in ink {
        if !left.remove(&start) {
            continue;
        }
        let mut piece = vec![start];
        let mut next = 0;
        while let Some(&i) = piece.get(next) {
            next += 1;
            piece.extend(beside(i).filter(|n| left.remove(n)));
        }
        let deepest = piece.iter().map(|&i| depth[i]).max().unwrap_or(1);
        let thickness = deepest * 2 - 1;
        if deepest >= half || piece.len() <= COMPACT * thickness * thickness {
            found.extend(piece);
        }
    }
    found
}

/// Takes solid black that shows between outlined letters out of the mask. It
/// tells the repair model how far a dark background reaches.
///
/// The letters themselves are ink closed in by their outline. Only ink that is
/// open to the picture, and thicker than any stroke of those letters, is
/// background; without closed letters nothing is taken out.
fn uncover_background(page: &[u8], mask: &mut [u8], width: usize, height: usize) {
    const OUTLINE: f64 = 200.0;
    /// Thickest stroke looked for, as pixels on either side of its middle.
    const MAX_HALF: usize = 12;
    /// Thinner ink than this has to be compact: a letter whose outline has a
    /// gap is open to the picture as well.
    const MIN_HALF: usize = 6;
    let total = width * height;
    let light: Vec<f64> = (0..total).map(|i| luma(page, i * 4)).collect();
    let masked: Vec<bool> = (0..total).map(|i| mask[i * 4 + 3] >= 16).collect();
    let mut seen: Vec<bool> = (0..total)
        .map(|i| !masked[i] || light[i] >= OUTLINE)
        .collect();
    // Distance to the nearest pixel that is not ink, along rows and columns
    // and diagonals; the picture's edge counts as ink.
    let mut depth: Vec<usize> = light
        .iter()
        .map(|&v| if v < INK { MAX_HALF + 1 } else { 0 })
        .collect();
    let beside = |i: usize| {
        let (x, y) = (i % width, i / width);
        (y.saturating_sub(1)..=(y + 1).min(height - 1)).flat_map(move |yy| {
            (x.saturating_sub(1)..=(x + 1).min(width - 1)).map(move |xx| yy * width + xx)
        })
    };
    for i in (0..total).chain((0..total).rev()) {
        if depth[i] > 0 {
            let near = beside(i).map(|n| depth[n] + 1).min().unwrap_or(1);
            depth[i] = depth[i].min(near);
        }
    }
    let (mut strokes, mut stroke_pixels) = ([0_usize; MAX_HALF + 2], 0);
    let mut open = Vec::new();
    for start in 0..total {
        if seen[start] {
            continue;
        }
        seen[start] = true;
        let mut part = vec![start];
        let mut reaches_out = false;
        let mut next = 0;
        while let Some(&i) = part.get(next) {
            next += 1;
            for n in beside(i) {
                reaches_out |= !masked[n] && light[n] < OUTLINE;
                if !seen[n] {
                    seen[n] = true;
                    part.push(n);
                }
            }
        }
        let ink: Vec<usize> = part.into_iter().filter(|&i| depth[i] > 0).collect();
        if reaches_out {
            open.extend(background_pieces(&ink, &depth, &beside, MIN_HALF));
        } else {
            for i in ink {
                strokes[depth[i]] += 1;
                stroke_pixels += 1;
            }
        }
    }
    let Some(thickest) = (1..strokes.len())
        .rev()
        .find(|&d| strokes[d] * 200 > stroke_pixels)
    else {
        return;
    };
    let reach = thickest.max(2) + 1;
    if reach > MAX_HALF {
        return;
    }
    for i in open {
        if depth[i] < reach {
            continue;
        }
        let (x, y) = (i % width, i / width);
        // Not the last pixel: image compression darkens it beside white.
        let r = depth[i] - 2;
        for yy in y.saturating_sub(r)..=(y + r).min(height - 1) {
            for xx in x.saturating_sub(r)..=(x + r).min(width - 1) {
                mask[(yy * width + xx) * 4 + 3] = 0;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{cover_outline, guard, halo_dilation, repair_mask};

    fn page(w: usize, h: usize, value: u8) -> Vec<u8> {
        let mut page = vec![255u8; w * h * 4];
        for p in page.as_chunks_mut::<4>().0 {
            p[..3].fill(value);
        }
        page
    }

    fn paint(page: &mut [u8], w: usize, x: usize, y: usize, value: u8) {
        page[(y * w + x) * 4..(y * w + x) * 4 + 3].fill(value);
    }

    #[test]
    fn mask_overhanging_a_panel_border_leaves_the_border() {
        let (w, h) = (20, 20);
        let mut page = page(w, h, 255);
        for y in 2..=17 {
            paint(&mut page, w, 5, y, 10);
        }
        paint(&mut page, w, 9, 10, 15);
        let mut mask = vec![0u8; w * h * 4];
        for y in 8..=12 {
            for x in 5..=12 {
                mask[(y * w + x) * 4 + 3] = 255;
            }
        }
        let guarded = guard(&page, &mask, w, h);
        assert_eq!(guarded[(10 * w + 5) * 4 + 3], 0, "border pixel is unmasked");
        assert_eq!(
            guarded[(10 * w + 9) * 4 + 3],
            255,
            "ink inside the mask stays masked"
        );
    }

    #[test]
    fn a_white_outline_is_covered_but_paper_is_not() {
        let (w, h) = (60, 40);
        // White paper on the left half, dark picture on the right. A stroke
        // with a 4 px outline on the picture, another stroke on the paper.
        let page: Vec<u8> = (0..w * h)
            .flat_map(|i| {
                let (x, y) = (i % w, i / w);
                let v = match x {
                    12..16 if (10..30).contains(&y) => 20,
                    44..48 if (10..30).contains(&y) => 20,
                    40..52 if (6..34).contains(&y) => 250,
                    0..25 => 250,
                    _ => 60,
                };
                [v, v, v, 255]
            })
            .collect();
        let mut mask = vec![0u8; w * h * 4];
        for y in 9..31 {
            for x in (11..17).chain(43..49) {
                mask[(y * w + x) * 4 + 3] = 255;
            }
        }
        let grown = cover_outline(&page, &mask, w, h, 6);
        let on = |x: usize, y: usize| grown[(y * w + x) * 4 + 3] >= 16;
        for y in 6..34 {
            for x in 40..52 {
                assert!(on(x, y), "outline left at {x}, {y}");
            }
        }
        assert!(on(38, 20) && on(53, 20), "compression line left");
        assert!(!on(37, 20) && !on(46, 2), "the picture itself is kept");
        for y in 0..h {
            for x in 0..25 {
                assert_eq!(
                    on(x, y),
                    mask[(y * w + x) * 4 + 3] >= 16,
                    "paper at {x}, {y}"
                );
            }
        }
    }

    /// A dark picture left of x = 60 and a grey one right of it, with two
    /// outlined strokes `thick` wide whose masks meet over the boundary.
    fn letters_on_black(outlined: bool, thick: usize) -> (Vec<u8>, Vec<u8>) {
        let (w, h) = (100, 60);
        let (mut page, mut mask) = (Vec::new(), Vec::new());
        for y in 0..h {
            for x in 0..w {
                let letter = [30, 70].iter().any(|&at| (at..at + thick).contains(&x));
                let around = [30, 70]
                    .iter()
                    .any(|&at| (at - 3..at + thick + 3).contains(&x));
                let v: u8 = match (15..45).contains(&y) {
                    true if letter && (18..42).contains(&y) => 5,
                    true if around && outlined => 250,
                    _ if x < 60 => 26,
                    _ => 150,
                };
                page.extend([v, v, v, 255]);
                let on = (26..84).contains(&x) && (12..48).contains(&y);
                mask.extend([255, 255, 255, if on { 255 } else { 0 }]);
            }
        }
        (page, mask)
    }

    #[test]
    fn black_between_outlined_letters_is_left_out() {
        let (page, mask) = letters_on_black(true, 4);
        let grown = cover_outline(&page, &mask, 100, 60, 6);
        let on = |x: usize, y: usize| grown[(y * 100 + x) * 4 + 3] >= 16;
        assert!(!on(48, 30), "black background is still masked");
        assert!(on(65, 30), "grey says nothing certain");
        for y in 15..45 {
            for x in (27..37).chain(67..77) {
                assert!(on(x, y), "a letter is uncovered at {x}, {y}");
            }
        }
    }

    #[test]
    fn a_letter_with_a_gap_in_its_outline_stays_covered() {
        // The letter at x = 70 is thicker than the closed one and its outline
        // is open to the grey below.
        let (mut page, mask) = letters_on_black(true, 4);
        for y in 18..60 {
            for x in 70..77 {
                let at = (y * 100 + x) * 4;
                page[at..at + 3].fill(5);
            }
        }
        let grown = cover_outline(&page, &mask, 100, 60, 6);
        let on = |x: usize, y: usize| grown[(y * 100 + x) * 4 + 3] >= 16;
        assert!((18..45).all(|y| (70..77).all(|x| on(x, y))));
        assert!(!on(48, 30), "black background is still masked");
    }

    #[test]
    fn a_small_pocket_of_black_between_letters_is_left_out() {
        // 9 px of black between the letters, in grey that is open to the page.
        let (mut page, mask) = letters_on_black(true, 4);
        for y in 0..60 {
            for x in 37..67 {
                let pocket = (48..57).contains(&x) && (26..35).contains(&y);
                let at = (y * 100 + x) * 4;
                page[at..at + 3].fill(if pocket { 26 } else { 150 });
            }
        }
        let grown = cover_outline(&page, &mask, 100, 60, 6);
        assert_eq!(grown[(30 * 100 + 52) * 4 + 3], 0);
        assert!(grown[(30 * 100 + 62) * 4 + 3] >= 16, "grey stays covered");
    }

    #[test]
    fn the_scene_model_mask_covers_a_keyline_but_keeps_art_context() {
        let (w, h) = (120, 90);
        let mut image = page(w, h, 0);
        let mut paste = vec![0; image.len()];
        let alpha = |x: usize, y: usize| (y * w + x) * 4 + 3;
        let stripe = |x: usize, y: usize| x.abs_diff(24 + y * 3 / 8) <= 1;
        for y in 0..h {
            for x in 0..w {
                // A gradient, a diagonal white division and a dark panel border.
                let frame = (77..80).contains(&x);
                let stroke = ((33..60).contains(&x) && (34..39).contains(&y))
                    || ((56..61).contains(&x) && (25..65).contains(&y));
                let keyline = ((32..61).contains(&x) && (32..41).contains(&y))
                    || ((54..63).contains(&x) && (23..67).contains(&y));
                let value = if stroke || frame {
                    20
                } else if keyline || stripe(x, y) {
                    245
                } else {
                    (24 + x) as u8
                };
                paint(&mut image, w, x, y, value);
                // Simulate the observed one-pixel shortfall at the ends of the mask.
                if ((33..60).contains(&x) && (33..40).contains(&y))
                    || ((55..62).contains(&x) && (24..66).contains(&y))
                    || ((90..94).contains(&x) && (30..55).contains(&y))
                {
                    paste[alpha(x, y)] = 255;
                }
            }
        }
        let model = repair_mask(&image, &paste, w, h, 0.0);
        for (x, y) in [(32, 35), (62, 35), (58, 23), (58, 66), (60, 68)] {
            assert!(!stripe(x, y));
            assert_eq!(paste[alpha(x, y)], 0, "the paste mask does not grow");
            assert_eq!(
                model[alpha(x, y)],
                255,
                "model still sees keyline near {x},{y}"
            );
        }
        for (x, y) in [
            (24, 0),
            (29, 14),
            (36, 30),
            (48, 66),
            (50, 68),
            (54, 80),
            (78, 35),
            (89, 42),
            (94, 42),
        ] {
            assert_eq!(model[alpha(x, y)], 0, "unrelated context lost at {x},{y}");
        }
    }

    #[test]
    fn a_keyline_on_black_ink_or_screentone_does_not_grow() {
        let (w, h) = (60, 60);
        for screentone in [false, true] {
            let mut image = page(w, h, 0);
            let mut mask = vec![0; image.len()];
            for y in 0..h {
                for x in 0..w {
                    let ink = (27..33).contains(&x) && (16..44).contains(&y);
                    let rim = (25..35).contains(&x) && (14..46).contains(&y);
                    let value = if ink {
                        12
                    } else if rim || (screentone && (x / 2 + y / 2) % 2 == 0) {
                        245
                    } else {
                        0
                    };
                    paint(&mut image, w, x, y, value);
                    if (26..34).contains(&x) && (15..45).contains(&y) {
                        mask[(y * w + x) * 4 + 3] = 255;
                    }
                }
            }
            let model = repair_mask(&image, &mask, w, h, 0.0);
            let added = model.iter().zip(&mask).filter(|(a, b)| a != b).count();
            assert_eq!(added, 0, "screentone={screentone}");
        }
    }

    #[test]
    fn an_unoutlined_mask_and_adjacent_white_paper_do_not_grow() {
        let (w, h) = (60, 60);
        let mut image = page(w, h, 245);
        let mut mask = vec![0; image.len()];
        for y in 12..48 {
            for x in 28..34 {
                paint(&mut image, w, x, y, 20);
                mask[(y * w + x) * 4 + 3] = 255;
            }
        }
        assert_eq!(repair_mask(&image, &mask, w, h, 0.0), mask);
    }

    #[test]
    fn the_repair_model_is_shown_solid_black() {
        let (page, mask) = letters_on_black(true, 4);
        let wide = repair_mask(&page, &mask, 100, 60, 6.0);
        let on = |x: usize, y: usize| wide[(y * 100 + x) * 4 + 3] > 0;
        assert!(on(87, 30), "the margin covers grey");
        assert!(!on(22, 30), "the margin covers black");
        assert!((26..84).all(|x| on(x, 30)), "the mask itself is kept");
    }

    #[test]
    fn a_line_that_ends_at_the_mask_is_covered() {
        // A 5 px line runs into the text; the model would draw it on.
        let (w, h) = (60, 60);
        let (mut page, mut mask) = (Vec::new(), Vec::new());
        for y in 0..h {
            for x in 0..w {
                let v = if (28..33).contains(&x) { 10 } else { 240 };
                page.extend([v, v, v, 255]);
                mask.extend([255, 255, 255, if y < 30 { 255 } else { 0 }]);
            }
        }
        let wide = repair_mask(&page, &mask, w, h, 6.0);
        assert!((0..w).all(|x| wide[(33 * w + x) * 4 + 3] > 0));
    }

    #[test]
    fn letters_without_an_outline_stay_covered() {
        // Nothing tells these strokes from the black they touch.
        for thick in [4, 9, 14] {
            let (page, mask) = letters_on_black(false, thick);
            assert_eq!(cover_outline(&page, &mask, 100, 60, 6), mask, "{thick}");
        }
    }

    #[test]
    fn white_halo_around_dark_ink_is_added() {
        let (w, h) = (20, 20);
        let mut page = page(w, h, 120);
        paint(&mut page, w, 10, 10, 15);
        paint(&mut page, w, 11, 10, 248);
        paint(&mut page, w, 12, 10, 248);
        let mut mask = vec![0u8; w * h * 4];
        mask[(10 * w + 10) * 4 + 3] = 255;
        let grown = halo_dilation(&page, &mask, w, h, 1.0, 2.0);
        assert_eq!(grown[(10 * w + 12) * 4 + 3], 255);
        assert_eq!(
            &grown[(10 * w + 12) * 4..(10 * w + 12) * 4 + 3],
            &[239, 68, 68]
        );
        assert_eq!(grown[(10 * w + 15) * 4 + 3], 0);
    }
}
