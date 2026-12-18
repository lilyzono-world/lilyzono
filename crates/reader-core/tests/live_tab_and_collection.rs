use lilyzono_reader::bubble_geometry::RawBox;
use lilyzono_reader::live_tab::{
    LiveTabCropRegion, compute_capture_crop_rect, compute_dhash64_from_luma_grid,
    compute_frame_diff_score, compute_luma_grid_from_rgba, detect_auto_comic_crop_rect,
    find_live_strip_overlap, hamming_distance_hex64, is_blank_sample_grid,
    is_clipped_live_dialogue,
};
use lilyzono_reader::qr::encode_qr_matrix;
use lilyzono_reader::queue_cost::{QueueSettings, estimate_cost, validate_approval_counts};
use lilyzono_reader::search_intel::{
    damerau_levenshtein, normalize_search_text, resolve_local_title_suggestions,
    suggest_corrected_query,
};
use serde_json::json;

#[test]
fn live_tab_luma_dhash_crop_overlap_and_edge_guard() {
    let dark = [0u8, 0, 0, 255].repeat(4);
    let bright = [255u8; 16];
    let g_dark = compute_luma_grid_from_rgba(&dark, 2.0, 2.0);
    let g_bright = compute_luma_grid_from_rgba(&bright, 2.0, 2.0);
    assert_eq!(compute_frame_diff_score(&g_dark, &g_dark), 0.0);
    assert_eq!(compute_frame_diff_score(&g_dark, &g_bright), 1.0);
    assert_eq!(compute_frame_diff_score(&g_dark, &[0, 0]), 1.0);
    assert!(is_blank_sample_grid(&[]));
    assert!(is_blank_sample_grid(&[250; 16]));

    let w = 18usize;
    let h = 16usize;
    let mut grid_a = vec![0u8; w * h];
    let mut grid_bright = vec![0u8; w * h];
    for y in 0..h {
        for x in 0..w {
            let base = ((x * 13 + y * 5) % 180 + 30) as u8;
            grid_a[y * w + x] = base;
            grid_bright[y * w + x] = base.saturating_add(14);
        }
    }
    let hash_a = compute_dhash64_from_luma_grid(&grid_a, w, h);
    let hash_bright = compute_dhash64_from_luma_grid(&grid_bright, w, h);
    assert_eq!(hash_a.len(), 16);
    assert_eq!(hamming_distance_hex64(&hash_a, &hash_a), 0);
    assert!(hamming_distance_hex64(&hash_a, &hash_bright) <= 3);
    let inverted: Vec<u8> = grid_a.iter().map(|&v| 255 - v).collect();
    let hash_inv = compute_dhash64_from_luma_grid(&inverted, w, h);
    assert!(hamming_distance_hex64(&hash_a, &hash_inv) >= 50);

    let cw = 48usize;
    let ch = 36usize;
    let mut rgba = vec![255u8; cw * ch * 4];
    for y in 0..ch {
        for x in 0..cw {
            let idx = (y * cw + x) * 4;
            let v = if !(10..38).contains(&x) {
                245
            } else if y < 3 {
                28
            } else {
                (((x * 29 + y * 41) % 210) + 20) as u8
            };
            rgba[idx] = v;
            rgba[idx + 1] = v;
            rgba[idx + 2] = v;
        }
    }
    let auto_crop = detect_auto_comic_crop_rect(&rgba, cw as f64, ch as f64);
    assert!(auto_crop.x >= 0.16 && auto_crop.x <= 0.28);
    assert!(auto_crop.y >= 0.04 && auto_crop.y <= 0.14);
    assert!(auto_crop.w >= 0.44 && auto_crop.w <= 0.65);

    let custom_rect = compute_capture_crop_rect(
        1920.0,
        1080.0,
        true,
        Some(LiveTabCropRegion {
            x: 0.25,
            y: 0.1,
            w: 0.5,
            h: 0.8,
        }),
        Some(auto_crop),
    );
    assert_eq!(custom_rect.sx, 480);
    assert_eq!(custom_rect.sy, 108);
    assert_eq!(custom_rect.sw, 960);
    assert_eq!(custom_rect.sh, 864);
    assert!(custom_rect.out_w.max(custom_rect.out_h) <= 1600);

    let wide = compute_capture_crop_rect(3840.0, 2160.0, true, None, None);
    assert_eq!(wide.sx, (3840.0f64 * 0.11).round() as i32);
    assert_eq!(wide.sw, (3840.0f64 * 0.78).round() as i32);
    assert!(wide.out_w.max(wide.out_h) <= 1920);
    let full = compute_capture_crop_rect(1200.0, 1800.0, true, None, None);
    assert_eq!((full.sx, full.sy, full.sw, full.sh), (0, 0, 1200, 1800));
    let spread = compute_capture_crop_rect(
        1920.0,
        1080.0,
        true,
        None,
        Some(LiveTabCropRegion {
            x: 0.0,
            y: 0.0,
            w: 1.0,
            h: 1.0,
        }),
    );
    assert_eq!((spread.sx, spread.sw), (0, 1920));
    let untrimmed = compute_capture_crop_rect(1920.0, 1080.0, false, None, None);
    assert_eq!((untrimmed.sx, untrimmed.sw), (0, 1920));

    let sw = 24usize;
    let sh = 240usize;
    let comic: Vec<u8> = (0..sw * 500)
        .map(|i| (((i % sw + 17) * (i / sw + 31) * 53) % 256) as u8)
        .collect();
    let a = &comic[..sw * sh];
    let b: Vec<u8> = comic[143 * sw..(143 + sh) * sw]
        .iter()
        .map(|&v| v.saturating_add(4))
        .collect();
    assert_eq!(find_live_strip_overlap(a, &b, sw), 97);
    assert_eq!(
        find_live_strip_overlap(a, &comic[17 * sw..(17 + sh) * sw], sw),
        223
    );
    assert_eq!(
        find_live_strip_overlap(a, &comic[248 * sw..(248 + sh) * sw], sw),
        0
    );
    let paper = vec![255u8; sw * sh];
    assert_eq!(find_live_strip_overlap(&paper, &paper, sw), 0);
    let repeat: Vec<u8> = (0..sw * sh).map(|i| ((i % sw) * 10) as u8).collect();
    assert_eq!(find_live_strip_overlap(&repeat, &repeat, sw), 0);

    let rbox = |left, top, right, bottom| RawBox {
        left,
        top,
        right,
        bottom,
    };
    assert!(is_clipped_live_dialogue(rbox(0.3, 0.001, 0.5, 0.031), None));
    assert!(is_clipped_live_dialogue(rbox(0.3, 0.99, 0.5, 1.0), None));
    assert!(is_clipped_live_dialogue(
        rbox(0.3, 0.028, 0.5, 0.15),
        Some(rbox(0.2, 0.005, 0.6, 0.20)),
    ));
    assert!(!is_clipped_live_dialogue(
        rbox(0.3, 0.05, 0.5, 0.15),
        Some(rbox(0.2, 0.005, 0.6, 0.20)),
    ));
    assert!(!is_clipped_live_dialogue(rbox(0.005, 0.2, 0.04, 0.5), None));
}

#[test]
fn qr_matrix_encoding_and_capacity_guard() {
    let qr = encode_qr_matrix(b"LZSYNC1:H4sIAAAAAAAA_SAMPLE_PAYLOAD").unwrap();
    assert!(qr.size >= 25 && (qr.size - 17).is_multiple_of(4));
    for (r0, c0) in [(0, 0), (0, qr.size - 7), (qr.size - 7, 0)] {
        assert!(qr.modules[r0 * qr.size + c0]);
        assert!(qr.modules[(r0 + 3) * qr.size + (c0 + 3)]);
        assert!(!qr.modules[(r0 + 1) * qr.size + (c0 + 1)]);
    }
    assert!(encode_qr_matrix(&vec![b'A'; 2500]).is_none());
}

#[test]
fn official_search_intel_aliases_acronyms_and_typos() {
    assert_eq!(
        normalize_search_text("Pháp Sư Tiễn Táng!"),
        "phap su tien tang"
    );
    assert_eq!(damerau_levenshtein("frieren", "freren"), 1);
    assert_eq!(damerau_levenshtein("piece", "peice"), 1);

    assert_eq!(
        resolve_local_title_suggestions("Pháp sư tiễn táng", 6)
            .exact_alias
            .unwrap()
            .query,
        "Sousou no Frieren"
    );
    assert_eq!(
        resolve_local_title_suggestions("Chú thuật hồi chiến", 6)
            .exact_alias
            .unwrap()
            .query,
        "Jujutsu Kaisen"
    );
    assert_eq!(
        resolve_local_title_suggestions("JJK", 6)
            .exact_alias
            .unwrap()
            .query,
        "Jujutsu Kaisen"
    );
    assert_eq!(
        resolve_local_title_suggestions("Đảo hải tặc", 6)
            .exact_alias
            .unwrap()
            .query,
        "One Piece"
    );
    assert_eq!(
        resolve_local_title_suggestions("KNY", 6)
            .exact_alias
            .unwrap()
            .query,
        "Kimetsu no Yaiba"
    );

    assert_eq!(
        suggest_corrected_query("Freren").unwrap().query,
        "Sousou no Frieren"
    );
    assert_eq!(
        suggest_corrected_query("Jujustu Kaisen").unwrap().query,
        "Jujutsu Kaisen"
    );
    assert_eq!(
        suggest_corrected_query("One Peice").unwrap().query,
        "One Piece"
    );
    assert_eq!(
        suggest_corrected_query("Dandadn").unwrap().query,
        "Dandadan"
    );
}

#[test]
fn queue_cost_and_approval_counts_reject_invalid_pricing_and_limits() {
    assert_eq!(
        estimate_cost(12.0, &json!({ "mode": "page", "page": 0.25 })),
        Some(3.0)
    );
    assert_eq!(
        estimate_cost(12.0, &json!({ "mode": "page", "page": 0 })),
        Some(0.0)
    );
    let tokens = json!({
        "mode": "tokens",
        "input": 2,
        "output": 4,
        "inputTokens": 1000,
        "outputTokens": 500,
    });
    assert_eq!(estimate_cost(10.0, &tokens), Some(0.04));
    for invalid in [
        json!({}),
        json!({ "page": -1 }),
        json!({ "page": "2" }),
        json!({ "mode": "tokens", "input": 2, "output": 4, "inputTokens": 0, "outputTokens": 500 }),
    ] {
        assert_eq!(estimate_cost(2.0, &invalid), None);
    }

    let settings = QueueSettings {
        signature: "sig".to_string(),
        label: "Gemini".to_string(),
        api: true,
        sends_images: true,
    };
    assert!(!validate_approval_counts(&settings, 1.0, 121.0));
    assert!(validate_approval_counts(&settings, 1.0, 8.0));
}
