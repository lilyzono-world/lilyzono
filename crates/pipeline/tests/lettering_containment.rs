use lilyzono_pipeline::lettering::contour::{BalloonContour, contour_rows};
use lilyzono_pipeline::lettering::layout::layout;
use lilyzono_pipeline::lettering::manga_vi::balance_manga_vi;
use lilyzono_pipeline::lettering::vi_compounds::compound_gaps;
use serde_json::{Value, json};

fn measure(text: &str, size: u32) -> f64 {
    let size = f64::from(size);
    text.chars()
        .map(|ch| if ch == ' ' { 0.3 } else { 0.55 } * size)
        .sum()
}

fn norm_box(left: f64, top: f64, right: f64, bottom: f64) -> Value {
    json!({ "left": left, "top": top, "right": right, "bottom": bottom })
}

#[derive(Clone, Copy)]
struct Box {
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
}

#[derive(Clone, Copy)]
struct GlyphMetrics {
    above: f64,
    below: f64,
    side: f64,
}

impl Default for GlyphMetrics {
    fn default() -> Self {
        Self {
            above: 0.6,
            below: 0.6,
            side: 0.0,
        }
    }
}

fn line_boxes(position: &Value, metrics: GlyphMetrics) -> Vec<Box> {
    let stroke = position["stroke"].as_f64().unwrap_or(0.0);
    let air = stroke / 2.0 + 1.0;
    let size = position["size"].as_u64().unwrap() as u32;
    let size_f = f64::from(size);
    let leading = position["leading"].as_f64().unwrap();
    let align = position["align"].as_str().unwrap_or("center");
    let pos_x = position["x"].as_f64().unwrap();
    let pos_y = position["y"].as_f64().unwrap();

    position["lines"]
        .as_array()
        .unwrap()
        .iter()
        .enumerate()
        .filter_map(|(i, line)| {
            let text = line.as_str().unwrap();
            if text.is_empty() {
                return None;
            }
            let width = measure(text, size);
            let left = match align {
                "left" => pos_x,
                "right" => pos_x - width,
                _ => pos_x - width / 2.0,
            };
            let y = pos_y + (i as f64) * leading;
            let side = air + metrics.side * size_f;
            Some(Box {
                left: left - side,
                top: y - size_f * metrics.above - air,
                right: left + width + side,
                bottom: y + size_f * metrics.below + air,
            })
        })
        .collect()
}

fn assert_ellipse(position: &Value, ellipse: Box, metrics: GlyphMetrics) {
    let cx = (ellipse.left + ellipse.right) / 2.0;
    let cy = (ellipse.top + ellipse.bottom) / 2.0;
    let rx = (ellipse.right - ellipse.left) / 2.0;
    let ry = (ellipse.bottom - ellipse.top) / 2.0;
    for line in line_boxes(position, metrics) {
        for x in [line.left, line.right] {
            for y in [line.top, line.bottom] {
                let d = ((x - cx) / rx).powi(2) + ((y - cy) / ry).powi(2);
                assert!(
                    d <= 1.000_001,
                    "line ink including stroke must stay inside the ellipse: d={d}"
                );
            }
        }
    }
}

fn run_layout(input: &Value) -> Value {
    layout(input, &|text, size, _region| measure(text, size))
        .expect("layout must return a valid result")
}

#[test]
fn vi_and_en_dialogue_keep_full_line_bands_inside_rounded_balloons() {
    let balloon = norm_box(0.1, 0.1, 0.4, 0.4);
    let translations = [
        (
            "vi",
            "Đừng lo lắng, chúng ta nhất định sẽ tìm được đường trở về nhà cùng mọi người!",
        ),
        (
            "en",
            "Please do not worry. We will find the way back home together with everyone!",
        ),
    ];
    for (language, translation) in translations {
        for shape in [None, Some("block"), Some("ellipse")] {
            let mut entry = json!({
                "kind": "dialogue",
                "ja": "みんなで帰ろう",
                "translation": translation,
                "room": balloon,
                "source": balloon,
                "balloon": balloon,
            });
            if let Some(s) = shape {
                entry["shape"] = json!(s);
            }
            let result = run_layout(&json!({
                "width": 1000,
                "height": 1000,
                "language": language,
                "entries": [entry],
                "psdFont": "Arial",
            }));
            assert_eq!(result["overflow"], json!([]));
            let position = &result["positions"][0];
            assert_ellipse(
                position,
                Box {
                    left: 100.0,
                    top: 100.0,
                    right: 400.0,
                    bottom: 400.0,
                },
                GlyphMetrics::default(),
            );
            let lines: Vec<_> = position["lines"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_str().unwrap())
                .collect();
            assert_eq!(lines.join(" ").replace("- ", ""), translation);
            assert_eq!(result["layers"][0]["text"]["text"], lines.join("\n"));
            assert_eq!(
                result["layers"][0]["text"]["style"]["fontSize"],
                position["size"]
            );
        }
    }

    let too_large = run_layout(&json!({
        "width": 1000,
        "height": 1000,
        "language": "en",
        "entries": [{
            "kind": "dialogue",
            "ja": "こんにちは",
            "translation": "THIS MUST NOT SPILL OUT",
            "room": balloon,
            "source": balloon,
            "balloon": balloon,
            "style": { "size": 150, "stroke": 24 },
        }],
    }));
    assert_eq!(too_large["overflow"], json!([1]));
    assert_eq!(too_large["positions"], json!([]));
}

#[test]
fn stroke_vietnamese_accents_and_italic_overhang_participate_in_containment() {
    let balloon = norm_box(0.1, 0.1, 0.42, 0.38);
    let metrics = GlyphMetrics {
        above: 0.85,
        below: 0.55,
        side: 0.2,
    };
    for align in ["left", "center", "right"] {
        let result = run_layout(&json!({
            "width": 1000,
            "height": 1000,
            "language": "vi",
            "glyphMetrics": [{ "above": metrics.above, "below": metrics.below, "side": metrics.side }],
            "entries": [{
                "kind": "dialogue",
                "ja": "今日は",
                "translation": "Ấy, đừng vội! Chờ tớ với nhé!",
                "room": balloon,
                "source": balloon,
                "balloon": balloon,
                "shape": "block",
                "style": { "italic": true, "align": align, "stroke": 14, "leading": 1.4 },
            }],
        }));
        assert_eq!(result["overflow"], json!([]));
        assert_ellipse(
            &result["positions"][0],
            Box {
                left: 100.0,
                top: 100.0,
                right: 420.0,
                bottom: 380.0,
            },
            metrics,
        );
    }
}

#[test]
fn irregular_raster_contours_constrain_every_scanline_and_preserve_manual_breaks() {
    let balloon = norm_box(0.1, 0.1, 0.5, 0.5);
    let rows: Vec<[f64; 2]> = (0..400)
        .map(|y| {
            let notch = if (120..180).contains(&y) { 120.0 } else { 0.0 };
            [110.0 + notch, 490.0]
        })
        .collect();
    let contour = json!({ "top": 100, "rows": rows });

    for language in ["vi", "en"] {
        let translation = "Wait for me\nPlease stay here with everyone";
        let result = run_layout(&json!({
            "width": 1000,
            "height": 1000,
            "language": language,
            "psdFont": "Arial",
            "balloonContours": [contour],
            "entries": [{
                "kind": "dialogue",
                "ja": "待って",
                "translation": translation,
                "source": balloon,
                "room": balloon,
                "balloon": balloon,
                "shape": "block",
            }],
        }));
        assert_eq!(result["overflow"], json!([]));
        let position = &result["positions"][0];
        let joined = position["lines"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap())
            .collect::<Vec<_>>()
            .join("\n");
        assert!(joined.contains("me\n"));
        assert_eq!(result["layers"][0]["text"]["text"], joined);
        for line in line_boxes(position, GlyphMetrics::default()) {
            assert!(line.top >= 100.0 && line.bottom <= 500.0);
            let y0 = line.top.floor() as usize;
            let y1 = line.bottom.ceil() as usize;
            for y in y0..y1 {
                let [left, right] = rows[y - 100];
                assert!(
                    line.left >= left && line.right <= right,
                    "line crosses inset contour at row {y}"
                );
            }
        }
    }
}

#[test]
fn vietnamese_manga_dialogue_uses_wider_part_of_asymmetric_balloon() {
    let balloon = norm_box(0.1, 0.1, 0.46, 0.53);
    let translation =
        "Sao người mình lại nóng bừng lên thế này… Mình đâu có uống nhiều đến mức đó.";
    let rows: Vec<[f64; 2]> = (0..430)
        .map(|y| {
            let width = if y < 160 {
                100.0
            } else if y < 290 {
                310.0
            } else {
                260.0
            };
            [280.0 - width / 2.0, 280.0 + width / 2.0]
        })
        .collect();
    let result = run_layout(&json!({
        "width": 1000,
        "height": 1000,
        "language": "vi",
        "balloonContours": [{ "top": 100, "rows": rows }],
        "entries": [{
            "kind": "dialogue",
            "ja": "今日はやたらと酒が効くな",
            "translation": translation,
            "room": balloon,
            "balloon": balloon,
            "source": norm_box(0.25, 0.2, 0.32, 0.43),
            "style": { "leading": 1.28 },
        }],
    }));
    assert_eq!(result["overflow"], json!([]));
    let position = &result["positions"][0];
    let joined = position["lines"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap())
        .collect::<Vec<_>>()
        .join(" ");
    assert_eq!(joined, translation);
    assert!(position["size"].as_u64().unwrap() >= 27);
    for line in line_boxes(position, GlyphMetrics::default()) {
        let y0 = line.top.floor() as usize;
        let y1 = line.bottom.ceil() as usize;
        for y in y0..y1 {
            let [left, right] = rows[y - 100];
            assert!(line.left >= left && line.right <= right);
        }
    }
}

#[test]
fn shared_balloon_text_remains_within_each_share_and_curved_outline() {
    let balloon = norm_box(0.1, 0.1, 0.5, 0.5);
    let shares = [
        (0.1, 0.1, 0.3, 0.5, "Do you think everyone will be fine?"),
        (0.3, 0.1, 0.5, 0.5, "Yes, we will all be fine!"),
    ];
    for stroke in [0, 24] {
        let entries: Vec<Value> = shares
            .iter()
            .map(|&(l, t, r, b, text)| {
                let room = norm_box(l, t, r, b);
                json!({
                    "kind": "dialogue",
                    "ja": "もう大丈夫",
                    "translation": text,
                    "room": room,
                    "source": room,
                    "balloon": balloon,
                    "style": { "stroke": stroke },
                })
            })
            .collect();
        let result = run_layout(&json!({
            "width": 1000,
            "height": 1000,
            "language": "en",
            "entries": entries,
        }));
        assert_eq!(result["overflow"], json!([]));
        for position in result["positions"].as_array().unwrap() {
            assert_ellipse(
                position,
                Box {
                    left: 100.0,
                    top: 100.0,
                    right: 500.0,
                    bottom: 500.0,
                },
                GlyphMetrics::default(),
            );
            let idx = position["index"].as_u64().unwrap() as usize;
            let (sl, _, sr, _, _) = shares[idx];
            for line in line_boxes(position, GlyphMetrics::default()) {
                assert!(line.left >= sl * 1000.0);
                assert!(line.right <= sr * 1000.0);
            }
        }
    }
}

#[test]
fn unplaceable_long_tokens_are_reported_instead_of_truncated() {
    let balloon = norm_box(0.1, 0.1, 0.2, 0.2);
    let result = run_layout(&json!({
        "width": 1000,
        "height": 1000,
        "language": "vi",
        "entries": [{
            "kind": "dialogue",
            "ja": "こんにちは",
            "translation": "W".repeat(200),
            "room": balloon,
            "source": balloon,
            "balloon": balloon,
        }],
    }));
    assert_eq!(result["overflow"], json!([1]));
    assert_eq!(result["positions"], json!([]));
}

#[test]
fn raster_contour_rows_never_bridge_exterior_gap_between_interior_components() {
    let width = 12;
    let height = 3;
    let mut mask = vec![0u8; width * height * 4];
    for (row, left, right) in [(0, 1, 5), (0, 7, 10), (1, 2, 11)] {
        for x in left..right {
            mask[(row * width + x) * 4 + 3] = 255;
        }
    }
    assert_eq!(
        contour_rows(&mask, width, height, 30.0, 40.0),
        BalloonContour {
            top: 40.0,
            rows: vec![[31.0, 35.0], [32.0, 41.0], [30.0, 30.0]],
        }
    );
}

#[test]
fn vietnamese_manga_keeps_each_connected_balloon_share_inside_measured_bands() {
    let balloon = norm_box(0.1, 0.1, 0.5, 0.5);
    let lines = [
        "HỰ... SAO NGƯỜI MÌNH LẠI NÓNG BỪNG LÊN THẾ NÀY...",
        "NGƯỜI NẶNG HƠN LÚC NÃY... ĐI LẠI KHÓ KHĂN QUÁ...",
    ];
    let rooms = [(0.1, 0.1, 0.3, 0.5), (0.3, 0.1, 0.5, 0.5)];
    let entries: Vec<Value> = rooms
        .iter()
        .enumerate()
        .map(|(i, &(l, t, r, b))| {
            let room = norm_box(l, t, r, b);
            json!({
                "kind": "dialogue",
                "ja": "原文",
                "translation": lines[i],
                "room": room,
                "source": room,
                "balloon": balloon,
                "style": { "mangaVi": true, "align": "center", "leading": 1.31 },
            })
        })
        .collect();
    let result = run_layout(&json!({
        "width": 1000,
        "height": 1000,
        "language": "vi",
        "entries": entries,
    }));
    let positions = result["positions"].as_array().unwrap();
    assert_eq!(positions.len(), 2);
    for p in positions {
        let mut p = p.clone();
        let cur_lines: Vec<String> = p["lines"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap().to_string())
            .collect();
        let row_widths: Vec<f64> = p["rowWidths"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_f64().unwrap())
            .collect();
        assert_eq!(row_widths.len(), cur_lines.len());
        let size = p["size"].as_u64().unwrap() as u32;
        let idx = p["index"].as_u64().unwrap() as usize;
        let text = lines[idx];
        let available = p["box"]["width"].as_f64().unwrap();
        let balanced = balance_manga_vi(
            text,
            &cur_lines,
            &|s| measure(s, size),
            available,
            Some(&row_widths),
        );
        assert_eq!(balanced.join(" "), text);
        p["lines"] = json!(balanced);
        assert_ellipse(
            &p,
            Box {
                left: 100.0,
                top: 100.0,
                right: 500.0,
                bottom: 500.0,
            },
            GlyphMetrics::default(),
        );
        let (rl, _, rr, _) = rooms[idx];
        for band in line_boxes(&p, GlyphMetrics::default()) {
            assert!(band.left >= rl * 1000.0 && band.right <= rr * 1000.0);
        }
    }
}

#[test]
fn vietnamese_dialogue_keeps_two_syllable_compounds_on_one_line_when_allowed() {
    assert_eq!(compound_gaps("CẢM GIÁC CÓ GÌ ĐÓ KHÔNG ỔN...!"), vec![0, 5]);
    assert_eq!(compound_gaps(r#"ĐÓ, LÀ "CẢM GIÁC""#), vec![2]);
    let text = "NẾU CẬU MUỐN CHIẾN ĐẤU THÌ CỨ VIỆC, TÔI KHÔNG NGẠI ĐÂU.";
    let joins = compound_gaps(text);
    assert_eq!(joins, vec![3, 6]);

    let balloon = norm_box(0.30, 0.10, 0.38, 0.30);
    let style = json!({
        "mangaVi": true,
        "uppercase": true,
        "leading": 1.31,
        "align": "center",
    });
    let fit_with = |joins_opt: Option<&Vec<usize>>| {
        let mut entry = json!({
            "kind": "dialogue",
            "ja": "戦いたいなら",
            "translation": text,
            "room": balloon,
            "source": balloon,
            "balloon": balloon,
            "style": style,
        });
        if let Some(j) = joins_opt {
            entry["joins"] = json!(j);
        }
        run_layout(&json!({
            "width": 1000,
            "height": 1000,
            "language": "vi",
            "entries": [entry],
            "psdFont": "Arial",
        }))["positions"][0]
            .clone()
    };

    let loose = fit_with(None);
    let kept = fit_with(Some(&joins));
    let together = |pos: &Value| {
        let ls = pos["lines"].as_array().unwrap();
        ls.iter().any(|l| l.as_str().unwrap().contains("CHIẾN ĐẤU"))
            && ls.iter().any(|l| l.as_str().unwrap().contains("CỨ VIỆC"))
    };
    assert!(!together(&loose), "loose lines: {}", loose["lines"]);
    assert!(together(&kept), "kept lines: {}", kept["lines"]);
    let loose_size = loose["size"].as_f64().unwrap();
    let kept_size = kept["size"].as_f64().unwrap();
    assert!(kept_size >= (loose_size * 0.8).floor());
}
