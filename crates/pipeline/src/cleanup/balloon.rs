fn paper_color(
    width: usize,
    rgba: &[u8],
    [left, top, right, bottom]: [usize; 4],
    centered: bool,
) -> Option<[u8; 3]> {
    let mut totals = [0usize; 4];
    let mut light = [0usize; 4];
    let mut channels = [[0usize; 256]; 3];
    let inset_x = (right - left) / 5;
    let inset_y = (bottom - top) / 5;
    for (i, pixel) in rgba.as_chunks::<4>().0.iter().enumerate() {
        let (x, y) = (i % width, i / width);
        let side: usize = match (x, y) {
            (_, y) if y < top => 0,
            (x, _) if x >= right => 1,
            (_, y) if y >= bottom => 2,
            (x, _) if x < left => 3,
            _ => continue,
        };
        if centered {
            let within = if side.is_multiple_of(2) {
                (left + inset_x..right - inset_x).contains(&x)
            } else {
                (top + inset_y..bottom - inset_y).contains(&y)
            };
            if !within {
                continue;
            }
        }
        totals[side] += 1;
        let min = *pixel[..3].iter().min()?;
        let max = *pixel[..3].iter().max()?;
        if min >= 235 && max - min <= 14 {
            light[side] += 1;
            for (histogram, &value) in channels.iter_mut().zip(pixel) {
                histogram[value as usize] += 1;
            }
        }
    }
    let lit = light.iter().sum::<usize>();
    let total = totals.iter().sum::<usize>();
    if lit < 32
        || lit * 4 < total * 3
        || totals.iter().filter(|&&n| n > 0).count() < 3
        || totals
            .into_iter()
            .zip(light)
            .any(|(n, lit)| lit * 100 < n * 56)
    {
        return None;
    }
    Some(channels.map(|histogram| {
        let mut n = 0;
        histogram
            .into_iter()
            .position(|count| {
                n += count;
                n > lit / 2
            })
            .unwrap() as u8
    }))
}

/// A nearly white rectangular margin isolates the lettering from the outline
/// and scenery. The interior can then be painted in one pass, including faint
/// ink that would be missed by a glyph mask.
fn white_paper(
    width: usize,
    height: usize,
    rgba: &[u8],
    [left, top, right, bottom]: [usize; 4],
) -> bool {
    const MARGIN: usize = 2;
    if left < MARGIN || top < MARGIN || right + MARGIN > width || bottom + MARGIN > height {
        return false;
    }
    let is_white = |x, y| {
        let i = 4 * (y * width + x);
        let p = &rgba[i..i + 3];
        let min = *p.iter().min().unwrap();
        let max = *p.iter().max().unwrap();
        min >= 244 && max - min <= 12
    };
    for y in top - MARGIN..bottom + MARGIN {
        let sides = if (top..bottom).contains(&y) {
            left - MARGIN..left
        } else {
            left - MARGIN..right
        };
        if !sides.chain(right..right + MARGIN).all(|x| is_white(x, y)) {
            return false;
        }
    }
    let white = (top..bottom)
        .map(|y| (left..right).filter(|&x| is_white(x, y)).count())
        .sum::<usize>();
    white * 5 >= (right - left) * (bottom - top) * 3
}

pub fn white_lettering(
    width: usize,
    height: usize,
    rgba: &[u8],
    rect: [usize; 4],
    out: &mut Vec<u8>,
) -> bool {
    let [left, top, right, bottom] = rect;
    let chosen = if white_paper(width, height, rgba, rect) {
        Some(rect)
    } else if restore(width, height, rect, rgba, out, true) {
        // A detector can fit its box to the whole oval. Measure the enclosed
        // lettering to find a smaller rectangle clear of the curved outline.
        let [mut l, mut t, mut r, mut b] = [width, height, 0, 0];
        for (i, (raw, fill)) in rgba
            .as_chunks::<4>()
            .0
            .iter()
            .zip(out.as_chunks::<4>().0.iter())
            .enumerate()
        {
            if fill[3] == 0 || raw[..3].iter().all(|&v| v >= 160) {
                continue;
            }
            let (x, y) = (i % width, i / width);
            l = l.min(x);
            t = t.min(y);
            r = r.max(x + 1);
            b = b.max(y + 1);
        }
        [6, 3, 1]
            .into_iter()
            .filter(|_| l < r && t < b)
            .find_map(|pad| {
                let bounds = [
                    l.saturating_sub(pad).max(left),
                    t.saturating_sub(pad).max(top),
                    (r + pad).min(right),
                    (b + pad).min(bottom),
                ];
                white_paper(width, height, rgba, bounds).then_some(bounds)
            })
    } else {
        None
    };
    let Some([l, t, r, b]) = chosen else {
        return false;
    };
    out.clear();
    out.resize(rgba.len(), 0);
    for y in t..b {
        out[4 * (y * width + l)..4 * (y * width + r)].fill(255);
    }
    true
}

/// Outside the panels, a lettering box can run flush to the page edge and
/// overlap a panel rule. Verify a white corridor from the physical edge to
/// a continuous strip of white before filling the text between them.
pub fn margin_lettering(
    width: usize,
    height: usize,
    rgba: &[u8],
    [left, top, right, bottom]: [usize; 4],
    edge: u8,
    out: &mut Vec<u8>,
) -> bool {
    const GAP: usize = 2;
    let (breadth, [start, low, end, high]) = match edge {
        0 => (width, [left, top, right, bottom]),
        1 => (width, [width - right, top, width - left, bottom]),
        2 => (height, [top, left, bottom, right]),
        3 => (height, [height - bottom, left, height - top, right]),
        _ => return false,
    };
    let length = if edge < 2 { height } else { width };
    if start > 12 || end - start < 16 || low < GAP || high + GAP > length {
        return false;
    }
    let index = |x, y| match edge {
        0 => (y * width + x) * 4,
        1 => (y * width + width - 1 - x) * 4,
        2 => (x * width + y) * 4,
        _ => ((height - 1 - x) * width + y) * 4,
    };
    let white = |x, y| {
        let i = index(x, y);
        rgba[i..i + 3].iter().all(|&v| v >= 247)
    };
    let rail = |x| (low - GAP..high + GAP).all(|y| white(x, y));
    if !(0..GAP).all(rail) {
        return false;
    }
    let trim = (end - start) / 4;
    let rule = |x| (low..high).filter(|&y| !white(x, y)).count() * 5 > (high - low) * 4;
    let search_start = end - trim;
    let search_end = (end + 2 * GAP).min(breadth);
    let wall = (search_start..search_end)
        .find(|&x| rule(x))
        .unwrap_or(search_end);
    let inner = (search_start..=wall.saturating_sub(GAP))
        .rev()
        .find(|&x| (x..x + GAP).all(rail));
    let Some(inner) = inner else { return false };
    let outer = start.saturating_sub(GAP).max(GAP);
    if !(GAP..outer).all(rail)
        || !(outer..inner).all(|x| {
            (low - GAP..low)
                .chain(high..high + GAP)
                .all(|y| white(x, y))
        })
    {
        return false;
    }
    let mut ink = 0;
    let mut paper = 0;
    for y in low..high {
        let mut dark = 0;
        for x in outer..inner {
            let i = index(x, y);
            paper += usize::from(white(x, y));
            dark += usize::from(rgba[i..i + 3].iter().all(|&v| v < 160));
        }
        if dark * 5 > (inner - outer) * 4 {
            return false;
        }
        ink += dark;
    }
    if ink < 12 || paper * 5 < (inner - outer) * (high - low) * 3 {
        return false;
    }
    // A straight rule running lengthwise between two paper bands is artwork.
    if (outer..inner).any(rule) {
        return false;
    }
    out.clear();
    out.resize(rgba.len(), 0);
    for y in low..high {
        for x in outer..inner {
            let i = index(x, y);
            out[i..i + 4].fill(255);
        }
    }
    true
}

fn frame_columns(
    width: usize,
    height: usize,
    rgba: &[u8],
    [left, top, right, bottom]: [usize; 4],
) -> (usize, usize) {
    if top < 2 || height - bottom < 2 {
        return (left, right);
    }
    let dark = |x: usize, y: usize| rgba[4 * (y * width + x)..][..3].iter().all(|&v| v < 145);
    let rail = |x| {
        (0..top).filter(|&y| dark(x, y)).count() >= 2
            && (bottom..height).filter(|&y| dark(x, y)).count() >= 2
            && (top..bottom).filter(|&y| dark(x, y)).count() * 4 >= (bottom - top) * 3
    };
    let edge = ((right - left) / 4).min(16);
    let l = (left..left + edge)
        .rfind(|&x| rail(x))
        .map_or(left, |x| x + 1);
    let r = (right - edge..right).find(|&x| rail(x)).unwrap_or(right);
    (l, r)
}

pub fn has_outline(
    width: usize,
    height: usize,
    rgba: &[u8],
    rect @ [left, top, right, bottom]: [usize; 4],
) -> bool {
    if left < 2
        || top < 2
        || width - right < 2
        || height - bottom < 2
        || paper_color(width, rgba, rect, false).is_none()
    {
        return false;
    }
    let dark = |x: usize, y: usize| rgba[4 * (y * width + x)..][..3].iter().all(|&v| v < 165);
    let edge_width = ((right - left) / 4).min(16);
    for x in (left..left + edge_width).chain(right - edge_width..right) {
        if (0..top).filter(|&y| dark(x, y)).count() < 2
            || (bottom..height).filter(|&y| dark(x, y)).count() < 2
        {
            continue;
        }
        let mut gap = 0;
        for y in top..bottom {
            gap = if dark(x, y) { 0 } else { gap + 1 };
            if gap >= 5 {
                return true;
            }
        }
    }
    // Ignore intact vertical panel rules when looking for an angled or curved
    // outline that enters and leaves the text crop on different sides.
    let (a, b) = frame_columns(width, height, rgba, rect);
    let above = (a..b).any(|x| dark(x, top - 2) && dark(x, top - 1) && dark(x, top));
    let below = (a..b).any(|x| dark(x, bottom + 1) && dark(x, bottom) && dark(x, bottom - 1));
    let leftward =
        a == left && (top..bottom).any(|y| dark(left - 2, y) && dark(left - 1, y) && dark(left, y));
    let rightward = b == right
        && (top..bottom).any(|y| dark(right + 1, y) && dark(right, y) && dark(right - 1, y));
    [above, below, leftward, rightward]
        .into_iter()
        .filter(|&side| side)
        .count()
        >= 2
}

pub fn restore(
    width: usize,
    height: usize,
    rect: [usize; 4],
    rgba: &[u8],
    out: &mut Vec<u8>,
    smooth_paper: bool,
) -> bool {
    // Rounded balloons can put illustration in the corners of the detected
    // text box, even though the paper along its four central edges is clear.
    let color = paper_color(width, rgba, rect, false).or_else(|| {
        smooth_paper
            .then(|| paper_color(width, rgba, rect, true))
            .flatten()
    });
    let Some(color) = color else {
        return false;
    };
    let [mut left, top, mut right, bottom] = rect;
    if !smooth_paper {
        (left, right) = frame_columns(width, height, rgba, rect);
        if right.saturating_sub(left) < 5 {
            return false;
        }
    }
    let inside = |x, y| (left..right).contains(&x) && (top..bottom).contains(&y);
    let mut ink: Vec<u8> = rgba
        .as_chunks::<4>()
        .0
        .iter()
        .enumerate()
        .map(|(index, pixel)| {
            let x = index % width;
            if (left > rect[0] && x < left) || (right < rect[2] && x >= right) {
                return 0;
            }
            u8::from(
                pixel[..3]
                    .iter()
                    .zip(color)
                    .any(|(&value, paper)| value.abs_diff(paper) >= 22),
            )
        })
        .collect();
    let mut removed = 0usize;
    let mut total = 0usize;
    let mut stroke = Vec::new();
    for seed in 0..ink.len() {
        if ink[seed] != 1 {
            continue;
        }
        stroke.clear();
        stroke.push(seed);
        ink[seed] = 2;
        let mut current = 0;
        let mut inner = 0;
        while current < stroke.len() {
            let at = stroke[current];
            current += 1;
            let (x, y) = (at % width, at / width);
            inner += usize::from(inside(x, y));
            for yy in y.saturating_sub(1)..=(y + 1).min(height - 1) {
                for xx in x.saturating_sub(1)..=(x + 1).min(width - 1) {
                    let n = yy * width + xx;
                    if ink[n] == 1 {
                        ink[n] = 2;
                        stroke.push(n);
                    }
                }
            }
        }
        total += inner;
        // A stroke that continues outside the detected text is usually a balloon
        // outline or adjacent art. Keep the entire connected stroke intact.
        if inner == stroke.len() {
            removed += inner;
            for &i in &stroke {
                ink[i] = 3;
            }
        }
    }
    if removed < 5 || removed * 2 < total || total * 3 > (right - left) * (bottom - top) {
        return false;
    }
    out.clear();
    out.resize(rgba.len(), 0);
    for y in top..bottom {
        for x in left..right {
            let p = y * width + x;
            if ink[p] == 2 {
                continue;
            }
            let near = (y.saturating_sub(2)..=(y + 2).min(height - 1)).any(|yy| {
                (x.saturating_sub(2)..=(x + 2).min(width - 1)).any(|xx| ink[yy * width + xx] == 3)
            });
            let pale = smooth_paper
                && !near
                && rgba[4 * p..4 * p + 3]
                    .iter()
                    .zip(color)
                    .all(|(&value, paper)| value.abs_diff(paper) <= 21)
                && !(y.saturating_sub(2)..=(y + 2).min(height - 1)).any(|yy| {
                    (x.saturating_sub(2)..=(x + 2).min(width - 1))
                        .any(|xx| ink[yy * width + xx] == 2)
                });
            if near || pale {
                out[4 * p..4 * p + 4].copy_from_slice(&[color[0], color[1], color[2], 255]);
            }
        }
    }
    true
}

/// Even beside a balloon outline the lettering can sit on an uninterrupted
/// island of white. Only accept the connected-stroke fill if a white margin
/// separates all removed ink from the remaining illustration.
pub fn isolated_paper(
    width: usize,
    height: usize,
    rect: [usize; 4],
    rgba: &[u8],
    out: &mut Vec<u8>,
) -> bool {
    if !restore(width, height, rect, rgba, out, false) {
        return false;
    }
    let mut bounds = [width, height, 0, 0];
    for (i, (raw, fill)) in rgba
        .as_chunks::<4>()
        .0
        .iter()
        .zip(out.as_chunks::<4>().0.iter())
        .enumerate()
    {
        if fill[3] == 0 || raw[..3].iter().all(|&v| v >= 160) {
            continue;
        }
        let (x, y) = (i % width, i / width);
        bounds = [
            bounds[0].min(x),
            bounds[1].min(y),
            bounds[2].max(x),
            bounds[3].max(y),
        ];
    }
    let [l, t, r, b] = bounds;
    if l < 4 || t < 4 || r + 4 >= width || b + 4 >= height || l > r || t > b {
        return false;
    }
    for y in t - 4..=b + 4 {
        for x in l - 4..=r + 4 {
            let i = 4 * (y * width + x);
            if out[i + 3] == 0 && rgba[i..i + 3].iter().any(|&v| v < 231) {
                return false;
            }
        }
    }
    true
}
