use super::*;

const W: usize = 240;
const H: usize = 200;

/// A page drawn from straight-sided strokes: each has two ends with a width there.
struct Drawing(Vec<u8>);

impl Drawing {
    fn new(paper: [u8; 3]) -> Self {
        let mut page = vec![255; W * H * 4];
        for pixel in page.as_chunks_mut::<4>().0 {
            pixel[..3].copy_from_slice(&paper);
        }
        Self(page)
    }

    fn stroke(&mut self, a: Point, b: Point, widths: (f64, f64), ink: [u8; 3]) {
        let v = (b.0 - a.0, b.1 - a.1);
        let l = (v.0 * v.0 + v.1 * v.1).sqrt();
        for (i, pixel) in self.0.as_chunks_mut::<4>().0.iter_mut().enumerate() {
            let mut inside = 0;
            for s in 0..16 {
                let x = (i % W) as f64 + f64::from(s % 4) / 4.0 - 0.375 - a.0;
                let y = (i / W) as f64 + f64::from(s / 4) / 4.0 - 0.375 - a.1;
                let t = (x * v.0 + y * v.1) / (l * l);
                let off = (x * v.1 - y * v.0).abs() / l;
                let half = (widths.0 + (widths.1 - widths.0) * t) / 2.0;
                inside += i32::from((0.0..=1.0).contains(&t) && off <= half);
            }
            for (value, ink) in pixel.iter_mut().zip(ink) {
                let share = f64::from(inside) / 16.0;
                *value = (f64::from(*value) * (1.0 - share) + f64::from(ink) * share).round() as u8;
            }
        }
    }
}

fn boxed(left: usize, top: usize, right: usize, bottom: usize) -> Vec<u8> {
    let mut mask = vec![0; W * H * 4];
    for y in top..bottom {
        for x in left..right {
            mask[(y * W + x) * 4 + 3] = 255;
        }
    }
    mask
}

/// Covers the marked pixels with a flat grey, redraws them, and returns the mean difference from
/// the drawing there together with the layer.
fn restore(drawing: &Drawing, mask: &[u8]) -> Option<(f64, Vec<u8>)> {
    let mut page = drawing.0.clone();
    for (pixel, mark) in page
        .as_chunks_mut::<4>()
        .0
        .iter_mut()
        .zip(mask.as_chunks::<4>().0.iter())
    {
        if mark[3] > 0 {
            pixel[..3].fill(128);
        }
    }
    let layer = redraw(&page, mask, W, H, [0, 0, W, H])?;
    let (mut sum, mut count) = (0.0, 0.0);
    for ((drawn, wanted), mark) in (layer
        .as_chunks::<4>()
        .0
        .iter()
        .zip(drawing.0.as_chunks::<4>().0.iter()))
    .zip(mask.as_chunks::<4>().0.iter())
    {
        if mark[3] == 0 {
            assert_eq!(drawn[3], 0, "drew outside the letters");
        } else if drawn[3] == 255 {
            sum += (0..3)
                .map(|c| f64::from(drawn[c].abs_diff(wanted[c])))
                .sum::<f64>()
                / 3.0;
            count += 1.0;
        }
    }
    Some((sum / count, layer))
}

const BLACK: [u8; 3] = [0; 3];
const WHITE: [u8; 3] = [255; 3];

#[test]
fn joins_strokes_across_the_letters() {
    let mut drawing = Drawing::new(WHITE);
    for i in 0..9 {
        let y = 14.0 + 21.0 * f64::from(i);
        drawing.stroke(
            (-5.0, y),
            (245.0, y + 9.0),
            (2.0 + f64::from(i), 2.0),
            BLACK,
        );
    }
    let mask = boxed(70, 30, 170, 160);
    let (difference, layer) = restore(&drawing, &mask).expect("strokes are drawn");
    assert!(difference < 2.0, "{difference}");
    assert!(covers(&layer, &mask, W, [70, 30, 170, 160]));
}

#[test]
fn a_stroke_that_narrows_ends_in_a_point() {
    let mut drawing = Drawing::new(WHITE);
    for i in 0..7 {
        let y = 20.0 + 26.0 * f64::from(i);
        drawing.stroke(
            (-5.0, y),
            (150.0 + 4.0 * f64::from(i), 60.0 + 12.0 * f64::from(i)),
            (9.0, 0.0),
            BLACK,
        );
    }
    let (difference, _) = restore(&drawing, &boxed(80, 20, 200, 180)).expect("strokes are drawn");
    assert!(difference < 4.0, "{difference}");
}

#[test]
fn strokes_stop_at_the_line_they_meet() {
    let mut drawing = Drawing::new(WHITE);
    drawing.stroke((150.0, -5.0), (150.0, 205.0), (6.0, 6.0), BLACK);
    for i in 0..5 {
        let y = 28.0 + 30.0 * f64::from(i);
        drawing.stroke((-5.0, y), (150.0, y), (4.0, 7.0), BLACK);
    }
    let (difference, layer) =
        restore(&drawing, &boxed(100, 40, 200, 170)).expect("strokes are drawn");
    assert!(difference < 2.0, "{difference}");
    // Clean paper on the far side of the line.
    assert_eq!(layer[(85 * W + 180) * 4..][..4], [255; 4]);
}

#[test]
fn uses_the_colours_of_the_page() {
    let (paper, ink) = ([250, 226, 180], [60, 20, 30]);
    let mut drawing = Drawing::new(paper);
    for i in 0..8 {
        let y = 12.0 + 24.0 * f64::from(i);
        drawing.stroke((-5.0, y), (245.0, y - 14.0), (5.0, 5.0), ink);
    }
    let (difference, _) = restore(&drawing, &boxed(60, 40, 180, 150)).expect("strokes are drawn");
    assert!(difference < 2.0, "{difference}");
}

#[test]
fn leaves_shaded_art_and_crossed_hatching_alone() {
    let mask = boxed(70, 40, 170, 150);
    let mut hatching = Drawing::new(WHITE);
    for i in -10..30 {
        let x = 12.0 * f64::from(i);
        hatching.stroke((x, -5.0), (x + 200.0, 205.0), (2.0, 2.0), BLACK);
        hatching.stroke((x, 205.0), (x + 200.0, -5.0), (2.0, 2.0), BLACK);
    }
    assert!(restore(&hatching, &mask).is_none());

    let mut shaded = Drawing::new(WHITE);
    for (i, pixel) in shaded.0.as_chunks_mut::<4>().0.iter_mut().enumerate() {
        pixel[..3].fill((i % W + 10) as u8);
    }
    assert!(restore(&shaded, &mask).is_none());
}

#[test]
fn leaves_an_outline_over_light_dots_alone() {
    let mask = boxed(70, 40, 170, 150);
    let mut drawing = Drawing::new(WHITE);
    drawing.stroke((90.0, -5.0), (120.0, 205.0), (4.0, 4.0), BLACK);
    drawing.stroke((150.0, -5.0), (130.0, 205.0), (4.0, 4.0), BLACK);
    assert!(restore(&drawing, &mask).is_some());
    for (x, y) in (0..18).flat_map(|x| (0..15).map(move |y| (x, y))) {
        let (x, y) = (f64::from(x) * 14.0 + 3.0, f64::from(y) * 14.0 + 3.0);
        drawing.stroke((x, y), (x + 4.0, y), (4.0, 4.0), BLACK);
    }
    assert!(restore(&drawing, &mask).is_none());
}

#[test]
fn keeps_a_line_it_cannot_follow_out_of_the_certain_part() {
    let mut drawing = Drawing::new(WHITE);
    for i in 0..4 {
        let y = 20.0 + 20.0 * f64::from(i);
        drawing.stroke((-5.0, y), (245.0, y), (4.0, 4.0), BLACK);
    }
    // A thick line that enters the letters and does not come out.
    drawing.stroke((-5.0, 140.0), (120.0, 140.0), (14.0, 14.0), BLACK);
    let mask = boxed(70, 10, 170, 180);
    let (_, layer) = restore(&drawing, &mask).expect("the other strokes are drawn");
    assert!(!covers(&layer, &mask, W, [70, 10, 170, 180]));
    assert!(layer[(140 * W + 130) * 4 + 3] < 255);
    assert_eq!(layer[(30 * W + 120) * 4 + 3], 255);
}

#[test]
fn two_lines_that_draw_apart_are_no_stroke() {
    let mut drawing = Drawing::new(WHITE);
    drawing.stroke((150.0, -5.0), (150.0, 205.0), (6.0, 6.0), BLACK);
    for y in [58.0, 82.0, 154.0] {
        drawing.stroke((-5.0, y), (150.0, y), (4.0, 4.0), BLACK);
    }
    // Hair and the outline of a balloon meet at the letters like this.
    drawing.stroke((60.0, 118.0), (170.0, 118.0), (1.0, 22.0), BLACK);
    let mask = boxed(100, 40, 200, 170);
    let (_, layer) = restore(&drawing, &mask).expect("the other strokes are drawn");
    assert!(layer[(118 * W + 140) * 4 + 3] < 255);
    assert_eq!(layer[(58 * W + 120) * 4 + 3], 255);
}

#[test]
fn an_edge_that_is_seen_too_briefly_does_not_lead_to_another() {
    let page = Page {
        w: W,
        h: H,
        gray: vec![255.0; W * H],
        rgb: vec![WHITE; W * H],
        covered: vec![true; W * H],
        grown: vec![true; W * H],
    };
    let edge = |x: f64, measured: bool, spread: f64| Edge {
        outline: 0,
        at: 0.0,
        p: (x, 100.0),
        begins: !measured,
        dir: (1.0, 0.0),
        spread,
        bend: 0.0,
        measured,
        border: false,
    };
    let bend = |spread: f64| {
        let found = joins::through(&page, &edge(50.0, true, spread), &edge(100.0, false, 1.0));
        found.expect("they lie on one line").bend
    };
    assert_eq!(bend(0.001), 0.0);
    assert!(bend(0.02) > MAX_BEND);
}

#[test]
fn refuses_pictures_of_the_wrong_size() {
    assert!(redraw(&[0; 16], &[255; 16], 3, 3, [0, 0, 3, 3]).is_none());
    assert!(redraw(&[], &[], 0, 0, [0; 4]).is_none());
    assert!(redraw(&[], &[], usize::MAX, 2, [0; 4]).is_none());
}

#[test]
fn patches_keep_neighbours_together_and_others_apart() {
    let found = patches(
        &[
            [100, 100, 140, 200],
            [600, 40, 640, 90],
            [150, 180, 190, 260],
            [10, 10, 10, 90],
        ],
        700,
        300,
    );
    assert_eq!(found.len(), 2);
    assert!(found.contains(&Patch {
        page: [504, 0, 700, 186],
        inner: [96, 40, 136, 90]
    }));
    assert!(found.contains(&Patch {
        page: [4, 4, 286, 300],
        inner: [96, 96, 186, 256]
    }));
}

#[test]
fn a_patch_draws_what_the_whole_page_draws() {
    let mut drawing = Drawing::new(WHITE);
    for i in 0..9 {
        let y = 14.0 + 21.0 * f64::from(i);
        drawing.stroke(
            (-5.0, y),
            (245.0, y + 9.0),
            (2.0 + f64::from(i), 2.0),
            BLACK,
        );
    }
    let mut mask = boxed(110, 60, 140, 120);
    for (pixel, other) in mask.iter_mut().zip(boxed(180, 60, 200, 90)) {
        *pixel = (*pixel).max(other);
    }
    let whole = redraw(&drawing.0, &mask, W, H, [0, 0, W, H]).expect("strokes are drawn");
    let part = redraw(&drawing.0, &mask, W, H, [110, 60, 140, 120]).expect("strokes are drawn");
    let open = boxed(180, 60, 200, 90);
    for ((whole, part), other) in (whole
        .as_chunks::<4>()
        .0
        .iter()
        .zip(part.as_chunks::<4>().0.iter()))
    .zip(open.as_chunks::<4>().0.iter())
    {
        assert_eq!(part, if other[3] > 0 { &[0; 4] } else { whole });
    }
}
