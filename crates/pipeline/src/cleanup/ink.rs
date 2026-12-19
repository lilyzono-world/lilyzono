//! Brings what LaMa draws to the ink and paper of the page around it.
//!
//! LaMa draws in neutral grey, down to pure black, and shades a solid black
//! background. Scanned pages have a tinted ink that is lighter than black, so
//! a patch shows as a grey or dark mark with a rim. Three steps, on masked
//! pixels only: grey levels take the colour and range they have on the page,
//! the tone follows the even parts of the page at the mask's edge, and solid
//! ink goes on under the text until something lighter is drawn.

use super::luma;

/// Pixels compared on either side of the mask's edge.
const REACH: usize = 4;
/// Averaging that makes a screen of dots count as an even tone.
const SCREEN: usize = 2;
/// Fewest pixels on a side for a comparison.
const SIDE_PIXELS: f64 = 12.0;
/// Uneven beyond this, the edge runs through a drawing and says nothing about tone.
const EVEN_PAGE: f64 = 9.0;
const EVEN_PATCH: f64 = 14.0;
/// A larger difference is another object, not another tone.
const MAX_SHIFT: f64 = 40.0;
/// Pixels over which a correction at the edge fades inside the mask.
const FADE: f64 = 30.0;
const ROUNDS: usize = 200;
/// Mean distance from the grey ramp above which a page is in colour.
const COLOURED: f64 = 6.0;
/// A window with a smaller range does not show both the page's ink and paper.
const ONE_TONE: f64 = 60.0;
/// Lightest solid ink, and how even it is without averaging.
const SOLID_INK: usize = 48;
const SOLID_EVEN: f64 = 4.0;
/// Up to the first level, what joins solid ink is LaMa's shading of it; from the
/// second, it is a drawing.
const SHADING: f64 = 60.0;
const DRAWING: f64 = 110.0;
/// About this much lighter than ink, the page has a tone of its own. A quarter
/// of it is within what solid ink varies by.
const TONED: f64 = 12.0;

/// Sums over the (2r + 1)² square around each pixel.
fn sums(values: &[f64], width: usize, height: usize, r: usize) -> Vec<f64> {
    let mut rows = vec![0.0; values.len()];
    for (from, to) in values.chunks(width).zip(rows.chunks_mut(width)) {
        let mut sum: f64 = from[..r.min(width)].iter().sum();
        for x in 0..width {
            if x + r < width {
                sum += from[x + r];
            }
            if x > r {
                sum -= from[x - r - 1];
            }
            to[x] = sum;
        }
    }
    let mut out = vec![0.0; values.len()];
    let mut sum = vec![0.0; width];
    for row in rows.chunks(width).take(r) {
        sum.iter_mut().zip(row).for_each(|(sum, v)| *sum += v);
    }
    for y in 0..height {
        if y + r < height {
            let row = &rows[(y + r) * width..][..width];
            sum.iter_mut().zip(row).for_each(|(sum, v)| *sum += v);
        }
        if y > r {
            let row = &rows[(y - r - 1) * width..][..width];
            sum.iter_mut().zip(row).for_each(|(sum, v)| *sum -= v);
        }
        out[y * width..][..width].copy_from_slice(&sum);
    }
    out
}

/// Mean, unevenness and number of the pixels `on` around each pixel, with
/// `screen` pixels averaged before the unevenness is taken.
struct Around {
    mean: Vec<f64>,
    uneven: Vec<f64>,
    count: Vec<f64>,
}

impl Around {
    fn new(light: &[f64], on: &[f64], width: usize, height: usize, screen: usize) -> Self {
        let only = |values: &[f64]| -> Vec<f64> {
            values
                .iter()
                .zip(on)
                .map(|(value, on)| value * on)
                .collect()
        };
        let divide = |sums: Vec<f64>, counts: &[f64]| -> Vec<f64> {
            sums.iter()
                .zip(counts)
                .map(|(sum, count)| sum / count.max(1.0))
                .collect()
        };
        let smooth = divide(
            sums(&only(light), width, height, screen),
            &sums(on, width, height, screen),
        );
        let count = sums(on, width, height, REACH);
        let squares: Vec<f64> = smooth.iter().map(|v| v * v).collect();
        let first = divide(sums(&only(&smooth), width, height, REACH), &count);
        let second = divide(sums(&only(&squares), width, height, REACH), &count);
        Self {
            mean: divide(sums(&only(light), width, height, REACH), &count),
            uneven: first
                .iter()
                .zip(&second)
                .map(|(first, second)| (second - first * first).max(0.0).sqrt())
                .collect(),
            count,
        }
    }
}

/// The page's colours by grey level.
struct Ramp {
    /// What each channel adds to a grey level; `None` for a page in colour.
    tint: Option<Vec<[f64; 3]>>,
    darkest: f64,
    lightest: f64,
    /// Grey level of the solid ink, if the window has any.
    ink: Option<f64>,
}

impl Ramp {
    fn new(page: &[u8], light: &[f64], masked: &[bool]) -> Option<Self> {
        let mut counts = [0.0_f64; 256];
        let mut tints = [[0.0_f64; 3]; 256];
        let outside = || (0..light.len()).filter(|&i| !masked[i]);
        let tint_of = |i: usize| -> [f64; 3] {
            std::array::from_fn(|c| f64::from(page[i * 4 + c]) - light[i])
        };
        for i in outside() {
            let level = light[i] as usize;
            counts[level] += 1.0;
            for (sum, tint) in tints[level].iter_mut().zip(tint_of(i)) {
                *sum += tint;
            }
        }
        let total: f64 = counts.iter().sum();
        if total == 0.0 {
            return None;
        }
        // Levels that are rare on the page take the tint of their neighbours.
        let tint: Vec<[f64; 3]> = (0..256_usize)
            .map(|level| {
                let mut weights = 1e-9;
                let mut sum = [0.0; 3];
                for near in 0..256_usize {
                    let distance = near.abs_diff(level) as f64 / 10.0;
                    // A bell without `exp`, which differs between browsers.
                    let weight = (1.0 + distance * distance).powi(-3);
                    weights += weight * counts[near];
                    for (sum, tint) in sum.iter_mut().zip(tints[near]) {
                        *sum += weight * tint;
                    }
                }
                sum.map(|sum| sum / weights)
            })
            .collect();
        let off: f64 = outside()
            .map(|i| {
                let ramp = tint[light[i] as usize];
                let own = tint_of(i);
                (0..3).map(|c| (own[c] - ramp[c]).abs()).sum::<f64>() / 3.0
            })
            .sum();
        let level_at = |share: f64| {
            let mut sum = 0.0;
            counts
                .iter()
                .position(|count| {
                    sum += count;
                    sum >= share * total
                })
                .unwrap_or(255) as f64
        };
        let (peak, pixels) = (0..SOLID_INK)
            .map(|level| {
                let near = level.saturating_sub(2)..=level + 2;
                (level, counts[near].iter().sum::<f64>())
            })
            .fold(
                (0, 0.0),
                |best, next| if next.1 > best.1 { next } else { best },
            );
        let ink = (pixels >= total * 0.01).then_some(peak as f64);
        let (mut darkest, mut lightest) = (ink.unwrap_or_else(|| level_at(0.002)), level_at(0.998));
        if lightest - darkest < ONE_TONE {
            (darkest, lightest) = (0.0, 255.0);
        }
        Some(Self {
            tint: (off / total < COLOURED).then_some(tint),
            darkest,
            lightest,
            ink,
        })
    }
}

/// Matches the masked pixels (`alpha >= 128`) of `drawn` to `page`. All are
/// RGBA of `width` × `height`; pixels outside the mask are not touched.
pub fn match_page(width: usize, height: usize, page: &[u8], drawn: &mut [u8], mask: &[u8]) {
    let total = width * height;
    let bytes = total * 4;
    if total == 0 || page.len() != bytes || drawn.len() != bytes || mask.len() != bytes {
        return;
    }
    let masked: Vec<bool> = (0..total).map(|i| mask[i * 4 + 3] >= 128).collect();
    let inside: Vec<usize> = (0..total).filter(|&i| masked[i]).collect();
    let page_light: Vec<f64> = (0..total).map(|i| luma(page, i * 4)).collect();
    if inside.is_empty() {
        return;
    }
    let Some(ramp) = Ramp::new(page, &page_light, &masked) else {
        return;
    };
    let mut light: Vec<f64> = (0..total).map(|i| luma(drawn, i * 4)).collect();
    let before = light.clone();
    let single = ramp.tint.is_some();
    if single {
        for &i in &inside {
            light[i] = light[i].clamp(ramp.darkest, ramp.lightest);
        }
    }
    let on: Vec<f64> = masked.iter().map(|&m| f64::from(u8::from(m))).collect();
    let off: Vec<f64> = on.iter().map(|on| 1.0 - on).collect();
    let outer = Around::new(&page_light, &off, width, height, SCREEN);
    let inner = Around::new(&light, &on, width, height, SCREEN);

    let beside = |i: usize| {
        let (x, y) = (i % width, i / width);
        [
            (x > 0).then(|| i - 1),
            (x + 1 < width).then_some(i + 1),
            (y > 0).then(|| i - width),
            (y + 1 < height).then_some(i + width),
        ]
        .into_iter()
        .flatten()
    };
    let edge: Vec<usize> = inside
        .iter()
        .copied()
        .filter(|&i| beside(i).any(|n| !masked[n]))
        .collect();

    // The shift at even parts of the edge, spread over the inside.
    let mut shift = vec![0.0; total];
    let mut known = vec![false; total];
    for &i in &edge {
        let difference = outer.mean[i] - inner.mean[i];
        if outer.count[i] >= SIDE_PIXELS
            && inner.count[i] >= SIDE_PIXELS
            && outer.uneven[i] < EVEN_PAGE
            && inner.uneven[i] < EVEN_PATCH
            && difference.abs() <= MAX_SHIFT
        {
            shift[i] = difference;
            known[i] = true;
        }
    }
    let spread = |values: &mut [f64], known: &[bool], fade: f64| {
        let mut step = |i: usize| {
            if known[i] {
                return;
            }
            let (sum, count) = beside(i)
                .filter(|&n| masked[n])
                .fold((0.0, 0.0), |(sum, count), n| (sum + values[n], count + 1.0));
            if count > 0.0 {
                values[i] = sum / count / fade;
            }
        };
        for _ in 0..ROUNDS {
            inside.iter().for_each(|&i| step(i));
            inside.iter().rev().for_each(|&i| step(i));
        }
    };
    if known.contains(&true) {
        spread(&mut shift, &known, 1.0 + 4.0 / (FADE * FADE));
    }
    for &i in &inside {
        light[i] += shift[i];
        if single {
            light[i] = light[i].clamp(ramp.darkest, ramp.lightest);
        }
    }
    if let (true, Some(ink)) = (single, ramp.ink) {
        // Image compression leaves darker dots in solid ink.
        let page_light: Vec<f64> = page_light.iter().map(|v| v.max(ink)).collect();
        let solid = Around::new(&page_light, &off, width, height, 0);
        // How far the dark tones beside the mask are from ink, 0 to 1, taken
        // from the nearest and evened out. A page that goes evenly from ink to
        // a lighter tone does so under the text as well.
        let mut toned = vec![0.0; total];
        let mut known = vec![false; total];
        let mut reached = Vec::new();
        for &i in &edge {
            if outer.count[i] >= SIDE_PIXELS
                && outer.uneven[i] < EVEN_PATCH
                && outer.mean[i] < DRAWING
            {
                toned[i] = ((outer.mean[i] - ink) / TONED - 0.25).clamp(0.0, 1.0);
                known[i] = true;
                reached.push(i);
            }
        }
        let mut seen = known.clone();
        let mut next = 0;
        while let Some(&i) = reached.get(next) {
            next += 1;
            for n in beside(i).filter(|&n| masked[n]) {
                if !seen[n] {
                    seen[n] = true;
                    toned[n] = toned[i];
                    reached.push(n);
                }
            }
        }
        spread(&mut toned, &known, 1.0);
        let solid: Vec<usize> = edge
            .into_iter()
            .filter(|&i| {
                solid.count[i] >= SIDE_PIXELS
                    && solid.uneven[i] < SOLID_EVEN
                    && (solid.mean[i] - ink).abs() < SOLID_EVEN * 2.0
            })
            .collect();
        continue_ink(
            solid,
            &masked,
            &mut light,
            &on,
            &toned,
            (width, height),
            ink,
        );
    }
    for i in inside {
        for c in 0..3 {
            let value = match &ramp.tint {
                Some(tint) => light[i] + tint[light[i].round() as usize][c],
                None => f64::from(drawn[i * 4 + c]) + light[i] - before[i],
            };
            drawn[i * 4 + c] = value.round().clamp(0.0, 255.0) as u8;
        }
    }
}

/// Darkens LaMa's shading of solid ink: masked pixels joined to the solid part
/// of the `edge` through a dark drawing, the darker the more, and the less the
/// more `toned` the page is there.
fn continue_ink(
    solid: Vec<usize>,
    masked: &[bool],
    light: &mut [f64],
    on: &[f64],
    toned: &[f64],
    (width, height): (usize, usize),
    ink: f64,
) {
    let drawn: Vec<f64> = light.iter().zip(on).map(|(v, on)| v * on).collect();
    let smooth: Vec<f64> = sums(&drawn, width, height, SCREEN)
        .iter()
        .zip(sums(on, width, height, SCREEN))
        .map(|(sum, count)| sum / count.max(1.0))
        .collect();
    let mut taken = vec![false; masked.len()];
    let mut found: Vec<usize> = solid.into_iter().filter(|&i| smooth[i] < DRAWING).collect();
    found.iter().for_each(|&i| taken[i] = true);
    let mut next = 0;
    while let Some(&i) = found.get(next) {
        next += 1;
        let (x, y) = (i % width, i / width);
        for yy in y.saturating_sub(1)..=(y + 1).min(height - 1) {
            for xx in x.saturating_sub(1)..=(x + 1).min(width - 1) {
                let n = yy * width + xx;
                if masked[n] && !taken[n] && smooth[n] < DRAWING {
                    taken[n] = true;
                    found.push(n);
                }
            }
        }
    }
    for i in found {
        let part = ((smooth[i] - SHADING) / (DRAWING - SHADING)).clamp(0.0, 1.0);
        let drawing = part * part * (3.0 - 2.0 * part);
        light[i] = ink + (light[i] - ink) * drawing.max(toned[i]);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const W: usize = 80;
    const H: usize = 80;
    const INK: [u8; 3] = [36, 24, 21];

    fn paint(colour: impl Fn(usize, usize) -> [u8; 3]) -> Vec<u8> {
        (0..W * H)
            .flat_map(|i| {
                let [r, g, b] = colour(i % W, i / W);
                [r, g, b, 255]
            })
            .collect()
    }

    fn inside(x: usize, y: usize) -> bool {
        (24..56).contains(&x) && (24..56).contains(&y)
    }

    fn mask() -> Vec<u8> {
        (0..W * H)
            .flat_map(|i| [255, 255, 255, if inside(i % W, i / W) { 255 } else { 0 }])
            .collect()
    }

    fn at(image: &[u8], x: usize, y: usize) -> [u8; 3] {
        image[(y * W + x) * 4..][..3].try_into().unwrap()
    }

    #[test]
    fn shading_on_solid_ink_is_gone() {
        let page = paint(|x, _| if x < 70 { INK } else { [252, 250, 251] });
        let mut drawn = paint(|x, y| match (inside(x, y), (x / 5 + y / 7) % 2) {
            (true, 0) => [0; 3],
            (true, _) => [60; 3],
            _ => INK,
        });
        match_page(W, H, &page, &mut drawn, &mask());
        for y in 24..56 {
            for x in 24..56 {
                let colour = at(&drawn, x, y);
                assert!(
                    colour.iter().zip(INK).all(|(a, b)| a.abs_diff(b) <= 2),
                    "{colour:?}"
                );
            }
        }
    }

    #[test]
    fn a_tone_that_starts_at_ink_is_not_filled_with_ink() {
        // Ink up to x = 20, then evenly lighter; LaMa continues it.
        // Next to the ink it may stay a little darker.
        let tone = |x: usize| 24 + (x.saturating_sub(20) * 2) as u8;
        let page = paint(|x, _| [tone(x); 3]);
        let mut drawn = page.clone();
        match_page(W, H, &page, &mut drawn, &mask());
        for y in 24..56 {
            for x in 28..56 {
                let (is, was) = (at(&drawn, x, y)[0], tone(x));
                assert!(is.abs_diff(was) <= 16, "{x}, {y}: {is} for {was}");
            }
        }
    }

    #[test]
    fn a_drawing_on_solid_ink_is_kept() {
        let page = paint(|x, _| if x < 70 { INK } else { [252, 250, 251] });
        let lamp = |x: usize, y: usize| (36..46).contains(&x) && (36..46).contains(&y);
        let mut drawn = paint(|x, y| if lamp(x, y) { [230; 3] } else { [10; 3] });
        match_page(W, H, &page, &mut drawn, &mask());
        assert!(at(&drawn, 40, 40)[1] > 200);
        assert!(at(&drawn, 30, 30)[1] < 28);
    }

    #[test]
    fn a_tone_continues_without_a_step() {
        // Ink dots on warm paper, and a patch in grey that is 12 levels lighter.
        let dot = |x: usize, y: usize| x % 4 < 2 && y % 4 < 2;
        let page = paint(|x, y| {
            if dot(x, y) {
                [96, 84, 81]
            } else {
                [216, 208, 206]
            }
        });
        let mut drawn = paint(|x, y| if dot(x, y) { [99; 3] } else { [222; 3] });
        let original = drawn.clone();
        match_page(W, H, &page, &mut drawn, &mask());
        let mean = |image: &[u8], c: usize| {
            let mut sum = 0.0;
            for y in 28..52 {
                for x in 28..52 {
                    sum += f64::from(at(image, x, y)[c]);
                }
            }
            sum / 576.0
        };
        for c in 0..3 {
            assert!((mean(&drawn, c) - mean(&page, c)).abs() < 3.0, "{c}");
        }
        for y in 0..H {
            for x in 0..W {
                if !inside(x, y) {
                    assert_eq!(at(&drawn, x, y), at(&original, x, y));
                }
            }
        }
    }

    #[test]
    fn a_page_in_colour_keeps_its_colours() {
        let page = paint(|x, _| {
            if x % 20 < 10 {
                [200, 60, 60]
            } else {
                [60, 60, 200]
            }
        });
        let mut drawn = page.clone();
        match_page(W, H, &page, &mut drawn, &mask());
        let off = (0..W * H * 4).map(|i| drawn[i].abs_diff(page[i])).max();
        assert!(off <= Some(12), "{off:?}");
    }
}
