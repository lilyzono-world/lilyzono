use super::glyph_protection::{HaloConfig, expand_halo, include_outline};

/// Black lettering surrounded by a white keyline separates into islands even
/// when the underlying panel is dark. Reject components attached to the crop.
pub fn mask(w: usize, h: usize, rgba: &[u8], out: &mut Vec<u8>, repeat: bool) -> bool {
    if !(18..=512).contains(&w) || !(18..=512).contains(&h) {
        return false;
    }
    let mut ink: Vec<bool> = rgba
        .as_chunks::<4>()
        .0
        .iter()
        .map(|p| p[..3].iter().all(|&v| v < 135))
        .collect();
    let mut marks = Vec::new();
    let mut dots = Vec::new();
    let mut queue = Vec::new();
    let mut drawing = vec![0u8; w * h * 4];
    for seed in 0..ink.len() {
        if !ink[seed] {
            continue;
        }
        queue.clear();
        queue.push(seed);
        ink[seed] = false;
        let (mut l, mut t, mut r, mut b) = (w, h, 0, 0);
        let mut white = 0;
        let mut rim = 0;
        let mut k = 0;
        while k < queue.len() {
            let i = queue[k];
            k += 1;
            let (x, y) = (i % w, i / w);
            l = l.min(x);
            t = t.min(y);
            r = r.max(x);
            b = b.max(y);
            let mut border = false;
            let mut light = false;
            for yy in y.saturating_sub(1)..=(y + 1).min(h - 1) {
                for xx in x.saturating_sub(1)..=(x + 1).min(w - 1) {
                    let j = yy * w + xx;
                    if ink[j] {
                        ink[j] = false;
                        queue.push(j)
                    }
                    let v = rgba[4 * j];
                    border |= v >= 135;
                    light |= v >= 211;
                }
            }
            rim += usize::from(border);
            white += usize::from(light);
        }
        let meets_edge = l < 2 || t < 2 || r + 3 >= w || b + 3 >= h;
        if meets_edge {
            for &i in &queue {
                drawing[4 * i + 3] = 255;
            }
            continue;
        }
        let bw = r - l + 1;
        let bh = b - t + 1;
        if white * 100 < rim * 50
            || queue.len() < 2
            || bw > w * 9 / 10
            || bh > h * 9 / 10
            || bw.max(bh) > bw.min(bh) * 5
        {
            for &i in &queue {
                drawing[4 * i + 3] = 255;
            }
            continue;
        }
        if bw.max(bh) < 9 {
            dots.push(([l, t, r, b], queue.clone()));
            continue;
        }
        marks.push((bw, bh, [l, t, r, b], queue.clone()));
    }
    if marks.is_empty() {
        return false;
    }
    if repeat {
        // Repeated brush glyphs in a narrow run are independent evidence for
        // a low-confidence detector proposal. Compare normalized stroke maps.
        let signature = |m: &(usize, usize, [usize; 4], Vec<usize>)| {
            let [l, t, _, _] = m.2;
            m.3.iter().fold(0u64, |bits, &i| {
                bits | 1u64 << (((i / w - t) * 8 / m.1) * 8 + (i % w - l) * 8 / m.0)
            })
        };
        if h < w * 3 / 2 || marks.len() < 3 || marks.len() > 12 {
            return false;
        }
        let signatures: Vec<_> = marks.iter().map(signature).collect();
        let matches = (0..marks.len())
            .map(|i| {
                let a = &marks[i];
                let sa = signatures[i];
                (0..marks.len())
                    .filter(|&j| {
                        let b = &marks[j];
                        let sb = signatures[j];
                        a.0.min(b.0) * 2 >= a.0.max(b.0)
                            && a.1.min(b.1) * 2 >= a.1.max(b.1)
                            && (sa & sb).count_ones() * 100 >= (sa | sb).count_ones() * 58
                    })
                    .collect::<Vec<_>>()
            })
            .max_by_key(Vec::len)
            .unwrap();
        if matches.len() < 3 {
            return false;
        }
        marks = marks
            .into_iter()
            .enumerate()
            .filter_map(|(i, mark)| {
                if matches.contains(&i) {
                    return Some(mark);
                }
                for &p in &mark.3 {
                    drawing[4 * p + 3] = 255;
                }
                None
            })
            .collect();
        let first = marks
            .iter()
            .flat_map(|m| &m.3)
            .map(|i| i / w)
            .min()
            .unwrap();
        let last = marks
            .iter()
            .flat_map(|m| &m.3)
            .map(|i| i / w)
            .max()
            .unwrap();
        // Punctuation can trail a repeated run. Small isolated fragments
        // alongside the run can instead be pieces of an interrupted contour.
        dots.retain(|(_, dot)| {
            let y = dot[0] / w;
            if y < first || y > last {
                return true;
            }
            for &p in dot {
                drawing[4 * p + 3] = 255;
            }
            false
        });
    } else {
        let mut spans: Vec<usize> = marks.iter().map(|m| m.0.max(m.1)).collect();
        spans.sort_unstable();
        let typical_span = spans[(spans.len() - 1) * 3 / 4];
        let reach = (typical_span / 2).clamp(12, 28);
        dots.retain(|([dl, dt, dr, db], dot)| {
            let near_mark = marks.iter().any(|(_, _, [ml, mt, mr, mb], _)| {
                let dx = (*dl).max(*ml).saturating_sub((*dr).min(*mr));
                let dy = (*dt).max(*mt).saturating_sub((*db).min(*mb));
                dx.max(dy) <= reach
            });
            if near_mark {
                true
            } else {
                for &p in dot {
                    drawing[4 * p + 3] = 255;
                }
                false
            }
        });
    }
    out.clear();
    out.resize(w * h * 4, 0);
    // White counters inside outlined lettering also belong to the print.
    for (_, _, _, pixels) in &marks {
        let mut rows = vec![(w, 0); h];
        for &i in pixels {
            let row = &mut rows[i / w];
            row.0 = row.0.min(i % w);
            row.1 = row.1.max(i % w);
        }
        for (y, (l, r)) in rows.into_iter().enumerate() {
            for x in l..=r {
                if rgba[4 * (y * w + x)] > 210 {
                    out[4 * (y * w + x) + 3] = 255;
                }
            }
        }
    }
    for i in marks
        .iter()
        .flat_map(|m| m.3.iter())
        .chain(dots.iter().flat_map(|d| d.1.iter()))
    {
        out[4 * i + 3] = 255
    }
    // Protect connected artwork and its antialiased edge whenever an expanded
    // text mask approaches a panel rule, hair contour, or desk edge.
    include_outline(w, h, &mut drawing, if repeat { 2 } else { 1 });
    let guard: Vec<bool> = drawing
        .as_chunks::<4>()
        .0
        .iter()
        .zip(out.as_chunks::<4>().0.iter())
        .map(|(g, s)| g[3] != 0 && s[3] == 0)
        .collect();
    let limit = if repeat { 8 } else { 10 };
    let halo = ((w.min(h) as f32 * 0.12).round() as u8).clamp(4, limit);
    expand_halo(
        w,
        h,
        rgba,
        out,
        Some(&guard),
        HaloConfig {
            core: 2,
            halo,
            keyline_cutoff: 205,
            fringe_cutoff: 155,
        },
    );
    if repeat {
        return true;
    }
    // White space between ordinary printed letters can look like an outline.
    // Require visible contrast between the bright keyline and the unmasked
    // background immediately outside it before superseding the neural mask.
    let mut rim = 0;
    let mut shaded = 0;
    for y in 1..h - 1 {
        for x in 1..w - 1 {
            let i = y * w + x;
            if out[4 * i + 3] == 0
                && [i - 1, i + 1, i - w, i + w]
                    .iter()
                    .any(|&j| out[4 * j + 3] != 0)
            {
                rim += 1;
                shaded += usize::from(rgba[4 * i] < 229);
            }
        }
    }
    rim > 0 && shaded * 4 >= rim
}
