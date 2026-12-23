//! Telling sound effects from lines, tones and speed lines in the drawing.

use super::Page;
use crate::detection::*;
use crate::imaging::scene_outline;
use crate::sfx_room::sfx_panel_span;

#[test]
fn effects_use_the_span_between_continuous_panel_rules() {
    let (w, h) = (36, 14);
    let mut page = Page::new(w, h, 255);
    page.load();
    assert_eq!(sfx_panel_span(w, h, 20), 36 << 16);
    for y in 0..h {
        page.dot(5, y, 30);
        page.dot(30, y, 50);
        page.dot(17 + y / 3, y, 40);
    }
    page.load();
    assert_eq!(sfx_panel_span(w, h, 20), 6 | (30 << 16));
    assert_eq!(sfx_panel_span(w, h, 32), 31 | (36 << 16));
    assert_eq!(sfx_panel_span(w, h, 30), 0);
}

#[test]
fn redraw_is_for_broken_and_crossing_outlines_not_for_paper_and_whole_rules() {
    let (w, h) = (48, 42);
    let needs_redraw = |page: &Page| {
        page.load();
        scene_outline(w, h, 4, 4, 44, 38)
    };
    let mut page = Page::new(w, h, 255);
    page.rect([22, 12, 23, 27], 30);
    assert!(!needs_redraw(&page));
    page.rect([42, 0, 43, h], 30);
    assert!(!needs_redraw(&page));
    page.rect([42, 8, 43, 24], 255);
    assert!(needs_redraw(&page));
    let mut page = Page::new(w, h, 255);
    page.rect([0, 15, 5, 16], 30);
    page.rect([27, 37, 28, 42], 30);
    assert!(needs_redraw(&page));
}

#[test]
fn an_ink_line_entering_the_box_is_no_effect_and_isolated_punctuation_is() {
    let (w, h) = (108, 18);
    let mut page = Page::new(w, h, 255);
    let is_line = |page: &Page| {
        page.load();
        effect_is_line(w, h, 16, 92, false)
    };
    for x in [20, 42, 64] {
        page.rect([x, 9, x + 8, 10], 8);
    }
    assert!(!is_line(&page));
    page.rect([0, 9, 36, 10], 8);
    assert!(is_line(&page));
    page.rect([36, 0, 50, 1], 8);
    assert!(!is_line(&page));
}

#[test]
fn ruled_screentone_is_rejected_both_ways_unless_letters_interrupt_it() {
    for vertical in [true, false] {
        let (w, h) = if vertical { (68, 150) } else { (150, 68) };
        let mut page = Page::new(w, h, 255);
        // Without a shade the area is screentone.
        let mut probe = |areas: &[([usize; 4], Option<u8>)]| {
            for &([l, t, r, b], shade) in areas {
                for y in t..b {
                    for x in l..r {
                        let v = shade.unwrap_or(if (x + y) % 2 == 0 { 99 } else { 158 });
                        let (px, py) = if vertical { (x, y) } else { (y, x) };
                        page.dot(px, py, v);
                    }
                }
            }
            page.load();
            effect_is_ruled_tone(w, h, 17, 51, 24, 126, vertical)
        };
        let (tone, rule, letter) = ([16, 12, 52, 135], [15, 12, 16, 135], [28, 58, 31, 78]);
        assert!(probe(&[
            (tone, None),
            (rule, Some(14)),
            ([52, 12, 53, 135], Some(30))
        ]));
        assert!(!probe(&[(letter, Some(18))]));
        assert!(!probe(&[(letter, None), (rule, Some(255))]));
    }
}

#[test]
fn parallel_speedlines_are_rejected_and_broken_letter_strokes_are_not() {
    let (w, h) = (48, 96);
    let mut page = Page::new(w, h, 255);
    for x in [6, 14, 22, 30, 38] {
        page.rect([x, 0, x + 2, h], 20);
    }
    page.load();
    assert!(effect_is_speedlines(w, h, 0, 0, w, h));

    let mut page = Page::new(w, h, 255);
    page.rect([6, 0, 7, h], 20);
    page.rect([39, 0, 40, h], 20);
    for band in 0..6 {
        page.rect([10, 6 + band * 15, 34, 10 + band * 15], 15);
    }
    page.load();
    assert!(!effect_is_speedlines(w, h, 0, 0, w, h));
}
