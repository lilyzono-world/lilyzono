//! Boxes crossing to the core and back for the windows around lettering.

use super::{Page, read, write};
use crate::imaging::mask_resize_selection;
use crate::probes::*;
use crate::scene_regions::{prepare_scene_input, scene_output, scene_readings};

fn input(values: &[f64]) {
    write(prepare_scene_input(values.len()), values);
}

fn output(len: usize) -> Vec<f64> {
    read(scene_output(), len)
}

#[test]
fn boxes_come_back_in_the_shared_output() {
    assert_eq!(strip_chunks(47.0, 131.0, 107.0, 1142.0), 3);
    assert_eq!(output(12)[8..], [47.0, 862.0, 107.0, 1102.0]);

    let boxes = [
        100.0, 100.0, 140.0, 180.0, 90.0, 110.0, 110.0, 130.0, 95.0, 100.0, 140.0, 150.0,
    ];
    input(&boxes[..8]);
    assert!(text_marks_probe(1000.0, 1400.0));
    assert_eq!(output(4), [90.0, 96.0, 144.0, 184.0]);
    assert!(keylines_probe(1000.0, 1400.0));
    assert_eq!(output(4), [80.0, 100.0, 120.0, 140.0]);
    assert!(background_bands_probe(1000.0, 1400.0));
    assert_eq!(output(4), [82.0, 102.0, 118.0, 138.0]);
    input(&boxes);
    assert!(text_marks_probe(1000.0, 1400.0));
    assert_eq!(output(4), [96.0, 101.0, 139.0, 149.0]);

    assert_eq!(
        outline_probe(100.0, 100.0, 150.0, 150.0, 1000.0, 1400.0),
        10.0
    );
    assert_eq!(output(4), [78.0, 78.0, 172.0, 172.0]);

    input(&[0.0, 0.0, 10.0, 10.0, 50.0, 0.0, 60.0, 10.0]);
    reading_order_insert(1, true);
    assert_eq!(output(2), [1.0, 0.0]);

    scene_readings(0.0, 0.0, 60.0, 80.0, 0.74, true, true);
    assert_eq!(output(4), [1.0, 0.0, 1.0, 1.0]);
}

#[test]
fn a_line_is_recognised_from_the_window_the_core_asks_for() {
    // A rule 8 px below the top of a 12 px box, continuing past its ends.
    let (w, h) = (140, 60);
    let page = Page::drawn(w, h, |_, y| if y == 30 { 8 } else { 255 });
    let is_line = |page: &Page| {
        let count = line_probes(40.0, 24.0, 100.0, 36.0, w as f64, h as f64);
        let windows = output(count * 4);
        (0..count).any(|i| {
            let [left, top, right, bottom] = [0, 1, 2, 3].map(|e| windows[i * 4 + e] as usize);
            Page::drawn(right - left, bottom - top, |x, y| {
                page.shade(left + x, top + y)
            })
            .load();
            line_probe_matches(i)
        })
    };
    assert!(is_line(&page));
    assert!(!is_line(&Page::new(w, h, 255)));
    assert!(!line_probe_matches(9));
}

#[test]
fn resizing_a_selection_needs_one() {
    let painted = Page::mask(9, 9, |x, y| x == 4 && y == 4);
    painted.load_mask();
    let grown = painted.result(mask_resize_selection(9, 9, 2.0, true));
    assert_eq!(grown.pixel(2, 6), [239, 68, 68, 255]);
    assert_eq!(grown.pixel(1, 4), [0; 4]);
    grown.load_mask();
    let shrunk = painted.result(mask_resize_selection(9, 9, 2.0, false));
    assert_eq!(shrunk.alpha(4, 4), 255);
    assert_eq!(shrunk.alpha(4, 5), 0);
    Page::mask(9, 9, |_, _| false).load_mask();
    assert!(mask_resize_selection(9, 9, 2.0, true).is_null());
}
