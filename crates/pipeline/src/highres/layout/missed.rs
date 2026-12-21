//! Synthetic page pixels and projected model masks through both layout stages.
use super::*;
use image::Rgb;

fn scan(page: &RgbImage, label: u8, proposals: &[(f32, InstanceMask)]) -> Layout {
    let mut logits = vec![-20.; QUERIES * CLASSES];
    let mut boxes = vec![0.; QUERIES * 4];
    for (i, (score, m)) in proposals.iter().enumerate() {
        logits[i * CLASSES + label as usize] = (score / (1. - score)).ln();
        boxes[i * 4..i * 4 + 4].copy_from_slice(&[
            (m.left + m.right) as f32 / 2274.,
            (m.top + m.bottom) as f32 / 2274.,
            m.width() as f32 / 1137.,
            (m.bottom - m.top) as f32 / 1137.,
        ]);
    }
    let plan = plan(&logits, &boxes, 800, 1137).unwrap();
    let masks = plan
        .mask_queries()
        .iter()
        .map(|&q| (q, proposals[q as usize].1.clone()))
        .collect();
    plan.finish(&masks, page, true).unwrap()
}

fn block(w: i64, h: i64) -> InstanceMask {
    InstanceMask::new(100, 100, 100 + w, 100 + h, vec![255; (w * h) as usize])
}

fn paint(page: &mut RgbImage, x: u32, y: u32, w: u32, h: u32, color: u8) {
    for yy in y..y + h {
        for xx in x..x + w {
            page.put_pixel(xx, yy, Rgb([color; 3]));
        }
    }
}

fn question() -> RgbImage {
    let mut p = RgbImage::from_pixel(800, 1137, Rgb([255; 3]));
    for (x, y, w, h) in [
        (103, 102, 10, 3),
        (102, 104, 3, 3),
        (111, 104, 3, 5),
        (107, 108, 6, 3),
        (106, 110, 3, 4),
        (106, 117, 3, 3),
    ] {
        paint(&mut p, x, y, w, h, 0);
    }
    p
}

#[test]
fn small_standalone_question_mark_keeps_hook_and_dot() {
    for label in [EFFECT, DIALOGUE] {
        let result = scan(
            &question(),
            label,
            &[(0.23, block(16, 22)), (0.17, block(17, 22))],
        );
        assert_eq!(result.texts.len(), 1);
        let text = &result.texts[0];
        assert!(text.assisted);
        assert_eq!(text.label, label);
        let m = text.mask.as_ref().unwrap();
        assert_ne!(m.at(112, 105), 0);
        assert_ne!(m.at(107, 119), 0);
    }
}

#[test]
fn box_agreement_alone_cannot_turn_glasses_hair_or_cut_ink_into_text() {
    let proposals = [(0.23, block(32, 22)), (0.17, block(32, 22))];
    let mut p = RgbImage::from_pixel(800, 1137, Rgb([255; 3]));
    for x in [101, 118] {
        for (dx, y, w, h) in [
            (0, 104, 13, 2),
            (0, 115, 13, 2),
            (0, 104, 2, 13),
            (11, 104, 2, 13),
        ] {
            paint(&mut p, x + dx, y, w, h, 0);
        }
    }
    paint(&mut p, 114, 108, 4, 2, 0);
    assert!(scan(&p, EFFECT, &proposals).texts.is_empty());
    p.fill(255);
    for y in [105, 110, 115] {
        paint(&mut p, 102, y, 28, 1, 0);
    }
    assert!(scan(&p, EFFECT, &proposals).texts.is_empty());
    let mut p = question();
    paint(&mut p, 90, 105, 13, 1, 0);
    assert!(scan(&p, EFFECT, &proposals).texts.is_empty());
}

#[test]
fn lone_or_disagreeing_masks_cannot_recover_a_small_mark() {
    let p = question();
    assert!(scan(&p, EFFECT, &[(0.23, block(16, 22))]).texts.is_empty());
    let mut other = block(16, 22);
    other.pixels.fill(0);
    assert!(
        scan(&p, EFFECT, &[(0.23, block(16, 22)), (0.17, other)])
            .texts
            .is_empty()
    );
}

#[test]
fn white_letters_on_orange_need_strokes_not_a_highlight() {
    let mut p = RgbImage::from_pixel(800, 1137, Rgb([245, 125, 30]));
    let proposals = [(0.22, block(80, 18)), (0.17, block(80, 18))];
    for x in [102, 118, 134, 150, 166] {
        paint(&mut p, x, 102, 3, 14, 255);
        paint(&mut p, x, 102, 11, 3, 255);
        paint(&mut p, x, 108, 9, 2, 255);
    }
    let result = scan(&p, DIALOGUE, &proposals);
    assert_eq!(result.texts.len(), 1);
    let mask = result.texts[0].mask.as_ref().unwrap();
    assert_ne!(mask.at(102, 114), 0);
    assert_ne!(mask.at(176, 103), 0);
    assert_eq!(mask.at(112, 115), 0);
    paint(&mut p, 100, 100, 80, 18, 255);
    assert!(scan(&p, DIALOGUE, &proposals).texts.is_empty());
}

#[test]
fn long_vowel_and_dots_extend_one_effect_but_not_a_line_into_art() {
    let mut p = RgbImage::from_pixel(800, 1137, Rgb([255; 3]));
    let proposals = [(0.88, block(18, 22)), (0.23, block(18, 65))];
    paint(&mut p, 102, 102, 14, 18, 0);
    paint(&mut p, 108, 125, 3, 20, 0);
    for y in [149, 155, 161] {
        paint(&mut p, 108, y, 3, 3, 0);
    }
    let result = scan(&p, EFFECT, &proposals);
    assert_eq!(result.texts.len(), 1);
    let text = &result.texts[0];
    assert!(text.assisted && text.rect.bottom >= 164.);
    let mask = text.mask.as_ref().unwrap();
    for y in [110, 135, 150, 156, 162] {
        assert_ne!(mask.at(109, y), 0);
    }
    paint(&mut p, 108, 144, 3, 48, 0);
    let result = scan(&p, EFFECT, &proposals);
    assert_eq!(result.texts.len(), 1);
    assert_eq!(result.texts[0].mask.as_ref().unwrap().at(109, 160), 0);
}

#[test]
fn a_final_wave_bends_both_ways_unlike_a_parallel_line() {
    let mut p = RgbImage::from_pixel(800, 1137, Rgb([255; 3]));
    let proposals = [(0.88, block(54, 18)), (0.23, block(86, 18))];
    paint(&mut p, 102, 102, 50, 14, 0);
    paint(&mut p, 157, 108, 26, 3, 0);
    let result = scan(&p, EFFECT, &proposals);
    assert_eq!(result.texts.len(), 1);
    assert!(!result.texts[0].assisted);
    paint(&mut p, 157, 108, 26, 3, 255);
    for i in 0..26 {
        let y = 108. + 4. * (i as f64 * std::f64::consts::TAU / 25.).sin();
        paint(&mut p, 157 + i, y.round() as u32, 1, 3, 0);
    }
    let result = scan(&p, EFFECT, &proposals);
    assert_eq!(result.texts.len(), 1);
    let text = &result.texts[0];
    assert!(text.assisted && text.rect.right >= 183.);
    assert_ne!(text.mask.as_ref().unwrap().at(182, 109), 0);
}

#[test]
fn a_single_bent_glyph_survives_but_not_a_solid_patch_or_a_distant_tail() {
    let mut p = RgbImage::from_pixel(800, 1137, Rgb([255; 3]));
    let small = [(0.23, block(20, 21)), (0.17, block(20, 21))];
    // Downstroke, turn, then an upstroke.
    paint(&mut p, 103, 102, 3, 15, 0);
    paint(&mut p, 104, 114, 13, 3, 0);
    paint(&mut p, 115, 109, 3, 7, 0);
    let result = scan(&p, EFFECT, &small);
    assert_eq!(result.texts.len(), 1);
    assert_ne!(result.texts[0].mask.as_ref().unwrap().at(116, 110), 0);
    paint(&mut p, 103, 102, 15, 15, 0);
    assert!(scan(&p, EFFECT, &small).texts.is_empty());
    let long = [(0.88, block(20, 22)), (0.23, block(20, 76))];
    for y in [150, 157, 164] {
        paint(&mut p, 108, y, 3, 3, 0);
    }
    let result = scan(&p, EFFECT, &long);
    assert_eq!(result.texts.len(), 1);
    assert!(!result.texts[0].assisted);
}
