//! Filling the page where letters were, and what LaMa gets and returns.

use super::{Page, read, write};
use crate::imaging::*;

#[test]
fn coloured_badge_includes_its_edge_and_white_letters_but_not_the_panel() {
    let (w, h) = (126, 88);
    let mut page = Page::drawn(w, h, |x, y| {
        if x < 48 || (42..46).contains(&y) {
            0
        } else {
            247
        }
    });
    let badge = |x: usize, y: usize| {
        (18..108).contains(&x) && (18..70).contains(&y) && x.abs_diff(62) + y.abs_diff(44) < 62
    };
    for y in 0..h {
        for x in 0..w {
            let rgb = if badge(x, y) {
                if (32..55).contains(&y) && (33..94).contains(&x) && x % 14 < 5 {
                    [255; 3]
                } else if !(21..105).contains(&x) || !(21..67).contains(&y) {
                    [245, 125, 25]
                } else {
                    [10, 188, 211]
                }
            } else if (110..115).contains(&x) && (29..39).contains(&y) {
                [245, 125, 25] // Detached artwork in the same colour.
            } else {
                continue;
            };
            page.rgba[(y * w + x) * 4..][..3].copy_from_slice(&rgb);
        }
    }
    page.load();
    for inset in [2, 12] {
        Page::mask(w, h, |x, y| {
            (18 + inset..108 - inset).contains(&x) && (18 + inset..70 - inset).contains(&y)
        })
        .load_mask();
        let mask = page.result(mask_cover_outline(w, h, 8));
        for y in 0..h {
            for x in 0..w {
                // White beside the badge may be a keyline, up to four pixels of it.
                let beside = page.shade(x, y) >= 200
                    && (y.saturating_sub(4)..=y + 4)
                        .any(|y| (x.saturating_sub(4)..=x + 4).any(|x| badge(x, y)));
                let selected = mask.alpha(x, y) == 255;
                assert!(selected || !badge(x, y), "left ({x},{y}), inset {inset}");
                assert!(
                    !selected || badge(x, y) || beside,
                    "taken ({x},{y}), inset {inset}"
                );
            }
        }
    }
}

#[test]
fn a_clipped_badge_is_selected_with_its_edge_but_a_colour_page_keeps_its_original_selection() {
    let (w, h) = (88, 64);
    let mut page = Page::new(w, h, 40);
    let selection = Page::mask(w, h, |x, y| (30..76).contains(&x) && (20..44).contains(&y));
    for y in 12..52 {
        for x in 20..w {
            let rgb = if (23..41).contains(&y) && (34..73).contains(&x) && x % 12 < 4 {
                [255; 3]
            } else {
                [20, 135, 180]
            };
            page.rgba[4 * (y * w + x)..][..3].copy_from_slice(&rgb);
        }
    }
    page.load();
    selection.load_mask();
    let clipped = page.result(mask_cover_outline(w, h, 8));
    for y in 0..h {
        for x in 0..w {
            let badge = x >= 20 && (12..52).contains(&y);
            assert_eq!(clipped.alpha(x, y) > 0, badge, "({x},{y})");
        }
    }

    for pixel in page.rgba.as_chunks_mut::<4>().0 {
        if pixel[0] == 40 {
            pixel[..3].copy_from_slice(&[95, 35, 65]);
        }
    }
    page.load();
    selection.load_mask();
    let ordinary = page.result(mask_cover_outline(w, h, 8));
    assert_eq!(ordinary.rgba, selection.rgba);
}

#[test]
fn coloured_heading_keeps_the_lattice_between_letters() {
    let (w, h) = (208, 72);
    let mut page = Page::drawn(w, h, |x, y| {
        if (x + y) % 10 < 2 || x % 10 == y % 10 {
            60
        } else {
            246
        }
    });
    let glyph = |x: usize, y: usize| (24..184).contains(&x) && (20..52).contains(&y) && x % 16 < 5;
    for y in 0..h {
        for x in 0..w {
            if glyph(x, y) {
                page.rgba[4 * (y * w + x)..][..3].copy_from_slice(&[214, 44, 82]);
            }
        }
    }
    page.load();
    Page::mask(w, h, |x, y| (20..188).contains(&x) && (16..56).contains(&y)).load_mask();
    let mask = page.result(mask_cover_outline(w, h, 8));
    for y in 0..h {
        for x in 0..w {
            // Only white right beside a letter goes with it, as its keyline.
            let near = (y.saturating_sub(4)..=y + 4)
                .any(|y| (x.saturating_sub(4)..=x + 4).any(|x| glyph(x, y)));
            let taken = mask.alpha(x, y) > 0;
            assert!(taken || !glyph(x, y), "left ({x},{y})");
            assert!(
                !taken || glyph(x, y) || (near && page.shade(x, y) >= 200),
                "taken ({x},{y})"
            );
        }
    }
}

#[test]
fn the_white_keyline_of_coloured_letters_goes_with_them() {
    let (w, h) = (160, 64);
    let letter = |x: usize, y: usize| (24..136).contains(&x) && (20..44).contains(&y) && x % 20 < 8;
    let keyline = |x: usize, y: usize| {
        (y - 3..=y + 3).any(|y| (x.saturating_sub(3)..=x + 3).any(|x| letter(x, y)))
    };
    let mut page = Page::drawn(w, h, |x, y| if y >= 3 && keyline(x, y) { 255 } else { 180 });
    for y in 0..h {
        for x in 0..w {
            if letter(x, y) {
                page.rgba[4 * (y * w + x)..][..3].copy_from_slice(&[236, 40, 130]);
            }
        }
    }
    page.load();
    Page::mask(w, h, |x, y| (18..142).contains(&x) && (16..48).contains(&y)).load_mask();
    let mask = page.result(mask_cover_outline(w, h, 8));
    for y in 3..h {
        for x in 0..w {
            assert_eq!(mask.alpha(x, y) > 0, keyline(x, y), "({x},{y})");
        }
    }
}

#[test]
fn coloured_heading_on_light_tone_is_not_flat_paper() {
    let (w, h) = (144, 64);
    let tone = |x: usize, y: usize| {
        if (x + y) % 8 < 2 || (x + 8 - y % 8) % 8 < 2 {
            238
        } else {
            250
        }
    };
    let mut page = Page::drawn(w, h, tone);
    let selected = |x, y| (16..128).contains(&x) && (20..44).contains(&y);
    for y in 20..44 {
        for x in 16..128 {
            page.rgba[4 * (y * w + x)..][..3].copy_from_slice(&[50, 100, 205]);
        }
    }
    page.load();
    Page::mask(w, h, selected).load_mask();
    assert!(paper_fill(w, h, 14.0).is_null());
    assert!(paper_fill(w, h, 24.0).is_null());
    let result = page.result(screentone_fill(w, h));
    for y in 0..h {
        for x in 0..w {
            assert!(result.shade(x, y).abs_diff(tone(x, y)) <= 2, "({x},{y})");
        }
    }
}

#[test]
fn coloured_letters_still_take_a_flat_fill_on_plain_paper() {
    let (w, h) = (80, 40);
    let selected = |x, y| (10..70).contains(&x) && (10..30).contains(&y);
    for paper in [[248, 248, 248], [170, 205, 240]] {
        let mut page = Page::new(w, h, 0);
        for (i, pixel) in page.rgba.as_chunks_mut::<4>().0.iter_mut().enumerate() {
            let rgb = if selected(i % w, i / w) {
                [200, 55, 80]
            } else if paper[0] == 170 && i % 7 == 0 {
                [179, 214, 249] // Variation within the ordinary colour-page tolerance.
            } else {
                paper
            };
            pixel[..3].copy_from_slice(&rgb);
        }
        page.load();
        Page::mask(w, h, selected).load_mask();
        let result = page.result(paper_fill(w, h, 14.0));
        assert_eq!(result.pixel(40, 20)[..3], paper);
        assert_eq!(result.pixel(0, 0), page.pixel(0, 0));
    }
}

#[test]
fn paper_repair_leaves_ink_near_a_drawing_line_for_lama() {
    let (w, h) = (40, 26);
    let ink = |x, y| [9, 10, 24, 25].contains(&x) && (9..15).contains(&y);
    let page = Page::drawn(w, h, |x, y| {
        if x == 27 {
            18
        } else if ink(x, y) {
            20
        } else {
            255
        }
    });
    let pixels = page.load();
    let selection = Page::mask(w, h, ink).load_mask();
    assert_eq!(separate_flat_ink(w, h), pixels);
    let (repaired, remaining) = (page.result(pixels), page.result(selection));
    assert_eq!(repaired.pixel(9, 10), [255; 4]);
    assert_eq!([remaining.alpha(9, 10), remaining.alpha(24, 10)], [0, 255]);
    assert_eq!(repaired.alpha(27, 10), 0);
}

#[test]
fn paper_repair_continues_a_gradient_and_skips_strokes_beside_art_lines() {
    let (w, h) = (48, 30);
    let ink = |x, y| [10, 11, 34, 35].contains(&x) && (10..17).contains(&y);
    let page = Page::drawn(w, h, |x, y| {
        if x == 38 {
            15
        } else if ink(x, y) {
            20
        } else {
            120 + x as u8 * 2
        }
    });
    let pixels = page.load();
    let selection = Page::mask(w, h, ink).load_mask();
    assert_eq!(separate_flat_ink(w, h), pixels);
    let (repaired, remaining) = (page.result(pixels), page.result(selection));
    assert!(repaired.shade(10, 13).abs_diff(140) <= 4);
    assert_eq!([remaining.alpha(10, 13), remaining.alpha(34, 13)], [0, 255]);
    assert_eq!(repaired.alpha(38, 13), 0);
}

#[test]
fn paper_fill_rebuilds_a_gradient_and_leaves_a_pattern_to_lama() {
    let (w, h) = (36, 30);
    let picked = |x, y| (13..22).contains(&x) && (10..20).contains(&y);
    let gradient = |x: usize, y: usize| (40 + 2 * x + 3 * y) as u8;
    let mask = Page::mask(w, h, picked);
    let page = Page::drawn(w, h, |x, y| if picked(x, y) { 0 } else { gradient(x, y) });
    mask.load_mask();
    let ptr = page.load();
    assert_eq!(paper_fill(w, h, 14.0), ptr);
    let filled = page.result(ptr);
    assert_eq!(filled.shade(15, 14), gradient(15, 14));
    assert_eq!(filled.shade(12, 14), gradient(12, 14));
    mask.load_mask();
    Page::drawn(w, h, |x, _| if x % 2 == 1 { 255 } else { 50 }).load();
    assert!(paper_fill(w, h, 14.0).is_null());
}

#[test]
fn screentone_continues_diagonal_dots_and_refuses_dark_line_art() {
    let side = 64;
    let tone = |x: usize, y: usize| {
        let u = (x as i32 - y as i32).rem_euclid(10);
        if u <= 2 && (x + y) % 10 <= 2 {
            216
        } else {
            252
        }
    };
    let picked = |x, y| (22..42).contains(&x) && (22..42).contains(&y);
    let page = Page::drawn(
        side,
        side,
        |x, y| if picked(x, y) { 20 } else { tone(x, y) },
    );
    Page::mask(side, side, picked).load_mask();
    let ptr = page.load();
    assert_eq!(screentone_fill(side, side), ptr);
    let mut out = page.result(ptr);
    for y in 0..side {
        for x in 0..side {
            let [shade, _, _, alpha] = out.pixel(x, y);
            assert!(shade.abs_diff(tone(x, y)) <= 2, "({x},{y}) is {shade}");
            assert_eq!(alpha, 255);
        }
    }
    for i in 0..42 {
        out.rect([i, i, i + 3, i + 1], 10);
    }
    out.load();
    assert!(screentone_fill(side, side).is_null());
}

#[test]
fn a_white_box_on_a_grey_screen_is_repaired_as_paper_and_not_as_screentone() {
    let (w, h) = (120, 140);
    let in_box = |x, y| (20..100).contains(&x) && (15..125).contains(&y);
    let border = |x, y| in_box(x, y) && !((22..98).contains(&x) && (17..123).contains(&y));
    let glyph = |x: usize, y: usize| {
        (28..108).contains(&y) && [32, 46, 60, 74].iter().any(|&l| (l..l + 7).contains(&x))
    };
    let page = Page::drawn(w, h, |x, y| {
        if border(x, y) || glyph(x, y) {
            0
        } else if in_box(x, y) {
            255
        } else if (x + y) % 4 == 0 {
            120
        } else {
            180
        }
    });
    page.load();
    let selection = Page::mask(w, h, glyph).load_mask();
    assert!(screentone_fill(w, h).is_null());
    let repaired = page.result(separate_flat_ink(w, h));
    let remaining = page.result(selection);
    for y in 0..h {
        for x in (0..w).filter(|&x| glyph(x, y)) {
            let [r, g, b, a] = repaired.pixel(x, y);
            assert!(r >= 252 && g >= 252 && b >= 252, "({x},{y}) is {r},{g},{b}");
            assert_eq!([a, remaining.alpha(x, y)], [255, 0]);
        }
    }
}

#[test]
fn lama_gets_planes_with_the_mask_cut_out_and_its_output_is_read_back() {
    let page = Page::new(8, 8, 255);
    page.load();
    let picked = |x, y| (2..6).contains(&x) && (2..6).contains(&y);
    let mut planes = read(image_tensor(8, 2, 2, 6, 6), 64 * 4);
    assert_eq!(
        [planes[0], planes[18], planes[3 * 64 + 18]],
        [1.0, 0.0, 1.0]
    );
    Page::mask(8, 8, picked).load_mask();
    for i in (0..64).filter(|i| picked(i % 8, i / 8)) {
        for channel in 0..3 {
            planes[channel * 64 + i] = 0.5;
        }
    }
    write(prepare_model_output(64), &planes[..64 * 3]);
    assert_eq!(page.result(finish_inpaint(8, 8)).shade(2, 2), 128);
}

#[test]
fn lama_gets_only_the_pixels_inside_a_freehand_mask() {
    Page::new(4, 1, 255).load();
    let mut mask = Page::new(4, 1, 0);
    for (pixel, alpha) in mask.rgba.chunks_mut(4).zip([255, 0, 127, 128]) {
        pixel[3] = alpha;
    }
    mask.load_mask();
    let plane = [0.0, 1.0, 1.0, 0.0];
    assert_eq!(
        read(masked_image_tensor(), 16),
        [plane, plane, plane, [1.0, 0.0, 0.0, 1.0]].concat()
    );
}

#[test]
fn a_lama_window_takes_the_tone_around_its_mask_and_an_invalid_one_is_refused() {
    let side = 32;
    let page = Page::new(side, side, 220);
    let window = |value: f32, pixels: usize| {
        page.load();
        Page::mask(side, side, |x, y| {
            (10..22).contains(&x) && (10..22).contains(&y)
        })
        .load_mask();
        let mut output = vec![200.0 / 255.0; pixels * 3];
        output[1] = value;
        write(prepare_model_output(pixels), &output);
        finish_inpaint(side, side)
    };
    let area = side * side;
    let out = page.result(window(200.0 / 255.0, area));
    for (x, y) in [(16, 16), (4, 4), (9, 10)] {
        assert_eq!(out.shade(x, y), 220);
    }
    assert!(window(f32::NAN, area).is_null());
    assert!(window(f32::INFINITY, area).is_null());
    assert!(window(0.0, area - 1).is_null());
}

#[test]
fn a_patch_that_breaks_a_band_is_noticed_and_the_band_is_continued() {
    let side = 40;
    let picked = |x, y| (10..=25).contains(&x) && (10..=30).contains(&y);
    let band = |y| {
        if (15..=18).contains(&y) { 30 } else { 180 }
    };
    // The page, and below it the patch to judge.
    Page::drawn(side, side * 2, |x, y| {
        if y >= side && picked(x, y - side) {
            230
        } else {
            band(y % side)
        }
    })
    .load();
    let mask = Page::mask(side, side, picked);
    mask.load_mask();
    assert!(seam_error(side, side) > 10.0);
    let patched = mask.result(continue_background_bands(side, side));
    assert_eq!(patched.shade(18, 16), 30);
}

/// Continues the bands of `original` through `picked`, which a model painted 230.
fn repaired_bands(original: &Page, picked: impl Fn(usize, usize) -> bool) -> [Page; 2] {
    let (w, h) = (original.width, original.height);
    let mut painted = original.clone();
    for (x, y) in (0..w * h).map(|i| (i % w, i / w)) {
        if picked(x, y) {
            painted.dot(x, y, 230);
        }
    }
    Page {
        width: w,
        height: h * 2,
        rgba: [&original.rgba[..], &painted.rgba].concat(),
    }
    .load();
    Page::mask(w, h, picked).load_mask();
    let repaired = original.result(continue_background_bands(w, h));
    [painted, repaired]
}

#[test]
fn bands_are_continued_only_when_both_sides_match_and_only_under_the_mask() {
    let (w, h) = (60, 50);
    let picked = |x, y| (20..=30).contains(&x) && (10..=40).contains(&y);
    let mut page = Page::new(w, h, 180);
    page.rect([0, 18, w, 22], 30);
    let [painted, repaired] = repaired_bands(&page, picked);
    assert_eq!([repaired.shade(25, 19), repaired.shade(25, 15)], [30, 180]);
    for (x, y) in (0..w * h).map(|i| (i % w, i / w)) {
        assert!(picked(x, y) || repaired.pixel(x, y) == painted.pixel(x, y));
    }
    // A line beside the mask: its two sides no longer match.
    page.rect([32, 0, 33, h], 10);
    let [_, unclear] = repaired_bands(&page, picked);
    assert_eq!([unclear.shade(25, 19), unclear.shade(25, 15)], [230, 230]);
}

#[test]
fn upright_speed_lines_are_continued_and_nothing_else_changes() {
    let (w, h) = (50, 60);
    let picked = |x, y| (10..=40).contains(&x) && (20..=30).contains(&y);
    let mut page = Page::new(w, h, 180);
    page.rect([18, 0, 22, h], 30);
    let [painted, repaired] = repaired_bands(&page, picked);
    assert_eq!([repaired.shade(19, 25), repaired.shade(15, 25)], [30, 180]);
    for (x, y) in (0..w * h).map(|i| (i % w, i / w)) {
        assert!(picked(x, y) || repaired.pixel(x, y) == painted.pixel(x, y));
    }
}
