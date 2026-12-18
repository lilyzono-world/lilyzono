//! A cheap mask for isolated dark lettering on pale monochrome artwork.
//! Ambiguous crops are left to the page segmentation model.
use super::glyph_protection::{HaloConfig, expand_halo};

struct Stroke {
    bounds: [usize; 4],
    pixels: Vec<usize>,
}

impl Stroke {
    fn span(&self) -> usize {
        let [l, t, r, b] = self.bounds;
        (r - l + 1).max(b - t + 1)
    }

    fn near(&self, other: &Self, reach: usize) -> bool {
        let [l, t, r, b] = self.bounds;
        let [ol, ot, or, ob] = other.bounds;
        let dx = l.max(ol).saturating_sub(r.min(or));
        let dy = t.max(ot).saturating_sub(b.min(ob));
        dx * dx + dy * dy <= reach * reach
    }
}

pub fn mask(width: usize, height: usize, rgba: &[u8], out: &mut Vec<u8>) -> bool {
    if !(20..=512).contains(&width) || !(20..=512).contains(&height) {
        return false;
    }
    let area = width * height;
    let mut gray = Vec::with_capacity(area);
    for p in rgba.as_chunks::<4>().0 {
        let hi = p[0].max(p[1]).max(p[2]);
        if hi - p[0].min(p[1]).min(p[2]) > 12 {
            return false;
        }
        gray.push(hi);
    }
    if gray.iter().filter(|&&p| p >= 173).count() * 100 < area * 84 {
        return false;
    }
    let mut visited = vec![false; area];
    let mut art = vec![false; area];
    out.clear();
    out.resize(area * 4, 0);
    let mut component = Vec::new();
    let mut letters = 0;
    let mut selected = 0;
    let mut strokes = Vec::new();
    let mut extent = (width, height, 0, 0);
    for seed in 0..area {
        if visited[seed] || gray[seed] > 156 {
            continue;
        }
        visited[seed] = true;
        component.clear();
        component.push(seed);
        let (mut l, mut t, mut r, mut b) = (width, height, 0, 0);
        let mut dark = 0;
        let mut bright_edge = 0;
        let mut n = 0;
        while n < component.len() {
            let i = component[n];
            n += 1;
            let (x, y) = (i % width, i / width);
            (l, t, r, b) = (l.min(x), t.min(y), r.max(x), b.max(y));
            dark += usize::from(gray[i] < 115);
            // Look for the light edge of the printed stroke in any direction.
            for yy in y.saturating_sub(1)..=(y + 1).min(height - 1) {
                for xx in x.saturating_sub(1)..=(x + 1).min(width - 1) {
                    let j = yy * width + xx;
                    if !visited[j] && gray[j] <= 156 {
                        visited[j] = true;
                        component.push(j);
                    }
                }
            }
            if (y.saturating_sub(3)..=(y + 3).min(height - 1)).any(|yy| {
                (x.saturating_sub(3)..=(x + 3).min(width - 1))
                    .any(|xx| gray[yy * width + xx] >= 239)
            }) {
                bright_edge += 1;
            }
        }
        let edge = l <= 2 || t <= 2 || r + 3 >= width || b + 3 >= height;
        let span = (r - l + 1).max(b - t + 1);
        // A broad brush glyph can occupy more than half a detection. Accept
        // it only when its full dark stroke has a bright edge and stays away
        // from the crop boundary, where the surrounding artwork continues.
        let narrow_side = width.min(height);
        let compact = span * 2 <= narrow_side || (span * 10 <= narrow_side * 7 && bright_edge == n);
        let is_ink = !edge && dark > 0 && bright_edge * 10 >= n * 9 && compact && n >= 2;
        if is_ink {
            letters += usize::from(dark >= 6 && r - l >= 2 && b - t >= 2);
            selected += n;
            strokes.push(Stroke {
                bounds: [l, t, r, b],
                pixels: component.clone(),
            });
        } else {
            // A substantial unexplained stroke in the middle might be lettering
            // over mixed artwork. Defer the whole region to the neural mask.
            if !edge
                && dark >= 3
                && l > width / 5
                && r < width - width / 5
                && t > height / 5
                && b < height - height / 5
            {
                return false;
            }
            if n > 2 || edge {
                for &i in &component {
                    art[i] = true;
                }
            }
        }
    }
    if letters < 2 || selected * 150 < area || selected * 5 > area || strokes.len() > 1024 {
        return false;
    }
    let mut sizes: Vec<_> = strokes
        .iter()
        .filter(|s| s.pixels.len() >= 12)
        .map(Stroke::span)
        .collect();
    if sizes.is_empty() {
        return false;
    }
    sizes.sort_unstable();
    let typical = sizes[sizes.len() * 3 / 4];
    // Preserve narrow continuations of a border which the raster scan broke
    // into disjoint pieces, even when they run alongside a column of text.
    strokes.retain(|s| {
        let [l, t, r, b] = s.bounds;
        let continuation = b - t + 1 >= 4 * (r - l + 1)
            && ((t.saturating_sub(typical / 2)..t).chain(b + 1..(b + typical / 2 + 1).min(height)))
                .any(|y| {
                    (l.saturating_sub(2)..=(r + 2).min(width - 1)).any(|x| art[y * width + x])
                });
        if continuation {
            for &i in &s.pixels {
                art[i] = true;
            }
        }
        !continuation
    });
    // Punctuation and furigana may be tiny. Follow them from the principal
    // glyphs without picking up disconnected decoration beyond the text run.
    let mut reached: Vec<_> = strokes
        .iter()
        .map(|s| s.span() * 2 >= typical && s.pixels.len() >= 6)
        .collect();
    let mut pending: Vec<_> = (0..strokes.len()).filter(|&i| reached[i]).collect();
    while let Some(i) = pending.pop() {
        for (j, s) in strokes.iter().enumerate() {
            if !reached[j] && s.near(&strokes[i], (typical * 2 / 3).max(4)) {
                reached[j] = true;
                pending.push(j);
            }
        }
    }
    if !reached.iter().any(|&v| v) {
        return false;
    }
    for (stroke, _) in strokes.iter().zip(reached).filter(|(_, keep)| *keep) {
        let [l, t, r, b] = stroke.bounds;
        extent = (
            extent.0.min(l),
            extent.1.min(t),
            extent.2.max(r),
            extent.3.max(b),
        );
        for &i in &stroke.pixels {
            out[4 * i + 3] = 255;
        }
    }
    // The selected text must explain the length of the detector box.
    let run = if height >= width {
        extent.3 - extent.1 + 1
    } else {
        extent.2 - extent.0 + 1
    };
    if run * 2 < width.max(height) {
        return false;
    }
    let mut guard = vec![false; area];
    for (at, &is_art) in art.iter().enumerate() {
        if !is_art {
            continue;
        }
        let (x, y) = (at % width, at / width);
        for yy in y.saturating_sub(1)..=(y + 1).min(height - 1) {
            for xx in x.saturating_sub(1)..=(x + 1).min(width - 1) {
                let n = yy * width + xx;
                if out[4 * n + 3] == 0 {
                    guard[n] = true;
                }
            }
        }
    }
    let radius = ((typical * 2).div_ceil(5) + 2).clamp(3, 10) as u8;
    expand_halo(
        width,
        height,
        rgba,
        out,
        Some(&guard),
        HaloConfig {
            core: 2,
            halo: radius,
            keyline_cutoff: 210,
            fringe_cutoff: 165,
        },
    );
    true
}
