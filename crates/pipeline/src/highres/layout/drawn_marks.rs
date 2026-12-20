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
    let mut masks = HashMap::new();
    let mut detections = Vec::new();
    for (query, &(label, [l, t, r, b])) in proposals.iter().enumerate() {
        let query = query as u32;
        let mask = InstanceMask::new(l, t, r, b, vec![255; ((r - l) * (b - t)) as usize]);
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
fn compact_black_silhouettes_are_not_an_unballooned_word() {
    let mut p = page();
    black(&mut p, 631, 1038, 19, 26);
    black(&mut p, 637, 1068, 13, 21);
    let region = (DIALOGUE, [630, 1037, 652, 1091]);
    assert!(layout(&p, &[region]).texts.is_empty());
    // Two real glyphs in exactly the same box.
    let mut p = page();
    for y in [1038, 1066] {
        black(&mut p, 632, y, 18, 3);
        black(&mut p, 639, y, 3, 21);
        black(&mut p, 632, y + 12, 18, 3);
    }
    assert_eq!(layout(&p, &[region]).texts.len(), 1);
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
