use lilyzono_pipeline::cleanup::alpha::dilate;
use lilyzono_pipeline::cleanup::ops::{include_caption_ellipses, supported_caption_alpha};
use lilyzono_pipeline::cleanup::redraw_windows::{Rect, wide_context_redraw_windows};
use lilyzono_pipeline::cleanup::telea::{inpaint, smooth_boundary};

#[test]
fn caption_mask_preserves_artwork_between_letters_and_never_claims_new_pixels() {
    let mut scene = vec![0u8; 400];
    let mut glyph = vec![0u8; 400];
    for i in 0..100 {
        if i < 80 {
            scene[i * 4 + 3] = 255;
        }
        if i % 2 == 0 {
            glyph[i * 4 + 3] = 255;
        }
    }
    assert!(supported_caption_alpha(&mut scene, &glyph));
    for i in 0..100 {
        let expected = if i < 80 && i % 2 == 0 { 255 } else { 0 };
        assert_eq!(scene[i * 4 + 3], expected);
    }
}

#[test]
fn weak_glyph_agreement_cannot_silently_remove_most_confirmed_lettering() {
    let mut scene = vec![0u8; 400];
    let mut glyph = vec![0u8; 400];
    for i in 0..100 {
        scene[i * 4 + 3] = 255;
    }
    for i in 0..30 {
        glyph[i * 4 + 3] = 255;
    }
    assert!(!supported_caption_alpha(&mut scene, &glyph));
}

#[test]
fn ellipsis_recovery_requires_a_group_and_stays_inside_confirmed_caption() {
    let width = 60usize;
    let height = 60usize;
    let mut pixels = vec![255u8; width * height * 4];
    let mut mask = vec![0u8; pixels.len()];
    let mut selected = vec![0u8; pixels.len()];

    let set_rgb = |buf: &mut [u8], x: usize, y: usize, val: u8| {
        let i = (y * width + x) * 4;
        buf[i] = val;
        buf[i + 1] = val;
        buf[i + 2] = val;
    };

    for y in 11..=15 {
        for x in 19..=23 {
            set_rgb(&mut pixels, x, y, 145);
        }
    }
    for y in [12usize, 22, 32] {
        for dy in 0..3 {
            for dx in 0..3 {
                set_rgb(&mut pixels, 20 + dx, y + dy, 0);
            }
        }
    }
    for dy in 0..3 {
        for dx in 0..3 {
            set_rgb(&mut pixels, 45 + dx, 45 + dy, 0);
        }
    }
    for y in 5..52 {
        for x in 15..52 {
            mask[(y * width + x) * 4 + 3] = 255;
        }
    }

    include_caption_ellipses(&mut selected, &pixels, width, height, [15, 5, 52, 52]);
    for y in [12usize, 22, 32] {
        assert_eq!(selected[(y * width + 20) * 4 + 3], 255);
    }
    assert_eq!(selected[(45 * width + 45) * 4 + 3], 0);
    for i in (3..mask.len()).step_by(4) {
        assert!(selected[i] <= mask[i]);
    }
}

#[test]
fn dilate_expands_inference_mask_without_modifying_original_selection() {
    let mut mask = vec![0u8; 80 * 20 * 4];
    mask[3] = 255;
    mask[7] = 255;
    let last = mask.len() - 1;
    mask[last] = 255;

    let dilated = dilate(&mask, 80, 20, 3.0);
    assert_eq!(dilated[11], 255);
    assert_eq!(mask[11], 0);
}

#[test]
fn wide_context_windows_retain_full_coverage_within_512_multiple_of_32_bounds() {
    // Same split pieces produced for { left: 30, top: 8, right: 1050, bottom: 530 }
    // with maxSpan = 420, overlap = 48.
    let pieces = [
        Rect {
            left: 30.0,
            top: 8.0,
            right: 450.0,
            bottom: 428.0,
        },
        Rect {
            left: 402.0,
            top: 8.0,
            right: 822.0,
            bottom: 428.0,
        },
        Rect {
            left: 630.0,
            top: 8.0,
            right: 1050.0,
            bottom: 428.0,
        },
        Rect {
            left: 30.0,
            top: 110.0,
            right: 450.0,
            bottom: 530.0,
        },
        Rect {
            left: 402.0,
            top: 110.0,
            right: 822.0,
            bottom: 530.0,
        },
        Rect {
            left: 630.0,
            top: 110.0,
            right: 1050.0,
            bottom: 530.0,
        },
    ];
    let regions: Vec<(Rect, Option<Rect>)> = pieces.iter().map(|&b| (b, None)).collect();
    let windows = wide_context_redraw_windows(&regions, 1100.0, 610.0, 192.0);
    let mut covered = vec![0u8; 1100 * 610];
    for window in &windows {
        let w = window.box_rect.right - window.box_rect.left;
        let h = window.box_rect.bottom - window.box_rect.top;
        for size in [w, h] {
            assert!(size <= 512.0 && (size % 32.0) == 0.0);
        }
        for piece in &window.pieces {
            assert!(piece.box_rect.left >= window.box_rect.left);
            assert!(piece.box_rect.top >= window.box_rect.top);
            assert!(piece.box_rect.right <= window.box_rect.right);
            assert!(piece.box_rect.bottom <= window.box_rect.bottom);
            for y in (piece.box_rect.top as usize)..(piece.box_rect.bottom as usize) {
                for x in (piece.box_rect.left as usize)..(piece.box_rect.right as usize) {
                    covered[y * 1100 + x] = 1;
                }
            }
        }
    }
    let total_covered: usize = covered.iter().map(|&v| usize::from(v)).sum();
    assert_eq!(total_covered, (1050 - 30) * (530 - 8));
}

#[test]
fn telea_repairs_small_smooth_patch_preserves_source_and_rejects_sharp_edges() {
    let mut page = vec![255u8; 16 * 16 * 4];
    let mut mask = vec![0u8; page.len()];
    let p = (8 * 16 + 8) * 4;
    page[p..p + 4].copy_from_slice(&[0, 0, 0, 255]);
    mask[p + 3] = 255;

    assert!(smooth_boundary(&page, &mask, 16, 16, 26.0));
    let repaired = inpaint(&page, &mask, 16, 16, 4.0);
    assert!(repaired.iter().all(|&v| v == 255));
    assert_eq!(page[p], 0);

    page[p + 4..p + 8].copy_from_slice(&[0, 0, 0, 255]);
    assert!(!smooth_boundary(&page, &mask, 16, 16, 26.0));
}
