//! Text in a balloon on plain paper: the paper is painted over it. A repair
//! model is only needed where the mask meets the drawing, and in a small
//! balloon it is likely to draw specks where the letters were.

use super::luma;

/// Darkest paper that is painted.
const PAPER: f64 = 225.0;
/// Darker than this belongs to a drawn line.
const LINE: f64 = 160.0;
/// Shortest run of dark pixels that is a line and not a dot of a tone.
const LINE_PIXELS: usize = 24;
/// Pixels beside a line that belong to its soft edge.
const EDGE: usize = 2;
/// A line that goes further into the mask than this is joined to the letters
/// or crosses them, and is left to the repair model.
const DEPTH: usize = 8;
/// Pixels beside such a line that are left to the model with it.
const KEEP: usize = 3;
/// Pixels around the mask that show what it lies on.
const RING: usize = 3;

/// Paper for the masked text of one balloon, as an RGBA layer. Where the mask
/// overlaps the balloon's outline, the layer holds the page's own pixels. It is
/// clear where a line has to be repaired and where there is no paper. `page` and `mask` are RGBA crops with room around the mask. `None`
/// when nothing can be painted.
pub fn paint(page: &[u8], mask: &[u8], width: usize, height: usize) -> Option<Vec<u8>> {
    let total = width * height;
    if total == 0 || page.len() != total * 4 || mask.len() != total * 4 {
        return None;
    }
    let masked: Vec<bool> = mask.as_chunks::<4>().0.iter().map(|p| p[3] >= 16).collect();
    let light: Vec<f64> = (0..total).map(|i| luma(page, i * 4)).collect();
    let around = |i: usize| {
        let (x, y) = (i % width, i / width);
        (y.saturating_sub(1)..=(y + 1).min(height - 1)).flat_map(move |yy| {
            (x.saturating_sub(1)..=(x + 1).min(width - 1)).map(move |xx| yy * width + xx)
        })
    };
    // Connected pixels for which `on` holds, from `start`.
    let flood = |start: usize, seen: &mut [bool], on: &dyn Fn(usize) -> bool| {
        let mut found = vec![start];
        seen[start] = true;
        let mut next = 0;
        while next < found.len() {
            for n in around(found[next]) {
                if !seen[n] && on(n) {
                    seen[n] = true;
                    found.push(n);
                }
            }
            next += 1;
        }
        found
    };
    let grow = |mut area: Vec<bool>, steps: usize| {
        for _ in 0..steps {
            area = (0..total)
                .map(|i| area[i] || around(i).any(|n| area[n]))
                .collect();
        }
        area
    };
    // Drawn lines, followed into the mask. Letters do not reach outside it.
    let shallow = grow(masked.iter().map(|&masked| !masked).collect(), DEPTH);
    let mut line = vec![false; total];
    let mut broken = vec![false; total];
    let mut seen = vec![false; total];
    for i in 0..total {
        if seen[i] || masked[i] || light[i] >= LINE {
            continue;
        }
        let found = flood(i, &mut seen, &|n| light[n] < LINE);
        if found.len() >= LINE_PIXELS {
            let deep = found.iter().any(|&n| !shallow[n]);
            for n in found {
                line[n] = true;
                broken[n] = deep && masked[n];
            }
        }
    }
    let beside = grow(line, EDGE);
    let broken = grow(broken, KEEP);
    let mut out = vec![0; total * 4];
    let mut painted = false;
    let mut seen = vec![false; total];
    for i in 0..total {
        if seen[i] || !masked[i] {
            continue;
        }
        let part = flood(i, &mut seen, &|n| masked[n]);
        let mut own = vec![false; total];
        for &n in &part {
            own[n] = true;
        }
        let ring: Vec<usize> = grow(own, RING)
            .iter()
            .enumerate()
            .filter(|&(n, &near)| near && !masked[n])
            .map(|(n, _)| n)
            .collect();
        let paper: Vec<usize> = ring
            .iter()
            .copied()
            .filter(|&n| light[n] >= PAPER && !beside[n])
            .collect();
        let open = ring.iter().filter(|&&n| !beside[n]).count();
        if paper.is_empty() || paper.len() * 100 < open * 96 || paper.len() * 8 < ring.len() {
            continue;
        }
        let colour: [u8; 3] = std::array::from_fn(|channel| {
            let mut values: Vec<u8> = paper.iter().map(|&n| page[n * 4 + channel]).collect();
            values.sort_unstable();
            values[values.len() / 2]
        });
        for n in part {
            if broken[n] {
                continue;
            }
            let from = if beside[n] {
                &page[n * 4..][..3]
            } else {
                &colour
            };
            out[n * 4..][..3].copy_from_slice(from);
            out[n * 4 + 3] = 255;
            painted = true;
        }
    }
    painted.then_some(out)
}

/// Whether `layer` covers every masked pixel, so nothing is left to repair.
pub fn covers(layer: &[u8], mask: &[u8]) -> bool {
    layer.len() == mask.len()
        && layer
            .as_chunks::<4>()
            .0
            .iter()
            .zip(mask.as_chunks::<4>().0)
            .all(|(layer, mask)| mask[3] < 16 || layer[3] == 255)
}

#[cfg(test)]
mod tests {
    use super::*;

    const W: usize = 60;
    const H: usize = 60;

    /// Paper with a 2 px outline around 10..50, `outside` beyond it, and a
    /// letter in the middle; the mask covers `masked`.
    fn balloon(outside: impl Fn(usize, usize) -> u8, masked: [usize; 4]) -> (Vec<u8>, Vec<u8>) {
        let (mut page, mut mask) = (Vec::new(), Vec::new());
        for y in 0..H {
            for x in 0..W {
                let inside = (12..48).contains(&x) && (12..48).contains(&y);
                let edge = (10..50).contains(&x) && (10..50).contains(&y);
                let letter = (28..32).contains(&x) && (20..40).contains(&y);
                let v = match (inside, edge) {
                    (true, _) if letter => 10,
                    (true, _) => 252,
                    (_, true) => 20,
                    _ => outside(x, y),
                };
                page.extend([v, v, v, 255]);
                let [left, top, right, bottom] = masked;
                let on = (left..right).contains(&x) && (top..bottom).contains(&y);
                mask.extend([255, 255, 255, if on { 255 } else { 0 }]);
            }
        }
        (page, mask)
    }

    #[test]
    fn the_letter_is_painted_with_paper() {
        let (page, mask) = balloon(|_, _| 120, [22, 16, 38, 44]);
        let out = paint(&page, &mask, W, H).unwrap();
        for (i, (out, mask)) in out.chunks(4).zip(mask.chunks(4)).enumerate() {
            assert_eq!(out[3], mask[3], "{i}");
            assert!(out[3] == 0 || out[..3] == [252; 3]);
        }
        assert!(covers(&out, &mask));
    }

    #[test]
    fn the_outline_is_kept() {
        // The mask runs over the outline on the right.
        let (page, mask) = balloon(|_, _| 120, [22, 16, 52, 44]);
        let out = paint(&page, &mask, W, H).unwrap();
        assert!(covers(&out, &mask));
        let at = |x: usize, y: usize| out[(y * W + x) * 4];
        assert_eq!(at(30, 30), 252);
        assert_eq!([at(48, 30), at(49, 30), at(50, 30)], [20, 20, 120]);
    }

    #[test]
    fn a_letter_joined_to_the_outline_is_left_to_the_repair_model() {
        let (mut page, mask) = balloon(|_, _| 120, [22, 16, 52, 44]);
        for x in 32..48 {
            page[(30 * W + x) * 4..][..3].fill(10);
        }
        let out = paint(&page, &mask, W, H).unwrap();
        let alpha = |x: usize, y: usize| out[(y * W + x) * 4 + 3];
        assert!(!covers(&out, &mask));
        assert_eq!([alpha(40, 30), alpha(30, 30), alpha(49, 20)], [0; 3]);
        assert_eq!(alpha(24, 40), 255);
    }

    #[test]
    fn tone_is_not_paper() {
        // Dots of a tone outside the balloon, and a mask lying on them.
        let dots = |x: usize, y: usize| if x % 4 < 2 && y % 4 < 2 { 60 } else { 255 };
        let (page, mask) = balloon(dots, [1, 1, 7, 50]);
        assert_eq!(paint(&page, &mask, W, H), None);
        assert_eq!(paint(&page, &mask[4..], W, H), None);
    }
}
