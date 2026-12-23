//! Reading order, brushes, dragged boxes and PSD files.

use super::{read, write};
use crate::detection::{order_detections_in_direction, prepare_detections};
use crate::{paint::*, psd::*, room_drag::*};
use serde_json::{Value, json};

#[test]
fn native_ocr_lines_are_assigned_to_regions_and_unread_regions_stay_empty() {
    let area = |left: f64, top: f64, right: f64, bottom: f64| json!({"left": left, "top": top, "right": right, "bottom": bottom});
    let regions = json!([
        {"source": area(0.6, 0.05, 0.99, 0.5)},
        {"source": area(0.1, 0.05, 0.4, 0.5)},
    ]);
    let detected = json!([
        {"text": "です", "bounds": area(0.64, 0.1, 0.74, 0.4)},
        {"text": "日本", "bounds": area(0.8, 0.1, 0.9, 0.4)},
        {"text": "noise", "bounds": area(0.15, 0.1, 0.3, 0.35)},
    ]);
    let run = |regions: Value| {
        let input = json!({"rtl": true, "regions": regions, "detected": detected});
        super::json(6, &input)
    };
    assert_eq!(run(regions)["texts"], json!(["日本です", ""]));
    let native = run(json!([]));
    let native = native["native"].as_array().unwrap();
    assert_eq!(native.len(), 2);
    assert_eq!([&native[0]["ja"], &native[1]["ja"]], ["日本", "です"]);
}

#[test]
fn spreads_are_read_from_the_page_the_language_starts_on() {
    let rows = [
        [100.0, 40.0, 200.0, 90.0, 0.9, 1.0],
        [100.0, 400.0, 200.0, 450.0, 0.9, 1.0],
        [700.0, 50.0, 820.0, 100.0, 0.9, 1.0],
        [700.0, 410.0, 820.0, 460.0, 0.9, 1.0],
    ];
    let order = |rtl| {
        let ptr = prepare_detections(4);
        write(ptr, &rows.concat());
        assert_eq!(order_detections_in_direction(1000.0, 700.0, false, rtl), 4);
        let sorted = read(ptr, 24);
        [0, 1, 2, 3].map(|i| (sorted[i * 6], sorted[i * 6 + 1]))
    };
    let (left, right) = (
        [(100.0, 40.0), (100.0, 400.0)],
        [(700.0, 50.0), (700.0, 410.0)],
    );
    assert_eq!(order(true).to_vec(), [right, left].concat());
    assert_eq!(order(false).to_vec(), [left, right].concat());
}

#[test]
fn brushes_clone_erase_and_fill_the_chosen_pixels_only() {
    let page = [20, 40, 80, 255, 10, 30, 70, 255];
    let source = [1, 2, 3, 255, 7, 8, 9, 255];
    write(paint_input(16), &[page, source].concat());
    assert!(paint_segment(2, 1, 0.5, 0.5, 0.5, 0.5, 0.5, 0, 2));
    let mut pixels = read(paint_input(16), 8);
    assert_eq!(pixels, [1, 2, 3, 255, 10, 30, 70, 255]);

    write(paint_input(8), &pixels);
    assert!(paint_segment(2, 1, 1.5, 0.5, 1.5, 0.5, 0.5, 0, 1));
    pixels = read(paint_input(8), 8);
    assert_eq!(pixels[7], 0);

    pixels.extend([0, 0, 0, 0, 0, 0, 0, 255]);
    write(paint_input(16), &pixels);
    assert!(paint_selection(8, 0x1648_aeff, false));
    assert_eq!(read(paint_input(16), 8), [1, 2, 3, 255, 22, 72, 174, 255]);
}

#[test]
fn a_dragged_box_reports_where_it_lands_and_which_text_is_lifted() {
    let state = |ptr| read::<f64>(ptr, 14);
    let editor = room_drag_editor();
    assert_ne!(room_drag_editor(), editor);
    write(room_drag_peers(1), &[0.75, 0.0, 1.0, 0.125]);
    let press = |grip, at| {
        room_drag_press(
            editor, grip, 3, 0.25, 0.25, 0.5, 0.5, at, at, 800.0, 800.0, 24.0,
        );
    };
    press(1, 0.375);
    let moved = state(room_drag_move(editor, 0.625, 0.5, true, false));
    let lift = moved[9];
    assert!(lift > 0.0);
    assert_eq!(moved[..7], [0.5, 0.375, 0.75, 0.625, 1.0, 0.5, 1.0]);
    assert_eq!(moved[10..13], [0.25, 0.125, 3.0]);
    assert_eq!(
        state(room_drag_release(editor, 0.625, 0.5, true, false))[8],
        1.0
    );
    let rest = |redrawn| {
        let ptr = room_drag_rest(editor, redrawn, true, 0.5, 0.375, 0.75, 0.625);
        state(ptr)[9]
    };
    assert_eq!(rest(false), lift);
    assert_eq!(rest(true), 0.0);
    press(5, 0.5);
    let released = state(room_drag_release(editor, 0.0, 1.0, true, false));
    assert_eq!(released[..4], [0.25, 0.25, 0.26, 1.0]);
    press(5, 0.5);
    let preview = state(room_drag_move(editor, 0.75, 0.75, true, true));
    let released = state(room_drag_release(editor, 0.75, 0.75, true, true));
    assert_eq!(preview[..4], [0.25, 0.25, 0.75, 0.75]);
    assert_eq!(preview[..4], released[..4]);
    assert_eq!(preview[13], 48.0);
    assert_eq!(released[13], 48.0);
}

#[test]
fn a_psd_file_keeps_groups_visibility_text_and_pixels() {
    let rgba = [20, 40, 80, 255, 10, 30, 70, 128];
    let operation = |operation, value: Option<Value>, pixels: &[u8]| {
        let metadata = value.map_or(Vec::new(), |v| serde_json::to_vec(&v).unwrap());
        let input = [&metadata, pixels].concat();
        write(psd_prepare(input.len()), &input);
        assert!(psd_operation(operation, metadata.len()));
    };
    assert!(psd_begin(2, 1));
    let group = json!({"name": "Nhóm thoại", "visible": true, "opacity": 215, "blend": "pass"});
    operation(4, Some(group), &[]);
    let pixels = json!({
        "name": "Mặt nạ", "left": 0, "top": 0, "width": 2, "height": 1,
        "visible": false, "opacity": 137, "blend": "mul ",
    });
    operation(0, Some(pixels), &rgba);
    let text = json!({"name": "Chữ", "width": 2, "height": 1, "text": {
        "text": "Ngủ ngon\nおやすみ", "font": "ArialMT", "size": 12, "leading": 14,
        "bounds": [0, 0, 2, 1], "fill": [0, 0, 0],
    }});
    operation(0, Some(text), &rgba);
    operation(2, None, &[]);
    operation(3, None, &rgba);

    let file = read(psd_output_ptr(), psd_output_len());
    write(psd_read_input(file.len()), &file);
    assert!(psd_read_open());
    let output = || read(psd_read_pointer(), psd_read_length());
    let index: Value = serde_json::from_slice(&output()).unwrap();
    let group = &index["layers"][0];
    assert_eq!(group["name"], "Nhóm thoại");
    assert_eq!(group["opacity"], 215);
    let (pixel, text) = (&group["children"][0], &group["children"][1]);
    assert_eq!(pixel["visible"], false);
    assert_eq!(pixel["opacity"], 137);
    assert_eq!(pixel["blend"], "mul ");
    assert_eq!(text["text"], "Ngủ ngon\nおやすみ");
    let layer = |value: &Value| value["index"].as_i64().unwrap() as i32;
    assert!(psd_read_layer(layer(pixel), false));
    assert_eq!(output(), rgba);
    assert!(psd_read_layer(layer(text), true));
    assert!(output().len() > 52);
}
