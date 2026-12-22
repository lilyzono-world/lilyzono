//! Connected pixels, and distances to them.

/// Lowers every value to that of a neighbour plus the way from there.
pub(crate) fn spread(mut field: Vec<f32>, w: usize, h: usize) -> Vec<f32> {
    const SLANT: f32 = std::f32::consts::SQRT_2;
    let step = |field: &mut [f32], x: usize, y: usize, back: bool| {
        let mut best = field[y * w + x];
        let sides: [(isize, isize, f32); 4] =
            [(-1, 0, 1.0), (0, -1, 1.0), (-1, -1, SLANT), (1, -1, SLANT)];
        for (dx, dy, way) in sides {
            let (dx, dy) = if back { (-dx, -dy) } else { (dx, dy) };
            let (nx, ny) = (x.wrapping_add_signed(dx), y.wrapping_add_signed(dy));
            if nx < w && ny < h {
                best = best.min(field[ny * w + nx] + way);
            }
        }
        field[y * w + x] = best;
    };
    for y in 0..h {
        for x in 0..w {
            step(&mut field, x, y, false);
        }
    }
    for y in (0..h).rev() {
        for x in (0..w).rev() {
            step(&mut field, x, y, true);
        }
    }
    field
}

/// Pixels of `set` that hang together, each part as a list.
pub(crate) fn parts(set: &[bool], w: usize, h: usize, corners: bool) -> Vec<Vec<usize>> {
    let mut seen = vec![false; set.len()];
    let mut found = Vec::new();
    for start in 0..set.len() {
        if !set[start] || seen[start] {
            continue;
        }
        seen[start] = true;
        let mut part = vec![start];
        let mut next = 0;
        while next < part.len() {
            let (x, y) = (part[next] % w, part[next] / w);
            next += 1;
            for dy in -1isize..=1 {
                for dx in -1isize..=1 {
                    if (dx == 0) == (dy == 0) && (!corners || dx == 0) {
                        continue;
                    }
                    let (nx, ny) = (x.wrapping_add_signed(dx), y.wrapping_add_signed(dy));
                    if nx < w && ny < h && set[ny * w + nx] && !seen[ny * w + nx] {
                        seen[ny * w + nx] = true;
                        part.push(ny * w + nx);
                    }
                }
            }
        }
        found.push(part);
    }
    found
}
