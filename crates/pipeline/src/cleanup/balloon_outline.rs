//! A white-edged note can interrupt the outline on the original page. Follow
//! the surviving stroke around the balloon, not the edges of the text mask.
use super::luma;
use std::f64::consts::TAU;

/// Transparent overlay for one HighRes balloon with a margin around it. Only
/// the masked pixels of a supported arc replace the inpaint.
pub fn repair(page: &[u8], mask: &[u8], w: usize, h: usize) -> Option<Vec<u8>> {
    let n = w.checked_mul(h)?;
    if w.min(h) < 40 || n > 1_000_000 || page.len() != n * 4 || mask.len() != page.len() {
        return None;
    }
    let dark = |i: usize| luma(page, 4 * i) < 155.;
    let masked = |i: usize| mask[4 * i + 3] >= 128;
    let mut seen = vec![false; n];
    let mut line = Vec::new();
    for i in 0..n {
        if seen[i] || !dark(i) {
            continue;
        }
        let mut part = vec![i];
        seen[i] = true;
        let mut k = 0;
        let mut edge = false;
        while k < part.len() {
            let (x, y) = (part[k] % w, part[k] / w);
            edge |= x == 0 || y == 0 || x + 1 == w || y + 1 == h;
            for yy in y.saturating_sub(1)..=(y + 1).min(h - 1) {
                for xx in x.saturating_sub(1)..=(x + 1).min(w - 1) {
                    let j = yy * w + xx;
                    if !seen[j] && dark(j) {
                        seen[j] = true;
                        part.push(j);
                    }
                }
            }
            k += 1;
        }
        // A stroke running out of the crop can be a panel border.
        if !edge && part.len() > line.len() {
            line = part;
        }
    }
    if line.len() < w.max(h) || line.len() > 8 * (w + h) {
        return None;
    }
    // Even a frame entirely inside the crop has long straight sides. Reject
    // them before fitting a short curve that could look locally straight.
    let mut rows = vec![0; h];
    let mut cols = vec![0; w];
    for &i in &line {
        rows[i / w] += 1;
        cols[i % w] += 1;
        if rows[i / w] * 2 > w || cols[i % w] * 2 > h {
            return None;
        }
    }
    let point = |i: usize| ((i % w) as f64, (i / w) as f64);
    let (cx, cy) = ((w - 1) as f64 / 2., (h - 1) as f64 / 2.);
    // The largest empty sector gives both tips of the same continuous
    // stroke, even for a diagonal break or one straddling the angle origin.
    let mut angles: Vec<_> = line
        .iter()
        .map(|&i| {
            let (x, y) = point(i);
            ((y - cy).atan2(x - cx), i)
        })
        .collect();
    angles.sort_unstable_by(|a, b| a.0.total_cmp(&b.0));
    angles.push((angles[0].0 + TAU, angles[0].1));
    let gap = angles
        .windows(2)
        .max_by(|a, b| (a[1].0 - a[0].0).total_cmp(&(b[1].0 - b[0].0)))?;
    let (ax, ay) = point(gap[0].1);
    let (bx, by) = point(gap[1].1);
    let len = (bx - ax).hypot(by - ay);
    if !(5.0..=48.0).contains(&len) || gap[1].0 - gap[0].0 > 1.05 {
        return None;
    }
    let (dx, dy) = ((bx - ax) / len, (by - ay) / len);
    // Local coordinates: x along the chord, y towards the paper.
    let local = |i| {
        let (x, y) = point(i);
        ((x - ax) * dx + (y - ay) * dy, (y - ay) * dx - (x - ax) * dy)
    };
    let radius = (cy - ay) * dx - (cx - ax) * dy;
    if radius < 12. {
        return None;
    }
    let curve = |x: f64| x * (x - len) / (2. * radius);
    // Check both approaches against the proposed curve. A straight frame,
    // corner or tail must not substitute for one of the two ends.
    let mut ends = [0; 2];
    for &i in &line {
        let (x, y) = local(i);
        let d = (-x).max(x - len);
        if (0.0..=9.0).contains(&d) && (y - curve(x)).abs() < 2.5 {
            ends[usize::from(x > 0.)] += 1;
        }
    }
    if ends.iter().any(|&count| !(6..=37).contains(&count)) {
        return None;
    }
    let index = |x: f64, y: f64| {
        let u = (ax + dx * x - dy * y).round();
        let v = (ay + dy * x + dx * y).round();
        if u < 0. || v < 0. || u >= w as f64 || v >= h as f64 {
            None
        } else {
            Some(v as usize * w + u as usize)
        }
    };
    // An intentional opening extends beyond the mask or has no lettering
    // crossing it. Require masked ink on both sides and white on both tips.
    let mut ink = [false; 3];
    let mut white = [false; 2];
    for t in 1..len.round() as usize {
        let x = t as f64;
        let y = curve(x);
        let i = index(x, y)?;
        if !masked(i) && !line.contains(&i) {
            return None;
        }
        if luma(page, i * 4) >= 220. {
            white[0] |= x <= 3.;
            white[1] |= len - x <= 3.;
        }
        for (k, offset) in [-3., 0., 3.].iter().enumerate() {
            let j = index(x, y + offset)?;
            ink[k] |= masked(j) && dark(j);
        }
    }
    if !white.into_iter().chain(ink).all(|v| v) {
        return None;
    }
    let mut out = vec![0; n * 4];
    let half = ((ends[0] + ends[1]) as f64 / 36.).clamp(0.65, 1.6);
    let colour = &page[4 * gap[0].1..][..3];
    for i in 0..n {
        if !masked(i) {
            continue;
        }
        let (x, y) = local(i);
        let distance = y - curve(x);
        if (-0.5..=len + 0.5).contains(&x) && distance.abs() <= half {
            out[4 * i..][..3].copy_from_slice(colour);
            out[4 * i + 3] = 255;
        }
    }
    Some(out)
}
