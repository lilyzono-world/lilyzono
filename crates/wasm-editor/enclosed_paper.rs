//! Recover the inside of a closed, white lettering panel from its pixels.
//! The OCR rectangle locates the text. It need not follow the panel outline.

fn neighbors(i: usize, w: usize, h: usize) -> impl Iterator<Item = usize> {
    [
        (i % w > 0).then(|| i - 1),
        (i % w + 1 < w).then(|| i + 1),
        (i >= w).then(|| i - w),
        (i / w + 1 < h).then(|| i + w),
    ]
    .into_iter()
    .flatten()
}

struct Enclosure {
    white: Vec<bool>,
    exterior: Vec<bool>,
}

fn enclosure(w: usize, h: usize, rect: [usize; 4], rgba: &[u8]) -> Option<Enclosure> {
    let [l, t, r, b] = rect;
    let area = (r - l) * (b - t);
    let inside = |i: usize| (l..r).contains(&(i % w)) && (t..b).contains(&(i / w));
    let edge = |i: usize| i < w || i >= w * (h - 1) || i % w == 0 || i % w == w - 1;
    let mut paper: Vec<bool> = rgba
        .chunks_exact(4)
        .map(|p| p[..3].iter().all(|&v| v >= 243))
        .collect();
    let mut queue = Vec::new();
    let mut boundary = vec![false; w * h];
    let mut found = false;
    for y in t..b {
        for x in l..r {
            let seed = y * w + x;
            if !paper[seed] {
                continue;
            }
            queue.clear();
            queue.push(seed);
            paper[seed] = false;
            let mut open = false;
            let mut covered = 0;
            let mut white = 0;
            let mut pos = 0;
            while pos < queue.len() {
                let i = queue[pos];
                pos += 1;
                open |= edge(i);
                if inside(i) {
                    covered += 1;
                    white += usize::from(rgba[4 * i..4 * i + 3].iter().all(|&v| v >= 248));
                }
                for n in neighbors(i, w, h) {
                    if paper[n] {
                        paper[n] = false;
                        queue.push(n);
                    }
                }
            }
            // A slanted or pointed frame can leave a large part of the
            // detector's rectangular corners outside the paper.
            if !open && covered * 5 > area * 2 && white * 10 >= covered * 8 {
                for &i in &queue {
                    boundary[i] = true;
                }
                found = true;
                break;
            }
        }
        if found {
            break;
        }
    }
    if !found {
        return None;
    }

    // Seal 1-2px neutral WebP-ringing halos between the white paper and frame rules so
    // exterior tracing cannot leak through border-adjacent furigana when the seal stays closed.
    let mut sealed = boundary.clone();
    let mut sealed_queue = queue;
    let mut open_sealed = false;
    let mut pos = 0;
    while pos < sealed_queue.len() {
        let i = sealed_queue[pos];
        pos += 1;
        if edge(i) {
            open_sealed = true;
            break;
        }
        for n in neighbors(i, w, h) {
            if sealed[n] {
                continue;
            }
            let p = &rgba[4 * n..4 * n + 3];
            let min = *p.iter().min().unwrap();
            let max = *p.iter().max().unwrap();
            if min >= 195 && max - min <= 18 {
                sealed[n] = true;
                sealed_queue.push(n);
            }
        }
    }
    let use_sealed = !open_sealed;
    let barrier = if use_sealed { &sealed } else { &boundary };

    // Trace the exterior up to the paper. Connected frame lines, nearby
    // faces, and dark corners stay outside even when the OCR box overlaps them.
    let mut exterior = vec![false; w * h];
    let mut ext_queue = Vec::new();
    for i in (0..w * h).filter(|&i| edge(i)) {
        exterior[i] = true;
        ext_queue.push(i);
    }
    let mut pos = 0;
    while pos < ext_queue.len() {
        let i = ext_queue[pos];
        pos += 1;
        for n in neighbors(i, w, h) {
            if !barrier[n] && !exterior[n] {
                exterior[n] = true;
                ext_queue.push(n);
            }
        }
    }
    if use_sealed {
        // Restore the 1px anti-aliased frame rim bordering the exterior without re-opening leaks.
        let rim: Vec<usize> = (0..w * h)
            .filter(|&i| {
                sealed[i]
                    && !boundary[i]
                    && !exterior[i]
                    && neighbors(i, w, h).any(|n| exterior[n])
            })
            .collect();
        for i in rim {
            exterior[i] = true;
        }
    }
    Some(Enclosure {
        white: boundary,
        exterior,
    })
}

pub(crate) fn interior(
    w: usize,
    h: usize,
    rect: [usize; 4],
    rgba: &[u8],
    out: &mut Vec<u8>,
) -> bool {
    let Some(Enclosure { exterior, .. }) = enclosure(w, h, rect, rgba) else {
        return false;
    };
    out.clear();
    out.resize(rgba.len(), 0);
    for (pixel, outside) in out.chunks_exact_mut(4).zip(exterior) {
        pixel[3] = if outside { 0 } else { 255 };
    }
    true
}

pub(crate) fn fill(w: usize, h: usize, rect: [usize; 4], rgba: &[u8], out: &mut Vec<u8>) -> bool {
    let Some(Enclosure { white, exterior }) = enclosure(w, h, rect, rgba) else {
        return false;
    };
    let [l, t, r, b] = rect;
    let area = (r - l) * (b - t);
    let inside = |i: usize| (l..r).contains(&(i % w)) && (t..b).contains(&(i / w));
    let half_width = (r - l) as f64 * 0.30;
    let half_height = (b - t) as f64 * 0.30;
    let cx = (r + l) as f64 * 0.5;
    let cy = (b + t) as f64 * 0.5;
    let mut ink = 0;
    let mut lone_dots = 0;
    let mut exposed_tone = 0;
    for (i, p) in rgba.chunks_exact(4).enumerate() {
        if white[i] {
            continue;
        }
        if exterior[i] {
            if inside(i) && p[..3].iter().any(|&v| v < 225) {
                let dx = ((i % w) as f64 + 0.5 - cx) / half_width;
                let dy = ((i / w) as f64 + 0.5 - cy) / half_height;
                if dx * dx + dy * dy <= 1.0 {
                    return false;
                }
            }
        } else {
            // A joined balloon can contain several separate columns. Only
            // inspect the current detection, and defer a stroke cut by its edge.
            if !inside(i) {
                continue;
            }
            let (x, y) = (i % w, i / w);
            let min = *p[..3].iter().min().unwrap();
            let max = *p[..3].iter().max().unwrap();
            if max - min > 18 || (min < 220 && (x == l || x + 1 == r || y == t || y + 1 == b)) {
                return false;
            }
            ink += usize::from(min < 150);
            if min < 225 {
                let dark = (y.saturating_sub(2)..=(y + 2).min(h - 1))
                    .flat_map(|row| {
                        (x.saturating_sub(2)..=(x + 2).min(w - 1)).map(move |col| row * w + col)
                    })
                    .filter(|&j| rgba[j * 4] < 150)
                    .count();
                lone_dots += usize::from(min < 150 && dark <= 3);
                exposed_tone += usize::from(dark == 0);
            }
        }
    }
    if ink < 3 || (ink >= 24 && lone_dots * 3 > ink * 2) || exposed_tone > 12.max(area / 200) {
        return false;
    }
    out.clear();
    out.resize(rgba.len(), 0);
    for y in t..b {
        for x in l..r {
            let i = y * w + x;
            if !exterior[i] {
                out[4 * i..4 * i + 4].fill(255);
            }
        }
    }
    true
}

/// Recovers an enclosed dark/black narration box with white lettering while rejecting
/// open night panels, gradients, or noisy artwork shadows.
pub(crate) fn fill_dark(
    w: usize,
    h: usize,
    rect: [usize; 4],
    rgba: &[u8],
    out: &mut Vec<u8>,
) -> bool {
    let [l, t, r, b] = rect;
    let area = (r - l) * (b - t);
    if area == 0 {
        return false;
    }
    let inside = |i: usize| (l..r).contains(&(i % w)) && (t..b).contains(&(i / w));
    let edge = |i: usize| i < w || i >= w * (h - 1) || i % w == 0 || i % w == w - 1;
    let mut dark_paper: Vec<bool> = rgba
        .chunks_exact(4)
        .map(|p| {
            let min = *p[..3].iter().min().unwrap();
            let max = *p[..3].iter().max().unwrap();
            max <= 35 && max - min <= 14
        })
        .collect();
    let mut queue = Vec::new();
    let mut boundary = vec![false; w * h];
    let mut found = false;
    for y in t..b {
        for x in l..r {
            let seed = y * w + x;
            if !dark_paper[seed] {
                continue;
            }
            queue.clear();
            queue.push(seed);
            dark_paper[seed] = false;
            let mut open = false;
            let mut covered = 0usize;
            let mut pure_dark = 0usize;
            let mut pos = 0;
            while pos < queue.len() {
                let i = queue[pos];
                pos += 1;
                open |= edge(i);
                if inside(i) {
                    covered += 1;
                    if rgba[4 * i..4 * i + 3].iter().all(|&v| v <= 24) {
                        pure_dark += 1;
                    }
                }
                for n in neighbors(i, w, h) {
                    if dark_paper[n] {
                        dark_paper[n] = false;
                        queue.push(n);
                    }
                }
            }
            if !open && covered * 5 > area * 2 && pure_dark * 10 >= covered * 8 {
                for &i in &queue {
                    boundary[i] = true;
                }
                found = true;
                break;
            }
        }
        if found {
            break;
        }
    }
    if !found {
        return false;
    }

    let mut channels = [[0usize; 36]; 3];
    let mut dark_samples = 0usize;
    for &i in &queue {
        if inside(i) {
            dark_samples += 1;
            for ch in 0..3 {
                let v = rgba[4 * i + ch].min(35) as usize;
                channels[ch][v] += 1;
            }
        }
    }
    let fill_rgb = channels.map(|hist| {
        let mut count = 0usize;
        hist.iter()
            .position(|&freq| {
                count += freq;
                count > dark_samples / 2
            })
            .unwrap_or(0)
            .min(24) as u8
    });

    // Seal 1-2px neutral dark WebP halos around white glyphs while remaining closed.
    let mut sealed = boundary.clone();
    let mut sealed_queue = queue;
    let mut open_sealed = false;
    let mut pos = 0;
    while pos < sealed_queue.len() {
        let i = sealed_queue[pos];
        pos += 1;
        if edge(i) {
            open_sealed = true;
            break;
        }
        for n in neighbors(i, w, h) {
            if sealed[n] {
                continue;
            }
            let p = &rgba[4 * n..4 * n + 3];
            let min = *p.iter().min().unwrap();
            let max = *p.iter().max().unwrap();
            if max <= 65 && max - min <= 16 {
                sealed[n] = true;
                sealed_queue.push(n);
            }
        }
    }
    let use_sealed = !open_sealed;
    let barrier = if use_sealed { &sealed } else { &boundary };

    let mut exterior = vec![false; w * h];
    let mut ext_queue = Vec::new();
    for i in (0..w * h).filter(|&i| edge(i)) {
        exterior[i] = true;
        ext_queue.push(i);
    }
    let mut pos = 0;
    while pos < ext_queue.len() {
        let i = ext_queue[pos];
        pos += 1;
        for n in neighbors(i, w, h) {
            if !barrier[n] && !exterior[n] {
                exterior[n] = true;
                ext_queue.push(n);
            }
        }
    }
    if use_sealed {
        let rim: Vec<usize> = (0..w * h)
            .filter(|&i| {
                sealed[i]
                    && !boundary[i]
                    && !exterior[i]
                    && neighbors(i, w, h).any(|n| exterior[n])
            })
            .collect();
        for i in rim {
            exterior[i] = true;
        }
    }

    let half_width = (r - l) as f64 * 0.30;
    let half_height = (b - t) as f64 * 0.30;
    let cx = (r + l) as f64 * 0.5;
    let cy = (b + t) as f64 * 0.5;
    let mut bright_ink = 0usize;
    let mut lone_dots = 0usize;
    let mut exposed_midtone = 0usize;
    for (i, p) in rgba.chunks_exact(4).enumerate() {
        if boundary[i] {
            continue;
        }
        let min = *p[..3].iter().min().unwrap();
        let max = *p[..3].iter().max().unwrap();
        if exterior[i] {
            if inside(i) && max > 55 {
                let dx = ((i % w) as f64 + 0.5 - cx) / half_width;
                let dy = ((i / w) as f64 + 0.5 - cy) / half_height;
                if dx * dx + dy * dy <= 1.0 {
                    return false;
                }
            }
        } else if inside(i) {
            let (x, y) = (i % w, i / w);
            if max - min > 20 || (max > 55 && (x == l || x + 1 == r || y == t || y + 1 == b)) {
                return false;
            }
            bright_ink += usize::from(min >= 160);
            if max > 55 {
                let bright = (y.saturating_sub(2)..=(y + 2).min(h - 1))
                    .flat_map(|row| {
                        (x.saturating_sub(2)..=(x + 2).min(w - 1)).map(move |col| row * w + col)
                    })
                    .filter(|&j| rgba[4 * j..4 * j + 3].iter().all(|&v| v >= 160))
                    .count();
                lone_dots += usize::from(min >= 160 && bright <= 3);
                exposed_midtone += usize::from(bright == 0);
            }
        }
    }
    if bright_ink < 3
        || (bright_ink >= 24 && lone_dots * 3 > bright_ink * 2)
        || exposed_midtone > 12.max(area / 200)
    {
        return false;
    }

    out.clear();
    out.resize(rgba.len(), 0);
    for y in t..b {
        for x in l..r {
            let i = y * w + x;
            if !exterior[i] {
                out[4 * i..4 * i + 3].copy_from_slice(&fill_rgb);
                out[4 * i + 3] = 255;
            }
        }
    }
    true
}
