//! Page layout: where each line goes, at what size, and its PSD layer.

use super::{Page, read, write};
use crate::{assign_rooms, prepare_rooms};
use serde_json::{Value, json};

type Edges = [f64; 4];

fn area([left, top, right, bottom]: Edges) -> Value {
    json!({"left": left, "top": top, "right": right, "bottom": bottom})
}

/// `base` with the fields of `change` over it.
fn with(base: &Value, change: Value) -> Value {
    let mut entry = base.clone();
    for (key, value) in change.as_object().unwrap() {
        entry[key] = value.clone();
    }
    entry
}

fn layout(input: Value) -> Value {
    super::json(2, &input)
}

fn num(value: &Value) -> f64 {
    value
        .as_f64()
        .unwrap_or_else(|| panic!("{value} is no number"))
}

fn list(value: &Value) -> &Vec<Value> {
    value.as_array().unwrap()
}

fn joined(position: &Value, by: &str) -> String {
    let lines: Vec<_> = list(&position["lines"])
        .iter()
        .map(|line| line.as_str().unwrap())
        .collect();
    lines.join(by)
}

#[test]
fn text_wraps_inside_its_room_and_what_does_not_fit_is_reported() {
    let room = area([0.1, 0.1, 0.4, 0.3]);
    let entry = json!({"ja": "今日は", "translation": "Hello there", "kind": "dialogue",
        "room": room, "source": room});
    let thin = area([0.1, 0.1, 0.101, 0.3]);
    let thin = with(&entry, json!({"room": thin, "balloon": thin}));
    let empty = with(&entry, json!({"translation": ""}));
    let result = layout(json!({"width": 1000, "height": 800, "psdFont": "Arial",
        "entries": [entry, thin, empty]}));
    assert_eq!(result["overflow"], json!([2.0]));
    assert_eq!(list(&result["positions"]).len(), 1);
    let (position, layer) = (&result["positions"][0], &result["layers"][0]);
    assert_eq!(joined(position, " "), "Hello there");
    assert!(num(&layer["left"]) >= 100.0);
    let text = &layer["text"];
    assert_eq!(text["text"], joined(position, "\n"));
    assert_eq!(text["style"]["font"]["name"], "ArialMT");
    assert_eq!(text["style"]["leading"], position["leading"]);
    let middle = num(&text["transform"][4]) + num(&text["boxBounds"][3]) / 2.0;
    assert_eq!(middle, num(&position["x"]));
}

#[test]
fn opened_rooms_hug_the_source_and_automatic_sizes_follow_its_pitch() {
    let ptr = prepare_rooms(2, 1);
    let outside = [360.0, 180.0, 400.0, 340.0];
    let dialogue = [100.0, 180.0, 154.0, 340.0, 1.0];
    let balloon = [30.0, 80.0, 320.0, 520.0];
    write(ptr, &[&dialogue[..], &outside, &[0.0], &balloon].concat());
    assign_rooms(2);
    let rooms = read(ptr, 14);
    assert!(rooms[2] - rooms[0] < 110.0);
    assert!(rooms[3] - rooms[1] < 195.0);
    assert_eq!(rooms[5..9], outside);

    let entry = json!({"ja": "入るタイミングをうかがっておりました", "translation": "Em xin lỗi.",
        "source": area([0.1, 0.2, 0.16, 0.4]), "room": area([0.02, 0.1, 0.5, 0.5]), "kind": "dialogue"});
    let effect = with(&entry, json!({"kind": "free_text"}));
    let sized = with(&entry, json!({"style": {"size": 38}}));
    let result = layout(json!({"width": 900, "height": 1100, "uniform": false,
        "entries": [entry, effect, sized]}));
    let size = |i: usize| num(&result["positions"][i]["size"]);
    assert!(size(0) <= 26.0);
    assert!(size(1) <= 28.0);
    assert_eq!(size(2), 38.0);
}

#[test]
fn english_uses_the_balloon_share_and_respects_a_frame_set_by_hand() {
    let balloon = area([0.1, 0.1, 0.4, 0.36]);
    let entry = json!({"ja": "こっちだよ！", "translation": "Come over here!", "kind": "dialogue",
        "source": area([0.23, 0.16, 0.27, 0.30]), "balloon": balloon,
        "room": area([0.2024, 0.1467, 0.2976, 0.3133])});
    let input = json!({"width": 1000, "height": 1000, "psdFont": "Arial", "entries": [entry]});
    let legacy = layout(input.clone());
    let english = layout(with(&input, json!({"language": "en"})));
    let position = &english["positions"][0];
    assert_eq!(english["dialogueRooms"][0], balloon);
    assert!(num(&position["size"]) >= 1.5 * num(&legacy["positions"][0]["size"]));
    assert_eq!(joined(position, " "), "Come over here!");
    let style = &english["layers"][0]["text"]["style"];
    assert_eq!(style["fontSize"], position["size"]);

    for change in [
        json!({"roomEdited": true}),
        json!({"room": area([0.2024, 0.1467, 0.32, 0.3133])}),
    ] {
        let entry = with(&with(&entry, change), json!({"style": {"size": 14}}));
        let change = json!({"language": "en", "entries": [entry]});
        let adjusted = layout(with(&input, change));
        assert_eq!(adjusted["dialogueRooms"][0], Value::Null);
        assert_eq!(num(&adjusted["positions"][0]["size"]), 14.0);
    }
}

#[test]
fn a_box_dragged_out_of_its_balloon_keeps_its_text_at_the_same_size() {
    let entry = json!({"ja": "攻撃が効かない!", "translation": "Đòn tấn công không có tác dụng!",
        "source": area([0.15, 0.12, 0.25, 0.28]), "balloon": area([0.1, 0.1, 0.3, 0.3]),
        "kind": "dialogue", "roomEdited": true});
    // The same spans as the rows of the balloon the box starts in.
    let contour = json!({"top": 100, "rows": vec![[100, 300]; 200]});
    let lay = |left: f64, top: f64| {
        let room = area([left, top, left + 0.18, top + 0.18]);
        let entry = with(&entry, json!({"room": room}));
        let result = layout(json!({"width": 1000, "height": 1000, "language": "vi",
            "font": "Arial", "balloonContours": [contour], "entries": [entry]}));
        assert_eq!(result["overflow"], json!([]), "at {left}, {top}");
        result["positions"][0].clone()
    };
    let home = lay(0.11, 0.11);
    for (left, top) in [(0.6, 0.6), (0.29, 0.11), (0.23, 0.2)] {
        let away = lay(left, top);
        assert_eq!(away["size"], home["size"]);
        assert_eq!(away["lines"], home["lines"]);
        let shift = num(&away["box"]["left"]) - num(&home["box"]["left"]);
        assert!((shift - (left - 0.11) * 1000.0).abs() < 1.01);
    }
}

#[test]
fn english_splits_a_shared_balloon_and_hyphenates_at_a_readable_size() {
    let balloon = area([0.1, 0.1, 0.5, 0.36]);
    let left = area([0.1, 0.1, 0.3, 0.36]);
    let right = area([0.3, 0.1, 0.5, 0.36]);
    let narrow = area([0.7, 0.1, 0.86, 0.35]);
    let entry = |ja: &str, translation: &str, room: &Value| json!({"kind": "dialogue", "ja": ja, "translation": translation, "room": room, "source": room});
    let shared = json!({"balloon": balloon});
    let entries = [
        with(&entry("待て！", "Wait up!", &left), shared.clone()),
        with(&entry("だれ？", "Who is it?", &right), shared),
        with(
            &entry("信じられない", "Incredible!", &narrow),
            json!({"balloon": narrow}),
        ),
    ];
    let result = layout(json!({"width": 1000, "height": 1000, "language": "en",
        "psdFont": "Arial", "entries": entries}));
    assert_eq!(result["dialogueRooms"], json!([left, right, narrow]));
    assert_eq!(result["overflow"], json!([]));
    let positions = &result["positions"];
    let first = &positions[0]["box"];
    let edge = num(&first["left"]) + num(&first["width"]);
    assert!(edge <= num(&positions[1]["box"]["left"]));
    let word = &positions[2];
    assert!(word["lines"][0].as_str().unwrap().ends_with('-'));
    assert_eq!(joined(word, "").replacen('-', "", 1), "Incredible!");
    assert_eq!(result["layers"][2]["text"]["text"], joined(word, "\n"));
}

#[test]
fn other_languages_are_lettered_like_english_and_split_at_their_own_syllables() {
    let narrow = area([0.7, 0.1, 0.88, 0.35]);
    let entry = |text: &str, room: &Value| json!({"kind": "dialogue", "ja": "信じられない", "translation": text, "room": room, "source": room, "balloon": room});
    // Two short lines in roomy balloons set the size of the page.
    let short = [0.1, 0.5].map(|top| entry("Ah!", &area([0.1, top, 0.3, top + 0.26])));
    let word = |language: &str, text: &str| {
        let [first, second] = short.clone();
        let entries = [first, second, entry(text, &narrow)];
        let result = layout(json!({"width": 1000, "height": 1000, "language": language,
            "font": "Arial", "entries": entries}));
        assert_eq!(result["overflow"], json!([]), "{language}");
        result["positions"][2].clone()
    };
    for (language, text, first) in [
        ("es", "¡Increíble!", "¡Increí-"),
        ("pt", "Inacreditável!", "Inacre-"),
        ("fr", "Impossible !", "Impos-"),
        ("it", "Incredibile!", "Incre-"),
    ] {
        let position = word(language, text);
        assert_eq!(
            position["lines"][0], first,
            "{language}: {}",
            position["lines"]
        );
        assert_eq!(joined(&position, "").replacen('-', "", 1), text);
    }
    // Too narrow for a part of the word at the size of the page: split it a little smaller.
    let tight = entry("Incredibile!", &area([0.7, 0.1, 0.82, 0.35]));
    let [first, second] = short.clone();
    let result = layout(json!({"width": 1000, "height": 1000, "language": "it",
        "font": "Arial", "entries": [first, second, tight]}));
    let position = &result["positions"][2];
    assert_eq!(position["lines"], json!(["Incre-", "dibile!"]));
    assert!(num(&position["size"]) < num(&result["positions"][0]["size"]));
    // No syllable patterns: the whole word, smaller.
    let german = word("de", "Unglaublich!");
    assert_eq!(german["lines"], json!(["Unglaublich!"]));
    assert!(num(&german["size"]) < num(&word("it", "Incredibile!")["size"]));
}

#[test]
fn a_long_first_word_uses_the_width_a_tall_balloon_has_there() {
    let balloon = area([0.3125, 0.0625, 0.6875, 0.9375]);
    let source = area([0.39, 0.37, 0.61, 0.63]);
    for (language, text) in [
        (
            "es",
            "¡Increíblemente, todavía llegamos a tiempo! ¿Vámonos?",
        ),
        (
            "de",
            "Unglaublich! Wir schaffen es glücklicherweise noch rechtzeitig.",
        ),
        ("id", "Mudah-mudahan kita masih sempat! Ayo pergi?"),
    ] {
        let entry = json!({"kind": "dialogue", "ja": "みんなで帰ろう", "translation": text,
            "source": source, "room": balloon, "balloon": balloon});
        let result = layout(json!({"width": 400, "height": 400, "language": language,
            "font": "Arial", "entries": [entry]}));
        assert_eq!(result["overflow"], json!([]), "{language}");
        let position = &result["positions"][0];
        let (size, leading) = (num(&position["size"]), num(&position["leading"]));
        let lines = list(&position["lines"]);
        for (row, line) in lines.iter().enumerate() {
            // The width that these tests give a line.
            let width = line.as_str().unwrap().chars().count() as f64 * size * 0.5;
            let offset = (row as f64 - (lines.len() - 1) as f64 / 2.0) * leading;
            let edge = (offset.abs() + size * 0.6) / 175.0;
            let room = 150.0 * (1.0 - edge * edge).sqrt();
            assert!(width <= room, "{language}: {line} is {width} of {room}");
        }
        // Breaks for a balloon filled from top to bottom stop at 11, 12 and 14.
        assert!(size >= 16.0, "{language}: {size}");
        assert_eq!(joined(position, " "), text);
    }
}

#[test]
fn a_line_never_starts_with_a_mark_that_french_sets_apart() {
    let room = area([0.1, 0.1, 0.3, 0.4]);
    let entry = json!({"kind": "dialogue", "ja": "何だって？", "source": room, "room": room,
        "translation": "« Quoi ? » Tu es sûr de toi ? Alors viens !"});
    let mut checked = 0;
    for shape in ["block", "ellipse", "diamond"] {
        for size in 8..40 {
            let entry = with(&entry, json!({"shape": shape, "style": {"size": size}}));
            let result = layout(json!({"width": 1000, "height": 1000, "language": "fr",
                "font": "Arial", "entries": [entry]}));
            let Some(lines) = result["positions"][0]["lines"].as_array() else {
                continue;
            };
            checked += 1;
            for line in lines {
                let line = line.as_str().unwrap();
                assert!(!line.starts_with(['!', '?', '»']), "{shape} {size}: {line}");
                assert!(!line.ends_with('«'), "{shape} {size}: {line}");
            }
        }
    }
    assert!(checked > 40, "only {checked} layouts fit");
    // In a tall balloon the breaks follow its measured width.
    for right in 20..40 {
        let balloon = area([0.1, 0.1, f64::from(right) / 100.0, 0.5]);
        let entry = with(&entry, json!({"room": balloon, "balloon": balloon}));
        let result = layout(json!({"width": 1000, "height": 1000, "language": "fr",
            "font": "Arial", "entries": [entry]}));
        for line in list(&result["positions"][0]["lines"]) {
            let line = line.as_str().unwrap();
            assert!(!line.starts_with(['!', '?', '»']), "{right}: {line}");
            assert!(!line.ends_with('«'), "{right}: {line}");
        }
    }
}

#[test]
fn effects_are_set_flat_inside_a_tall_japanese_region() {
    let source = area([0.887, 0.61, 0.935, 0.678]);
    let texts = ["Cough...", "Khụ..."];
    let entries = texts.map(|text| json!({"kind": "free_text", "ja": "ゴホ…", "source": source, "room": source, "translation": text}));
    let result =
        layout(json!({"width": 836, "height": 1200, "psdFont": "Arial", "entries": entries}));
    assert_eq!(result["overflow"], json!([]));
    for (i, text) in texts.into_iter().enumerate() {
        let (position, layer) = (&result["positions"][i], &result["layers"][i]);
        assert_eq!(position["lines"], json!([text]));
        assert!(num(&position["size"]) >= 6.0);
        assert_eq!(num(&position["stroke"]), 3.0);
        assert_eq!(position["strokeFill"], json!([255.0, 255.0, 255.0]));
        assert_eq!(layer["text"]["text"], text);
        let transform = &list(&layer["text"]["transform"])[..4];
        assert_eq!(json!(transform), json!([1.0, 0.0, 0.0, 1.0]));
        let stroke = &layer["effects"]["stroke"][0]["size"]["value"];
        assert_eq!(stroke, &position["stroke"]);
        assert!(num(&layer["left"]) >= 748.0 && num(&layer["right"]) <= 775.0);
        assert!(num(&layer["top"]) >= 732.0 && num(&layer["bottom"]) <= 814.0);
    }
}

#[test]
fn an_enlarged_effect_fits_its_room_and_a_size_set_by_hand_wins() {
    let entry = json!({"kind": "free_text", "ja": "ゴホ", "translation": "Cough...",
        "source": area([0.88, 0.61, 0.925, 0.68]), "room": area([0.82, 0.625, 0.925, 0.665])});
    let sized = with(&entry, json!({"style": {"size": 13}}));
    let result = layout(json!({"width": 836, "height": 1200, "psdFont": "Arial",
        "sfxSizeLimits": [18, 20], "entries": [entry, sized]}));
    assert_eq!(result["overflow"], json!([]));
    for (i, size) in [18.0, 13.0].into_iter().enumerate() {
        assert_eq!(num(&result["positions"][i]["size"]), size);
        let style = &result["layers"][i]["text"]["style"];
        assert_eq!(num(&style["fontSize"]), size);
    }
}

#[test]
fn styles_per_box_and_hidden_text_reach_the_psd_layers() {
    let room = area([0.1, 0.1, 0.5, 0.4]);
    let styled = json!({"ja": "", "translation": "Hello", "kind": "dialogue", "room": room,
        "source": room, "style": {"font": "Georgia", "size": 24, "leading": 1.25,
            "fill": "#205080", "stroke": 2.5, "strokeFill": "#aaccee", "align": "right",
            "bold": true, "italic": true}});
    let hidden = with(&styled, json!({"translation": "Hidden", "visible": false}));
    let thin = with(&styled, json!({"room": area([0.1, 0.1, 0.105, 0.4])}));
    let input = json!({"width": 1000, "height": 800, "font": "Arial",
        "entries": [styled, hidden, thin]});
    let preview = layout(input.clone());
    let layered = layout(with(&input, json!({"psdFont": "Arial"})));
    assert_eq!(preview["overflow"], json!([3.0]));
    assert_eq!(list(&preview["positions"]).len(), 1);
    let position = &preview["positions"][0];
    let style = ["font", "size", "leading", "fill", "strokeFill", "align"].map(|k| &position[k]);
    let (fill, outline) = ([32.0, 80.0, 128.0], [170.0, 204.0, 238.0]);
    assert_eq!(
        json!(style),
        json!(["Georgia", 24.0, 30.0, fill, outline, "right"])
    );
    let edge = num(&position["box"]["left"]) + num(&position["box"]["width"]);
    assert_eq!(num(&position["x"]), edge);
    let change = json!({"index": 1.0, "lines": ["Hidden"], "visible": false});
    let hidden = with(position, change);
    assert_eq!(layered["positions"], json!([position, hidden]));
    assert_eq!(layered["layers"][1]["visible"], false);
    let layer = &layered["layers"][0];
    assert_eq!(
        layer["text"]["style"],
        json!({"font": {"name": "Georgia"}, "fontSize": 24.0, "leading": 30.0, "fauxBold": true,
            "fauxItalic": true, "fillColor": {"r": 32.0, "g": 80.0, "b": 128.0}})
    );
    assert_eq!(layer["text"]["paragraphStyle"]["justification"], "right");
    assert_eq!(num(&layer["effects"]["stroke"][0]["size"]["value"]), 2.5);
}

#[test]
fn the_font_profile_tells_dialogue_narration_thought_and_effects_apart() {
    let side = 320;
    Page::drawn(side, side, |x, y| {
        let caption = (15..=128).contains(&x)
            && (20..=120).contains(&y)
            && !((19..=124).contains(&x) && (24..=116).contains(&y));
        let (x, y) = (x as f64, y as f64);
        let (dx, dy) = (x - 227.0, y - 69.0);
        let radius = 44.0 + 7.0 * (8.0 * dy.atan2(dx)).cos();
        let cloud = (dx.hypot(dy) - radius).abs() < 2.2;
        let oval = (((x - 70.0) / 47.0).hypot((y - 227.0) / 53.0) - 1.0).abs() < 0.045;
        if caption || cloud || oval { 0 } else { 255 }
    })
    .load();
    let region = |left: f64, top: f64, change: Value| {
        let edges = [left, top, left + 36.0, top + 29.0];
        let source = area(edges.map(|edge| edge / side as f64));
        let entry = json!({"source": source, "room": source, "kind": "dialogue", "ja": "",
            "translation": "Chào!"});
        with(&entry, change)
    };
    let entries = super::json(
        8,
        &json!({"width": side, "height": side, "entries": [
            region(52.0, 55.0, json!({})),
            region(209.0, 54.0, json!({})),
            region(52.0, 212.0, json!({})),
            region(209.0, 211.0, json!({"kind": "free_text"})),
            region(52.0, 55.0, json!({"fontRole": "thought"})),
        ]}),
    );
    let expected = [
        ("square", "00 CE Scriptorama Markdown JF", false),
        ("thought", "000 AnimeAce3 [TeddyBear]", true),
        ("normal", "000 WildWords2 TB", false),
        ("sfx", "MTO augie", false),
        ("thought", "000 AnimeAce3 [TeddyBear]", true),
    ];
    assert_eq!(list(&entries).len(), expected.len());
    for (entry, (role, font, italic)) in list(&entries).iter().zip(expected) {
        assert_eq!(entry["fontRole"], role);
        assert_eq!(entry["style"]["font"], font);
        assert_eq!(entry["style"]["italic"], italic);
    }
    let psd =
        layout(json!({"width": side, "height": side, "entries": entries, "psdFont": "Arial"}));
    let style = |i: usize| &psd["layers"][i]["text"]["style"];
    assert_eq!(style(0)["font"]["name"], "00CEScriptoramaMarkdownJF-Reg");
    assert_eq!(style(1)["fauxItalic"], true);
}

#[test]
fn slightly_tilted_captions_keep_the_box_font() {
    for degrees in [-3.0_f64, -2.0, 2.0, 3.0] {
        let (sin, cos) = degrees.to_radians().sin_cos();
        Page::drawn(320, 160, |x, y| {
            let (x, y) = (x as f64 - 160.0, y as f64 - 80.0);
            if (x * cos + y * sin).abs() < 150.0 && (y * cos - x * sin).abs() < 50.0 {
                255
            } else {
                0
            }
        })
        .load();
        let source = area([0.3, 0.35, 0.7, 0.65]);
        let entries = super::json(
            8,
            &json!({"width": 320, "height": 160, "entries": [
                {"kind": "dialogue", "source": source, "room": source}
            ]}),
        );
        assert_eq!(entries[0]["fontRole"], "square", "{degrees} degrees");
        assert_eq!(entries[0]["style"]["font"], "00 CE Scriptorama Markdown JF");
    }
}

#[test]
fn joined_boxes_and_panel_clipped_balloons_keep_their_own_fonts() {
    let side = 320;
    Page::drawn(side, side, |x, y| {
        // Two offset caption boxes share a single stepped outline. Their bounding
        // box has a lower fill ratio than the speech balloon cut by a panel corner.
        let caption = (20..100).contains(&x) && (70..180).contains(&y)
            || (88..165).contains(&x) && (20..110).contains(&y);
        let round = x >= 192
            && y >= 20
            && ((x as f64 - 215.0) / 70.0).hypot((y as f64 - 50.0) / 90.0) < 1.0;
        if caption || round { 255 } else { 0 }
    })
    .load();
    let line = |edges: Edges, change: Value| {
        let source = area(edges.map(|edge| edge / side as f64));
        with(
            &json!({"source": source, "room": source, "kind": "dialogue", "translation": "Hi"}),
            change,
        )
    };
    let upper = [99.0, 35.0, 150.0, 90.0];
    let lower = [40.0, 90.0, 80.0, 155.0];
    let clipped = [207.0, 36.0, 265.0, 96.0];
    let entries = super::json(
        8,
        &json!({"width": side, "height": side, "dialogueFont": "Patrick Hand", "entries": [
            line(upper, json!({})),
            line(lower, json!({})),
            line(clipped, json!({})),
            line(upper, json!({"kind": "free_text", "balloon": area([0.06, 0.06, 0.52, 0.57])})),
            line(lower, json!({"outlinedEffect": true})),
            line(clipped, json!({"fontRole": "sfx"})),
        ]}),
    );
    for (index, (role, family)) in [
        ("square", "00 CE Scriptorama Markdown JF"),
        ("square", "00 CE Scriptorama Markdown JF"),
        ("normal", "Patrick Hand"),
        ("square", "00 CE Scriptorama Markdown JF"),
        ("sfx", "MTO augie"),
        ("sfx", "MTO augie"),
    ]
    .into_iter()
    .enumerate()
    {
        assert_eq!(entries[index]["fontRole"], role, "line {index}");
        assert_eq!(entries[index]["style"]["font"], family);
    }
}

#[test]
fn the_font_the_user_chose_goes_on_plain_dialogue_only() {
    Page::drawn(64, 64, |_, _| 255).load();
    let place = area([0.2, 0.2, 0.6, 0.5]);
    let entry = |change: Value| {
        let entry = json!({"source": place, "room": place, "kind": "dialogue", "ja": "",
            "translation": "Chào!", "fontRole": "normal"});
        with(&entry, change)
    };
    let entries = super::json(
        8,
        &json!({"width": 64, "height": 64, "dialogueFont": "Patrick Hand", "entries": [
            entry(json!({})),
            entry(json!({"style": {"uppercase": false}})),
            entry(json!({"style": {"font": "Mine"}})),
            entry(json!({"fontRole": "thought"})),
        ]}),
    );
    let expected = [
        ("Patrick Hand", json!(true)),
        ("Patrick Hand", json!(false)),
        ("Mine", Value::Null),
        ("000 AnimeAce3 [TeddyBear]", Value::Null),
    ];
    for (entry, (font, uppercase)) in list(&entries).iter().zip(expected) {
        assert_eq!(entry["style"]["font"], font);
        assert_eq!(entry["style"]["uppercase"], uppercase);
    }
}

#[test]
fn plain_dialogue_takes_the_wild_words_of_this_computer_under_any_name() {
    let installed = |families: &[&str]| {
        let fonts = super::json(9, &json!({ "families": families }));
        assert_eq!(fonts[0]["role"], "normal");
        assert_eq!(fonts[0]["family"], "000 WildWords2 TB");
        assert!(list(&fonts)[1..].iter().all(|f| f["installed"].is_null()));
        assert_eq!(fonts[4]["family"], "000 ObelixPro TB");
        fonts[0]["installed"].as_str().map(str::to_owned)
    };
    for name in [
        "000 Wildword",
        "000 WildWords TB",
        "000 Wild Words",
        "000WILDWORDS2TB",
    ] {
        assert_eq!(installed(&["Arial", name]).as_deref(), Some(name));
    }
    // The profile's own font, then an upright face, then version 2.
    let all = [
        "000 WildWordsLower TB",
        "000 WildWords Bold TB",
        "000 Wildword",
        "000 WildWords2",
        "000 WildWords2 TB",
    ];
    assert_eq!(installed(&all).as_deref(), Some("000 WildWords2 TB"));
    assert_eq!(installed(&all[..4]).as_deref(), Some("000 WildWords2"));
    assert_eq!(installed(&all[..3]).as_deref(), Some("000 Wildword"));
    // Without the 000 a font may lack the Vietnamese letters.
    assert_eq!(
        installed(&["CC Wild Words", "Wildlife", "000 AnimeAce"]),
        None
    );
    assert_eq!(installed(&[]), None);
}

#[test]
fn large_text_outside_balloons_takes_the_obelix_of_this_computer_under_any_name() {
    let installed = |families: &[&str]| {
        let fonts = super::json(9, &json!({ "families": families }));
        assert_eq!(fonts[4]["role"], "display");
        assert!(list(&fonts)[..4].iter().all(|f| f["installed"].is_null()));
        fonts[4]["installed"].as_str().map(str::to_owned)
    };
    for name in ["000 Obelix Pro", "000 ObelixPro TB", "000ObelixProTB"] {
        assert_eq!(installed(&["Arial", name]).as_deref(), Some(name));
    }
    let all = [
        "000 ObelixPro Italic TB",
        "000 Obelix Pro",
        "000 ObelixPro TB",
    ];
    assert_eq!(installed(&all).as_deref(), Some("000 ObelixPro TB"));
    assert_eq!(installed(&all[..2]).as_deref(), Some("000 Obelix Pro"));
    assert_eq!(installed(&["CC Obelix", "Obelix"]), None);
}

#[test]
fn text_on_dark_balloons_and_dark_art_is_white_with_a_black_outline() {
    let side = 220;
    let mut page = Page::new(side, side, 255);
    page.rect([10, 10, 95, 95], 8);
    page.rect([115, 10, 205, 95], 12);
    page.load();
    let entry = |kind: &str, edges: Edges| {
        let source = area(edges.map(|edge| edge / side as f64));
        json!({"ja": "あ", "translation": "Chào", "kind": kind, "source": source, "room": source})
    };
    let entries = [
        entry("dialogue", [24.0, 24.0, 80.0, 80.0]),
        entry("free_text", [130.0, 24.0, 190.0, 80.0]),
        entry("dialogue", [24.0, 130.0, 80.0, 190.0]),
    ];
    let styled = super::json(
        8,
        &json!({"width": side, "height": side, "entries": entries}),
    );
    for i in 0..2 {
        assert_eq!(styled[i]["style"]["fill"], "#ffffff");
        assert_eq!(styled[i]["style"]["strokeFill"], "#000000");
    }
    assert!(styled[2]["style"].is_object());
    assert_eq!(styled[2]["style"]["fill"], Value::Null);
}

#[test]
fn textured_art_behind_a_detected_balloon_needs_an_outline_but_white_paper_does_not() {
    Page::drawn(
        200,
        200,
        |x, y| {
            if x < 100 && (x + y) % 3 == 0 { 65 } else { 255 }
        },
    )
    .load();
    let line = |left: f64| {
        let place = area([left, 0.3, left + 0.3, 0.6]);
        json!({"kind": "dialogue", "source": place, "room": place, "balloon": place,
            "ja": "a", "translation": "Hi"})
    };
    for ink_only in [true, false] {
        let entries = super::json(
            8,
            &json!({"width": 200, "height": 200, "inkOnly": ink_only,
            "entries": [line(0.1), line(0.6)]}),
        );
        assert_eq!(entries[0]["onArtwork"], true);
        assert!(entries[1]["onArtwork"].is_null());
        let result =
            layout(json!({"width": 200, "height": 200, "entries": entries, "psdFont": "Arial"}));
        assert!(num(&result["positions"][0]["stroke"]) >= 3.0);
        assert!(result["positions"][1]["stroke"].is_null());
    }
}

#[test]
fn typed_text_gets_only_the_ink_and_keeps_a_chosen_colour() {
    let side = 220;
    let mut page = Page::new(side, side, 255);
    page.rect([10, 10, 95, 95], 8);
    page.load();
    let entry = |edges: Edges, change: Value| {
        let source = area(edges.map(|edge| edge / side as f64));
        let entry = json!({"ja": "あ", "translation": "Chào", "kind": "dialogue",
            "source": source, "room": source});
        with(&entry, change)
    };
    let (dark, light) = ([24.0, 24.0, 80.0, 80.0], [24.0, 130.0, 80.0, 190.0]);
    let entries = [
        entry(dark, json!({})),
        entry(light, json!({})),
        entry(dark, json!({"style": {"fill": "#ff0000", "font": "Arial"}})),
        entry(
            dark,
            json!({"style": {"size": 20.0}, "fontRole": "thought"}),
        ),
    ];
    let inked = super::json(
        8,
        &json!({"width": side, "height": side, "inkOnly": true, "entries": entries}),
    );
    let white = json!({"fill": "#ffffff", "strokeFill": "#000000"});
    assert_eq!(inked[0], with(&entries[0], json!({"style": white})));
    assert_eq!(inked[1], entries[1]);
    assert_eq!(inked[2]["style"]["fill"], "#ff0000");
    assert_eq!(inked[2]["style"]["font"], "Arial");
    assert_eq!(inked[3]["style"], with(&white, json!({"size": 20.0})));
    assert_eq!(inked[3]["fontRole"], "thought");
}

#[test]
fn vietnamese_dialogue_wraps_to_the_shape_of_its_balloon() {
    let room = area([0.14, 0.14, 0.41, 0.38]);
    let entry = json!({"ja": "おはよう、今日もいい天気だね！", "kind": "dialogue",
        "translation": "Chào buổi sáng, hôm nay trời đẹp thật đấy nhé!",
        "source": room, "room": room, "balloon": area([0.1, 0.1, 0.45, 0.42])});
    let result = layout(
        json!({"width": 1000, "height": 1000, "language": "vi", "font": "Arial",
        "entries": [entry]}),
    );
    assert_eq!(result["overflow"], json!([]));
    assert_eq!(list(&result["positions"]).len(), 1);
    assert!(list(&result["positions"][0]["lines"]).len() >= 2);
}

fn manga_style() -> Value {
    json!({"mangaVi": true, "uppercase": true, "leading": 1.31, "align": "center", "font": "X"})
}

#[test]
fn a_line_that_cannot_fill_its_half_of_a_double_balloon_uses_its_own_room() {
    // One detected balloon box holds an upper right and a lower left lobe.
    let balloon = area([0.6727, 0.7167, 0.9042, 0.9608]);
    let room = [0.8039, 0.7316, 0.8972, 0.8201];
    let upper = json!({"kind": "dialogue", "ja": "...上等じゃない", "translation": "ĐƯỢC LẮM.",
        "balloon": balloon, "style": manga_style(),
        "source": area([0.8167, 0.7386, 0.8843, 0.8130]), "room": area(room)});
    let lower = json!({"kind": "dialogue", "ja": "最近いいとこなかったし",
        "translation": "CẬU CÓ THẤY NGÔI SAO KIA KHÔNG?",
        "balloon": balloon, "style": manga_style(),
        "source": area([0.7091, 0.8338, 0.8140, 0.9277]),
        "room": area([0.6891, 0.8283, 0.8339, 0.9366])});
    let rows: Vec<[f64; 2]> = (1150..1535)
        .map(|y| {
            let lobes = [(965.0, 1240.0, 60.0, 93.0), (865.0, 1410.0, 98.0, 123.0)];
            let (mut left, mut right) = (f64::INFINITY, f64::NEG_INFINITY);
            for (cx, cy, rx, ry) in lobes {
                let t = 1.0 - ((f64::from(y) - cy) / ry).powi(2);
                if t > 0.0 {
                    left = left.min(cx - rx * t.sqrt());
                    right = right.max(cx + rx * t.sqrt());
                }
            }
            if left < right {
                [left, right]
            } else {
                [0.0, 0.0]
            }
        })
        .collect();
    let contour = json!({"top": 1150, "rows": rows});
    let result = layout(
        json!({"width": 1136, "height": 1600, "language": "vi", "font": "Arial",
        "entries": [upper, lower], "balloonContours": [contour, contour]}),
    );
    assert_eq!(result["overflow"], json!([]));
    let drawn = list(&result["positions"])
        .iter()
        .find(|position| position["index"] == 0.0)
        .expect("the short line must still be lettered");
    let left = num(&drawn["box"]["left"]);
    assert!(left >= 1136.0 * room[0] - 1.0);
    assert!(left + num(&drawn["box"]["width"]) <= 1136.0 * room[2] + 1.0);
    assert_eq!(result["dialogueRooms"][0], Value::Null);
}

#[test]
fn a_short_line_in_a_large_balloon_stays_close_to_the_size_of_the_page() {
    let entry = |x: f64, y: f64, translation: &str| {
        json!({"kind": "dialogue", "ja": "あいうえおかきくけこ", "translation": translation,
            "style": manga_style(), "balloon": area([x, y, x + 0.2, y + 0.3]),
            "source": area([x + 0.07, y + 0.05, x + 0.13, y + 0.25]),
            "room": area([x + 0.05, y + 0.04, x + 0.15, y + 0.26])})
    };
    let entries = [
        entry(
            0.02,
            0.1,
            "NẾU CẬU MUỐN ĐÁNH THÌ CỨ VIỆC, TÔI KHÔNG NGẠI ĐÂU.",
        ),
        entry(0.27, 0.1, "TÔI SẼ KHÔNG ĐỂ CÁC NGƯỜI CẢN TRỞ NGƯỜI ẤY ĐÂU."),
        entry(0.52, 0.1, "ĐỪNG ĐÙA NỮA, MAU CHẠY ĐI KẺO KHÔNG KỊP ĐÂU!"),
        entry(0.77, 0.1, "ĐƯỢC LẮM."),
        entry(
            0.02,
            0.5,
            "CẬU CÓ THẤY NGÔI SAO KIA KHÔNG? NÓ SÁNG LẮM ĐẤY.",
        ),
    ];
    let result = layout(
        json!({"width": 1136, "height": 1600, "language": "vi", "font": "Arial",
        "entries": entries}),
    );
    let positions = list(&result["positions"]);
    let mut sizes: Vec<_> = positions.iter().map(|p| num(&p["size"])).collect();
    sizes.sort_by(f64::total_cmp);
    let short = positions.iter().find(|p| p["index"] == 3.0).unwrap();
    assert!(
        num(&short["size"]) <= (sizes[2] * 1.1).ceil(),
        "sizes {sizes:?}"
    );
}
