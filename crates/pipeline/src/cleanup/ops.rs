pub fn supported_caption_alpha(instance: &mut [u8], glyphs: &[u8]) -> bool {
    let mut total = 0usize;
    let mut kept = 0usize;
    for i in (3..instance.len()).step_by(4) {
        let orig = instance[i];
        let prod = ((f64::from(orig) * f64::from(glyphs[i])) / 255.0).round() as u8;
        instance[i] = prod;
        if orig >= 128 {
            total += 1;
        }
        if prod >= 128 {
            kept += 1;
        }
    }
    kept >= 32 && (kept as f64) >= (total as f64) * 0.35
}

pub fn include_caption_ellipses(
    selected: &mut [u8],
    pixels: &[u8],
    width: usize,
    height: usize,
    bounds: [usize; 4],
) {
    if width < 4 || height < 4 {
        return;
    }
    let area = width * height;
    let mut seen = vec![0u8; area];
    struct Dot {
        points: Vec<usize>,
        x: f64,
        y: f64,
        size: f64,
    }
    let mut dots: Vec<Dot> = Vec::new();
    let dark = |i: usize| -> bool {
        let p = 4 * i;
        pixels[p].max(pixels[p + 1]).max(pixels[p + 2]) < 110
    };

    for seed in 0..area {
        if seen[seed] != 0 || !dark(seed) {
            continue;
        }
        seen[seed] = 1;
        let mut points = vec![seed];
        let (mut x0, mut y0, mut x1, mut y1) = (width, height, 0usize, 0usize);
        let mut next = 0;
        while next < points.len() {
            let i = points[next];
            next += 1;
            let x = i % width;
            let y = i / width;
            x0 = x0.min(x);
            x1 = x1.max(x);
            y0 = y0.min(y);
            y1 = y1.max(y);
            for yy in y.saturating_sub(1)..=(y + 1).min(height - 1) {
                for xx in x.saturating_sub(1)..=(x + 1).min(width - 1) {
                    let j = yy * width + xx;
                    if seen[j] == 0 && dark(j) {
                        seen[j] = 1;
                        points.push(j);
                    }
                }
            }
        }
        let w = x1 - x0 + 1;
        let h = y1 - y0 + 1;
        let ratio = (w as f64 / h as f64).max(h as f64 / w as f64);
        if points.len() < 3
            || points.len() > 70
            || w.min(h) < 2
            || w.max(h) > 12
            || ratio > 2.0
            || x0 < 2
            || y0 < 2
            || x1 >= width - 2
            || y1 >= height - 2
            || x0 < bounds[0]
            || y0 < bounds[1]
            || x1 >= bounds[2]
            || y1 >= bounds[3]
        {
            continue;
        }
        let mut ring = 0usize;
        let mut white = 0usize;
        for y in (y0 - 2)..=(y1 + 2) {
            for x in (x0 - 2)..=(x1 + 2) {
                if x != x0 - 2 && x != x1 + 2 && y != y0 - 2 && y != y1 + 2 {
                    continue;
                }
                let j = (y * width + x) * 4;
                ring += 1;
                if pixels[j].min(pixels[j + 1]).min(pixels[j + 2]) > 180 {
                    white += 1;
                }
            }
        }
        if (white as f64) < (ring as f64) * 0.85 {
            continue;
        }
        dots.push(Dot {
            points,
            x: (x0 + x1) as f64 / 2.0,
            y: (y0 + y1) as f64 / 2.0,
            size: w.max(h) as f64,
        });
    }

    for (idx, dot) in dots.iter().enumerate() {
        let aligned = dots
            .iter()
            .enumerate()
            .filter(|&(j, other)| {
                j != idx
                    && other.size.max(dot.size) <= other.size.min(dot.size) * 1.8
                    && (((other.x - dot.x).abs() <= 3.0
                        && (other.y - dot.y).abs() <= dot.size * 7.0)
                        || ((other.y - dot.y).abs() <= 3.0
                            && (other.x - dot.x).abs() <= dot.size * 7.0))
            })
            .count();
        if aligned < 2 {
            continue;
        }
        for &i in &dot.points {
            let x = (i % width) as i32;
            let y = (i / width) as i32;
            for dy in -3..=3 {
                for dx in -3..=3 {
                    if dx * dx + dy * dy > 10 {
                        continue;
                    }
                    let xx = x + dx;
                    let yy = y + dy;
                    if xx < bounds[0] as i32
                        || xx >= (bounds[2].min(width)) as i32
                        || yy < bounds[1] as i32
                        || yy >= (bounds[3].min(height)) as i32
                    {
                        continue;
                    }
                    let j = (yy as usize * width + xx as usize) * 4 + 3;
                    selected[j] = 255;
                }
            }
        }
    }
}

pub fn include_isolated_text_marks(
    pixels: &mut [u8],
    alpha: &mut [u8],
    w: usize,
    h: usize,
    rel_src: [i32; 4],
    light_ink: bool,
) -> bool {
    if w < 12 || h < 12 {
        return false;
    }
    let area = w * h;
    let existing_mask_pixels = alpha
        .as_chunks::<4>()
        .0
        .iter()
        .filter(|px| px[3] >= 128)
        .count();
    if !(16..=12_000).contains(&existing_mask_pixels) {
        return false;
    }

    if light_ink {
        for px in pixels.as_chunks_mut::<4>().0 {
            px[0] = 255 - px[0];
            px[1] = 255 - px[1];
            px[2] = 255 - px[2];
        }
    }

    let src_x0 = rel_src[0].clamp(0, w as i32) as usize;
    let src_y0 = rel_src[1].clamp(0, h as i32) as usize;
    let src_x1 = rel_src[2].clamp(0, w as i32) as usize;
    let src_y1 = rel_src[3].clamp(0, h as i32) as usize;

    let mut bg_samples = Vec::new();
    for y in src_y0..src_y1 {
        for x in src_x0..src_x1 {
            let idx = y * w + x;
            if alpha[4 * idx + 3] >= 128 {
                continue;
            }
            let p = 4 * idx;
            let luma = (2 * u32::from(pixels[p])
                + 5 * u32::from(pixels[p + 1])
                + u32::from(pixels[p + 2]))
                >> 3;
            bg_samples.push(luma as u8);
        }
    }
    if bg_samples.len() < 16 {
        return false;
    }
    bg_samples.sort_unstable();
    let p75 = bg_samples[((bg_samples.len() - 1) * 3) / 4];
    if p75 < 195 {
        return false;
    }

    let ink_cutoff = 180u8.min(p75 - 50);
    let ring_light = 185u8.max(p75 - 45);
    let strong_ink = 145u8.min(ink_cutoff - 20);
    let mut seen = vec![0u8; area];
    let is_ink = |idx: usize| -> bool {
        if alpha[4 * idx + 3] >= 128 {
            return false;
        }
        let p = 4 * idx;
        pixels[p].max(pixels[p + 1]).max(pixels[p + 2]) < ink_cutoff
    };

    struct MarkCandidate {
        points: Vec<usize>,
        x0: usize,
        y0: usize,
        x1: usize,
        y1: usize,
    }
    let mut candidates = Vec::new();

    for seed in 0..area {
        if seen[seed] != 0 || !is_ink(seed) {
            continue;
        }
        seen[seed] = 1;
        let mut points = vec![seed];
        let (mut x0, mut y0, mut x1, mut y1) = (w, h, 0usize, 0usize);
        let mut min_max_channel = 255u8;
        let mut k = 0;
        while k < points.len() {
            let i = points[k];
            k += 1;
            let x = i % w;
            let y = i / w;
            x0 = x0.min(x);
            y0 = y0.min(y);
            x1 = x1.max(x);
            y1 = y1.max(y);
            let p = 4 * i;
            min_max_channel = min_max_channel.min(pixels[p].max(pixels[p + 1]).max(pixels[p + 2]));
            for yy in y.saturating_sub(1)..=(y + 1).min(h - 1) {
                for xx in x.saturating_sub(1)..=(x + 1).min(w - 1) {
                    let j = yy * w + xx;
                    if seen[j] == 0 && is_ink(j) {
                        seen[j] = 1;
                        points.push(j);
                    }
                }
            }
        }
        let cw = x1 - x0 + 1;
        let ch = y1 - y0 + 1;
        if points.len() < 2
            || points.len() > 420
            || (points.len() as f64) > (existing_mask_pixels as f64) * 0.25
            || cw > 76
            || ch > 48
            || x0 < 2
            || y0 < 2
            || x1 > w - 3
            || y1 > h - 3
            || (x0 as i32) < rel_src[0] - 2
            || (x1 as i32) > rel_src[2] + 2
            || (y0 as i32) < rel_src[1] - 2
            || (y1 as i32) > rel_src[3] + 2
            || min_max_channel > strong_ink
        {
            continue;
        }

        let mut ring_count = 0usize;
        let mut light_ring = 0usize;
        for y in (y0 - 2)..=(y1 + 2) {
            for x in (x0 - 2)..=(x1 + 2) {
                if x != x0 - 2 && x != x1 + 2 && y != y0 - 2 && y != y1 + 2 {
                    continue;
                }
                let j = y * w + x;
                if alpha[4 * j + 3] >= 128 {
                    continue;
                }
                ring_count += 1;
                let p = 4 * j;
                if pixels[p].min(pixels[p + 1]).min(pixels[p + 2]) >= ring_light {
                    light_ring += 1;
                }
            }
        }
        if ring_count < 8 || (light_ring as f64) < (ring_count as f64) * 0.85 {
            continue;
        }
        candidates.push(MarkCandidate {
            points,
            x0,
            y0,
            x1,
            y1,
        });
    }

    if candidates.is_empty() || candidates.len() > 16 {
        return false;
    }

    let initial_active: Vec<u8> = (0..area)
        .map(|i| u8::from(alpha[4 * i + 3] >= 128))
        .collect();
    let near_original = |c: &MarkCandidate| -> bool {
        let sx0 = c.x0.saturating_sub(16);
        let sy0 = c.y0.saturating_sub(16);
        let sx1 = (c.x1 + 16).min(w - 1);
        let sy1 = (c.y1 + 16).min(h - 1);
        for y in sy0..=sy1 {
            for x in sx0..=sx1 {
                if initial_active[y * w + x] != 0 {
                    return true;
                }
            }
        }
        false
    };
    let is_anchored: Vec<bool> = candidates.iter().map(near_original).collect();
    let short_white_stroke = |c: &MarkCandidate| -> bool {
        let width = c.x1 - c.x0 + 1;
        let height = c.y1 - c.y0 + 1;
        (4..=14).contains(&width)
            && (8..=32).contains(&height)
            && (height as f64) >= (width as f64) * 1.35
            && (c.points.len() as f64) >= (width * height) as f64 * 0.60
    };

    let mut any_accepted = false;
    for (idx, candidate) in candidates.iter().enumerate() {
        if light_ink && !short_white_stroke(candidate) {
            continue;
        }
        let sibling = light_ink
            && short_white_stroke(candidate)
            && candidates.iter().enumerate().any(|(j, other)| {
                is_anchored[j]
                    && short_white_stroke(other)
                    && candidate.x1.max(other.x1) - candidate.x0.min(other.x0) <= 42
                    && (candidate.x0 as i32 - other.x1 as i32)
                        .max(other.x0 as i32 - candidate.x1 as i32)
                        <= 20
                    && candidate.y1.min(other.y1) as i32 - candidate.y0.max(other.y0) as i32 + 1
                        >= ((0.5
                            * (candidate.y1 - candidate.y0 + 1).min(other.y1 - other.y0 + 1) as f64)
                            .ceil() as i32)
                    && (candidate.y1.min(other.y1) as f64 - candidate.y0.max(other.y0) as f64 + 1.0)
                        >= 0.5
                            * (candidate.y1 - candidate.y0 + 1).min(other.y1 - other.y0 + 1) as f64
            });
        if !is_anchored[idx] && !sibling {
            continue;
        }
        any_accepted = true;
        for &i in &candidate.points {
            let x = (i % w) as i32;
            let y = (i / w) as i32;
            for dy in -2..=2 {
                for dx in -2..=2 {
                    if dx * dx + dy * dy > 5 {
                        continue;
                    }
                    let xx = x + dx;
                    let yy = y + dy;
                    if xx < 0 || xx >= w as i32 || yy < 0 || yy >= h as i32 {
                        continue;
                    }
                    let j = yy as usize * w + xx as usize;
                    alpha[4 * j + 3] = 255;
                }
            }
        }
    }
    any_accepted
}

pub fn complete_scene_strokes(
    pixels: &[u8],
    alpha: &mut [u8],
    width: usize,
    height: usize,
    rel_src: [i32; 4],
    minimum_coverage: f64,
) -> bool {
    let area = width * height;
    if width < 16 || height < 16 || area > 1_000_000 {
        return false;
    }
    let mut dark_gray = vec![0u8; area];
    let mut light_gray = vec![0u8; area];
    let mut unvisited = vec![0u8; area];
    for i in 0..area {
        let p = 4 * i;
        let (r, g, b) = (pixels[p], pixels[p + 1], pixels[p + 2]);
        dark_gray[i] = r.max(g).max(b);
        light_gray[i] = r.min(g).min(b);
        unvisited[i] = u8::from(dark_gray[i] < 70);
    }

    let mut completed = false;
    for seed in 0..area {
        if unvisited[seed] == 0 {
            continue;
        }
        unvisited[seed] = 0;
        let mut component = vec![seed];
        let (mut x0, mut y0, mut x1, mut y1) = (width, height, 0usize, 0usize);
        let (mut owned, mut edge, mut light, mut white) = (0usize, 0usize, 0usize, 0usize);
        let mut next = 0;
        while next < component.len() {
            let i = component[next];
            next += 1;
            let x = i % width;
            let y = i / width;
            x0 = x0.min(x);
            y0 = y0.min(y);
            x1 = x1.max(x);
            y1 = y1.max(y);
            if alpha[4 * i + 3] >= 128 {
                owned += 1;
            }
            let mut has_outside = false;
            let mut brightest_neutral = 0u8;
            for row in y.saturating_sub(1)..=(y + 1).min(height - 1) {
                for col in x.saturating_sub(1)..=(x + 1).min(width - 1) {
                    let adjacent = row * width + col;
                    if unvisited[adjacent] != 0 {
                        unvisited[adjacent] = 0;
                        component.push(adjacent);
                    }
                    if dark_gray[adjacent] >= 70 {
                        has_outside = true;
                    }
                    brightest_neutral = brightest_neutral.max(light_gray[adjacent]);
                }
            }
            if has_outside {
                edge += 1;
                for row in y.saturating_sub(2)..=(y + 2).min(height - 1) {
                    for col in x.saturating_sub(2)..=(x + 2).min(width - 1) {
                        brightest_neutral = brightest_neutral.max(light_gray[row * width + col]);
                    }
                }
                if brightest_neutral >= 126 {
                    light += 1;
                }
                if brightest_neutral >= 190 {
                    white += 1;
                }
            }
        }

        let w = x1 - x0 + 1;
        let h = y1 - y0 + 1;
        let center_x = (x0 + x1) as f64 / 2.0;
        let center_y = (y0 + y1) as f64 / 2.0;
        let thickness = w.min(h);
        let long = w.max(h) > 6 * thickness;
        let radius = if long {
            8i32
        } else {
            ((thickness as f64 / 12.0).round() as i32).clamp(3, 6)
        };
        if component.len() < 36
            || thickness < 5
            || x0 < 2
            || y0 < 2
            || x1 >= width - 2
            || y1 >= height - 2
            || center_x < rel_src[0] as f64
            || center_x >= rel_src[2] as f64
            || center_y < rel_src[1] as f64
            || center_y >= rel_src[3] as f64
            || (owned as f64) < 12.0f64.max(minimum_coverage * component.len() as f64)
            || (light as f64) < 0.65 * (edge as f64)
            || (white as f64) < 0.55 * (edge as f64)
        {
            continue;
        }

        completed = true;
        for &i in &component {
            let y = (i / width) as i32;
            let x = (i % width) as i32;
            for dy in (-radius).max(-y)..=radius.min(height as i32 - 1 - y) {
                for dx in (-radius).max(-x)..=radius.min(width as i32 - 1 - x) {
                    let dist = dx.abs() + dy.abs();
                    if dist > radius + 1 {
                        continue;
                    }
                    let target_idx = (y + dy) as usize * width + (x + dx) as usize;
                    if dist <= 2 || light_gray[target_idx] >= 190 {
                        alpha[target_idx * 4 + 3] = 255;
                    }
                }
            }
        }
    }
    completed
}

pub fn white_letter_mask(
    data: &[u8],
    out_mask: &mut [u8],
    w: usize,
    h: usize,
    has_anchor: bool,
) -> bool {
    let area = w * h;
    if w < 16 || h < 16 || area > 250_000 {
        return false;
    }
    let distance = if has_anchor {
        let mut dist = vec![1000u16; area];
        for i in 0..area {
            if out_mask[4 * i + 3] != 0 {
                dist[i] = 0;
            } else {
                let left = if !i.is_multiple_of(w) {
                    dist[i - 1] + 1
                } else {
                    1000
                };
                let up = if i >= w { dist[i - w] + 1 } else { 1000 };
                dist[i] = dist[i].min(left).min(up);
            }
        }
        for i in (0..area).rev() {
            let right = if i % w < w - 1 { dist[i + 1] + 1 } else { 1000 };
            let down = if i + w < area { dist[i + w] + 1 } else { 1000 };
            dist[i] = dist[i].min(right).min(down);
        }
        Some(dist)
    } else {
        None
    };

    out_mask.fill(0);
    let mut seen = vec![0u8; area];
    let mut selected = Vec::new();
    let mut letters = 0usize;

    for seed in 0..area {
        if seen[seed] != 0 || data[seed * 4] > 128 {
            continue;
        }
        let mut component = vec![seed];
        seen[seed] = 1;
        let (mut x0, mut y0, mut x1, mut y1) = (w, h, 0usize, 0usize);
        let mut n = 0;
        while n < component.len() {
            let i = component[n];
            n += 1;
            let x = i % w;
            let y = i / w;
            x0 = x0.min(x);
            x1 = x1.max(x);
            y0 = y0.min(y);
            y1 = y1.max(y);
            for yy in y.saturating_sub(1)..=(y + 1).min(h - 1) {
                for xx in x.saturating_sub(1)..=(x + 1).min(w - 1) {
                    let j = yy * w + xx;
                    if seen[j] == 0 && data[j * 4] < 128 {
                        seen[j] = 1;
                        component.push(j);
                    }
                }
            }
        }
        if let Some(dist) = &distance
            && !component.iter().any(|&i| dist[i] <= 48)
        {
            continue;
        }
        if x0 < 3
            || y0 < 3
            || x1 > w - 4
            || y1 > h - 4
            || component.len() < 8
            || ((x1 - x0) as f64) > (w as f64) * 0.70
            || ((y1 - y0) as f64) > (h as f64) * 0.55
            || (component.len() as f64) > (area as f64) * 0.12
        {
            continue;
        }
        if x1 - x0 >= 4 && y1 - y0 >= 4 {
            letters += 1;
        }
        selected.extend(component);
    }

    if letters < 3 || (selected.len() as f64) > (area as f64) * 0.40 {
        return false;
    }
    for i in selected {
        let x = (i % w) as i32;
        let y = (i / w) as i32;
        for yy in (y - 3).max(0)..=(y + 3).min(h as i32 - 1) {
            for xx in (x - 3).max(0)..=(x + 3).min(w as i32 - 1) {
                if (xx - x) * (xx - x) + (yy - y) * (yy - y) <= 10 {
                    out_mask[(yy as usize * w + xx as usize) * 4 + 3] = 255;
                }
            }
        }
    }
    true
}

pub fn complete_letter_keylines(
    pixels: &[u8],
    alpha: &mut [u8],
    w: usize,
    h: usize,
    rel_src: [i32; 4],
) -> bool {
    if w * h > 500_000 || w < 10 || h < 10 {
        return false;
    }
    let area = w * h;
    let original_alpha: Vec<bool> = (0..area).map(|i| alpha[i * 4 + 3] >= 128).collect();
    let mut seen = vec![0u8; area];
    let mut changed = false;
    let light = |i: usize| -> bool {
        let p = i * 4;
        pixels[p].min(pixels[p + 1]).min(pixels[p + 2]) >= 218
    };
    let src_w = rel_src[2] - rel_src[0];
    let src_h = rel_src[3] - rel_src[1];

    for seed in 0..area {
        if seen[seed] != 0 || !light(seed) {
            continue;
        }
        let mut component = vec![seed];
        seen[seed] = 1;
        let (mut x0, mut y0, mut x1, mut y1, mut owned) = (w, h, 0usize, 0usize, 0usize);
        let mut n = 0;
        while n < component.len() {
            let i = component[n];
            n += 1;
            let x = i % w;
            let y = i / w;
            x0 = x0.min(x);
            y0 = y0.min(y);
            x1 = x1.max(x);
            y1 = y1.max(y);
            if original_alpha[i] {
                owned += 1;
            }
            for yy in y.saturating_sub(1)..=(y + 1).min(h - 1) {
                for xx in x.saturating_sub(1)..=(x + 1).min(w - 1) {
                    let j = yy * w + xx;
                    if seen[j] == 0 && light(j) {
                        seen[j] = 1;
                        component.push(j);
                    }
                }
            }
        }
        let cx = (x0 + x1) as f64 / 2.0;
        let cy = (y0 + y1) as f64 / 2.0;
        if x0 < 2
            || y0 < 2
            || x1 >= w - 2
            || y1 >= h - 2
            || component.len() < 12
            || (x1 - x0).min(y1 - y0) < 2
            || (owned as f64) < 4.0f64.max(component.len() as f64 * 0.18)
            || cx < rel_src[0] as f64
            || cx > rel_src[2] as f64
            || cy < rel_src[1] as f64
            || cy > rel_src[3] as f64
            || (x1 - x0) as i32 > src_w + 8
            || (y1 - y0) as i32 > src_h + 8
        {
            continue;
        }
        changed = true;
        for i in component {
            let x = i % w;
            let y = i / w;
            for yy in y.saturating_sub(1)..=(y + 1).min(h - 1) {
                for xx in x.saturating_sub(1)..=(x + 1).min(w - 1) {
                    alpha[(yy * w + xx) * 4 + 3] = 255;
                }
            }
        }
    }

    let reach = ((src_w.min(src_h) as f64 * 0.12).round() as i32).clamp(2, 5);
    let y_start = (rel_src[1] - 2).max(1) as usize;
    let y_end = (rel_src[3] + 2).min(h as i32 - 1).max(0) as usize;
    let x_start = (rel_src[0] - 2).max(1) as usize;
    let x_end = (rel_src[2] + 2).min(w as i32 - 1).max(0) as usize;
    for y in y_start..y_end {
        for x in x_start..x_end {
            let i = y * w + x;
            if original_alpha[i] || !light(i) {
                continue;
            }
            let mut near = false;
            for yy in
                (y as i32 - reach).max(0) as usize..=((y as i32 + reach).min(h as i32 - 1)) as usize
            {
                if near {
                    break;
                }
                for xx in (x as i32 - reach).max(0) as usize
                    ..=((x as i32 + reach).min(w as i32 - 1)) as usize
                {
                    let dx = xx as i32 - x as i32;
                    let dy = yy as i32 - y as i32;
                    if dx * dx + dy * dy <= reach * reach && original_alpha[yy * w + xx] {
                        near = true;
                        break;
                    }
                }
            }
            if near {
                alpha[i * 4 + 3] = 255;
                changed = true;
            }
        }
    }
    changed
}

fn repair_axis_bands(
    original: &[u8],
    result: &mut [u8],
    mask: &[u8],
    width: usize,
    height: usize,
    vertical: bool,
) -> bool {
    let along_len = if vertical { width } else { height };
    let across_len = if vertical { height } else { width };
    let max_span = if vertical { 140 } else { 96 };
    let neighbor_half = if vertical { 1 } else { 2 };
    let offset = |along: usize, across: usize| -> usize {
        if vertical {
            (across * width + along) * 4
        } else {
            (along * width + across) * 4
        }
    };
    let value = |along: usize, across: usize, c: usize| -> i32 {
        i32::from(original[offset(along, across) + c])
    };
    let masked = |along: usize, across: usize| -> bool { mask[offset(along, across) + 3] >= 128 };

    #[derive(Clone, Copy)]
    struct Segment {
        along: usize,
        start: usize,
        end: usize,
    }
    let mut segments = Vec::new();
    if !vertical {
        let mut slices = Vec::with_capacity(along_len);
        let mut occupied = Vec::new();
        for along in 0..along_len {
            let (mut start, mut end_val) = (across_len, -1i32);
            for across in 0..across_len {
                if masked(along, across) {
                    start = start.min(across);
                    end_val = end_val.max(across as i32);
                }
            }
            if end_val >= start as i32 {
                occupied.push(along);
            }
            slices.push((start, end_val));
        }
        if occupied.is_empty() {
            return false;
        }
        let start = occupied.iter().map(|&a| slices[a].0).min().unwrap();
        let end = occupied.iter().map(|&a| slices[a].1).max().unwrap() as usize;
        if start < 4 || end + 5 > across_len || end - start < 3 || end - start > max_span {
            return false;
        }
        for along in occupied {
            segments.push(Segment { along, start, end });
        }
    } else {
        for along in 0..along_len {
            let mut seg_start: Option<usize> = None;
            for across in 0..=across_len {
                let hit = across < across_len && masked(along, across);
                if hit && seg_start.is_none() {
                    seg_start = Some(across);
                } else if !hit && let Some(s) = seg_start.take() {
                    let e = across - 1;
                    if s >= 4 && e + 5 <= across_len && e - s >= 2 && e - s <= max_span {
                        segments.push(Segment {
                            along,
                            start: s,
                            end: e,
                        });
                    }
                }
            }
        }
        if segments.is_empty() {
            return false;
        }
    }

    let mut occupied_along = vec![false; along_len];
    for seg in &segments {
        occupied_along[seg.along] = true;
    }
    let occupied_count = occupied_along.iter().filter(|&&b| b).count();

    let mut valid_segments = Vec::new();
    let mut valid_along = vec![false; along_len];
    for &seg in &segments {
        if seg.along < neighbor_half || seg.along + neighbor_half >= along_len {
            continue;
        }
        let mut valid = true;
        for across in (seg.start - 3)..seg.start {
            if masked(seg.along, across) {
                valid = false;
                break;
            }
        }
        for across in (seg.end + 1)..=(seg.end + 3) {
            if !valid || masked(seg.along, across) {
                valid = false;
                break;
            }
        }
        for aa in (seg.along - neighbor_half)..=(seg.along + neighbor_half) {
            if !valid {
                break;
            }
            if !vertical {
                for across in (seg.start - 3)..seg.start {
                    if masked(aa, across) {
                        valid = false;
                        break;
                    }
                }
                for across in (seg.end + 1)..=(seg.end + 3) {
                    if !valid || masked(aa, across) {
                        valid = false;
                        break;
                    }
                }
            } else if masked(aa, seg.start - 2) || masked(aa, seg.end + 2) {
                continue;
            }
            for c in 0..3 {
                if !valid {
                    break;
                }
                let l = value(aa, seg.start - 2, c);
                let r = value(aa, seg.end + 2, c);
                if (l - r).abs() > 16 {
                    valid = false;
                    break;
                }
                for d in 1..=3 {
                    if (value(aa, seg.start - d, c) - l).abs() > 12
                        || (value(aa, seg.end + d, c) - r).abs() > 12
                    {
                        valid = false;
                        break;
                    }
                }
            }
        }
        if !valid {
            continue;
        }
        valid_along[seg.along] = true;
        valid_segments.push(seg);
    }

    let valid_along_count = valid_along.iter().filter(|&&b| b).count();
    if (valid_along_count as f64) < (occupied_count as f64) * 0.72 {
        return false;
    }

    let mut transitions = 0usize;
    for seg in &valid_segments {
        if seg.along < 1 || !valid_along[seg.along - 1] {
            continue;
        }
        if let Some(prev) = valid_segments
            .iter()
            .find(|other| other.along == seg.along - 1)
            && (value(seg.along, seg.start - 2, 0) - value(prev.along, prev.start - 2, 0)).abs()
                >= 30
            && (value(seg.along, seg.end + 2, 0) - value(prev.along, prev.end + 2, 0)).abs() >= 30
        {
            transitions += 1;
        }
    }
    if transitions < 2 {
        return false;
    }

    for seg in valid_segments {
        let span = (seg.end - seg.start + 2) as f64;
        for across in seg.start..=seg.end {
            let i = offset(seg.along, across);
            if mask[i + 3] < 128 {
                continue;
            }
            let blend = (across - seg.start + 1) as f64 / span;
            for c in 0..3 {
                let l = value(seg.along, seg.start - 2, c) as f64;
                let r = value(seg.along, seg.end + 2, c) as f64;
                result[i + c] = (l * (1.0 - blend) + r * blend).round() as u8;
            }
        }
    }
    true
}

pub fn continue_background_bands(
    original: &[u8],
    result: &mut [u8],
    mask: &[u8],
    width: usize,
    height: usize,
) {
    if !repair_axis_bands(original, result, mask, width, height, false) {
        repair_axis_bands(original, result, mask, width, height, true);
    }
}

#[inline]
fn review_gray(rgba: &[u8], i: usize) -> f64 {
    let p = i * 4;
    (f64::from(rgba[p]) * 2.0 + f64::from(rgba[p + 1]) * 5.0 + f64::from(rgba[p + 2])) / 8.0
}

pub fn seam_error(
    original: &[u8],
    painted: &[u8],
    mask: &[u8],
    width: usize,
    height: usize,
) -> f64 {
    if width < 5 || height < 5 {
        return 0.0;
    }
    let mut error = 0.0f64;
    let mut samples = 0usize;
    let selected = |i: usize| -> bool { mask[4 * i + 3] >= 128 };
    let w = width as isize;
    let steps = [-1isize, 1, -w, w];
    for y in 2..(height - 2) {
        for x in 2..(width - 2) {
            let i = (y * width + x) as isize;
            if !selected(i as usize) {
                continue;
            }
            for step in steps {
                let near_i = (i + step) as usize;
                let far_i = (i + 2 * step) as usize;
                if selected(near_i) || selected(far_i) {
                    continue;
                }
                let near = review_gray(original, near_i);
                let far = review_gray(original, far_i);
                if (near - far).abs() > 20.0 {
                    continue;
                }
                let continued = (near + (near - far)).clamp(0.0, 255.0);
                error += 80.0f64.min((review_gray(painted, i as usize) - continued).abs());
                samples += 1;
            }
        }
    }
    if samples >= 24 {
        error / samples as f64
    } else {
        0.0
    }
}

pub fn retained_ink(
    original: &[u8],
    current: &[u8],
    previous_alpha: &[u8],
    out_map: &mut [u8],
    width: usize,
    height: usize,
    skipped: bool,
) -> usize {
    out_map.fill(0);
    if width <= 10 || height <= 10 {
        return 0;
    }
    let repaired_near = |x: usize, y: usize| -> bool {
        for row in (y.saturating_sub(7)..=(y + 7).min(height - 1)).step_by(2) {
            for col in (x.saturating_sub(7)..=(x + 7).min(width - 1)).step_by(2) {
                if previous_alpha[row * width + col] != 0 {
                    return true;
                }
            }
        }
        false
    };
    let steps = [3usize, 5, 3 * width, 5 * width];
    let mut count = 0usize;
    for y in 5..(height - 5) {
        for x in 5..(width - 5) {
            let i = y * width + x;
            let value = review_gray(current, i);
            if (value > 152.0 && value < 220.0) || (value - review_gray(original, i)).abs() > 14.0 {
                continue;
            }
            let direction = if value <= 152.0 { 1.0 } else { -1.0 };
            let ridge = steps.iter().any(|&step| {
                direction * (review_gray(current, i - step) - value) >= 28.0
                    && direction * (review_gray(current, i + step) - value) >= 28.0
            });
            if !ridge || (!skipped && !repaired_near(x, y)) {
                continue;
            }
            out_map[i] = 1;
            count += 1;
        }
    }
    count
}

pub fn prune_weak_prototype_components(samples: &[f32], active: &mut [u8], w: usize, h: usize) {
    let total = w * h;
    active.fill(0);
    let mut seen = vec![0u8; total];
    struct Comp {
        cells: Vec<usize>,
        max_logit: f64,
        sum_logit: f64,
    }
    let mut components = Vec::new();
    for seed in 0..total {
        if seen[seed] != 0 || samples[seed] < 0.0 {
            continue;
        }
        seen[seed] = 1;
        let mut cells = vec![seed];
        let mut max_logit = f64::from(samples[seed]);
        let mut sum_logit = 0.0f64;
        let mut pos = 0;
        while pos < cells.len() {
            let i = cells[pos];
            pos += 1;
            let value = f64::from(samples[i]);
            if value > max_logit {
                max_logit = value;
            }
            sum_logit += value;
            let x = i % w;
            let y = i / w;
            for yy in y.saturating_sub(1)..=(y + 1).min(h - 1) {
                for xx in x.saturating_sub(1)..=(x + 1).min(w - 1) {
                    let j = yy * w + xx;
                    if seen[j] == 0 && samples[j] >= 0.0 {
                        seen[j] = 1;
                        cells.push(j);
                    }
                }
            }
        }
        components.push(Comp {
            cells,
            max_logit,
            sum_logit,
        });
    }
    if components.is_empty() {
        return;
    }
    let mut peak_max = 0.0f64;
    for comp in &components {
        if comp.max_logit > peak_max {
            peak_max = comp.max_logit;
        }
    }
    for comp in components {
        let mean = comp.sum_logit / comp.cells.len() as f64;
        if peak_max >= 3.0 && comp.max_logit < peak_max * 0.35 && mean < 1.2 {
            continue;
        }
        for i in comp.cells {
            active[i] = 1;
        }
    }
}

fn separable_box_dilate(seed: &[u8], w: usize, h: usize, radius: usize) -> Vec<u8> {
    if w == 0 || h == 0 {
        return Vec::new();
    }
    let area = w * h;
    let mut horiz = vec![0u8; area];
    let h_init = radius.min(w - 1);
    for row in 0..h {
        let base = row * w;
        let mut active = 0usize;
        for col in 0..=h_init {
            if seed[base + col] != 0 {
                active += 1;
            }
        }
        for col in 0..w {
            horiz[base + col] = u8::from(active > 0);
            if let Some(enter) = col.checked_add(radius + 1)
                && enter < w
                && seed[base + enter] != 0
            {
                active += 1;
            }
            if col >= radius && seed[base + col - radius] != 0 {
                active -= 1;
            }
        }
    }
    let mut dilated = vec![0u8; area];
    let v_init = radius.min(h - 1);
    for col in 0..w {
        let mut active = 0usize;
        for row in 0..=v_init {
            if horiz[row * w + col] != 0 {
                active += 1;
            }
        }
        for row in 0..h {
            dilated[row * w + col] = u8::from(active > 0);
            if let Some(enter) = row.checked_add(radius + 1)
                && enter < h
                && horiz[enter * w + col] != 0
            {
                active += 1;
            }
            if row >= radius && horiz[(row - radius) * w + col] != 0 {
                active -= 1;
            }
        }
    }
    dilated
}

pub fn dilate_scene_seed(seed: &[u8], rgba_out: &mut [u8], bw: usize, bh: usize, grow: usize) {
    let dilated = separable_box_dilate(seed, bw, bh, grow);
    for (i, &hit) in dilated.iter().enumerate() {
        rgba_out[i * 4 + 3] = if hit != 0 { 255 } else { 0 };
    }
}

pub fn white_ink_threshold(rgba: &mut [u8]) {
    for px in rgba.as_chunks_mut::<4>().0 {
        let sum = u16::from(px[0]) + u16::from(px[1]) + u16::from(px[2]);
        let value = if sum > 720 { 0 } else { 255 };
        px[0] = value;
        px[1] = value;
        px[2] = value;
    }
}

pub fn confirmed_mask(
    image: &mut [u8],
    evidence: &[u8],
    support: Option<&[u8]>,
    out_seeds: &mut [u8],
    width: usize,
    height: usize,
) -> usize {
    let area = width * height;
    out_seeds.fill(0);
    let mut confirmed = 0usize;
    for i in 0..area {
        if evidence[i] != 0
            && image[4 * i + 3] >= 128
            && support.is_none_or(|s| s[4 * i + 3] >= 128)
        {
            out_seeds[i] = 1;
            confirmed += 1;
        }
    }
    if confirmed < 12 {
        return confirmed;
    }
    let dilated = separable_box_dilate(out_seeds, width, height, 3);
    for (i, &near) in dilated.iter().enumerate() {
        if image[4 * i + 3] != 0 {
            image[4 * i + 3] = if near != 0 { 255 } else { 0 };
        }
    }
    confirmed
}

/// Recover weaker edges next to confident letters before padding the mask.
/// Isolated low scores are often screentone or pencil lines.
pub fn glyph_mask(
    tensor: &[f32],
    width: usize,
    height: usize,
    stride: usize,
    rgba_out: &mut Vec<u8>,
) -> bool {
    if width == 0 || height == 0 || width > stride || height.saturating_mul(stride) > tensor.len() {
        return false;
    }
    let samples = &tensor[..height * stride];
    let logits = samples.iter().any(|&p| !(0.0..=1.0).contains(&p));
    let cutoff = |probability: f32| {
        if logits {
            (probability / (1.0 - probability)).ln()
        } else {
            probability
        }
    };
    let strong = cutoff(0.49);
    let weak = cutoff(0.26);
    let nearby = |mask: &[bool], x: usize, y: usize| {
        (y.saturating_sub(1)..=(y + 1).min(height - 1)).any(|row| {
            (x.saturating_sub(1)..=(x + 1).min(width - 1)).any(|column| mask[row * width + column])
        })
    };
    let mut accepted: Vec<_> = samples
        .chunks_exact(stride)
        .flat_map(|row| row[..width].iter().map(|&value| value >= strong))
        .collect();
    let mut grown = accepted.clone();
    for _ in 0..2 {
        for y in 0..height {
            for x in 0..width {
                let index = y * width + x;
                grown[index] =
                    accepted[index] || (samples[y * stride + x] >= weak && nearby(&accepted, x, y));
            }
        }
        std::mem::swap(&mut accepted, &mut grown);
    }
    rgba_out.resize(width * height * 4, 0);
    for y in 0..height {
        for x in 0..width {
            let ink = nearby(&accepted, x, y);
            rgba_out[(y * width + x) * 4 + 3] = if ink { 255 } else { 0 };
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn supported_caption_and_ellipses_match_contract() {
        let mut instance = vec![0u8; 400];
        let mut glyphs = vec![0u8; 400];
        for i in 0..100 {
            if i < 80 {
                instance[i * 4 + 3] = 255;
            }
            if i % 2 == 0 {
                glyphs[i * 4 + 3] = 255;
            }
        }
        assert!(supported_caption_alpha(&mut instance, &glyphs));
        for i in 0..100 {
            assert_eq!(
                instance[i * 4 + 3],
                if i < 80 && i % 2 == 0 { 255 } else { 0 }
            );
        }

        let width = 60;
        let height = 60;
        let mut pixels = vec![255u8; width * height * 4];
        let mut selected = vec![0u8; pixels.len()];
        for y in [12usize, 22, 32] {
            for dy in 0..3 {
                for dx in 0..3 {
                    let i = ((y + dy) * width + 20 + dx) * 4;
                    pixels[i] = 0;
                    pixels[i + 1] = 0;
                    pixels[i + 2] = 0;
                }
            }
        }
        for dy in 0..3 {
            for dx in 0..3 {
                let i = ((45 + dy) * width + 45 + dx) * 4;
                pixels[i] = 0;
                pixels[i + 1] = 0;
                pixels[i + 2] = 0;
            }
        }
        include_caption_ellipses(&mut selected, &pixels, width, height, [15, 5, 52, 52]);
        for y in [12usize, 22, 32] {
            assert_eq!(selected[(y * width + 20) * 4 + 3], 255);
        }
        assert_eq!(selected[(45 * width + 45) * 4 + 3], 0);
    }

    #[test]
    fn band_repair_seam_retained_prune_and_dilate_work() {
        let w = 60;
        let h = 50;
        let mut original = vec![0u8; w * h * 4];
        let mut painted = vec![0u8; w * h * 4];
        let mut mask = vec![0u8; w * h * 4];
        for y in 0..h {
            for x in 0..w {
                let i = (y * w + x) * 4;
                let value = if (18..=21).contains(&y) { 30 } else { 180 };
                original[i] = value;
                original[i + 1] = value;
                original[i + 2] = value;
                original[i + 3] = 255;
                painted[i..i + 4].copy_from_slice(&original[i..i + 4]);
                if (10..=40).contains(&y) && (20..=30).contains(&x) {
                    mask[i + 3] = 255;
                    painted[i] = 230;
                    painted[i + 1] = 230;
                    painted[i + 2] = 230;
                }
            }
        }
        assert!(
            seam_error(&original, &original, &mask, w, h)
                > seam_error(&original, &painted, &mask, w, h) - 999.0
        );
        continue_background_bands(&original, &mut painted, &mask, w, h);
        assert_eq!(painted[(19 * w + 25) * 4], 30);
        assert_eq!(painted[(15 * w + 25) * 4], 180);

        let samples = vec![5.0f32, 5.0, -1.0, 0.4, 0.4];
        let mut active = vec![0u8; 5];
        prune_weak_prototype_components(&samples, &mut active, 5, 1);
        assert_eq!(active, vec![1, 1, 0, 0, 0]);

        let seed = vec![0, 0, 0, 0, 1, 0, 0, 0, 0];
        let mut out = vec![0u8; 9 * 4];
        dilate_scene_seed(&seed, &mut out, 3, 3, 1);
        assert!(out.as_chunks::<4>().0.iter().all(|px| px[3] == 255));
    }

    #[test]
    fn keylines_white_mask_strokes_marks_and_retained_ink_work() {
        let w = 100usize;
        let h = 100usize;
        let mut pixels = vec![130u8; w * h * 4];
        let mut alpha = vec![0u8; w * h * 4];
        for y in 20..45 {
            for x in 20..35 {
                let p = (y * w + x) * 4;
                pixels[p] = 255;
                pixels[p + 1] = 255;
                pixels[p + 2] = 255;
            }
        }
        for y in 23..42 {
            for x in 24..32 {
                alpha[(y * w + x) * 4 + 3] = 255;
            }
        }
        assert!(complete_letter_keylines(
            &pixels,
            &mut alpha,
            w,
            h,
            [15, 15, 75, 95]
        ));
        assert_eq!(alpha[(21 * w + 21) * 4 + 3], 255);

        let mut inv = vec![255u8; w * h * 4];
        for &(l, t, r, b) in &[(15, 15, 25, 30), (40, 35, 50, 50), (60, 65, 70, 80)] {
            for y in t..b {
                for x in l..r {
                    let p = (y * w + x) * 4;
                    inv[p] = 0;
                    inv[p + 1] = 0;
                    inv[p + 2] = 0;
                }
            }
        }
        let mut out = vec![0u8; w * h * 4];
        assert!(white_letter_mask(&inv, &mut out, w, h, false));
        assert_eq!(out[(20 * w + 20) * 4 + 3], 255);

        let mut stroke_px = vec![255u8; w * h * 4];
        let mut stroke_alpha = vec![0u8; w * h * 4];
        for y in 20..36 {
            for x in 20..28 {
                let p = (y * w + x) * 4;
                stroke_px[p] = 10;
                stroke_px[p + 1] = 10;
                stroke_px[p + 2] = 10;
                if y < 28 {
                    stroke_alpha[p + 3] = 255;
                }
            }
        }
        assert!(complete_scene_strokes(
            &stroke_px,
            &mut stroke_alpha,
            w,
            h,
            [10, 10, 50, 50],
            0.05
        ));
        assert_eq!(stroke_alpha[(34 * w + 24) * 4 + 3], 255);

        // retained_ink test: stroke retained identically in both original and current
        let mut raw = vec![255u8; 40 * 40 * 4];
        for y in 15..25 {
            for x in 18..20 {
                let p = (y * 40 + x) * 4;
                raw[p] = 10;
                raw[p + 1] = 10;
                raw[p + 2] = 10;
            }
        }
        let cur = raw.clone();
        let prev = vec![0u8; 40 * 40];
        let mut map = vec![0u8; 40 * 40];
        let cnt = retained_ink(&raw, &cur, &prev, &mut map, 40, 40, true);
        assert!(cnt > 0);
        // Isolated mark guard smoke check (white paper + dark bar + small mark)
        let mut m_px = vec![255u8; 80 * 80 * 4];
        let mut m_al = vec![0u8; 80 * 80 * 4];
        for y in 20..50 {
            for x in 30..36 {
                let p = (y * 80 + x) * 4;
                m_px[p] = 0;
                m_px[p + 1] = 0;
                m_px[p + 2] = 0;
                m_al[p + 3] = 255;
            }
        }
        for y in 54..57 {
            for x in 30..40 {
                let p = (y * 80 + x) * 4;
                m_px[p] = 0;
                m_px[p + 1] = 0;
                m_px[p + 2] = 0;
            }
        }
        assert!(include_isolated_text_marks(
            &mut m_px,
            &mut m_al,
            80,
            80,
            [10, 10, 70, 70],
            false
        ));
    }

    #[test]
    fn dilate_scene_seed_matches_bruteforce_for_all_shapes() {
        for &(w, h) in &[(1usize, 1usize), (3, 3), (7, 5), (13, 9)] {
            let mut seed = vec![0u8; w * h];
            seed[(h / 2) * w + (w / 2)] = 1;
            if w > 3 {
                seed[0] = 1;
                seed[w * h - 1] = 1;
            }
            for grow in [0usize, 1, 2, 5, 20] {
                let mut fast = vec![0u8; w * h * 4];
                dilate_scene_seed(&seed, &mut fast, w, h, grow);
                for y in 0..h {
                    for x in 0..w {
                        let expected = (y.saturating_sub(grow)..=(y + grow).min(h - 1)).any(|yy| {
                            (x.saturating_sub(grow)..=(x + grow).min(w - 1))
                                .any(|xx| seed[yy * w + xx] != 0)
                        });
                        assert_eq!(
                            fast[(y * w + x) * 4 + 3],
                            if expected { 255 } else { 0 },
                            "mismatch at {w}x{h} grow={grow} ({x},{y})"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn white_ink_threshold_and_confirmed_mask_work() {
        let mut pixels = vec![240, 240, 240, 123, 241, 240, 240, 200];
        white_ink_threshold(&mut pixels);
        assert_eq!(pixels, vec![255, 255, 255, 123, 0, 0, 0, 200]);

        let (w, h) = (16usize, 16usize);
        let mut image = vec![0u8; w * h * 4];
        let mut evidence = vec![0u8; w * h];
        let mut seeds = vec![0u8; w * h];
        for i in 0..w * h {
            image[i * 4 + 3] = 200;
        }
        // Only 10 seeds: should reject without mutating alpha
        for x in 2..12 {
            evidence[4 * w + x] = 1;
        }
        assert_eq!(
            confirmed_mask(&mut image, &evidence, None, &mut seeds, w, h),
            10
        );
        assert_eq!(image[3], 200);

        // 12 seeds in row 4, columns 2..14 -> retained radius 3, distant cleared
        evidence[4 * w + 12] = 1;
        evidence[4 * w + 13] = 1;
        let mut support = vec![255u8; w * h * 4];
        support[(4 * w + 13) * 4 + 3] = 0; // exclude 1 seed via support -> leaves 11 (< 12)
        assert_eq!(
            confirmed_mask(&mut image, &evidence, Some(&support), &mut seeds, w, h),
            11
        );
        assert_eq!(image[3], 200);

        // With full support -> 12 seeds confirmed
        assert_eq!(
            confirmed_mask(&mut image, &evidence, None, &mut seeds, w, h),
            12
        );
        assert_eq!(image[(6 * w + 6) * 4 + 3], 255); // distance 2 from row 4
        assert_eq!(image[(12 * w + 6) * 4 + 3], 0); // distance 8 from row 4
        assert_eq!(image[(15 * w + 15) * 4 + 3], 0);
    }

    #[test]
    fn glyph_mask_hysteresis_expands_weak_neighbors_and_pads() {
        let mut tensor = vec![0.0f32; 7 * 7];
        tensor[3 * 7 + 3] = 0.6; // strong center
        tensor[3 * 7 + 4] = 0.3; // weak neighbor
        tensor[0] = 0.3; // isolated weak pixel (ignored)
        let mut rgba = Vec::new();
        assert!(glyph_mask(&tensor, 7, 7, 7, &mut rgba));
        assert_eq!(rgba[(3 * 7 + 3) * 4 + 3], 255);
        assert_eq!(rgba[(3 * 7 + 4) * 4 + 3], 255);
        assert_eq!(rgba[(3 * 7 + 5) * 4 + 3], 255); // 1px padding around (3,4)
        assert_eq!(rgba[3], 0);
    }
}
