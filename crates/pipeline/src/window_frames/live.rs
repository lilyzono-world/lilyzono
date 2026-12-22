//! Conservative reuse for a live reading preview, never for an exported page.

fn valid(data: &[u8], w: usize, h: usize) -> bool {
    w != 0 && h != 0 && w.checked_mul(h).and_then(|n| n.checked_mul(4)) == Some(data.len())
}

/// Previous row `d` is now at the top. Reject uncertain shifts: an overlay
/// aligned to the wrong speech bubble is worse than another OCR pass.
pub fn displacement(old: &[u8], new: &[u8], w: usize, h: usize) -> Option<i32> {
    if !valid(old, w, h) || old.len() != new.len() || w < 48 || !(96..=16384).contains(&h) {
        return None;
    }
    if old == new {
        return Some(0);
    }
    // Use sampled rows to rule out most offsets before verifying the full
    // overlap. Restrict reuse to at least one third of the window.
    let sample = |data: &[u8]| {
        data.chunks_exact(w * 4)
            .map(|row| {
                let mut hash = 0u32;
                let mut range = (255, 0);
                for x in (w / 32..w - w / 32).step_by(w / 32) {
                    let green = row[4 * x + 1];
                    range = (range.0.min(green), range.1.max(green));
                    hash = hash.wrapping_mul(16777619) ^ u32::from(green);
                }
                (hash, range.1 - range.0 > 32)
            })
            .collect::<Vec<_>>()
    };
    let (a, b) = (sample(old), sample(new));
    let limit = (h * 2 / 3) as i32;
    let mut matched = None;
    for d in -limit..=limit {
        let (start, dest) = (d.max(0) as usize, (-d).max(0) as usize);
        let len = h - start - dest;
        let mut detail = 0;
        let agree = (0..len).step_by((len / 80).max(1)).all(|i| {
            detail += usize::from(a[start + i].1);
            a[start + i].0 == b[dest + i].0
        });
        if !agree || detail < 5 {
            continue;
        }
        let rows = |y| y * (4 * w)..(y + len) * (4 * w);
        if old[rows(start)] == new[rows(dest)] {
            if matched.is_some() {
                return None;
            }
            matched = Some(d);
        }
    }
    matched
}

/// Paint only the selected text box. Sample the surrounding ring, not the
/// lettering itself. Medians resist isolated ink and panel lines.
pub fn paper(source: &[u8], overlay: &mut [u8], w: usize, h: usize, bounds: [usize; 4]) -> bool {
    let [l, t, r, b] = bounds;
    if !valid(source, w, h) || source.len() != overlay.len() || l >= r || t >= b || r > w || b > h {
        return false;
    }
    let mut counts = [[0usize; 256]; 3];
    let mut n = 0;
    for y in t.saturating_sub(2)..(b + 2).min(h) {
        let outer = y < t || y >= b;
        for x in l.saturating_sub(2)..(r + 2).min(w) {
            if !outer && (l..r).contains(&x) {
                continue;
            }
            let i = (y * w + x) * 4;
            for c in 0..3 {
                counts[c][source[i + c] as usize] += 1;
            }
            n += 1;
        }
    }
    if n == 0 {
        return false;
    }
    let [red, green, blue] = counts.map(|hist| {
        let mut total = 0;
        hist.iter()
            .position(|v| {
                total += v;
                total > n / 2
            })
            .unwrap_or(0) as u8
    });
    for y in t..b {
        for px in overlay[(y * w + l) * 4..(y * w + r) * 4]
            .as_chunks_mut::<4>()
            .0
        {
            px.copy_from_slice(&[red, green, blue, 255]);
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reuse_requires_an_unambiguous_pixel_match_in_both_directions() {
        let row = 80 * 4;
        let mut data = vec![0u8; 200 * row];
        for (i, pixel) in data.as_chunks_mut::<4>().0.iter_mut().enumerate() {
            pixel[1] = ((i % 80) * 7 + i / 80) as u8;
        }
        let a = &data[..160 * row];
        let b = &data[40 * row..];
        assert_eq!(displacement(a, b, 80, 160), Some(40));
        assert_eq!(displacement(b, a, 80, 160), Some(-40));
        assert_eq!(displacement(a, a, 80, 160), Some(0));
        let mut edited = b.to_vec();
        edited[50 * row + 4] ^= 1;
        assert_eq!(displacement(a, &edited, 80, 160), None);
        let repeated = data[..row * 7].repeat(24);
        assert_eq!(
            displacement(&repeated[..160 * row], &repeated[row * 8..], 80, 160),
            None
        );
        assert_eq!(displacement(a, b, 0, 160), None);
    }
    #[test]
    fn fast_paper_preserves_unselected_pixels_and_samples_colour() {
        let mut src = [244, 180, 120, 255].repeat(100);
        src[4 * 44..4 * 46].fill(0);
        let mut layer = vec![0; 400];
        assert!(paper(&src, &mut layer, 10, 10, [3, 3, 7, 7]));
        assert_eq!(&layer[4 * 44..4 * 45], &[244, 180, 120, 255]);
        assert_eq!(
            layer
                .as_chunks::<4>()
                .0
                .iter()
                .filter(|p| p[3] != 0)
                .count(),
            16
        );
        assert!(!paper(&src, &mut layer, 10, 10, [0, 0, 11, 10]));
    }
}
