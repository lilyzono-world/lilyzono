use lilyzono_pipeline::ocr::detection as core_det;
use std::cell::RefCell;

/// Reject a thin detection when its dark marks share a narrow band with a
/// line entering from outside the box. Text beside a line can still be kept
/// when it occupies a distinct band.
#[unsafe(no_mangle)]
pub extern "C" fn effect_is_line(
    width: usize,
    height: usize,
    start: usize,
    end: usize,
    vertical: bool,
) -> bool {
    super::imaging::with_rgba(|pixels| {
        core_det::effect_is_line(pixels, width, height, start, end, vertical)
    })
}

/// A ruled strip of uniform tone can look like one long sound effect.
/// Verify both rails, then average over the print pattern to look for ink
/// in the interior. Real lettering interrupts that tone.
#[unsafe(no_mangle)]
pub extern "C" fn effect_is_ruled_tone(
    width: usize,
    height: usize,
    short_start: usize,
    short_end: usize,
    long_start: usize,
    long_end: usize,
    vertical: bool,
) -> bool {
    super::imaging::with_rgba(|pixels| {
        core_det::effect_is_ruled_tone(
            pixels,
            width,
            height,
            short_start,
            short_end,
            long_start,
            long_end,
            vertical,
        )
    })
}

/// Parallel speedlines or smooth parallel artwork rails look like narrow elongated bands
/// without broken horizontal/vertical glyph strokes inside them.
#[unsafe(no_mangle)]
pub extern "C" fn effect_is_speedlines(
    width: usize,
    height: usize,
    left: usize,
    top: usize,
    right: usize,
    bottom: usize,
) -> bool {
    super::imaging::with_rgba(|pixels| {
        core_det::effect_is_speedlines(pixels, width, height, left, top, right, bottom)
    })
}

// Detector rows: x1, y1, x2, y2, confidence, class.
thread_local! { static DETECTIONS: RefCell<Vec<f64>> = const { RefCell::new(Vec::new()) }; }

#[unsafe(no_mangle)]
pub extern "C" fn prepare_detections(n: usize) -> *mut f64 {
    DETECTIONS.with_borrow_mut(|buf| {
        buf.resize(n * 6, 0.0);
        buf.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn order_detections(width: f64, height: f64, include_balloons: bool) -> usize {
    order_detections_in_direction(width, height, include_balloons, true)
}

#[unsafe(no_mangle)]
pub extern "C" fn order_detections_in_direction(
    width: f64,
    height: f64,
    include_balloons: bool,
    rtl: bool,
) -> usize {
    DETECTIONS.with_borrow_mut(|buf| {
        core_det::order_detections_in_direction(buf, width, height, include_balloons, rtl)
    })
}
