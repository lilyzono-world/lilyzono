use lilyzono_pipeline::cleanup::paper_sample::{flat_live_balloon_color, white_dialogue_ink_mask};

#[test]
fn flat_live_balloon_color_interpolates_paper_and_rejects_ink_or_midtones() {
    for rgb in [[255u8, 255, 255], [251, 240, 220], [17, 19, 20]] {
        let ring = [rgb[0], rgb[1], rgb[2], 255].repeat(20);
        assert_eq!(flat_live_balloon_color(&ring), Some(rgb));
    }
    let mut textured = [245u8, 245, 245, 255].repeat(20);
    textured[4] = 65;
    assert_eq!(flat_live_balloon_color(&textured), None);
    assert_eq!(
        flat_live_balloon_color(&[160u8, 160, 160, 255].repeat(20)),
        None
    );
}

#[test]
fn white_dialogue_ink_mask_keeps_grazing_outline_out_and_defers_on_crossing_line() {
    let width = 48usize;
    let height = 80usize;
    let mut pixels = vec![255u8; width * height * 4];
    let mut draw = |x: usize, y: usize, gray: u8| {
        let p = (y * width + x) * 4;
        pixels[p] = gray;
        pixels[p + 1] = gray;
        pixels[p + 2] = gray;
    };
    let mut border = Vec::new();
    for y in 0..38 {
        let x = y.min(38 - y).min(14);
        draw(x, y, 20);
        border.push((x, y));
    }
    let mut text = Vec::new();
    for top in [18usize, 34, 50] {
        for y in top..top + 8 {
            for x in [23usize, 24, 27, 28] {
                draw(x, y, 60);
                text.push((x, y));
            }
            draw(22, y, 237);
            text.push((22, y));
        }
    }
    draw(22, 27, 235);
    draw(35, 61, 225);
    draw(42, 45, 0);

    let mask = white_dialogue_ink_mask(&pixels, width, height, [12, 10, 36, 66]).unwrap();
    for (x, y) in text {
        assert_eq!(mask[(y * width + x) * 4 + 3], 255);
    }
    for (x, y) in border {
        assert_eq!(mask[(y * width + x) * 4 + 3], 0);
    }
    assert_eq!(mask[(27 * width + 22) * 4 + 3], 255);
    assert_eq!(mask[(61 * width + 35) * 4 + 3], 0);
    assert_eq!(mask[(45 * width + 42) * 4 + 3], 0);

    let w2 = 56usize;
    let h2 = 44usize;
    let mut crossing = vec![255u8; w2 * h2 * 4];
    for x in 0..w2 {
        let p = (24 * w2 + x) * 4;
        crossing[p] = 0;
        crossing[p + 1] = 0;
        crossing[p + 2] = 0;
    }
    for y in 10..=17 {
        let p = (y * w2 + 27) * 4;
        crossing[p] = 0;
        crossing[p + 1] = 0;
        crossing[p + 2] = 0;
    }
    assert!(white_dialogue_ink_mask(&crossing, w2, h2, [16, 8, 39, 38]).is_none());
}
