//! Lettering on paper: balloons, captions and white margins.

use super::Page;
use crate::imaging::*;

#[test]
fn white_dialogue_accepts_faint_ink_and_rejects_artwork_entering_the_box() {
    let mut page = Page::new(48, 34, 255);
    page.rect([20, 10, 21, 24], 12);
    page.dot(28, 16, 230);
    page.load();
    let fill = page.result(white_balloon_fill(48, 34, 6, 4, 42, 30, false));
    assert_eq!(fill.pixel(28, 16), [255; 4]);
    assert_eq!(fill.alpha(5, 16), 0);
    page.rect([0, 19, 48, 20], 226);
    page.load();
    assert!(white_balloon_fill(48, 34, 6, 4, 42, 30, false).is_null());
    assert!(white_balloon_fill(48, 34, 0, 4, 42, 30, false).is_null());
}

#[test]
fn enclosed_paper_follows_the_frame_and_declines_open_lines_and_patterns() {
    for scale in [1, 2] {
        let (w, h) = (80 * scale, 64 * scale);
        let mut page = Page::new(w, h, 255);
        let draw = |page: &mut Page, edges: [usize; 4], v| page.rect(edges.map(|e| e * scale), v);
        let fill = |page: &Page| {
            page.load();
            let [l, t, r, b] = [15, 14, 65, 49].map(|e| e * scale);
            white_balloon_fill(w, h, l, t, r, b, true)
        };
        draw(&mut page, [16, 8, 64, 54], 0);
        draw(&mut page, [18, 10, 62, 52], 255);
        draw(&mut page, [24, 21, 26, 36], 0);
        draw(&mut page, [57, 25, 60, 28], 60);
        let mask = page.result(fill(&page));
        assert_eq!(mask.alpha(59 * scale, 26 * scale), 255);
        assert_eq!(mask.alpha(16 * scale, 26 * scale), 0);
        // The same sheet of paper contains another column above this OCR box.
        draw(&mut page, [30, 11, 35, 13], 30);
        let joined = page.result(fill(&page));
        assert_eq!(joined.alpha(32 * scale, 12 * scale), 0);
        draw(&mut page, [16, 8, 19, 12], 255);
        assert!(fill(&page).is_null());
        draw(&mut page, [16, 8, 19, 10], 0);
        draw(&mut page, [16, 10, 18, 12], 0);
        draw(&mut page, [32, 18, 42, 43], 203);
        assert!(fill(&page).is_null());
    }
}

#[test]
fn a_pointed_caption_keeps_the_textured_corners_of_its_box() {
    let mut page = Page::drawn(100, 100, |x, y| match x.abs_diff(50) + y.abs_diff(50) {
        0..40 => 255,
        40..=42 => 0,
        _ => ((x + y) % 80) as u8,
    });
    page.rect([40, 50, 60, 51], 0);
    page.load();
    let mask = page.result(white_balloon_fill(100, 100, 9, 9, 92, 92, true));
    assert_eq!([mask.alpha(50, 50), mask.alpha(16, 16)], [255, 0]);
    let clip = page.result(cleanup_balloon(100, 100, 9, 9, 92, 92));
    assert_eq!([clip.alpha(50, 50), clip.alpha(16, 16)], [255, 0]);
}

#[test]
fn balloon_fill_removes_enclosed_letters_but_not_a_stroke_joined_to_the_art() {
    let mut page = Page::new(48, 34, 255);
    page.rect([18, 10, 19, 23], 0);
    page.rect([24, 10, 25, 23], 0);
    page.rect([26, 10, 27, 23], 243);
    page.rect([0, 14, 11, 18], 0);
    page.load();
    let out = page.result(balloon_fill(48, 34, 6, 4, 42, 30, false));
    assert_eq!([18, 26, 9, 0].map(|x| out.alpha(x, 15)), [255, 255, 0, 0]);
}

#[test]
fn an_oval_balloon_loses_pale_residue_and_keeps_its_dark_corners() {
    let side = 54;
    let mut page = Page::drawn(side, side, |x, y| {
        let outside = (x as f64 - 26.5).hypot(y as f64 - 26.5) >= 29.0;
        let text = (15..35).contains(&x) && (20..29).contains(&y);
        if outside || text {
            0
        } else if (x, y) == (27, 11) {
            245
        } else {
            255
        }
    });
    page.load();
    let clean = page.result(balloon_fill(side, side, 4, 4, 50, 50, true));
    assert_eq!(clean.alpha(27, 11), 255);
    assert_eq!(clean.alpha(25, 23), 255);
    assert_eq!(clean.alpha(4, 4), 0);

    page.dot(27, 15, 239);
    page.load();
    let white = page.result(white_balloon_fill(side, side, 4, 4, 50, 50, false));
    assert_eq!(white.shade(27, 15), 255);
    assert_eq!(white.alpha(4, 4), 0);
}

#[test]
fn a_narrow_effect_beside_a_panel_edge_is_isolated_without_the_edge() {
    let mut page = Page::new(64, 80, 255);
    page.rect([52, 0, 53, 80], 0);
    page.rect([37, 23, 52, 29], 0);
    page.load();
    let patch = page.result(balloon_fill(64, 80, 4, 4, 60, 76, false));
    assert_eq!([patch.alpha(51, 25), patch.alpha(52, 25)], [255, 0]);
}

#[test]
fn an_isolated_balloon_needs_plain_paper_between_letters_and_line_art() {
    let mut page = Page::new(60, 60, 255);
    page.rect([22, 20, 23, 39], 0);
    page.rect([30, 20, 31, 39], 0);
    page.load();
    assert!(!isolated_balloon_fill(60, 60, 6, 6, 54, 54).is_null());
    page.rect([0, 17, 60, 18], 0);
    page.load();
    assert!(isolated_balloon_fill(60, 60, 6, 6, 54, 54).is_null());
}

#[test]
fn white_side_notes_are_filled_at_every_page_edge_and_the_rule_beside_them_stays() {
    for edge in 0..4u8 {
        let (width, height) = if edge < 2 { (80, 112) } else { (112, 80) };
        let at = |x: usize, y: usize| match edge {
            0 => (x, y),
            1 => (width - 1 - x, y),
            2 => (y, x),
            _ => (y, height - 1 - x),
        };
        let mut page = Page::new(width, height, 255);
        let mut put = |x, y, v| {
            let (x, y) = at(x, y);
            page.dot(x, y, v);
        };
        for y in 3..105 {
            for x in 46..50 {
                put(x, y, 24);
            }
        }
        for row in [24, 44, 70] {
            for y in row..row + 9 {
                for x in [4, 5, 12, 13, 26, 27, 40, 41] {
                    put(x, y, 35);
                }
                put(42, y, 250);
            }
        }
        let [l, t, r, b] = [
            [0, 16, 49, 90],
            [31, 16, 80, 90],
            [16, 0, 90, 49],
            [16, 31, 90, 80],
        ][usize::from(edge)];
        page.load();
        let mask = page.result(white_margin_fill(width, height, l, t, r, b, edge));
        let (x, y) = at(42, 24);
        assert_eq!(mask.pixel(x, y), [255; 4]);
        let (x, y) = at(47, 56);
        assert_eq!(mask.alpha(x, y), 0);
        let (x, y) = at(0, 32);
        page.dot(x, y, 130);
        page.load();
        assert!(white_margin_fill(width, height, l, t, r, b, edge).is_null());
    }
}

#[test]
fn a_narration_box_with_compression_noise_is_filled_up_to_its_frame() {
    let (w, h) = (90, 120);
    // Dark artwork outside the box.
    let mut page = Page::drawn(w, h, |x, y| {
        if (15..75).contains(&x) && (12..108).contains(&y) {
            255
        } else if (x + y) % 2 == 0 {
            110
        } else {
            165
        }
    });
    // A 2 px black frame.
    for y in 12..108 {
        for x in 15..75 {
            if !(17..73).contains(&x) || !(14..106).contains(&y) {
                page.dot(x, y, 0);
            }
        }
    }
    // One interior pixel in seven is off white, so fewer than 90% reach 250.
    let mut count = 0;
    for y in 18..102 {
        for x in 20..70 {
            count += 1;
            if count % 7 == 0 {
                page.dot(x, y, 245);
            }
        }
    }
    // Kanji and furigana near the right border, whose light grey halo pinches
    // off a white pocket.
    for y in 26..56 {
        page.dot(72, y, 215);
        page.dot(71, y, if (32..44).contains(&y) { 220 } else { 246 });
        if (30..46).contains(&y) {
            page.dot(70, y, 25);
            page.dot(69, y, 225);
        }
        page.dot(64, y, 20);
        page.dot(52, y, 20);
    }
    page.load();
    let filled = page.result(white_balloon_fill(w, h, 18, 16, 76, 104, true));
    assert_eq!([70, 64, 52].map(|x| filled.alpha(x, 36)), [255; 3]);
    assert_eq!([15, 74, 73].map(|x| filled.alpha(x, 40)), [0; 3]);
    let clip = page.result(cleanup_balloon(w, h, 18, 16, 76, 104));
    assert_eq!([70, 64, 52].map(|x| clip.alpha(x, 36)), [255; 3]);
}

#[test]
fn a_black_narration_box_is_filled_black_and_an_open_dark_sky_is_not() {
    let (w, h) = (80, 100);
    let mut page = Page::drawn(w, h, |x, y| {
        if (16..64).contains(&x) && (14..86).contains(&y) {
            if (x + y) % 5 == 0 { 12 } else { 4 }
        } else if (14..66).contains(&x) && (12..88).contains(&y) {
            255
        } else {
            220
        }
    });
    // White strokes, and a dark halo near the right edge.
    page.rect([63, 26, 64, 74], 50);
    page.rect([56, 32, 57, 60], 248);
    page.rect([55, 32, 56, 60], 245);
    page.rect([39, 32, 41, 60], 246);
    page.load();
    let dark = page.result(dark_balloon_fill(w, h, 18, 16, 62, 84));
    for (x, y) in [(56, 40), (40, 45)] {
        let [r, g, b, a] = dark.pixel(x, y);
        assert_eq!(a, 255);
        assert!(r <= 24 && g <= 24 && b <= 24);
    }
    assert_eq!([dark.alpha(14, 40), dark.alpha(65, 40)], [0, 0]);

    // Opened to the edge of the crop it could be a night panel.
    page.rect([0, 40, 21, 50], 4);
    page.load();
    assert!(dark_balloon_fill(w, h, 18, 16, 62, 84).is_null());
}
