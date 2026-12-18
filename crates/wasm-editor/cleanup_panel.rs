use super::imaging::with_rgba;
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
    if l >= r || t >= b || r > w || b > h {
        return std::ptr::null();
    }
    let panel =
        with_rgba(|rgba| lilyzono_pipeline::cleanup::panel::find_panel(w, h, rgba, [l, t, r, b]));
    let Some(panel) = panel else {
        return std::ptr::null();
    };
    BOUNDS.with(|bounds| {
        bounds.set(panel);
        bounds.as_ptr().cast()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::imaging::prepare_rgba;

    #[test]
    fn cleanup_panel_rejects_invalid_bounds_at_boundary() {
        prepare_rgba(16);
        assert!(cleanup_panel(4, 4, 3, 0, 2, 2).is_null());
        assert!(cleanup_panel(4, 4, 0, 0, 5, 2).is_null());
    }
}
