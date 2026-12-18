use lilyzono_reader::enhance::{
    HeaderError, RecoverySettings, check_recovery_header, fits_recovery, predict_subpixels,
    recover_strip, recovery_strips,
};
use lilyzono_reader::video_crop::{Insets, ScanRegion, measure_video_frame, vote_video_crop};

fn gray(values: &[u8]) -> Vec<u8> {
    values.iter().flat_map(|&v| [v, v, v, 255]).collect()
}

const DEFAULTS: RecoverySettings = RecoverySettings {
    scale: 1,
    denoise: true,
    sharpen: true,
    tones: true,
};

#[test]
fn recovery_bounds_reject_oversized_dimensions_and_headers() {
    assert!(fits_recovery(1024.0, 1024.0, 4.0));
    for (w, h, s) in [
        (1025.0, 1024.0, 4.0),
        (100.0, 8193.0, 2.0),
        (1.0, 0.0, 1.0),
        (f64::NAN, 1.0, 1.0),
        (4.0, 4.0, 3.0),
    ] {
        assert!(!fits_recovery(w, h, s));
    }
    assert!(recover_strip(&gray(&[0]), 2, 2, DEFAULTS).is_none());
    assert_eq!(
        check_recovery_header(&[], 33 * 1024 * 1024),
        Err(HeaderError::Range)
    );

    let mut png = vec![0u8; 24];
    png[0..4].copy_from_slice(&0x8950_4e47u32.to_be_bytes());
    png[16..20].copy_from_slice(&5000u32.to_be_bytes());
    png[20..24].copy_from_slice(&5000u32.to_be_bytes());
    assert_eq!(
        check_recovery_header(&png, png.len()),
        Err(HeaderError::Range)
    );

    let svg = b"<svg>invalid</svg>";
    assert_eq!(
        check_recovery_header(svg, svg.len()),
        Err(HeaderError::UnsupportedHeader)
    );

    let mut jpeg = vec![
        0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc2, 0x00, 0x11, 0x08, 0xff, 0xff,
        0x00, 0x10, 0x00, 0x00, 0x00,
    ];
    assert_eq!(
        check_recovery_header(&jpeg, jpeg.len()),
        Err(HeaderError::Range)
    );
    jpeg[13..15].copy_from_slice(&640u16.to_be_bytes());
    assert_eq!(check_recovery_header(&jpeg, jpeg.len()), Ok(()));
}

#[test]
fn model_free_cleanup_reduces_fluctuations_sharpens_lines_and_preserves_dots() {
    let noisy = gray(&[127, 127, 127, 127, 142, 127, 127, 127, 127]);
    let original = noisy.clone();
    let cleaned = recover_strip(&noisy, 3, 3, DEFAULTS).unwrap();
    assert!(cleaned[16] < 134 && cleaned[16] >= 127);
    assert_eq!(noisy, original);

    let line = gray(&[220, 70, 220, 220, 70, 220, 220, 70, 220]);
    assert!(recover_strip(&line, 3, 3, DEFAULTS).unwrap()[16] < 70);

    let mut dots = gray(&[70, 180, 70, 180, 70, 180, 70, 180, 70]);
    assert_eq!(recover_strip(&dots, 3, 3, DEFAULTS).unwrap()[16], 70);
    assert!(
        recover_strip(
            &dots,
            3,
            3,
            RecoverySettings {
                tones: false,
                ..DEFAULTS
            }
        )
        .unwrap()[16]
            < 70
    );
    dots[19] = 125;
    assert_eq!(recover_strip(&dots, 3, 3, DEFAULTS).unwrap(), dots);
}

#[test]
fn scale_2x_and_cascaded_4x_infer_subpixel_detail_and_preserve_constant_colors() {
    let image = gray(&[230, 130, 10, 230, 130, 10, 230, 130, 10]);
    let options = RecoverySettings {
        scale: 2,
        denoise: false,
        sharpen: false,
        tones: true,
    };
    let twice = recover_strip(&image, 3, 3, options).unwrap();
    assert_eq!(twice.len(), 6 * 6 * 4);
    let i = 4 * (2 * 6 + 2);
    assert!(twice[i] > 130 && twice[i + 4] < 130);
    assert_ne!([twice[i], twice[i + 4]], [155, 100]);

    let four = recover_strip(
        &image,
        3,
        3,
        RecoverySettings {
            scale: 4,
            ..options
        },
    )
    .unwrap();
    assert_eq!(four.len(), 12 * 12 * 4);
    assert_eq!(four, recover_strip(&twice, 6, 6, options).unwrap());
    assert_eq!(image[16], 130);

    let pixel = [35u8, 150, 200, 255];
    let up_pixel = recover_strip(
        &pixel,
        1,
        1,
        RecoverySettings {
            scale: 4,
            ..DEFAULTS
        },
    )
    .unwrap();
    assert_eq!(up_pixel, pixel.repeat(16));
}

#[test]
fn four_x_strip_halos_give_identical_pixels_at_every_join() {
    let w = 64usize;
    let h = 269usize;
    let opts = RecoverySettings {
        scale: 4,
        ..DEFAULTS
    };
    let source = gray(
        &(0..w * h)
            .map(|i| ((i * 7 + (i % 23) * 53) % 256) as u8)
            .collect::<Vec<_>>(),
    );
    let strips = recovery_strips(w, h, 4).unwrap();
    assert!(strips.len() > 1);
    let full = recover_strip(&source, w, h, opts).unwrap();
    let mut joined = vec![0u8; full.len()];
    let pitch = w * 4 * 16;
    for strip in strips {
        let src = &source[strip.start * w * 4..(strip.start + strip.height) * w * 4];
        let out = recover_strip(src, w, strip.height, opts).unwrap();
        joined[(strip.start + strip.skip) * pitch..(strip.start + strip.skip + strip.rows) * pitch]
            .copy_from_slice(&out[strip.skip * pitch..(strip.skip + strip.rows) * pitch]);
    }
    assert_eq!(joined, full);
}

#[test]
fn embedded_sr_model_beats_bilinear_mse_on_1500_synthetic_patches() {
    let mut seed: u32 = 1985;
    let mut rand = || -> f64 {
        seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        f64::from(seed) / 4_294_967_296.0
    };
    let mut neural = 0.0f64;
    let mut bilinear = 0.0f64;
    for _ in 0..1500 {
        let angle = rand() * std::f64::consts::PI * 2.0;
        let (u, v) = (angle.cos(), angle.sin());
        let curve = (rand() - 0.5) * 0.45;
        let offset = rand() * 2.0 - 1.0;
        let width = if rand() < 0.44 {
            0.15 + rand() * 1.1
        } else {
            f64::INFINITY
        };
        let contrast = if rand() < 0.5 { 1.0 } else { -1.0 } * (0.25 + 0.75 * rand());
        let blur = 0.08 + rand().powi(2) * 0.55;
        let mut low = [0.0f64; 9];
        let mut target = [0.0f64; 4];
        for (i, low_slot) in low.iter_mut().enumerate() {
            for (p, target_slot) in target.iter_mut().enumerate() {
                let mut val = 0.0f64;
                for j in 0..4usize {
                    let x =
                        (i % 3) as f64 - 1.375 + ((p & 1) as f64) * 0.5 + ((j & 1) as f64) * 0.25;
                    let y =
                        (i / 3) as f64 - 1.375 + ((p >> 1) as f64) * 0.5 + ((j >> 1) as f64) * 0.25;
                    let d = u * x + v * y + curve * (u * y - v * x).powi(2) + offset;
                    let clamped = (0.5 + d.min(width - d) / blur).clamp(0.0, 1.0);
                    val += clamped * contrast * 0.25;
                }
                *low_slot += val * 0.25;
                if i == 4 {
                    *target_slot = val;
                }
            }
        }
        let mut input = [0.0f32; 8];
        let mut k = 0;
        for (idx, &val) in low.iter().enumerate() {
            if idx != 4 {
                input[k] = (val - low[4]) as f32;
                k += 1;
            }
        }
        let result = predict_subpixels(&input);
        for p in 0..4usize {
            let t = target[p] - low[4];
            let x = f64::from(input[if p & 1 != 0 { 4 } else { 3 }]);
            let y = f64::from(input[if p & 2 != 0 { 6 } else { 1 }]);
            let corner = f64::from(input[[0, 2, 5, 7][p]]);
            neural += (f64::from(result[p]) - t).powi(2);
            bilinear += ((3.0 * x + 3.0 * y + corner) / 16.0 - t).powi(2);
        }
    }
    assert!(
        neural < 0.7 * bilinear,
        "neural={neural}, bilinear={bilinear}"
    );
}

fn render_sample(w: usize, h: usize, pixel: impl Fn(f64, f64) -> f64) -> Vec<u8> {
    let mut data = vec![0u8; w * h * 4];
    for y in 0..h {
        for x in 0..w {
            let v = pixel(
                (x as f64 + 0.5) * 1000.0 / w as f64,
                (y as f64 + 0.5) * 1000.0 / h as f64,
            )
            .clamp(0.0, 255.0)
            .round() as u8;
            let p = (y * w + x) * 4;
            data[p] = v;
            data[p + 1] = v;
            data[p + 2] = v;
            data[p + 3] = 255;
        }
    }
    data
}

fn scaled_size(fw: usize, fh: usize) -> (usize, usize) {
    let scale = 1.0f64.min(400.0 / (fw.max(fh) as f64));
    (
        (fw as f64 * scale).round() as usize,
        (fh as f64 * scale).round() as usize,
    )
}

fn measure(fw: usize, fh: usize, pixel: impl Fn(f64, f64) -> f64) -> Insets {
    let (w, h) = scaled_size(fw, fh);
    let data = render_sample(w, h, pixel);
    measure_video_frame(&data, w, h)
}

fn art(x: f64, y: f64) -> f64 {
    65.0 + (((x * 1.7 + y * 3.1).floor() as i64) % 125) as f64
}

fn phone_pixel(
    light: bool,
    top: f64,
    bottom: f64,
    side: f64,
    page: f64,
) -> impl Fn(f64, f64) -> f64 {
    move |x, y| {
        let noise = ((((x * 7.0 + y * 13.0 + page).floor() as i64).rem_euclid(15)) - 7) as f64;
        let bg = if light { 245.0 } else { 12.0 };
        let ink = 255.0 - bg;
        if y < top {
            let clock = x > 55.0 && x < 140.0;
            let icons = x > 820.0 && x < 945.0;
            return if y > 12.0 && y < 30.0 && (clock || icons) && (x % 25.0) < 15.0 {
                ink
            } else {
                bg
            } + noise;
        }
        if y > 1000.0 - bottom {
            let gesture = x > 370.0 && x < 630.0 && y > 980.0 && y < 986.0;
            let buttons = ((x % 250.0) - 125.0).abs() > 105.0
                && x > 200.0
                && x < 800.0
                && y > 970.0
                && y < 990.0;
            let mark = if light { buttons } else { gesture };
            return if mark { ink } else { bg } + noise;
        }
        if x < side || x > 1000.0 - side {
            return 16.0 + noise;
        }
        art(x, y + page * 100.0)
    }
}

fn viewer_pixel(
    top: f64,
    bottom: f64,
    left: f64,
    right: f64,
    chrome: bool,
) -> impl Fn(f64, f64) -> f64 {
    move |x, y| {
        if chrome && (y < 90.0 || y >= 935.0) {
            return if y > 20.0 && y < 38.0 && (x < 80.0 || x > 910.0) {
                238.0
            } else {
                70.0
            };
        }
        if y < top || y >= bottom || x < left || x >= right {
            return 14.0;
        }
        if x < left + 24.0 || x >= right - 24.0 || y < top + 24.0 || y >= bottom - 24.0 {
            return 248.0;
        }
        art(x, y)
    }
}

fn to_region(e: Insets) -> Option<ScanRegion> {
    if e.left != 0 || e.top != 0 || e.right != 0 || e.bottom != 0 {
        Some(ScanRegion {
            left: e.left,
            top: e.top,
            right: 1000 - e.right,
            bottom: 1000 - e.bottom,
        })
    } else {
        None
    }
}

#[test]
fn video_crop_measures_phone_bars_gutters_viewer_chrome_and_rejects_false_edges() {
    for light in [false, true] {
        let edges = measure(1080, 2160, phone_pixel(light, 50.0, 40.0, 80.0, 0.0));
        assert_eq!(
            vote_video_crop(&[edges]),
            Some(ScanRegion {
                left: 80,
                top: 50,
                right: 920,
                bottom: 960,
            })
        );
    }

    let jitter_samples: Vec<_> = (0..4)
        .map(|page| {
            measure(
                1080,
                2160,
                phone_pixel(
                    false,
                    if page == 2 { 47.5 } else { 50.0 },
                    if page % 2 != 0 { 0.0 } else { 40.0 },
                    0.0,
                    page as f64,
                ),
            )
        })
        .collect();
    assert_eq!(
        vote_video_crop(&jitter_samples),
        Some(ScanRegion {
            left: 0,
            top: 47,
            right: 1000,
            bottom: 1000,
        })
    );
    assert_eq!(
        vote_video_crop(&[
            measure(1080, 2160, phone_pixel(false, 50.0, 40.0, 0.0, 0.0)),
            measure(1080, 2160, art),
        ]),
        None
    );

    let border = |tone: f64| {
        move |x: f64, y: f64| {
            if x < 150.0 || x > 850.0 || y < 60.0 || y > 940.0 {
                tone
            } else {
                art(x, y)
            }
        }
    };
    let no_crop_cases: Vec<Box<dyn Fn(f64, f64) -> f64>> = vec![
        Box::new(art),
        Box::new(border(0.0)),
        Box::new(border(255.0)),
        Box::new(|_, _| 0.0),
        Box::new(|x, y| y / 5.0 + x / 25.0),
        Box::new(|x, y| {
            if x < 200.0 || x > 950.0 {
                12.0
            } else {
                art(x, y)
            }
        }),
        Box::new(|x, y| {
            if y < 45.0 || y > 950.0 {
                8.0
            } else {
                art(x, y)
            }
        }),
    ];
    for pixel in no_crop_cases {
        let samples: Vec<_> = (0..4).map(|_| measure(1080, 2160, &pixel)).collect();
        assert_eq!(vote_video_crop(&samples), None);
    }

    // Vertical panel edges vs partial side borders vs desktop enclosing frame
    assert_eq!(
        vote_video_crop(&[measure(1080, 2160, |x, y| {
            if x < 50.0 || x > 950.0 {
                0.0
            } else if y < 60.0 || y > 940.0 {
                255.0
            } else {
                art(x, y)
            }
        })]),
        None
    );
    assert_eq!(
        vote_video_crop(&[measure(1080, 2160, |x, y| {
            if (x < 145.0 || x > 855.0) && y > 130.0 && y < 870.0 {
                0.0
            } else {
                art(x, y)
            }
        })]),
        None
    );
    assert_eq!(vote_video_crop(&[measure(1920, 1080, border(0.0))]), None);

    // Clear side gutters without phone bars
    for (w, h, side) in [(1080usize, 2160usize, 160), (1920, 1080, 300)] {
        let samples = [measure(w, h, |x, y| {
            if x < side as f64 || x > (1000 - side) as f64 {
                15.0
            } else {
                art(x, y)
            }
        })];
        assert_eq!(
            vote_video_crop(&samples),
            Some(ScanRegion {
                left: side,
                top: 0,
                right: 1000 - side,
                bottom: 1000,
            })
        );
    }

    // Browser viewer chrome + letterbox tracking
    for chrome in [true, false] {
        let edges = measure(1080, 2160, viewer_pixel(160.0, 860.0, 45.0, 955.0, chrome));
        assert_eq!(
            to_region(edges),
            Some(ScanRegion {
                left: 45,
                right: 955,
                top: 160,
                bottom: 860,
            })
        );
    }
    for i in 0..10 {
        let top = if i % 2 != 0 { 130 } else { 190 };
        let bottom = if i % 2 != 0 { 870 } else { 810 };
        let edges = measure(
            1080,
            2160,
            viewer_pixel(top as f64, bottom as f64, 0.0, 1000.0, true),
        );
        assert_eq!(
            to_region(edges),
            Some(ScanRegion {
                top,
                bottom,
                left: 0,
                right: 1000,
            })
        );
    }
    assert_eq!(to_region(measure(1080, 2160, art)), None);
}
