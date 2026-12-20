/// Keep a small, isolated coloured mark when the surrounding lettering mask
/// is chiefly dark neutral ink. Colour outlining the text stays in the mask.
pub(crate) fn protect(width: usize, height: usize, rgba: &[u8], mask: &mut [u8]) -> bool {
    let mut neutral = vec![false; width * height];
    let mut colored = Vec::new();
    let mut dark = 0;
    let mut covered = 0;
    for (i, (pixel, alpha)) in rgba.chunks_exact(4).zip(mask.chunks_exact(4)).enumerate() {
        let max = *pixel[..3].iter().max().unwrap();
        let min = *pixel[..3].iter().min().unwrap();
        neutral[i] = max < 150 && max - min < 18;
        if alpha[3] == 0 {
            continue;
        }
        covered += 1;
        dark += usize::from(neutral[i]);
        if max - min >= 35 {
            colored.push(i);
        }
    }
    if colored.len() < 4 || colored.len() * 7 > covered || colored.len() * 3 > dark {
        return false;
    }
    let mut changed = false;
    for i in colored {
        let (x, y) = (i % width, i / width);
        let next_to_ink = (y.saturating_sub(3)..=(y + 3).min(height - 1)).any(|yy| {
            (x.saturating_sub(3)..=(x + 3).min(width - 1)).any(|xx| neutral[yy * width + xx])
        });
        if next_to_ink {
            continue;
        }
        for yy in y.saturating_sub(2)..=(y + 2).min(height - 1) {
            for xx in x.saturating_sub(2)..=(x + 2).min(width - 1) {
                let alpha = &mut mask[4 * (yy * width + xx) + 3];
                changed |= *alpha != 0;
                *alpha = 0;
            }
        }
    }
    changed
}
/// Include the printed keyline around scene lettering. Distances are in the
/// detector's pixels, so large scans do not get a thinner mask when upscaled.
pub(crate) fn include_outline(width: usize, height: usize, mask: &mut [u8], radius: u8) {
    let mut distance: Vec<u8> = mask
        .chunks_exact(4)
        .map(|p| if p[3] != 0 { 0 } else { radius + 1 })
        .collect();
    for i in 0..distance.len() {
        if i % width != 0 {
            distance[i] = distance[i].min(distance[i - 1] + 1);
        }
        if i >= width {
            distance[i] = distance[i].min(distance[i - width] + 1);
        }
    }
    for i in (0..distance.len()).rev() {
        if i % width + 1 < width {
            distance[i] = distance[i].min(distance[i + 1] + 1);
        }
        if i / width + 1 < height {
            distance[i] = distance[i].min(distance[i + width] + 1);
        }
        mask[i * 4 + 3] = if distance[i] <= radius { 255 } else { 0 };
    }
}

/// Complete a dark stroke with a continuous light keyline when the model
/// already owns a substantial part of that same connected stroke.
pub(crate) fn complete_outlined_glyphs(width: usize, height: usize, rgba: &[u8], mask: &mut [u8]) {
    let gray: Vec<_> = rgba.chunks_exact(4).map(|pixel| pixel[0]).collect();
    let mut open: Vec<_> = rgba
        .chunks_exact(4)
        .map(|pixel| {
            let min = *pixel[..3].iter().min().unwrap();
            let max = *pixel[..3].iter().max().unwrap();
            max < 135 && max - min < 20
        })
        .collect();
    let mut queue = Vec::new();
    for seed in 0..open.len() {
        if !open[seed] {
            continue;
        }
        open[seed] = false;
        queue.clear();
        queue.push(seed);
        let (mut left, mut top, mut right, mut bottom) = (width, height, 0, 0);
        let (mut matched, mut rim, mut light, mut outside, mut outside_light) = (0, 0, 0, 0, 0);
        let mut next = 0;
        while next < queue.len() {
            let at = queue[next];
            next += 1;
            let (x, y) = (at % width, at / width);
            (left, top, right, bottom) =
                (left.min(x), top.min(y), right.max(x + 1), bottom.max(y + 1));
            let selected = mask[at * 4 + 3] >= 128;
            matched += usize::from(selected);
            let (mut border, mut keyline) = (false, false);
            for row in y.saturating_sub(1)..=(y + 1).min(height - 1) {
                for col in x.saturating_sub(1)..=(x + 1).min(width - 1) {
                    let index = row * width + col;
                    if open[index] {
                        open[index] = false;
                        queue.push(index);
                    }
                    border |= gray[index] >= 135;
                    keyline |= gray[index] >= 211;
                }
            }
            rim += usize::from(border);
            light += usize::from(keyline);
            outside += usize::from(border && !selected);
            outside_light += usize::from(keyline && !selected);
        }
        let w = right - left;
        let h = bottom - top;
        if queue.len() < 32
            || queue.len() - matched < 16
            || matched * 100 < queue.len() * 28
            || left < 2
            || top < 2
            || right + 2 > width
            || bottom + 2 > height
            || w.min(h) < 6
            || w.max(h) > w.min(h) * 6
            || w.max(h) * 2 > width.min(height)
            || light * 2 < rim
            || outside < 8
            || outside_light * 2 < outside
        {
            continue;
        }
        for &at in &queue {
            mask[at * 4 + 3] = 255;
        }
    }
}

/// Computes an L-inf distance map up to `max_dist` from pixels satisfying `is_seed`.
fn linf_distance(
    width: usize,
    height: usize,
    max_dist: u8,
    is_seed: impl Fn(usize) -> bool,
) -> Vec<u8> {
    let far = max_dist.saturating_add(1);
    let mut dist: Vec<u8> = (0..width * height)
        .map(|i| if is_seed(i) { 0 } else { far })
        .collect();
    for y in 0..height {
        for x in 0..width {
            let i = y * width + x;
            if dist[i] == 0 {
                continue;
            }
            let mut d = dist[i];
            if x > 0 {
                d = d.min(dist[i - 1].saturating_add(1));
            }
            if y > 0 {
                d = d.min(dist[i - width].saturating_add(1));
                if x > 0 {
                    d = d.min(dist[i - width - 1].saturating_add(1));
                }
                if x + 1 < width {
                    d = d.min(dist[i - width + 1].saturating_add(1));
                }
            }
            dist[i] = d.min(far);
        }
    }
    for y in (0..height).rev() {
        for x in (0..width).rev() {
            let i = y * width + x;
            if dist[i] == 0 {
                continue;
            }
            let mut d = dist[i];
            if x + 1 < width {
                d = d.min(dist[i + 1].saturating_add(1));
            }
            if y + 1 < height {
                d = d.min(dist[i + width].saturating_add(1));
                if x > 0 {
                    d = d.min(dist[i + width - 1].saturating_add(1));
                }
                if x + 1 < width {
                    d = d.min(dist[i + width + 1].saturating_add(1));
                }
            }
            dist[i] = d.min(far);
        }
    }
    dist
}

/// Expands seed pixels (`mask[4 * i + 3] >= 128`) tightly by `core`, then follows bright neutral
/// keyline pixels (`>= keyline_cutoff`, plus a 1px `>= fringe_cutoff` edge) up to `halo`,
/// stopping wherever `guard[i]` is set.
pub(crate) fn expand_halo(
    width: usize,
    height: usize,
    rgba: &[u8],
    mask: &mut [u8],
    guard: Option<&[bool]>,
    core: u8,
    halo: u8,
    keyline_cutoff: u8,
    fringe_cutoff: u8,
) {
    let area = width * height;
    if width == 0 || height == 0 || rgba.len() != area * 4 || mask.len() != area * 4 {
        return;
    }
    let core = core.clamp(1, 3);
    let halo = halo.max(core);
    let seed: Vec<bool> = mask.chunks_exact(4).map(|p| p[3] >= 128).collect();
    if !seed.iter().any(|&s| s) {
        return;
    }
    let blocked = |i: usize| -> bool { guard.is_some_and(|g| g[i]) };
    let dist_from_seed = linf_distance(width, height, core, |i| seed[i]);

    let mut active = vec![false; area];
    let mut steps = vec![u8::MAX; area];
    let mut queue = Vec::new();
    for i in 0..area {
        if seed[i] || (dist_from_seed[i] <= core && !blocked(i)) {
            active[i] = true;
            steps[i] = dist_from_seed[i];
            queue.push(i);
        }
    }

    if halo > core {
        let is_keyline = |i: usize| -> bool {
            let p = &rgba[i * 4..i * 4 + 3];
            let min = *p.iter().min().unwrap();
            let max = *p.iter().max().unwrap();
            min >= keyline_cutoff && max - min <= 18
        };
        let mut head = 0;
        while head < queue.len() {
            let at = queue[head];
            head += 1;
            if steps[at] >= halo {
                continue;
            }
            let (x, y) = (at % width, at / width);
            let next_step = steps[at] + 1;
            for yy in y.saturating_sub(1)..=(y + 1).min(height - 1) {
                for xx in x.saturating_sub(1)..=(x + 1).min(width - 1) {
                    let next = yy * width + xx;
                    if !active[next] && !blocked(next) && is_keyline(next) {
                        active[next] = true;
                        steps[next] = next_step;
                        queue.push(next);
                    }
                }
            }
        }
        let snapshot = active.clone();
        for (at, &in_mask) in snapshot.iter().enumerate() {
            if !in_mask || steps[at] <= core || !is_keyline(at) {
                continue;
            }
            let (x, y) = (at % width, at / width);
            for yy in y.saturating_sub(1)..=(y + 1).min(height - 1) {
                for xx in x.saturating_sub(1)..=(x + 1).min(width - 1) {
                    let next = yy * width + xx;
                    if active[next] || blocked(next) {
                        continue;
                    }
                    let min = *rgba[next * 4..next * 4 + 3].iter().min().unwrap();
                    if min >= fringe_cutoff {
                        active[next] = true;
                    }
                }
            }
        }
    }

    for (pixel, &keep) in mask.chunks_exact_mut(4).zip(&active) {
        pixel[3] = if keep { 255 } else { 0 };
    }
}

/// Expands confirmed glyph seeds tightly (`core_radius`), then follows only verified bright
/// keyline halos up to `halo_radius` while stopping at dark connected artwork outside the seeds.
pub(crate) fn tight_scene_mask(
    width: usize,
    height: usize,
    rgba: &[u8],
    mask: &mut [u8],
    core_radius: u8,
    halo_radius: u8,
) {
    let area = width * height;
    if width == 0 || height == 0 || rgba.len() != area * 4 || mask.len() != area * 4 {
        return;
    }
    let core = core_radius.clamp(1, 3);
    let halo = halo_radius.clamp(core, 9);
    let seed: Vec<bool> = mask.chunks_exact(4).map(|p| p[3] >= 128).collect();
    if !seed.iter().any(|&s| s) {
        return;
    }
    let dist_from_seed = linf_distance(width, height, core, |i| seed[i]);

    // Identify dark neutral strokes connected strictly outside the seed + core rim so halo
    // expansion never climbs over adjacent panel lines, hair, desks, or speedlines.
    let dark_neutral = |i: usize| -> bool {
        let p = &rgba[i * 4..i * 4 + 3];
        let max = *p.iter().max().unwrap();
        let min = *p.iter().min().unwrap();
        max < 145 && max - min < 22
    };
    let mut visited = vec![false; area];
    let mut outside_art = vec![false; area];
    let mut component = Vec::new();
    for start in 0..area {
        if visited[start] || !dark_neutral(start) {
            continue;
        }
        visited[start] = true;
        component.clear();
        component.push(start);
        let mut touches_seed = false;
        let mut reaches_outside = false;
        let mut head = 0;
        while head < component.len() {
            let at = component[head];
            head += 1;
            let (x, y) = (at % width, at / width);
            if seed[at] {
                touches_seed = true;
            } else if dist_from_seed[at] > core
                || x == 0
                || y == 0
                || x + 1 == width
                || y + 1 == height
            {
                reaches_outside = true;
            }
            for yy in y.saturating_sub(1)..=(y + 1).min(height - 1) {
                for xx in x.saturating_sub(1)..=(x + 1).min(width - 1) {
                    let next = yy * width + xx;
                    if !visited[next] && dark_neutral(next) {
                        visited[next] = true;
                        component.push(next);
                    }
                }
            }
        }
        if reaches_outside {
            for &at in &component {
                if !seed[at] && (!touches_seed || dist_from_seed[at] > core) {
                    outside_art[at] = true;
                }
            }
        }
    }

    expand_halo(
        width,
        height,
        rgba,
        mask,
        Some(&outside_art),
        core,
        halo,
        210,
        165,
    );
    protect(width, height, rgba, mask);
}

/// Refines a coarse binary mask at native page resolution by carving out dark artwork strokes
/// that originate strictly outside the mask and intrude into the mask's outer fringe.
pub(crate) fn tighten_mask_on_page(
    width: usize,
    height: usize,
    rgba: &[u8],
    mask: &mut [u8],
    core_radius: u8,
) -> bool {
    let area = width * height;
    if width < 3 || height < 3 || rgba.len() != area * 4 || mask.len() != area * 4 {
        return false;
    }
    let core = core_radius.clamp(1, 4);
    let initial: Vec<bool> = mask.chunks_exact(4).map(|p| p[3] >= 128).collect();
    let total_masked = initial.iter().filter(|&&v| v).count();
    if total_masked == 0 {
        return false;
    }

    let dist_in = linf_distance(width, height, core + 2, |i| !initial[i]);
    let dist_out = linf_distance(width, height, 4, |i| initial[i]);
    let is_dark = |i: usize| -> bool { rgba[i * 4..i * 4 + 3].iter().all(|&v| v < 145) };

    let mut visited = vec![false; area];
    let mut carve = vec![false; area];
    let mut component = Vec::new();
    let mut outside_pixels = Vec::new();
    for start in 0..area {
        if visited[start] || !is_dark(start) {
            continue;
        }
        visited[start] = true;
        component.clear();
        outside_pixels.clear();
        component.push(start);
        let mut far_outside = 0usize;
        let mut touches_border_outside = false;
        let mut head = 0;
        while head < component.len() {
            let at = component[head];
            head += 1;
            let (x, y) = (at % width, at / width);
            if !initial[at] {
                outside_pixels.push(at);
                if dist_out[at] >= 3 {
                    far_outside += 1;
                }
                if x == 0 || y == 0 || x + 1 == width || y + 1 == height {
                    touches_border_outside = true;
                }
            }
            for yy in y.saturating_sub(1)..=(y + 1).min(height - 1) {
                for xx in x.saturating_sub(1)..=(x + 1).min(width - 1) {
                    let next = yy * width + xx;
                    if !visited[next] && is_dark(next) {
                        visited[next] = true;
                        component.push(next);
                    }
                }
            }
        }
        let inside_count = component.len() - outside_pixels.len();
        if outside_pixels.len() <= inside_count || (!touches_border_outside && far_outside < 5) {
            continue;
        }
        for &at in &component {
            if initial[at] && dist_in[at] <= core + 1 {
                carve[at] = true;
            }
        }
    }

    // Also trim 1px anti-aliased dark fringe adjacent to carved outside artwork.
    let base_carve = carve.clone();
    for (at, &is_carved) in base_carve.iter().enumerate() {
        if !is_carved {
            continue;
        }
        let (x, y) = (at % width, at / width);
        for yy in y.saturating_sub(1)..=(y + 1).min(height - 1) {
            for xx in x.saturating_sub(1)..=(x + 1).min(width - 1) {
                let next = yy * width + xx;
                if initial[next]
                    && !carve[next]
                    && dist_in[next] <= core
                    && rgba[next * 4..next * 4 + 3].iter().all(|&v| v < 195)
                {
                    carve[next] = true;
                }
            }
        }
    }

    let carved_count = carve.iter().filter(|&&v| v).count();
    if carved_count == 0 || carved_count * 100 > total_masked * 55 {
        return false;
    }
    for (pixel, (&keep, &remove)) in mask.chunks_exact_mut(4).zip(initial.iter().zip(&carve)) {
        pixel[3] = if keep && !remove { 255 } else { 0 };
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn isolated_coloured_art_is_kept_and_coloured_text_outlines_are_not() {
        let (width, height) = (48, 24);
        let mut rgba = vec![255; width * height * 4];
        let mut mask = vec![255; width * height * 4];
        for y in 5..15 {
            for x in 5..17 {
                rgba[4 * (y * width + x)..][..3].fill(0);
            }
            for x in [17, 35] {
                rgba[4 * (y * width + x)..][..3].copy_from_slice(&[30, 50, 160]);
            }
        }
        assert!(protect(width, height, &rgba, &mut mask));
        let alpha = |x: usize| mask[4 * (10 * width + x) + 3];
        assert_eq!([alpha(35), alpha(17), alpha(16)], [0, 255, 255]);
    }

    #[test]
    fn outline_grows_by_the_radius_and_no_further() {
        let (width, height) = (23, 13);
        let mut mask = vec![0; width * height * 4];
        for y in 3..10 {
            mask[4 * y * width + 3] = 255;
        }
        include_outline(width, height, &mut mask, 4);
        let alpha = |x: usize, y: usize| mask[4 * (y * width + x) + 3];
        assert_eq!(alpha(3, 6), 255);
        assert_eq!(alpha(4, 6), 255);
        assert_eq!(alpha(5, 6), 0);
        assert_eq!(alpha(8, 6), 0);
        assert_eq!(alpha(width - 1, 5), 0);
    }
}
