//! Synthetic page ink with deliberately over-inclusive detector masks (#57).
use super::*;
use image::Rgb;

fn page() -> RgbImage {
    RgbImage::from_pixel(800, 1137, Rgb([255; 3]))
}

fn black(page: &mut RgbImage, x: u32, y: u32, w: u32, h: u32) {
    for yy in y..y + h {
        for xx in x..x + w {
            page.put_pixel(xx, yy, Rgb([0; 3]));
        }
    }
}

fn ring(page: &mut RgbImage, cx: i32, cy: i32, r: i32) {
    for y in -r..=r {
        for x in -r..=r {
            if ((r - 2).pow(2)..=r * r).contains(&(x * x + y * y)) {
                page.put_pixel((cx + x) as u32, (cy + y) as u32, Rgb([0; 3]));
            }
        }
    }
}

fn layout(page: &RgbImage, proposals: &[(u8, [i64; 4])]) -> Layout {
    let block = |&(label, [l, t, r, b]): &(u8, [i64; 4])| {
        let pixels = vec![255; ((r - l) * (b - t)) as usize];
        (label, InstanceMask::new(l, t, r, b, pixels))
    };
    layout_masks(page, proposals.iter().map(block))
}

fn layout_masks(page: &RgbImage, proposals: impl Iterator<Item = (u8, InstanceMask)>) -> Layout {
    let mut masks = HashMap::new();
    let mut detections = Vec::new();
    for (query, (label, mask)) in proposals.enumerate() {
        let query = query as u32;
        detections.push(Detection {
            query,
            label,
            score: 0.88,
            rect: mask.rect(),
            mask: InstanceMask::default(),
        });
        masks.insert(query, mask);
    }
    Plan {
        width: page.width(),
        height: page.height(),
        detections,
        support: HashMap::new(),
        recovered: HashSet::new(),
        probes: Vec::new(),
        notes: Vec::new(),
        queries: masks.keys().copied().collect(),
    }
    .finish(&masks, page, true)
    .unwrap()
}

#[test]
fn thought_trail_is_outside_both_the_reading_and_the_repair() {
    let mut p = page();
    black(&mut p, 202, 1020, 4, 23);
    black(&mut p, 196, 1028, 22, 3);
    black(&mut p, 165, 1051, 80, 2); // bottom of balloon
    ring(&mut p, 214, 1071, 10);
    ring(&mut p, 203, 1100, 6);
    let result = layout(
        &p,
        &[
            (DIALOGUE, [193, 1017, 228, 1115]),
            (BALLOON, [165, 974, 245, 1053]),
        ],
    );
    assert_eq!(result.texts.len(), 1);
    let text = &result.texts[0];
    assert!((1043.0..1051.0).contains(&text.rect.bottom));
    assert_eq!(text.balloon, Some(result.balloons[0]));
    let mask = text.mask.as_ref().unwrap();
    assert_ne!(mask.at(203, 1042), 0);
    for y in 1050..1115 {
        for x in 165..245 {
            assert_eq!(mask.at(x, y), 0, "{x},{y}");
        }
    }
}

#[test]
fn hollow_letters_inside_a_balloon_are_not_a_thought_trail() {
    let mut p = page();
    for y in [120, 147, 174] {
        ring(&mut p, 240, y, 10);
    }
    let result = layout(
        &p,
        &[
            (DIALOGUE, [226, 107, 254, 188]),
            (BALLOON, [190, 80, 290, 215]),
        ],
    );
    assert_eq!(result.texts.len(), 1);
    let text = &result.texts[0];
    assert!(text.rect.bottom >= 185.0);
    assert_ne!(text.mask.as_ref().unwrap().at(240, 184), 0);
}

#[test]
fn strain_lines_and_stray_drops_do_not_get_a_second_dialogue_entry() {
    let mut p = page();
    black(&mut p, 562, 960, 4, 34);
    black(&mut p, 555, 974, 19, 3);
    for i in 0..24 {
        black(&mut p, 590 + i / 3, 962 + i, 2, 1);
        black(&mut p, 605, 958 + i, 2, 1);
        black(&mut p, 622 - i / 3, 966 + i, 2, 1);
    }
    black(&mut p, 610, 990, 4, 5);
    black(&mut p, 590, 987, 3, 4);
    let result = layout(
        &p,
        &[
            (BALLOON, [530, 920, 660, 1020]),
            (DIALOGUE, [551, 956, 578, 997]),
            (DIALOGUE, [586, 955, 628, 998]),
        ],
    );
    assert_eq!(result.texts.len(), 1);
    assert_ne!(result.texts[0].mask.as_ref().unwrap().at(562, 961), 0);
}

#[test]
fn three_exclamations_keep_their_stems_and_dots() {
    for slant in [false, true] {
        let mut p = page();
        for x in [590, 603, 616] {
            for i in 0..24 {
                black(
                    &mut p,
                    x + if slant { (24 - i) / 5 } else { 0 },
                    961 + i,
                    3,
                    1,
                );
            }
            black(&mut p, x, 989, 3, 4);
        }
        let result = layout(
            &p,
            &[
                (BALLOON, [530, 920, 660, 1020]),
                (DIALOGUE, [586, 955, 628, 998]),
            ],
        );
        assert_eq!(result.texts.len(), 1);
        let mask = result.texts[0].mask.as_ref().unwrap();
        for x in [590, 603, 616] {
            assert_ne!(mask.at(x + 2, 979), 0);
            assert_ne!(mask.at(x, 991), 0);
        }
    }
}

#[test]
fn a_drawing_cut_off_by_the_proposal_is_not_a_word() {
    // A hanging sign: its arm carries on to the left of the proposal.
    let mut p = page();
    black(&mut p, 637, 1051, 9, 18);
    black(&mut p, 612, 1060, 26, 8);
    black(&mut p, 600, 1055, 12, 18);
    black(&mut p, 643, 1082, 3, 3);
    let region = (EFFECT, [634, 1043, 650, 1089]);
    assert!(layout(&p, &[region]).texts.is_empty());
    // Two whole glyphs in the same box, one of them touching the drawing.
    let mut p = page();
    black(&mut p, 600, 1056, 35, 2);
    for y in [1045, 1067] {
        black(&mut p, 635, y, 13, 3);
        black(&mut p, 640, y, 3, 19);
        black(&mut p, 635, y + 11, 13, 3);
    }
    assert_eq!(layout(&p, &[region]).texts.len(), 1);
}

#[test]
fn a_short_trail_under_a_balloon_drawn_in_one_line_is_left_alone() {
    // As on a scaled page: the outline dips into the proposal and the last
    // circle is seven pixels across.
    let mut p = page();
    black(&mut p, 199, 1033, 21, 3);
    black(&mut p, 208, 1023, 3, 22);
    black(&mut p, 165, 1059, 38, 2);
    black(&mut p, 203, 1059, 2, 12);
    black(&mut p, 203, 1069, 19, 2);
    black(&mut p, 220, 1059, 2, 12);
    black(&mut p, 220, 1059, 40, 2);
    ring(&mut p, 215, 1091, 7);
    for x in 215..222 {
        for y in 1106..1113 {
            if x == 215 || x == 221 || y == 1106 || y == 1112 {
                black(&mut p, x, y, 1, 1);
            }
        }
    }
    let result = layout(
        &p,
        &[
            (DIALOGUE, [193, 1017, 228, 1115]),
            (BALLOON, [165, 974, 260, 1072]),
        ],
    );
    let mask = result.texts[0].mask.as_ref().unwrap();
    assert_ne!(mask.at(209, 1044), 0);
    for y in 1059..1115 {
        for x in 193..228 {
            assert_eq!(mask.at(x, y), 0, "{x},{y}");
        }
    }
}

#[test]
fn grey_strain_lines_count_as_whole_strokes() {
    let mut p = page();
    let grey = |p: &mut RgbImage, x, y, h| {
        for yy in y..y + h {
            let v = if yy % 5 == 0 { 130 } else { 90 };
            p.put_pixel(x, yy, Rgb([v; 3]));
        }
    };
    for (x, y, h) in [
        (609, 982, 16),
        (614, 984, 18),
        (618, 987, 16),
        (622, 983, 18),
    ] {
        grey(&mut p, x, y, h);
    }
    black(&mut p, 606, 1009, 4, 4);
    let balloon = (BALLOON, [530, 920, 660, 1040]);
    let region = (EFFECT, [600, 978, 630, 1027]);
    assert!(layout(&p, &[balloon, region]).texts.is_empty());
    // Two strokes and a comma are a word.
    let mut p = page();
    grey(&mut p, 609, 982, 16);
    grey(&mut p, 622, 988, 12);
    black(&mut p, 606, 1009, 4, 4);
    assert_eq!(layout(&p, &[balloon, region]).texts.len(), 1);
}

#[test]
fn broken_line_survives_where_it_touches_an_effect_at_the_page_edge() {
    let mut p = page();
    for y in 765..1137 {
        if y % 48 < 39 {
            black(&mut p, 278 + (y - 765) / 20, y, 2, 1);
        }
    }
    for y in [788, 875, 962, 1049] {
        black(&mut p, 320, y, 5, 60);
        black(&mut p, 278 + (y - 765) / 20, y + 10, 66 - (y - 765) / 20, 3);
        black(&mut p, 302, y + 35, 42, 4);
    }
    // A letter reaches into a gap between two dashes (903..912).
    black(&mut p, 284, 906, 38, 2);
    let result = layout(&p, &[(EFFECT, [275, 765, 355, 1137])]);
    assert_eq!(result.texts.len(), 1);
    let mask = result.texts[0].mask.as_ref().unwrap();
    assert_ne!(mask.at(285, 906), 0, "letter in the gap");
    for y in 765..1137 {
        if y % 48 < 39 {
            for x in 277..281 {
                assert_eq!(mask.at(x + (y - 765) / 20, y), 0, "{x},{y}");
            }
        }
    }
    for y in [788, 875, 962, 1049] {
        assert_ne!(mask.at(320, y), 0);
        assert_ne!(mask.at(303, y + 10), 0);
    }
}

#[test]
fn thought_circles_on_their_own_do_not_create_a_line() {
    let mut p = page();
    ring(&mut p, 353, 389, 12);
    ring(&mut p, 360, 422, 7);
    let result = layout(
        &p,
        &[
            (BALLOON, [280, 200, 390, 365]),
            (DIALOGUE, [337, 371, 371, 436]),
        ],
    );
    assert!(result.texts.is_empty());
    assert_eq!(result.balloons.len(), 1);
}

#[test]
fn uneven_kana_strokes_without_drops_are_not_strain_marks() {
    let mut p = page();
    black(&mut p, 590, 955, 3, 18);
    black(&mut p, 608, 955, 3, 32);
    let result = layout(
        &p,
        &[
            (BALLOON, [530, 920, 660, 1020]),
            (DIALOGUE, [586, 950, 617, 994]),
        ],
    );
    assert_eq!(result.texts.len(), 1);
    assert_ne!(result.texts[0].mask.as_ref().unwrap().at(609, 986), 0);
}

#[test]
fn a_single_bold_exclamation_on_art_is_not_a_pair_of_silhouettes() {
    let mut p = page();
    black(&mut p, 100, 300, 8, 30);
    black(&mut p, 100, 334, 8, 8);
    let result = layout(&p, &[(EFFECT, [98, 299, 110, 343])]);
    assert_eq!(result.texts.len(), 1);
    let mask = result.texts[0].mask.as_ref().unwrap();
    assert_ne!(mask.at(104, 304), 0);
    assert_ne!(mask.at(104, 338), 0);
}

#[test]
fn a_slanted_line_through_a_wide_effect_survives_in_every_effect_mask() {
    let mut p = page();
    let line = |y: u32| 278 + (y - 765) * 19 / 100;
    for y in 765..1137 {
        // Screentone getting darker towards the bottom.
        for x in 200..440 {
            if (x + y) % 2 == 0 {
                p.put_pixel(x, y, Rgb([250 - ((y - 765) / 2) as u8; 3]));
            }
        }
        if y % 90 < 82 {
            black(&mut p, line(y), y, 3, 1);
        }
    }
    for y in [830, 920, 1010] {
        black(&mut p, 370, y, 8, 70);
        black(&mut p, line(y + 15), y + 15, 110, 4);
        black(&mut p, 350, y + 40, 60, 4);
        black(&mut p, 230, y, 12, 60);
    }
    let result = layout(
        &p,
        &[
            (EFFECT, [265, 765, 438, 1137]),
            (EFFECT, [210, 820, 300, 1100]),
        ],
    );
    assert_eq!(result.texts.len(), 2);
    for text in &result.texts {
        let mask = text.mask.as_ref().unwrap();
        for y in (765..1137).filter(|y| y % 90 < 82) {
            for x in line(y)..line(y) + 3 {
                assert_eq!(mask.at(x.into(), y.into()), 0, "{x},{y}");
            }
        }
    }
    let wide = result.texts[0].mask.as_ref().unwrap();
    assert_ne!(wide.at(372, 850), 0);
    assert_ne!(wide.at(360, 847), 0);
}

#[test]
fn a_long_stroke_of_the_effect_itself_is_not_a_line_of_the_drawing() {
    let mut p = page();
    black(&mut p, 320, 600, 4, 190);
    for x in [300, 345] {
        black(&mut p, x, 810, 5, 40);
    }
    let result = layout(&p, &[(EFFECT, [295, 595, 355, 855])]);
    let mask = result.texts[0].mask.as_ref().unwrap();
    assert_ne!(mask.at(321, 700), 0);
}

/// Three glyphs of strokes in a column, with a white edge of `edge` pixels.
fn lettering(p: &mut RgbImage, x: u32, y: u32, edge: u32) {
    for (pad, v) in [(edge, 255), (0, 0)] {
        for y in [y, y + 24, y + 48] {
            for (dx, dy, w, h) in [(0, 0, 16, 3), (7, 0, 3, 18), (0, 9, 16, 3)] {
                for yy in y + dy - pad..y + dy + h + pad {
                    for xx in x + dx - pad..x + dx + w + pad {
                        p.put_pixel(xx, yy, Rgb([v; 3]));
                    }
                }
            }
        }
    }
}

#[test]
fn a_stroke_that_the_box_missed_goes_with_its_letter() {
    let mut p = page();
    lettering(&mut p, 300, 200, 4);
    // The left stroke of a letter such as ほ, then a line of the drawing and dots of a tone, all
    // left of the box.
    black(&mut p, 290, 225, 5, 16);
    black(&mut p, 287, 150, 3, 60);
    for y in [252, 258, 264] {
        black(&mut p, 290, y, 3, 3);
    }
    let result = layout(
        &p,
        &[
            (BALLOON, [240, 130, 380, 340]),
            (DIALOGUE, [297, 195, 321, 272]),
        ],
    );
    let mask = result.texts[0].mask.as_ref().unwrap();
    for (x, y) in [(290, 225), (294, 240), (292, 232)] {
        assert_ne!(mask.at(x, y), 0, "left behind {x},{y}");
    }
    for (x, y) in [(288, 200), (291, 253), (291, 265)] {
        assert_eq!(mask.at(x, y), 0, "{x},{y} is not a letter");
    }
}

#[test]
fn stairs_beside_a_caption_keep_every_tread_up_to_its_white_edge() {
    let mut p = page();
    for x in 260..400 {
        for y in 180..300 {
            p.put_pixel(x, y, Rgb([224; 3]));
        }
    }
    for y in (190..290).step_by(12) {
        black(&mut p, 300, y, 70, 1);
    }
    lettering(&mut p, 300, 200, 4);
    let result = layout(&p, &[(DIALOGUE, [294, 195, 321, 272])]);
    let mask = result.texts[0].mask.as_ref().unwrap();
    for y in 196..271 {
        for x in 296..320 {
            let [v, ..] = p.get_pixel(x, y).0;
            // `protect_connected_artwork` keeps two pixels around each tread.
            let beside_tread = x >= 316 && (y + 2 - 190) % 12 <= 4;
            if (v == 0 || v == 255) && !beside_tread {
                assert_ne!(mask.at(x.into(), y.into()), 0, "left behind {x},{y}");
            }
        }
    }
    for y in 196..271 {
        for x in 326..334 {
            assert_eq!(mask.at(x, y), 0, "stairs {x},{y}");
        }
    }
}

#[test]
fn the_outline_of_a_balloon_no_larger_than_its_words_is_kept() {
    let mut p = page();
    let on_outline = |x: i32, y: i32| {
        let r = f64::from((x - 300).pow(2)) / 625.0 + f64::from((y - 233).pow(2)) / 2025.0;
        (0.94..=1.04).contains(&r)
    };
    for y in 180..290 {
        for x in 270..330 {
            if on_outline(x, y) {
                p.put_pixel(x as u32, y as u32, Rgb([170; 3]));
            }
        }
    }
    lettering(&mut p, 292, 200, 0);
    let result = layout(&p, &[(DIALOGUE, [276, 190, 325, 276])]);
    let mask = result.texts[0].mask.as_ref().unwrap();
    for y in 180..290 {
        for x in 270..330 {
            let (xx, yy) = (i64::from(x), i64::from(y));
            if on_outline(x, y) {
                assert_eq!(mask.at(xx, yy), 0, "outline {x},{y}");
            } else if p.get_pixel(x as u32, y as u32).0[0] == 0 {
                assert_ne!(mask.at(xx, yy), 0, "letter {x},{y}");
            }
        }
    }
}

fn miniature(rx: i32, ry: i32, gap: bool) -> RgbImage {
    let mut p = page();
    for y in -ry..=ry {
        for x in -rx..=rx {
            let r = (x as f64 / rx as f64).powi(2) + (y as f64 / ry as f64).powi(2);
            if (0.88..=1.06).contains(&r) && !(gap && y < 0 && x.abs() <= 4) {
                p.put_pixel((530 + x) as u32, (360 + y) as u32, Rgb([198; 3]));
            }
        }
    }
    for y in [349, 358, 367] {
        black(&mut p, 526, y, 8, 2);
        black(&mut p, 529, y - 1, 2, 6);
    }
    p
}

#[test]
fn miniature_dialogue_keeps_its_editor_entry_but_sends_no_mask_to_the_repair_model() {
    let p = miniature(13, 19, false);
    let text = (DIALOGUE, [524, 347, 536, 373]);
    let balloon = (BALLOON, [516, 340, 545, 381]);
    for proposals in [&[text, balloon][..], &[text][..]] {
        let output = layout(&p, proposals);
        assert_eq!(output.texts.len(), 1);
        assert!(output.texts[0].mask.is_none());
        assert!(output.encode().1.is_empty());
    }
}

#[test]
fn miniature_guard_does_not_read_beyond_a_page_or_suppress_an_effect() {
    let p = miniature(13, 19, false);
    for bounds in [[0, 0, 12, 26], [788, 1111, 800, 1137]] {
        let [l, t, r, b] = bounds;
        assert!(!artwork::miniature_balloon(
            &p,
            Rect::new(l as f64, t as f64, r as f64, b as f64)
        ));
    }
    let output = layout(&p, &[(EFFECT, [524, 347, 536, 373])]);
    assert!(output.texts[0].mask.is_some());
}

#[test]
fn an_open_arc_or_roomy_balloon_is_not_a_miniature() {
    for p in [miniature(13, 19, true), miniature(32, 42, false)] {
        let output = layout(&p, &[(DIALOGUE, [524, 347, 536, 373])]);
        assert_ne!(output.texts[0].mask.as_ref().unwrap().at(530, 358), 0);
    }
}

#[test]
fn a_caption_on_plain_paper_is_covered_whole_and_no_wider() {
    let mut p = page();
    lettering(&mut p, 300, 200, 0);
    let result = layout(&p, &[(DIALOGUE, [294, 195, 321, 272])]);
    let mask = result.texts[0].mask.as_ref().unwrap();
    for (x, y, pixel) in p.enumerate_pixels() {
        if pixel.0[0] < 128 {
            assert_ne!(mask.at(i64::from(x), i64::from(y)), 0, "letter {x},{y}");
        }
    }
    assert_eq!(mask.at(286, 190), 0);
}

// Exercise the stored masks from Plan::finish, not a hand-painted repair mask.
fn interrupted_balloon(gap: i32, panel: bool, label: u8) -> Vec<u8> {
    let mut p = page();
    for y in 48..153 {
        for x in 48..153 {
            if x % 4 == 0 && y % 4 == 0 && (x - 100_i32).pow(2) + (y - 100_i32).pow(2) > 42 * 42 {
                p.put_pixel(x as u32, y as u32, Rgb([60; 3]));
            }
        }
    }
    ring(&mut p, 100, 100, 40);
    black(&mut p, 97, 90, 5, 20);
    black(&mut p, 99, 139, 2, 8); // tail
    for x in 100 - gap..=100 + gap {
        for y in 49..74 {
            p.put_pixel(x as u32, y, Rgb([255; 3]));
        }
    }
    black(&mut p, 98, 53, 3, 17);
    black(&mut p, 94, 56, 12, 3);
    if panel {
        black(&mut p, 60, 40, 2, 120);
    }
    let result = layout(
        &p,
        &[
            (BALLOON, [60, 60, 141, 141]),
            (DIALOGUE, [97, 90, 102, 110]),
            (label, [94, 53, 106, 70]),
        ],
    );
    assert_eq!(result.texts.len(), 2);
    let mut rgba = Vec::new();
    let mut mask = Vec::new();
    for y in 48..153 {
        for x in 48..153 {
            rgba.extend(p.get_pixel(x, y).0);
            rgba.push(255);
            let alpha = result
                .texts
                .iter()
                .map(|t| t.mask.as_ref().unwrap().at(x.into(), y.into()))
                .max()
                .unwrap();
            mask.extend([0, 0, 0, alpha]);
        }
    }
    let out = crate::cleanup::balloon_outline::repair(&rgba, &mask, 105, 105)
        .unwrap_or_else(|| vec![0; mask.len()]);
    for (i, pixel) in out.as_chunks::<4>().0.iter().enumerate() {
        // Neither tone outside the line nor paper and tail inside it are overpainted.
        let from = ((i % 105) as f64 - 52.0).hypot((i / 105) as f64 - 52.0);
        if mask[i * 4 + 3] == 0 || !(36.0..=42.0).contains(&from) {
            assert_eq!(pixel[3], 0);
        }
    }
    out
}

fn joined(layer: &[u8], x: usize) -> bool {
    (59..=63).any(|y| {
        let i = ((y - 48) * 105 + x - 48) * 4;
        layer[i + 3] == 255 && layer[i] < 100
    })
}

#[test]
fn highres_crossing_note_joins_the_balloon() {
    for label in [EFFECT, DIALOGUE] {
        let layer = interrupted_balloon(8, false, label);
        for x in 92..=108 {
            assert!(joined(&layer, x), "gap at {x}, label {label}");
        }
    }
}

#[test]
fn highres_crossing_note_joins_a_balloon_that_a_panel_border_touches() {
    let layer = interrupted_balloon(8, true, EFFECT);
    assert!((92..=108).all(|x| joined(&layer, x)));
}

#[test]
fn highres_crossing_note_leaves_an_opening_wider_than_itself_alone() {
    let layer = interrupted_balloon(19, false, EFFECT);
    assert!(layer.iter().all(|&byte| byte == 0));
}

#[test]
fn white_words_on_black_art_keep_their_whole_mask() {
    let mut p = page();
    let paint = |p: &mut RgbImage, [x, y, w, h]: [u32; 4], v: u8| {
        for yy in y..y + h {
            for xx in x..x + w {
                p.put_pixel(xx, yy, Rgb([v; 3]));
            }
        }
    };
    paint(&mut p, [100, 100, 360, 400], 10);
    // Characters with counters, which are dark ink inside the lettering, and
    // open ones, which are not joined to any.
    let mut strokes = Vec::new();
    for x in [200, 250] {
        for (i, y) in [200, 240, 280, 320].into_iter().enumerate() {
            strokes.extend([[x, y, 4, 30], [x + 26, y, 4, 30]]);
            if i % 2 == 0 {
                strokes.extend([[x, y, 30, 4], [x, y + 13, 30, 4], [x, y + 26, 30, 4]]);
            }
        }
    }
    strokes
        .iter()
        .for_each(|&stroke| paint(&mut p, stroke, 255));
    // Stars in line with the words.
    for star in [
        [214, 150, 4, 4],
        [262, 160, 4, 4],
        [230, 400, 4, 4],
        [270, 410, 4, 4],
    ] {
        paint(&mut p, star, 255);
    }
    let pixels = || {
        strokes.iter().flat_map(|&[x, y, w, h]| {
            (y..y + h).flat_map(move |y| (x..x + w).map(move |x| (i64::from(x), i64::from(y))))
        })
    };
    let mut words = InstanceMask::new(200, 200, 280, 350, vec![0; 80 * 150]);
    pixels().for_each(|(x, y)| words.set(x, y, 255));
    let found = layout_masks(&p, [(DIALOGUE, words)].into_iter());
    let mask = found.texts[0].mask.as_ref().unwrap();
    assert_eq!(pixels().filter(|&(x, y)| mask.at(x, y) == 0).count(), 0);
}

#[test]
fn dark_words_with_a_white_edge_on_black_are_not_white_words() {
    let mut p = page();
    black(&mut p, 100, 100, 360, 400);
    lettering(&mut p, 250, 200, 4);
    let mut mask = InstanceMask::new(230, 180, 310, 330, vec![255; 80 * 150]);
    assert!(!artwork::light_words(&mask, &p));
    // Nor is lettering on paper, beside art or not.
    let mut p = page();
    lettering(&mut p, 250, 200, 4);
    black(&mut p, 290, 100, 100, 400);
    assert!(!artwork::light_words(&mask, &p));
    mask.pixels.fill(0);
    assert!(!artwork::light_words(&mask, &p));
}
