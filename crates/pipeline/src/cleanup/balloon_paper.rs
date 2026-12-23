//! Text in a balloon on plain paper: the paper is painted over it. A repair
//! model is only needed where the mask meets the drawing, and in a small
//! balloon it is likely to draw specks where the letters were.
//!
//! The same holds for a line printed on the margin of a page, where the model
//! also goes on with a frame or a label that stands beside it.

use super::luma;
use crate::components::{parts, spread};

/// Darkest paper that is painted.
const PAPER: f64 = 225.0;
/// Darker than this belongs to a drawn line.
const LINE: f64 = 160.0;
/// Shortest run of dark pixels that is a line and not a dot of a tone.
const LINE_PIXELS: usize = 24;
/// Darker than this is drawn. Thin lines are grey, but the paper between them and the letters
/// has to keep them apart.
const DRAWN: f64 = 192.0;
/// Fewer pixels than this are a speck of a compressed picture.
const SPECK: usize = 6;
/// A line that ends this far from the letters does not go on under them.
const FREE: f32 = 8.0;
/// Shortest side of something light, such as a coloured label, that ends at the letters.
const SIDE: usize = 8;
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

/// Paper for all of the masked text outside any balloon. Small notes have a wide mask that takes
/// in the edge of a balloon or a line of the drawing. What passes the letters without touching
/// them is there to be seen, so the layer holds the page's own pixels. `None` when something
/// touches the letters or ends at them, since it may go on under them, and off plain paper.
pub fn paint_open(page: &[u8], mask: &[u8], width: usize, height: usize) -> Option<Vec<u8>> {
    let total = width * height;
    if total == 0 || page.len() != total * 4 || mask.len() != total * 4 {
        return None;
    }
    let field = |set: &dyn Fn(usize) -> bool| -> Vec<f32> {
        let start = (0..total).map(|i| if set(i) { 0.0 } else { f32::INFINITY });
        spread(start.collect(), width, height)
    };
    let masked: Vec<bool> = mask.as_chunks::<4>().0.iter().map(|p| p[3] >= 16).collect();
    let light: Vec<f64> = (0..total).map(|i| luma(page, i * 4)).collect();
    let off = field(&|i| masked[i]);
    let near: Vec<bool> = off.iter().map(|&d| d <= RING as f32 + 0.5).collect();
    let depth = field(&|i| !masked[i]);
    let drawn: Vec<bool> = light.iter().map(|&light| light < DRAWN).collect();
    let mut line = vec![false; total];
    for part in parts(&drawn, width, height, true) {
        if part.len() < SPECK || part.iter().all(|&i| masked[i]) {
            continue;
        }
        if part.iter().any(|&i| depth[i] > DEPTH as f32) {
            return None;
        }
        part.into_iter().for_each(|i| line[i] = true);
    }
    let close: Vec<bool> = (0..total).map(|i| line[i] && near[i]).collect();
    let away: Vec<bool> = (0..total).map(|i| line[i] && !near[i]).collect();
    // One line may end by itself, if it does so away from the letters. Where paper shows between
    // a line and the mask, it is not hidden.
    let letters = field(&|i| drawn[i] && !line[i]);
    let ends = parts(&close, width, height, true)
        .into_iter()
        .filter(|part| part.iter().any(|&i| off[i] <= EDGE as f32))
        .filter(|part| !passes(part, &away, width, height) && !beside(part, &light, width))
        .map(|part| part.iter().all(|&i| letters[i] >= FREE));
    if !matches!(ends.collect::<Vec<bool>>()[..], [] | [true]) {
        return None;
    }
    let edge = field(&|i| line[i]);
    let ring = (0..total).filter(|&i| near[i] && !masked[i]);
    let open: Vec<usize> = ring.clone().filter(|&i| edge[i] > EDGE as f32).collect();
    let paper: Vec<usize> = (open.iter().copied())
        .filter(|&i| light[i] >= PAPER)
        .collect();
    let ring_count = ring.clone().count();
    if paper.is_empty() || paper.len() * 100 < open.len() * 96 || paper.len() * 8 < ring_count {
        return None;
    }
    // Lines too faint to be followed.
    let mut faint = vec![false; total];
    open.iter().for_each(|&i| faint[i] = light[i] < PAPER);
    if (parts(&faint, width, height, true).iter()).any(|part| part.len() >= SPECK) {
        return None;
    }
    // A thin glyph mask can cut only shallowly into a broad dark field. That
    // does not make the field a passing line: excluding it from the sample can
    // leave only a nearby balloon's paper and copy the keyline back unchanged.
    // Measure the dark run's own thickness using only pixels outside the mask.
    let dark = |i: usize| line[i] && !masked[i] && light[i] < LINE;
    if ring.clone().filter(|&i| dark(i)).count() > ring_count / 2 {
        let half_width = RING + EDGE;
        let thickness = field(&|i| !dark(i));
        let from_field = field(&|i| thickness[i] > half_width as f32);
        let reach = (half_width + RING) as f32;
        if ring.filter(|&i| dark(i) && from_field[i] <= reach).count() > ring_count / 2 {
            return None;
        }
    }
    let colour: [u8; 3] = std::array::from_fn(|channel| {
        let mut values: Vec<u8> = paper.iter().map(|&i| page[i * 4 + channel]).collect();
        values.sort_unstable();
        values[values.len() / 2]
    });
    let mut out = vec![0; total * 4];
    for i in (0..total).filter(|&i| masked[i]) {
        let own = line[i] || edge[i] <= EDGE as f32 && !drawn[i];
        let from = if own { &page[i * 4..][..3] } else { &colour };
        out[i * 4..][..3].copy_from_slice(from);
        out[i * 4 + 3] = 255;
    }
    Some(out)
}

/// Whether a line leaves the surroundings of the mask at two places or more.
fn passes(part: &[usize], away: &[bool], width: usize, height: usize) -> bool {
    let mut next = vec![false; away.len()];
    for &i in part {
        let (x, y) = (i % width, i / width);
        for yy in y.saturating_sub(1)..=(y + 1).min(height - 1) {
            for xx in x.saturating_sub(1)..=(x + 1).min(width - 1) {
                next[yy * width + xx] = away[yy * width + xx];
            }
        }
    }
    parts(&next, width, height, true).len() >= 2
}

/// Whether a line, such as a panel frame, lies along the mask, or something solid ends at it with
/// a whole side, such as a label.
fn beside(part: &[usize], light: &[f64], width: usize) -> bool {
    let extent = |at: fn(usize, usize) -> usize| {
        let at = part.iter().map(|&i| at(i, width));
        at.clone().max().unwrap_or(0) - at.min().unwrap_or(0) + 1
    };
    let (wide, high) = (extent(|i, w| i % w), extent(|i, w| i / w));
    let (long, short) = (wide.max(high), wide.min(high));
    if part.iter().filter(|&&i| light[i] < LINE).count() * 2 > part.len() {
        long >= LINE_PIXELS && short <= RING + EDGE
    } else {
        long >= SIDE && part.len() >= long * RING
    }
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

    /// A line of text on the margin of a page, 100 px wide, that reaches the end of a label.
    /// `line` is drawn around it with a shade.
    fn margin(shade: u8, line: impl Fn(usize, usize) -> bool) -> Option<Vec<u8>> {
        const W: usize = 160;
        let (mut page, mut mask) = (Vec::new(), Vec::new());
        for (y, x) in (0..H).flat_map(|y| (0..W).map(move |x| (y, x))) {
            let on = (16..116).contains(&x) && (16..44).contains(&y);
            let letter = (20..108).contains(&x) && x % 8 < 4 && (20..40).contains(&y);
            page.extend(match (x, y) {
                _ if letter => [20, 20, 20, 255],
                _ if line(x, y) => [shade, shade, shade, 255],
                (114..150, 24..32) => [255, 144, 18, 255],
                _ => [255; 4],
            });
            mask.extend([255, 255, 255, if on { 255 } else { 0 }]);
        }
        paint_open(&page, &mask, W, H)
    }

    #[test]
    fn text_on_the_margin_is_painted_with_paper_beside_a_frame_and_a_label() {
        let frame = |x: usize, y: usize| x < 50 && (9..15).contains(&y);
        for layer in [margin(0, |_, _| false), margin(20, frame)] {
            let layer = layer.expect("nothing is left to repair");
            // The label keeps the end that the mask overlaps.
            for (i, pixel) in layer.as_chunks::<4>().0.iter().enumerate() {
                let label = (114..116).contains(&(i % 160)) && (24..32).contains(&(i / 160));
                let colour = if label { [255, 144, 18] } else { [255; 3] };
                assert!(pixel[3] == 0 || pixel[..3] == colour, "{i}");
            }
        }
    }

    #[test]
    fn a_line_that_passes_text_outside_a_balloon_stays() {
        // The edge of a balloon, bent into the mask and out again.
        for shade in [20, 170] {
            let edge = |x: usize, y: usize| y.abs_diff(18 - x.abs_diff(66) / 6) < 1 && x < 110;
            let layer = margin(shade, edge).expect("nothing is left to repair");
            for x in 61..72 {
                assert_eq!(layer[(18 * 160 + x) * 4], shade);
                assert_eq!(layer[(22 * 160 + x) * 4], 255);
            }
        }
    }

    #[test]
    fn a_line_that_runs_under_text_outside_a_balloon_is_left_to_the_repair_model() {
        for shade in [20, 200] {
            // It stops at the white rim of the letters on both sides, or ends behind them.
            let upright = |x: usize| (60..62).contains(&x);
            assert_eq!(margin(shade, |x, y| upright(x) && y < 16), None);
            let through = |x, y| upright(x) && !(16..44).contains(&y);
            assert_eq!(margin(shade, through), None);
            // It dips under the letters and comes out again on the same side.
            let bow = |x: usize, y: usize| y < 16 && y + x.abs_diff(66) / 3 == 18;
            assert_eq!(margin(shade, bow), None);
        }
        // Lines that end or turn before they reach it.
        let short = |x: usize, y: usize| y < 13 && [40, 41, 60, 61, 80, 81].contains(&x);
        assert!(margin(20, short).is_some());
        // One line that ends by itself, away from the letters, does not matter; two may be one.
        let end = |y: usize| (40..42).contains(&y);
        assert!(margin(20, |x, y| x >= 116 && end(y)).is_some());
        assert_eq!(margin(20, |x, y| x >= 116 && (end(y) || end(y + 22))), None);
        // It goes on between the letters.
        assert_eq!(margin(20, |x, y| (36..40).contains(&x) && y < 30), None);
    }

    #[test]
    fn outlined_glyph_over_a_dark_field_is_not_painted_with_the_balloon_paper() {
        const W: usize = 64;
        const H: usize = 88;
        // Two narrow, white-edged marks over a dark drawing beside a white balloon.
        let marks: [&[[f64; 2]]; 2] = [
            &[[24., 18.], [25., 28.], [30., 33.], [39., 27.]],
            &[
                [26., 42.],
                [36., 44.],
                [29., 47.],
                [36., 49.],
                [32., 56.],
                [25., 63.],
            ],
        ];
        let mut page = Vec::new();
        let mut mask = Vec::new();
        for y in 0..H {
            for x in 0..W {
                let distance = marks.iter().flat_map(|mark| mark.windows(2)).fold(
                    f64::INFINITY,
                    |best, pair| {
                        let [x0, y0] = pair[0];
                        let [x1, y1] = pair[1];
                        let (dx, dy) = (x1 - x0, y1 - y0);
                        let (x, y) = (x as f64 - x0, y as f64 - y0);
                        let along = ((x * dx + y * dy) / (dx * dx + dy * dy)).clamp(0., 1.);
                        best.min((x - along * dx).powi(2) + (y - along * dy).powi(2))
                    },
                );
                let edge = 36 + y.abs_diff(34).pow(2) / 450;
                let shade = if distance <= 1. {
                    18
                } else if distance <= 4. {
                    250
                } else if x < edge {
                    24
                } else {
                    252
                };
                page.extend([shade, shade, shade, 255]);
                mask.extend([255, 255, 255, if distance <= 6.25 { 255 } else { 0 }]);
            }
        }
        assert!(paint_open(&page, &mask, W, H).is_none());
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
