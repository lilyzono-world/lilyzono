//! Masks of the printed strokes.

use super::{Page, read, write};
use crate::glyph_groups::unclaimed_glyph_groups;
use crate::imaging::*;

#[test]
fn repeated_outlined_strokes_confirm_a_weak_proposal_and_a_single_one_does_not() {
    let (w, h) = (48, 112);
    let mut page = Page::new(w, h, 250);
    let glyph = |page: &mut Page, y| {
        page.rect([17, y, 20, y + 19], 10);
        page.rect([20, y + 5, 30, y + 8], 10);
    };
    glyph(&mut page, 10);
    page.load();
    assert!(printed_ink_mask(w, h, 4).is_null());
    glyph(&mut page, 40);
    glyph(&mut page, 70);
    page.rect([0, 0, 2, h], 20);
    // This corner crosses the edge of the crop and comes near the second glyph.
    page.rect([32, 47, w, 49], 20);
    page.rect([32, 47, 34, 70], 20);
    page.load();
    let mask = page.result(printed_ink_mask(w, h, 4));
    assert_eq!(mask.alpha(16, 43), 255);
    assert_eq!([mask.alpha(1, 43), mask.alpha(32, 48)], [0, 0]);
}

/// Draws three repeated glyphs and an art contour; returns both as pixels.
fn repeated_glyphs(
    page: &mut Page,
    scale: usize,
    mirrored: bool,
    shift: i32,
    detached: bool,
) -> [Vec<(usize, usize)>; 2] {
    let width = page.width;
    let mut draw = |edges: [i32; 4]| {
        let [l, t, r, b] = edges.map(|v| v as usize * scale);
        let mut drawn = Vec::new();
        for y in t..b {
            for x in l..r {
                let x = if mirrored { width - 1 - x } else { x };
                page.dot(x, y, 16);
                drawn.push((x, y));
            }
        }
        drawn
    };
    let mut letters = Vec::new();
    for (i, y) in [(0, 12), (1, 43), (2, 74)] {
        let x = 18 + shift - i * 2;
        letters.extend(draw([x, y, x + 3, y + 19]));
        letters.extend(draw([x + 3, y + 6, x + 13, y + 9]));
    }
    let x = 34 + shift;
    let contours = if detached {
        draw([x, 53, x + 4, 54])
    } else {
        [draw([x, 52, 64, 54]), draw([x, 52, x + 2, 65])].concat()
    };
    [letters, contours]
}

#[test]
fn repeated_glyphs_are_taken_without_drawing_contours_at_any_place_and_scale() {
    for case in 0..24 {
        let (scale, mirrored, detached) = (1 + case % 2, case / 2 % 2 == 1, case / 4 % 2 == 1);
        let shift = [-3, 0, 6][case / 8];
        let (w, h) = (64 * scale, 120 * scale);
        let mut page = Page::new(w, h, 255);
        let [letters, contours] = repeated_glyphs(&mut page, scale, mirrored, shift, detached);
        page.load();
        let mask = page.result(printed_ink_mask(w, h, 4));
        assert!(letters.iter().all(|&(x, y)| mask.alpha(x, y) == 255));
        assert!(contours.iter().all(|&(x, y)| mask.alpha(x, y) == 0));
    }
}

#[test]
fn a_light_drawing_across_black_dialogue_is_kept_and_plain_paper_is_declined() {
    let (w, h) = (70, 64);
    let strokes = [24, 25, 45, 46];
    let mut page = Page::new(w, h, 255);
    for x in strokes {
        page.rect([x, 10, x + 1, 52], 12);
    }
    page.load();
    assert!(printed_ink_mask(w, h, 1).is_null());
    for x in (0..w).filter(|x| !strokes.contains(x)) {
        page.rect([x, 30, x + 1, 33], 165);
    }
    // Separate strokes, as in two vertical rows of glyphs.
    for x in strokes {
        page.rect([x, 23, x + 1, 27], 255);
    }
    page.load();
    let mask = page.result(printed_ink_mask(w, h, 1));
    assert_eq!([mask.alpha(24, 30), mask.alpha(35, 30)], [255, 0]);
}

#[test]
fn a_single_outlined_effect_does_not_take_the_drawing_line_beside_it() {
    let (w, h) = (48, 48);
    let mut page = Page::new(w, h, 170);
    page.rect([14, 12, 30, 36], 250);
    page.rect([18, 16, 21, 32], 15);
    page.rect([21, 21, 27, 24], 15);
    page.rect([31, 0, 33, h], 20);
    page.load();
    let mask = page.result(printed_ink_mask(w, h, 3));
    assert_eq!([mask.alpha(19, 22), mask.alpha(31, 22)], [255, 0]);
}

#[test]
fn a_single_outlined_effect_keeps_its_dakuten_and_leaves_far_debris() {
    let (w, h) = (120, 120);
    let mut page = Page::new(w, h, 160);
    page.rect([14, 14, 54, 54], 250);
    page.rect([20, 20, 26, 46], 15);
    page.rect([26, 30, 38, 36], 15);
    page.rect([42, 20, 46, 24], 15);
    // A speck of rock with a light ring.
    page.rect([92, 92, 105, 105], 240);
    page.rect([97, 97, 101, 101], 15);
    page.load();
    let mask = page.result(printed_ink_mask(w, h, 3));
    assert_eq!([mask.alpha(44, 22), mask.alpha(99, 99)], [255, 0]);
}

#[test]
fn glyph_masks_grow_the_ink_and_leave_out_padded_model_columns() {
    let mut scores = [0f32; 24];
    scores[6 + 1] = 0.8;
    scores[2 * 6 + 5] = 0.9;
    write(prepare_model_output(24), &scores);
    let mask = read(glyph_mask(5, 4, 6), 5 * 4 * 4);
    let alpha: Vec<_> = mask.chunks(4).map(|p| p[3]).collect();
    let row = [255, 255, 255, 0, 0];
    assert_eq!(alpha, [row, row, row, [0; 5]].concat());
}

#[test]
fn glyph_masks_take_a_weak_edge_joined_to_ink_and_no_isolated_weak_mark() {
    let mut scores = [0f32; 72];
    scores[2 * 12 + 2..][..3].copy_from_slice(&[0.9, 0.3, 0.3]);
    scores[2 * 12 + 9] = 0.43;
    write(prepare_model_output(72), &scores);
    let mask = Page::new(12, 6, 0).result(glyph_mask(12, 6, 12));
    assert_eq!([mask.alpha(5, 2), mask.alpha(9, 2)], [255, 0]);
}

#[test]
fn scene_ink_follows_outlined_glyphs_leaves_detached_art_and_declines_unclear_crops() {
    let (w, h) = (54, 86);
    let mut page = Page::drawn(w, h, |x, y| if (x + y) % 2 == 0 { 194 } else { 206 });
    for top in [10, 32, 54] {
        page.rect([18, top - 3, 35, top + 14], 254);
        page.rect([21, top, 22, top + 10], 20);
        page.rect([21, top + 9, 31, top + 10], 20);
    }
    page.rect([4, 78, 6, 79], 20);
    page.load();
    let mask = page.result(isolated_scene_ink(w, h));
    assert_eq!([mask.alpha(20, 35), mask.alpha(4, 78)], [255, 0]);
    page.rgba[..4].copy_from_slice(&[200, 70, 70, 255]);
    page.load();
    assert!(isolated_scene_ink(w, h).is_null());
    page.rgba.fill(90);
    page.load();
    assert!(isolated_scene_ink(w, h).is_null());
}

#[test]
fn unclaimed_glyphs_group_by_nearby_strokes_without_specks_and_rules() {
    let strokes = [
        [18, 20, 29, 37],
        [31, 27, 35, 34],
        [20, 44, 31, 62],
        [92, 42, 107, 65],
        [6, 95, 125, 97],
        [138, 104, 140, 106],
    ];
    Page::mask(144, 120, |x, y| {
        strokes
            .iter()
            .any(|&[l, t, r, b]| (l..r).contains(&x) && (t..b).contains(&y))
    })
    .load();
    assert_eq!(
        read(unclaimed_glyph_groups(144, 120), 9),
        [2, 18, 20, 35, 62, 92, 42, 107, 65]
    );
}

#[test]
fn a_model_seed_completes_its_stroke_and_leaves_artwork_attached_to_the_edge() {
    let side = 100;
    let mut page = Page::new(side, side, 255);
    page.rect([22, 16, 31, 51], 22);
    page.rect([56, 0, 65, 45], 22);
    page.dot(41, 34, 22);
    page.load();
    let seed = Page::mask(side, side, |x, y| {
        (22..31).contains(&x) && (16..=30).contains(&y)
            || (56..65).contains(&x) && (27..45).contains(&y)
    });
    let ptr = seed.load_mask();
    assert_eq!(complete_outlined_glyphs(side, side), ptr);
    let mask = seed.result(ptr);
    assert_eq!(mask.alpha(27, 48), 255);
    assert_eq!([mask.alpha(60, 12), mask.alpha(41, 34)], [0, 0]);
}

#[test]
fn tight_scene_masks_follow_the_white_halo_and_stop_at_joined_dark_art() {
    let (w, h) = (28, 20);
    let ink = |x, y| (10..=11).contains(&x) && (6..=14).contains(&y);
    Page::drawn(w, h, |x, y| {
        if x == 14 {
            20
        } else if ink(x, y) {
            15
        } else if (8..=13).contains(&x) && (4..=16).contains(&y) {
            255
        } else {
            180
        }
    })
    .load();
    let seed = Page::mask(w, h, ink);
    let ptr = seed.load_mask();
    assert_eq!(tight_scene_mask(w, h, 2, 5), ptr);
    let mask = seed.result(ptr);
    assert_eq!(
        [10, 9, 13, 14, 4].map(|x| mask.alpha(x, 10)),
        [255, 255, 255, 0, 0]
    );
}

#[test]
fn trimming_carves_art_lines_from_outside_and_keeps_the_glyphs() {
    let side = 48;
    let mut page = Page::new(side, side, 250);
    page.rect([20, 18, 23, 30], 20);
    page.rect([0, 24, 16, 25], 20);
    page.load();
    Page::mask(side, side, |x, y| {
        (10..30).contains(&x) && (14..34).contains(&y)
    })
    .load_mask();
    let trimmed = trim_mask(side, side, 2, true);
    let bounds = read(trim_bounds_ptr(), 4);
    let [left, top, right, bottom] = [0, 1, 2, 3].map(|i| bounds[i] as usize);
    let mask = Page::new(right - left, bottom - top, 0).result(trimmed);
    let alpha = |x: usize, y: usize| {
        if (left..right).contains(&x) && (top..bottom).contains(&y) {
            mask.alpha(x - left, y - top)
        } else {
            0
        }
    };
    assert_eq!([alpha(21, 24), alpha(12, 24)], [255, 0]);
}
