use super::glyph_protection::include_outline;

/// Select black ink independently of a lighter drawing in the same text box.
/// A frame or balloon outline crossing the crop is kept as one component.
pub(crate) fn mask(w: usize, h: usize, rgba: &[u8], out: &mut Vec<u8>, kind: u32) -> bool {
    let dialogue = kind == 1;
    let beside_outline = kind == 2;
    if !(20..=512).contains(&w) || !(20..=512).contains(&h) {
        return false;
    }
    let mut gray = Vec::with_capacity(w * h);
    for p in rgba.chunks_exact(4) {
        let v = p[0].max(p[1]).max(p[2]);
        if v - p[0].min(p[1]).min(p[2]) > 15 {
            return false;
        }
        gray.push(v);
    }
    let paper = gray.iter().filter(|&&v| v >= 231).count();
    if dialogue {
        let light = gray.iter().filter(|&&v| v >= 151).count();
        if paper * 2 < w * h || light * 100 < w * h * 85 {
            return false;
        }
    } else if paper * 100 < w * h * 65 {
        return false;
    }
    if !dialogue
        && !beside_outline
        && !repeating_screen(&gray, w, h)
        && !screen_in_margin(&gray, w, h)
    {
        return false;
    }
    if dialogue {
        let mut near_ink = vec![0; w * h * 4];
        for (i, &v) in gray.iter().enumerate() {
            if v < 110 {
                near_ink[4 * i + 3] = 255;
            }
        }
        include_outline(w, h, &mut near_ink, 3);
        let exposed = gray
            .iter()
            .enumerate()
            .filter(|(i, v)| near_ink[4 * i + 3] == 0 && (115..218).contains(*v))
            .count();
        // Fine pencil lines occupy little area even when they cross a column.
        if exposed < 16.max(w * h / 160) {
            return false;
        }
    }
    let mut seen = vec![false; w * h];
    out.clear();
    out.resize(4 * w * h, 0);
    let mut ink = 0;
    let mut strokes = 0;
    let mut pending = Vec::new();
    let cutoff = if dialogue { 151 } else { 110 };
    let mut crossing = false;
    for seed in 0..w * h {
        if seen[seed] || gray[seed] > cutoff {
            continue;
        }
        seen[seed] = true;
        pending.clear();
        pending.push(seed);
        let (mut l, mut t, mut r, mut b) = (w, h, 0, 0);
        let mut n = 0;
        while n < pending.len() {
            let i = pending[n];
            n += 1;
            let (x, y) = (i % w, i / w);
            l = l.min(x);
            t = t.min(y);
            r = r.max(x);
            b = b.max(y);
            for yy in y.saturating_sub(1)..=(y + 1).min(h - 1) {
                for xx in x.saturating_sub(1)..=(x + 1).min(w - 1) {
                    let j = yy * w + xx;
                    if !seen[j] && gray[j] <= cutoff {
                        seen[j] = true;
                        pending.push(j);
                    }
                }
            }
        }
        crossing |= ((t == 0 || b + 1 == h) && (b - t + 1) * 3 >= h)
            || ((l == 0 || r + 1 == w) && (r - l + 1) * 3 >= w);
        if l < 1
            || t < 1
            || r + 2 > w - 1
            || b + 2 > h - 1
            || (!dialogue && n < 2)
            || !pending
                .iter()
                .any(|&i| gray[i] < (if dialogue { 110 } else { 62 }))
        {
            continue;
        }
        // The outer band supplies context to recognise the screen. It is
        // not an invitation to erase unrelated objects outside the detection.
        let margin = if dialogue || beside_outline { 0 } else { 8 };
        if (l + r) / 2 < margin
            || (t + b) / 2 < margin
            || (l + r) / 2 + margin >= w
            || (t + b) / 2 + margin >= h
        {
            continue;
        }
        if (r - l + 1).max(b - t + 1) > w.max(h) / 2 {
            continue;
        }
        if dialogue {
            // Give the model the counters and antialiased edges of a full
            // character. A thin glyph-only mask can leave grey impressions.
            for y in t..=b {
                for x in l..=r {
                    out[4 * (y * w + x) + 3] = 255;
                }
            }
        }
        for &i in &pending {
            out[4 * i + 3] = 255;
        }
        ink += n;
        strokes += usize::from(n >= 8);
    }
    if (beside_outline && (!crossing || w.max(h) > 100 || strokes < 2))
        || strokes < 1
        || ink < 12
        || ink * 3 > w * h
    {
        return false;
    }
    include_outline(w, h, out, if dialogue { 5 } else { 6 });
    true
}

fn repeating_screen(gray: &[u8], w: usize, h: usize) -> bool {
    // Seek a repeated mid-grey motif along either page axis. Ignore white
    // paper and dark ink so the grid, not the margins, supplies the evidence.
    for (stride, extent) in [(1, w), (w, h)] {
        for period in 8..=48.min(extent / 2) {
            let mut matches = 0;
            let mut samples = 0;
            let mut off_phase = 0;
            for (i, &v) in gray.iter().enumerate().step_by(2) {
                let k = if stride == 1 { i % w } else { i / w };
                if k + period >= extent || !(125..205).contains(&v) {
                    continue;
                }
                samples += 1;
                off_phase += usize::from(gray[i + (period / 2) * stride].abs_diff(v) < 35);
                if gray[i + period * stride].abs_diff(v) < 35 {
                    matches += 1;
                }
            }
            if samples >= 32 && matches * 100 >= samples * 20 && matches > 2 * off_phase {
                return true;
            }
        }
    }
    false
}

/// A small annotation can straddle the boundary between paper and a patterned
/// panel. Check the exposed corners independently of the drawing beside it.
fn screen_in_margin(gray: &[u8], w: usize, h: usize) -> bool {
    let width = w.min(56);
    let height = h.min(56);
    for top in [0, h - height] {
        for left in [0, w - width] {
            let mut patch = Vec::with_capacity(width * height);
            for y in top..top + height {
                patch.extend_from_slice(&gray[y * w + left..y * w + left + width]);
            }
            if repeating_screen(&patch, width, height) {
                return true;
            }
        }
    }
    false
}
