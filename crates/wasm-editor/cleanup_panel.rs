use super::imaging::with_rgba;
use lilyzono_pipeline::cleanup::boundaries::find_panel;
use std::cell::Cell;

thread_local! {
    static BOUNDS: Cell<[u32; 4]> = const { Cell::new([0; 4]) };
}

/// Find a rectangular frame around a text group. Short dark runs inside the
/// artwork are only proposals: all four sides must agree at their corners.
#[unsafe(no_mangle)]
pub extern "C" fn cleanup_panel(
    w: usize,
    h: usize,
    l: usize,
    t: usize,
    r: usize,
    b: usize,
) -> *const u32 {
    let panel = with_rgba(|rgba| find_panel(rgba, w, h, l, t, r, b));
    let Some(panel) = panel else {
        return std::ptr::null();
    };
    BOUNDS.with(|bounds| {
        bounds.set(panel);
        bounds.as_ptr().cast()
    })
}
