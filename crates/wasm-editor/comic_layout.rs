//! The light detector's views and sound effects for Studio's WebAssembly core.
//! The processing lives in lilyzono-pipeline; this file only moves boxes across
//! the WASM boundary.
use lilyzono_pipeline::detections::{self, Detection, View};
use std::cell::RefCell;

/// Numbers per box going in: the detector's six and the view it came from.
/// View 0 is the page, higher ones its crops, and -1 marks accepted boxes.
const INPUT: usize = 7;

thread_local! {
    static BOXES: RefCell<Vec<f64>> = const { RefCell::new(Vec::new()) };
    static RESULT: RefCell<Vec<f64>> = const { RefCell::new(Vec::new()) };
}

/// Room for `count` boxes of seven numbers.
#[unsafe(no_mangle)]
pub extern "C" fn comic_boxes(count: usize) -> *mut f64 {
    BOXES.with_borrow_mut(|boxes| {
        boxes.resize(count * INPUT, 0.0);
        boxes.as_mut_ptr()
    })
}

/// What the last call left: boxes of six numbers unless it says otherwise.
#[unsafe(no_mangle)]
pub extern "C" fn comic_result() -> *const f64 {
    RESULT.with_borrow(|result| result.as_ptr())
}

fn put(values: impl IntoIterator<Item = f64>) {
    RESULT.with_borrow_mut(|result| {
        result.clear();
        result.extend(values);
    });
}

fn put_boxes(boxes: &[Detection]) -> usize {
    put(boxes
        .iter()
        .flat_map(|b| [b.left, b.top, b.right, b.bottom, b.score, b.label]));
    boxes.len()
}

/// The boxes given, one list for each view from -1 up.
fn views() -> Vec<Vec<Detection>> {
    let mut views = vec![Vec::new(), Vec::new()];
    BOXES.with_borrow(|boxes| {
        for b in boxes.chunks_exact(INPUT) {
            let view = (b[6] + 1.0) as usize;
            if views.len() <= view {
                views.resize(view + 1, Vec::new());
            }
            views[view].push(Detection {
                left: b[0],
                top: b[1],
                right: b[2],
                bottom: b[3],
                score: b[4],
                label: b[5],
            });
        }
    });
    views
}

fn put_views(views: &[View]) -> usize {
    put(views
        .iter()
        .flat_map(|v| [v.left, v.top, v.width, v.height]));
    views.len()
}

/// The crops to search for small effects, each left, top, width and height.
#[unsafe(no_mangle)]
pub extern "C" fn comic_effect_views(width: f64, height: f64) -> usize {
    put_views(&detections::effect_views(width, height))
}

/// The boxes a view of the page does not cut off.
#[unsafe(no_mangle)]
pub extern "C" fn comic_whole(
    view_left: f64,
    view_top: f64,
    view_width: f64,
    view_height: f64,
    width: f64,
    height: f64,
) -> usize {
    let view = View {
        left: view_left,
        top: view_top,
        width: view_width,
        height: view_height,
    };
    let mut boxes = views().concat();
    boxes.retain(|b| detections::whole(b, &view, width, height));
    put_boxes(&boxes)
}

/// Effects that the page and its crops agree on.
#[unsafe(no_mangle)]
pub extern "C" fn comic_supplemental_effects(cleanup: bool) -> usize {
    let views = views();
    let crops: Vec<&[Detection]> = views[2..].iter().map(Vec::as_slice).collect();
    put_boxes(&detections::supplemental_effects(
        &views[1], &crops, cleanup,
    ))
}

/// The next faint effect among the page's boxes, from number `start`: its
/// number, with the four edges of the pixels to check as the result. -1 when
/// there are no more.
#[unsafe(no_mangle)]
pub extern "C" fn comic_next_faint_effect(start: usize, width: f64, height: f64) -> i32 {
    let views = views();
    match detections::next_faint_effect(&views[1], &views[0], start) {
        Some(index) => {
            put(detections::faint_effect_crop(
                &views[1][index],
                width,
                height,
            ));
            index as i32
        }
        None => -1,
    }
}

/// Likely effects to look at again, enlarged.
#[unsafe(no_mangle)]
pub extern "C" fn comic_uncertain_effects() -> usize {
    let views = views();
    put_boxes(&detections::uncertain_effects(
        &views[1..].concat(),
        &views[0],
    ))
}

/// The enlarged view of the box given: left, top, width and height.
#[unsafe(no_mangle)]
pub extern "C" fn comic_zoom_view(width: f64, height: f64) -> usize {
    let boxes = views().concat();
    let view = boxes
        .first()
        .map(|b| detections::zoom_view(b, width, height));
    put_views(view.as_slice())
}

/// The effect to accept when the enlarged view (view 0) confirms the accepted
/// box given. The result is empty when it does not.
#[unsafe(no_mangle)]
pub extern "C" fn comic_confirmed_effect() -> usize {
    let views = views();
    let effect = views[0]
        .first()
        .and_then(|proposal| detections::confirmed_zoom_effect(proposal, &views[1]));
    put_boxes(effect.as_slice())
}

/// For every region in view 0, given the balloons as view 1: how it was
/// accepted (0 by the detector, 1 by agreement, 2 by the small-text fallback)
/// and the number of the balloon around it, or -1.
#[unsafe(no_mangle)]
pub extern "C" fn comic_regions() -> usize {
    let views = views();
    let balloons = views.get(2).map_or(&[][..], Vec::as_slice);
    put(views[1].iter().flat_map(|region| {
        let balloon = detections::balloon_of(region, balloons);
        [
            f64::from(detections::support(region) as u8),
            balloon.map_or(-1.0, |index| index as f64),
        ]
    }));
    views[1].len()
}
