//! Growing a verified selection over the rest of its letters.

use super::Page;
use crate::imaging::*;

/// A mask that selects `areas`, each `[left, top, right, bottom)`.
fn selection(page: &Page, areas: &[[usize; 4]]) -> Page {
    Page::mask(page.width, page.height, |x, y| {
        areas
            .iter()
            .any(|&[l, t, r, b]| (l..r).contains(&x) && (t..b).contains(&y))
    })
}

#[test]
fn a_selected_stroke_is_completed_and_unselected_art_beside_it_is_not() {
    let (w, h) = (64, 105);
    let mut page = Page::new(w, h, 240);
    page.rect([15, 15, 22, 90], 12);
    page.rect([43, 15, 50, 90], 12);
    page.load();
    let seed = selection(&page, &[[15, 15, 22, 23]]);
    let complete = |coverage| {
        seed.load_mask();
        complete_scene_strokes(w, h, 0, 0, w as i32, h as i32, coverage)
    };
    let mask = page.result(complete(0.05));
    assert_eq!([mask.alpha(17, 80), mask.alpha(44, 80)], [255, 0]);
    // A small overlap must not extend a verified effect past its box.
    assert!(complete(0.20).is_null());
}

#[test]
fn white_letters_are_selected_without_artwork_at_the_edge_of_the_crop() {
    let mut page = Page::new(100, 100, 255);
    for area in [
        [15, 15, 25, 30],
        [40, 35, 50, 50],
        [60, 65, 70, 80],
        [88, 0, 95, 100],
    ] {
        page.rect(area, 0);
    }
    page.load();
    let mask = page.result(white_letter_mask(100, 100, false));
    assert_eq!([mask.alpha(20, 20), mask.alpha(90, 50)], [255, 0]);
}

#[test]
fn a_keyline_is_taken_around_selected_letters_and_not_from_paper_or_other_art() {
    let mut page = Page::new(100, 100, 130);
    page.rect([20, 20, 35, 45], 255);
    page.rect([0, 70, 100, 95], 255); // paper that reaches the edge of the crop
    page.rect([55, 25, 70, 45], 255); // art without a selected letter
    page.load();
    selection(&page, &[[24, 23, 32, 42], [25, 75, 35, 90]]).load_mask();
    let mask = page.result(complete_letter_keylines(100, 100, 15, 15, 75, 95));
    assert_eq!(mask.alpha(21, 21), 255);
    assert_eq!(mask.alpha(15, 80), 0);
    assert_eq!(mask.alpha(21, 80), 255, "a narrow light fringe is taken");
    assert_eq!([mask.alpha(40, 50), mask.alpha(60, 30)], [0, 0]);
}

#[test]
fn a_large_caption_takes_its_white_backing_and_not_the_paper_beside_it() {
    let (w, h) = (100, 300);
    let mut page = Page::new(w, h, 130);
    page.rect([20, 20, 60, 280], 255);
    page.rect([80, 0, w, h], 255);
    page.load();
    selection(&page, &[[25, 20, 55, 280]]).load_mask();
    let mask = page.result(complete_letter_keylines(w, h, 15, 15, 65, 285));
    assert_eq!(
        [21, 58, 85, 10].map(|x| mask.alpha(x, 150)),
        [255, 255, 0, 0]
    );
}

#[test]
fn an_underline_below_the_letters_is_taken() {
    let (w, h) = (90, 70);
    let mut page = Page::new(w, h, 245);
    page.rect([28, 20, 54, 38], 25);
    page.rect([32, 44, 51, 47], 90);
    page.rect([6, 0, 10, 15], 15); // a border that comes in from the top
    page.load();
    selection(&page, &[[28, 20, 54, 38]]).load_mask();
    let mask = page.result(include_isolated_text_marks(w, h, 20, 15, 65, 55, false));
    assert_eq!([mask.alpha(40, 45), mask.alpha(7, 5)], [255, 0]);
}

#[test]
fn a_field_of_debris_is_skipped_and_dots_do_not_lead_from_one_to_the_next() {
    let (w, h) = (100, 80);
    let marks = |dots: &[[usize; 2]]| {
        let mut page = Page::new(w, h, 245);
        page.rect([14, 18, 24, 30], 20);
        for &[x, y] in dots {
            page.rect([x, y, x + 3, y + 3], 25);
        }
        page.load();
        selection(&page, &[[14, 18, 24, 30]]).load_mask();
        include_isolated_text_marks(w, h, 10, 10, 90, 70, false)
    };
    let debris: Vec<_> = (0..18).map(|i| [30 + i % 6 * 8, 20 + i / 6 * 8]).collect();
    assert!(marks(&debris).is_null());
    // 10 px from the letters, and 20 px from the first dot.
    let mask = Page::new(w, h, 0).result(marks(&[[34, 20], [54, 20]]));
    assert_eq!([mask.alpha(35, 21), mask.alpha(55, 21)], [255, 0]);
}

#[test]
fn a_caption_mask_keeps_to_both_models_unless_they_hardly_agree() {
    let both = |scene: fn(usize) -> bool, glyphs: fn(usize) -> bool| {
        let scene = Page::mask(100, 1, |x, _| scene(x));
        scene.load();
        Page::mask(100, 1, |x, _| glyphs(x)).load_mask();
        supported_caption_alpha(100)
    };
    let mask = Page::new(100, 1, 0).result(both(|x| x < 80, |x| x % 2 == 0));
    for x in 0..100 {
        let expected = if x < 80 && x % 2 == 0 { 255 } else { 0 };
        assert_eq!(mask.alpha(x, 0), expected);
    }
    assert!(both(|_| true, |x| x < 30).is_null());
}

#[test]
fn an_ellipsis_needs_three_dots_and_stays_inside_the_caption() {
    let mut page = Page::new(60, 60, 255);
    page.rect([19, 11, 24, 16], 145);
    for y in [12, 22, 32] {
        page.rect([20, y, 23, y + 3], 0);
    }
    page.rect([45, 45, 48, 48], 0);
    page.load();
    selection(&page, &[]).load_mask();
    let mask = page.result(include_caption_ellipses(60, 60, 14.5, 5.0, 52.0, 51.2));
    assert_eq!([12, 22, 32].map(|y| mask.alpha(20, y)), [255; 3]);
    assert_eq!(mask.alpha(45, 45), 0);
    for y in 0..60 {
        for x in 0..60 {
            let inside = (15..52).contains(&x) && (5..52).contains(&y);
            assert!(inside || mask.alpha(x, y) == 0, "({x},{y}) is outside");
        }
    }
}
