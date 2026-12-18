use lilyzono_reader::scan_matcher::{
    SCAN_H, SCAN_W, is_empty_scan, same_scan, scan_overlap, scan_sharpness,
};
use lilyzono_reader::scan_seams::{ROW_WIDTH, precise_overlap};

fn make_grid(pixel: impl Fn(usize, usize) -> f64) -> Vec<u8> {
    (0..SCAN_W * SCAN_H)
        .map(|i| pixel(i % SCAN_W, i / SCAN_W).round().clamp(0.0, 255.0) as u8)
        .collect()
}

fn comic(x: usize, y: usize, seed: usize) -> f64 {
    if !(5..SCAN_W - 5).contains(&x) {
        return 25.0;
    }
    let row = y % 31;
    if !(7..SCAN_W - 7).contains(&x) || row >= 28 {
        return 248.0;
    }
    if x == 7 || x == SCAN_W - 8 || row == 0 || row == 27 {
        return 12.0;
    }
    let panel = y / 31 + seed;
    let dx = x as isize - 17;
    let dy = row as isize - 9;
    let balloon = dx * dx + 2 * dy * dy;
    if balloon < 52 {
        return if balloon >= 40 || (row.is_multiple_of(3) && !x.is_multiple_of(5)) {
            35.0
        } else {
            253.0
        };
    }
    let ink = (((x * 29 + panel * 97) * (y * 53 + panel * 13)) ^ ((x + panel) * 331)) & 255;
    if ink < 46 {
        18.0
    } else {
        (150 + ink % 90) as f64
    }
}

fn viewport(top: f64, seed: usize, noise: f64) -> Vec<u8> {
    let fraction = top.fract();
    let base_top = top.floor() as usize;
    make_grid(|x, y| {
        let line = y + base_top;
        let a = comic(x, line, seed);
        let b = comic(x, line + 1, seed);
        a + fraction * (b - a) + noise * (17.0 * x as f64 + 11.0 * y as f64).sin()
    })
}

#[test]
fn ignores_plain_loading_scans_including_dark_gutters_and_spinner() {
    for luma in [0.0, 123.0, 255.0] {
        assert!(is_empty_scan(&make_grid(|_, _| luma)));
    }
    let loading = make_grid(|x, y| {
        if !(10..SCAN_W - 10).contains(&x) || !(9..SCAN_H - 9).contains(&y) {
            return 22.0;
        }
        let dx = x as f64 - SCAN_W as f64 / 2.0;
        let dy = y as f64 - SCAN_H as f64 / 2.0;
        if dx * dx + dy * dy < 9.0 {
            return 120.0;
        }
        (245 + (x * y) % 9) as f64
    });
    assert!(is_empty_scan(&loading));
    assert!(!is_empty_scan(&viewport(0.0, 1, 0.0)));
    assert!(!is_empty_scan(&make_grid(|x, y| (25 + x * 2 + y) as f64)));
}

#[test]
fn recognizes_noisy_duplicate_with_local_overlay_not_scattered_changes() {
    let a = viewport(0.0, 1, 0.0);
    let mut overlay = viewport(0.0, 1, 4.0);
    for y in 2..9 {
        overlay[y * SCAN_W + 25..y * SCAN_W + 42].fill(80);
    }
    assert!(same_scan(&a, &a));
    assert!(same_scan(&a, &overlay));
    assert_eq!(scan_overlap(&a, &overlay), 0);
    assert_eq!(scan_overlap(&a, &a), 0);
    let scattered: Vec<u8> = a
        .iter()
        .enumerate()
        .map(|(i, &v)| if i % 59 == 0 { v ^ 128 } else { v })
        .collect();
    assert!(!same_scan(&a, &scattered));
    assert!(!same_scan(&a, &viewport(0.0, 8, 0.0)));
    assert!(!same_scan(&a, &viewport(2.0, 1, 0.0)));
}

#[test]
fn returns_remaining_rows_only_in_forward_direction() {
    let a = viewport(0.0, 1, 0.0);
    for shift in [3usize, 31, 74, 109] {
        let b = viewport(shift as f64, 1, 0.0);
        assert_eq!(scan_overlap(&a, &b), SCAN_H - shift);
        assert_eq!(scan_overlap(&b, &a), 0);
    }
}

#[test]
fn matches_fractional_downsample_alignment_and_half_row_averaged_samples() {
    let a = viewport(0.0, 1, 0.0);
    for shift in [17.3, 48.5, 82.75, 99.5] {
        let rows = scan_overlap(&a, &viewport(shift, 1, 6.0));
        assert!((rows as f64 - (SCAN_H as f64 - shift)).abs() <= 1.0);
    }

    let mut seed: u64 = 1931;
    let source: Vec<f64> = (0..SCAN_W * SCAN_H * 4)
        .map(|_| {
            seed = (seed * 16_807) % 2_147_483_647;
            (seed as f64 / 2_147_483_647.0) * 255.0
        })
        .collect();
    let sample = |top: usize| {
        make_grid(|x, y| {
            let i = (top + 2 * y) * SCAN_W + x;
            (source[i] + source[i + SCAN_W]) / 2.0
        })
    };
    for shift in [21usize, 91, 177] {
        let rows = scan_overlap(&sample(0), &sample(shift));
        assert!((rows as f64 - (SCAN_H as f64 - shift as f64 / 2.0)).abs() <= 0.5);
    }
}

#[test]
fn rejects_shared_layout_toned_noise_blank_and_periodic_intersections() {
    let mut a = viewport(0.0, 1, 0.0);
    assert_eq!(scan_overlap(&a, &viewport(63.0, 7, 0.0)), 0);
    let dimmed: Vec<u8> = viewport(63.0, 1, 0.0)
        .into_iter()
        .map(|v| (f64::from(v) * 0.6).round() as u8)
        .collect();
    assert_eq!(scan_overlap(&a, &dimmed), 0);
    assert_eq!(
        scan_overlap(
            &a,
            &make_grid(|x, y| (((x + 17) * (y + 31) * 53) % 256) as f64)
        ),
        0
    );
    assert_eq!(scan_overlap(&a, &viewport((SCAN_H - 4) as f64, 1, 0.0)), 0);

    let mut b = viewport(47.0, 3, 0.0);
    let strip1 = make_grid(|x, _| if x < 6 { 20.0 } else { 245.0 });
    let strip2 = make_grid(|x, y| comic(x, y % 16, 5));
    for strip in [strip1, strip2] {
        let len = SCAN_W * 64;
        a[(SCAN_H - 64) * SCAN_W..].copy_from_slice(&strip[..len]);
        b[..len].copy_from_slice(&strip[..len]);
        assert_eq!(scan_overlap(&a, &b), 0);
    }
}

#[test]
fn sharpness_favors_sharper_scan_and_precise_overlap_rejects_periodic() {
    let a = viewport(0.0, 1, 0.0);
    let softened: Vec<u8> = a
        .iter()
        .enumerate()
        .map(|(i, &v)| {
            if i < SCAN_W || i >= a.len() - SCAN_W {
                v
            } else {
                ((u16::from(a[i - SCAN_W]) + 2 * u16::from(v) + u16::from(a[i + SCAN_W])) / 4) as u8
            }
        })
        .collect();
    assert_eq!(scan_sharpness(&make_grid(|_, _| 200.0)), 0.0);
    assert!(scan_sharpness(&a) > scan_sharpness(&softened));

    let height = 960usize;
    let rows: Vec<u8> = (0..height * 2 * ROW_WIDTH)
        .map(|i| (((i * 37) ^ ((i / ROW_WIDTH) * 53)) & 255) as u8)
        .collect();
    let mut pa = rows[..height * ROW_WIDTH].to_vec();
    let mut pb: Vec<u8> = rows[407 * ROW_WIDTH..(407 + height) * ROW_WIDTH]
        .iter()
        .enumerate()
        .map(|(i, &v)| {
            (f64::from(v) + 3.0 * (i as f64).sin())
                .round()
                .clamp(0.0, 255.0) as u8
        })
        .collect();
    pa[(height - 36) * ROW_WIDTH..].fill(40);
    pb[..48 * ROW_WIDTH].fill(240);
    assert_eq!(precise_overlap(&pa, &pb, 555), 553);

    for period in [1usize, 4] {
        let sample: Vec<u8> = (0..height * ROW_WIDTH)
            .map(|i| (((i / ROW_WIDTH) % period) * 60) as u8)
            .collect();
        assert_eq!(precise_overlap(&sample, &sample, 400), 0);
    }
}
