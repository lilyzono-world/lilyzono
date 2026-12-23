//! Every set line, with its outline and accents, stays inside the balloon.

use serde_json::{Value, json};

/// Left, top, right, bottom.
type Edges = [f64; 4];

fn area([left, top, right, bottom]: Edges) -> Value {
    json!({"left": left, "top": top, "right": right, "bottom": bottom})
}

fn layout(mut input: Value) -> Value {
    input["width"] = 1000.into();
    input["height"] = 1000.into();
    super::json(2, &input)
}

fn num(value: &Value) -> f64 {
    value
        .as_f64()
        .unwrap_or_else(|| panic!("{value} is no number"))
}

fn lines(position: &Value) -> Vec<&str> {
    let lines = position["lines"].as_array().unwrap();
    lines.iter().map(|line| line.as_str().unwrap()).collect()
}

fn positions(result: &Value) -> &Vec<Value> {
    result["positions"].as_array().unwrap()
}

/// How far ink reaches from the middle of a line, in parts of the font size.
struct Reach {
    above: f64,
    below: f64,
    side: f64,
}

const PLAIN: Reach = Reach {
    above: 0.6,
    below: 0.6,
    side: 0.0,
};

/// The box of each line with its ink, outline and one pixel of air.
/// Outside the browser every character is half the font size wide.
fn bands(position: &Value, reach: &Reach) -> Vec<Edges> {
    let (x, size) = (num(&position["x"]), num(&position["size"]));
    let air = position["stroke"].as_f64().unwrap_or(0.0) / 2.0 + 1.0;
    let side = air + reach.side * size;
    let texts = lines(position).into_iter().enumerate();
    texts
        .filter(|(_, text)| !text.is_empty())
        .map(|(i, text)| {
            let width = text.chars().count() as f64 * size * 0.5;
            let left = match position["align"].as_str() {
                Some("left") => x,
                Some("right") => x - width,
                _ => x - width / 2.0,
            };
            let y = num(&position["y"]) + i as f64 * num(&position["leading"]);
            [
                left - side,
                y - size * reach.above - air,
                left + width + side,
                y + size * reach.below + air,
            ]
        })
        .collect()
}

fn assert_in_ellipse(position: &Value, [left, top, right, bottom]: Edges, reach: &Reach) {
    let (cx, cy) = ((left + right) / 2.0, (top + bottom) / 2.0);
    let (rx, ry) = ((right - left) / 2.0, (bottom - top) / 2.0);
    for [l, t, r, b] in bands(position, reach) {
        for (x, y) in [(l, t), (l, b), (r, t), (r, b)] {
            let distance = ((x - cx) / rx).powi(2) + ((y - cy) / ry).powi(2);
            assert!(distance <= 1.000001, "({x}, {y}) is outside: {position}");
        }
    }
}

/// `rows` are the left and right edge of the balloon on each row from 100.
fn assert_in_rows(position: &Value, rows: &[[f64; 2]]) {
    for [left, top, right, bottom] in bands(position, &PLAIN) {
        assert!(top >= 100.0 && bottom <= 100.0 + rows.len() as f64);
        for y in top.floor() as usize..bottom.ceil() as usize {
            let [from, to] = rows[y - 100];
            assert!(left >= from && right <= to, "crosses the edge at row {y}");
        }
    }
}

#[test]
fn dialogue_keeps_whole_lines_inside_a_round_balloon_in_every_shape() {
    let balloon = area([0.1, 0.1, 0.4, 0.4]);
    let texts = [
        (
            "vi",
            "Đừng lo lắng, chúng ta nhất định sẽ tìm được đường trở về nhà cùng mọi người!",
        ),
        (
            "en",
            "Please do not worry. We will find the way back home together with everyone!",
        ),
    ];
    for (language, text) in texts {
        for shape in [None, Some("block"), Some("ellipse")] {
            let mut entry = json!({"kind": "dialogue", "ja": "みんなで帰ろう", "translation": text,
                "room": balloon, "source": balloon, "balloon": balloon});
            if let Some(shape) = shape {
                entry["shape"] = shape.into();
            }
            let result = layout(json!({"language": language, "psdFont": "Arial",
                "entries": [entry]}));
            assert_eq!(result["overflow"], json!([]));
            let position = &result["positions"][0];
            assert_in_ellipse(position, [100.0, 100.0, 400.0, 400.0], &PLAIN);
            assert_eq!(lines(position).join(" ").replace("- ", ""), text);
            let layer = &result["layers"][0]["text"];
            assert_eq!(layer["text"], lines(position).join("\n"));
            assert_eq!(layer["style"]["fontSize"], position["size"]);
        }
    }
    let large = json!({"kind": "dialogue", "ja": "こんにちは", "room": balloon, "source": balloon,
        "translation": "THIS MUST NOT SPILL OUT", "balloon": balloon,
        "style": {"size": 150, "stroke": 24}});
    let result = layout(json!({"language": "en", "entries": [large]}));
    assert_eq!(result["overflow"], json!([1.0]));
    assert_eq!(result["positions"], json!([]));
}

#[test]
fn outlines_accents_and_italic_overhang_count_for_every_alignment() {
    let balloon = area([0.1, 0.1, 0.42, 0.38]);
    let reach = Reach {
        above: 0.85,
        below: 0.55,
        side: 0.2,
    };
    for align in ["left", "center", "right"] {
        let result = layout(json!({"language": "vi",
            "glyphMetrics": [{"above": reach.above, "below": reach.below, "side": reach.side}],
            "entries": [{"kind": "dialogue", "ja": "今日は", "room": balloon, "source": balloon,
                "translation": "Ấy, đừng vội! Chờ tớ với nhé!", "balloon": balloon, "shape": "block",
                "style": {"italic": true, "align": align, "stroke": 14, "leading": 1.4}}]}));
        assert_eq!(result["overflow"], json!([]));
        let position = &result["positions"][0];
        assert_in_ellipse(position, [100.0, 100.0, 420.0, 380.0], &reach);
    }
}

#[test]
fn an_irregular_outline_limits_every_row_and_manual_breaks_stay() {
    let balloon = area([0.1, 0.1, 0.5, 0.5]);
    let rows: Vec<[f64; 2]> = (0..400)
        .map(|y| {
            let notch = if (120..180).contains(&y) { 120.0 } else { 0.0 };
            [110.0 + notch, 490.0]
        })
        .collect();
    for language in ["vi", "en"] {
        let result = layout(json!({"language": language, "psdFont": "Arial",
            "balloonContours": [{"top": 100, "rows": rows}],
            "entries": [{"kind": "dialogue", "ja": "待って", "shape": "block",
                "translation": "Wait for me\nPlease stay here with everyone",
                "source": balloon, "room": balloon, "balloon": balloon}]}));
        assert_eq!(result["overflow"], json!([]));
        let position = &result["positions"][0];
        let text = lines(position).join("\n");
        assert!(text.contains("me\n"));
        assert_eq!(result["layers"][0]["text"]["text"], text);
        assert_in_rows(position, &rows);
    }
}

#[test]
fn dialogue_uses_the_wider_part_of_a_lopsided_balloon_at_a_readable_size() {
    let balloon = area([0.1, 0.1, 0.46, 0.53]);
    let text = "Sao người mình lại nóng bừng lên thế này… Mình đâu có uống nhiều đến mức đó.";
    let rows: Vec<[f64; 2]> = (0..430)
        .map(|y| {
            let width = match y {
                0..160 => 100.0,
                160..290 => 310.0,
                _ => 260.0,
            };
            [280.0 - width / 2.0, 280.0 + width / 2.0]
        })
        .collect();
    let result = layout(
        json!({"language": "vi", "balloonContours": [{"top": 100, "rows": rows}],
        "entries": [{"kind": "dialogue", "ja": "今日はやたらと酒が効くな", "translation": text,
            "room": balloon, "balloon": balloon, "source": area([0.25, 0.2, 0.32, 0.43]),
            "style": {"leading": 1.28}}]}),
    );
    assert_eq!(result["overflow"], json!([]));
    let position = &result["positions"][0];
    assert_eq!(lines(position).join(" "), text);
    assert!(num(&position["size"]) >= 27.0);
    assert_in_rows(position, &rows);
}

#[test]
fn texts_sharing_a_balloon_stay_in_their_share_and_in_its_outline() {
    let balloon = area([0.1, 0.1, 0.5, 0.5]);
    let shares = [[0.1, 0.1, 0.3, 0.5], [0.3, 0.1, 0.5, 0.5]];
    let english = [
        "Do you think everyone will be fine?",
        "Yes, we will all be fine!",
    ];
    let manga = [
        "HỰ... SAO NGƯỜI MÌNH LẠI NÓNG BỪNG LÊN THẾ NÀY...",
        "NGƯỜI NẶNG HƠN LÚC NÃY... ĐI LẠI KHÓ KHĂN QUÁ...",
    ];
    let manga_style = json!({"mangaVi": true, "align": "center", "leading": 1.31});
    for (language, texts, style) in [
        ("en", english, json!({"stroke": 0})),
        ("en", english, json!({"stroke": 24})),
        ("vi", manga, manga_style),
    ] {
        let entries = [0, 1].map(|i| {
            let room = area(shares[i]);
            json!({"kind": "dialogue", "ja": "もう大丈夫", "translation": texts[i], "room": room,
                "source": room, "balloon": balloon, "style": style})
        });
        let result = layout(json!({"language": language, "entries": entries}));
        assert_eq!(result["overflow"], json!([]));
        assert_eq!(positions(&result).len(), 2);
        for position in positions(&result) {
            let index = num(&position["index"]) as usize;
            assert_in_ellipse(position, [100.0, 100.0, 500.0, 500.0], &PLAIN);
            for [left, _, right, _] in bands(position, &PLAIN) {
                assert!(left >= shares[index][0] * 1000.0);
                assert!(right <= shares[index][2] * 1000.0);
            }
            if language == "vi" {
                let widths = position["rowWidths"].as_array().unwrap();
                assert_eq!(widths.len(), lines(position).len());
                assert_eq!(lines(position).join(" "), texts[index]);
            }
        }
    }
}

#[test]
fn a_word_too_long_for_its_balloon_is_reported_and_not_cut() {
    let balloon = area([0.1, 0.1, 0.2, 0.2]);
    let result = layout(json!({"language": "vi", "entries": [{"kind": "dialogue",
        "ja": "こんにちは", "translation": "W".repeat(200), "room": balloon, "source": balloon,
        "balloon": balloon}]}));
    assert_eq!(result["overflow"], json!([1.0]));
    assert_eq!(result["positions"], json!([]));
}

#[test]
fn two_syllable_words_stay_on_one_line_when_the_balloon_allows_it() {
    let balloon = area([0.30, 0.10, 0.38, 0.30]);
    let entry = json!({"kind": "dialogue", "ja": "戦いたいなら", "room": balloon, "source": balloon,
        "translation": "NẾU CẬU MUỐN CHIẾN ĐẤU THÌ CỨ VIỆC, TÔI KHÔNG NGẠI ĐÂU.",
        "balloon": balloon,
        "style": {"mangaVi": true, "uppercase": true, "leading": 1.31, "align": "center"}});
    let fitted = |entry: &Value| {
        let result = layout(json!({"language": "vi", "psdFont": "Arial", "entries": [entry]}));
        result["positions"][0].clone()
    };
    let mut without = entry.clone();
    without["joins"] = json!([]);
    let (loose, kept) = (fitted(&without), fitted(&entry));
    let together = |position: &Value| {
        let on_a_line = |word: &str| lines(position).iter().any(|line| line.contains(word));
        on_a_line("CHIẾN ĐẤU") && on_a_line("CỨ VIỆC")
    };
    assert!(!together(&loose), "{loose}");
    assert!(together(&kept), "{kept}");
    assert!(num(&kept["size"]) >= (num(&loose["size"]) * 0.8).floor());
}
