//! WASM bindings for `lilyzono_pipeline::cleanup::boundaries`.

use super::imaging::with_rgba;
use lilyzono_pipeline::cleanup::boundaries::{self, GroupBoundary};
use lilyzono_pipeline::cleanup::windows::Rect;
use std::cell::RefCell;

#[derive(Default)]
struct State {
    input: Vec<f64>,
    output: Vec<f64>,
}

thread_local! {
    static STATE: RefCell<State> = RefCell::default();
}

#[unsafe(no_mangle)]
pub extern "C" fn prepare_boundaries_input(len: usize) -> *mut f64 {
    STATE.with_borrow_mut(|s| {
        s.input.clear();
        s.input.resize(len, 0.0);
        s.input.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn boundaries_output() -> *const f64 {
    STATE.with_borrow(|s| s.output.as_ptr())
}

/// Validates `point_count` `(x, y)` pairs in the input buffer; writes
/// `[left, top, right, bottom]` to `boundaries_output` and returns `true` if valid.
#[unsafe(no_mangle)]
pub extern "C" fn cleanup_mask_bounds(point_count: usize) -> bool {
    STATE.with_borrow_mut(|s| {
        let Some(needed) = point_count.checked_mul(2) else {
            return false;
        };
        if s.input.len() < needed {
            return false;
        }
        let mut points = Vec::with_capacity(point_count);
        for pair in s.input[..needed].chunks_exact(2) {
            points.push([pair[0], pair[1]]);
        }
        let Some(bounds) = boundaries::mask_bounds(&points) else {
            return false;
        };
        s.output.clear();
        s.output
            .extend([bounds.left, bounds.top, bounds.right, bounds.bottom]);
        true
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn cleanup_box_contains(
    al: f64,
    at: f64,
    ar: f64,
    ab: f64,
    bl: f64,
    bt: f64,
    br: f64,
    bb: f64,
) -> bool {
    boundaries::contains(Rect::new(al, at, ar, ab), Rect::new(bl, bt, br, bb))
}

/// Writes `[probe_w, probe_h, scaled_flag]` to `boundaries_output`.
#[unsafe(no_mangle)]
pub extern "C" fn cleanup_panel_probe_size(width: f64, height: f64) -> *const f64 {
    let (w, h, scaled) = boundaries::panel_probe_size(width, height);
    STATE.with_borrow_mut(|s| {
        s.output.clear();
        s.output
            .extend([w as f64, h as f64, if scaled { 1.0 } else { 0.0 }]);
        s.output.as_ptr()
    })
}

/// Runs panel detection on the currently uploaded probe RGBA for one page-space
/// source box. Writes `[left, top, right, bottom]` to `boundaries_output` on hit.
#[unsafe(no_mangle)]
pub extern "C" fn cleanup_detect_panel(
    probe_w: usize,
    probe_h: usize,
    page_w: f64,
    page_h: f64,
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
) -> bool {
    let panel = with_rgba(|rgba| {
        boundaries::detect_panel_for_source(
            rgba,
            probe_w,
            probe_h,
            page_w,
            page_h,
            Rect::new(left, top, right, bottom),
        )
    });
    let Some(panel) = panel else {
        return false;
    };
    STATE.with_borrow_mut(|s| {
        s.output.clear();
        s.output
            .extend([panel.left, panel.top, panel.right, panel.bottom]);
    });
    true
}

/// Computes the balloon interior patch box and local source bounds.
/// Writes `[x, y, width, height, sl, st, sr, sb]` to `boundaries_output`.
#[unsafe(no_mangle)]
pub extern "C" fn cleanup_balloon_patch(
    sl: f64,
    st: f64,
    sr: f64,
    sb: f64,
    bl: f64,
    bt: f64,
    br: f64,
    bb: f64,
    page_w: f64,
    page_h: f64,
) -> bool {
    let Some(patch) = boundaries::balloon_patch_box(
        Rect::new(sl, st, sr, sb),
        Rect::new(bl, bt, br, bb),
        page_w,
        page_h,
    ) else {
        return false;
    };
    STATE.with_borrow_mut(|s| {
        s.output.clear();
        s.output.extend([
            patch.x,
            patch.y,
            patch.width,
            patch.height,
            patch.local_source.left,
            patch.local_source.top,
            patch.local_source.right,
            patch.local_source.bottom,
        ]);
    });
    true
}

/// Plans clipping for `group_count` groups serialized as 16 f64 values per group:
/// `[sl, st, sr, sb, manual, protected, has_panel, pl, pt, pr, pb, has_balloon, bl, bt, br, bb]`.
///
/// Returns `0` when the mask can be drawn directly without an intermediate canvas.
/// Otherwise writes `[limits_len, has_core, unprotected_len, protected_len, ...rects]`
/// to `boundaries_output` and returns the output length.
#[unsafe(no_mangle)]
pub extern "C" fn cleanup_group_clip_plan(
    group_count: usize,
    index: usize,
    box_l: f64,
    box_t: f64,
    box_r: f64,
    box_b: f64,
    has_interior: bool,
) -> usize {
    STATE.with_borrow_mut(|s| {
        let Some(needed) = group_count.checked_mul(16) else {
            return 0;
        };
        if s.input.len() < needed {
            return 0;
        }
        let mut groups = Vec::with_capacity(group_count);
        for chunk in s.input[..needed].chunks_exact(16) {
            groups.push(GroupBoundary {
                source: Rect::new(chunk[0], chunk[1], chunk[2], chunk[3]),
                manual: chunk[4] != 0.0,
                protected: chunk[5] != 0.0,
                panel: (chunk[6] != 0.0)
                    .then(|| Rect::new(chunk[7], chunk[8], chunk[9], chunk[10])),
                balloon: (chunk[11] != 0.0)
                    .then(|| Rect::new(chunk[12], chunk[13], chunk[14], chunk[15])),
            });
        }
        let Some(plan) = boundaries::group_clip_plan(
            &groups,
            index,
            Rect::new(box_l, box_t, box_r, box_b),
            has_interior,
        ) else {
            return 0;
        };
        s.output.clear();
        s.output.extend([
            plan.limits.len() as f64,
            if plan.core.is_some() { 1.0 } else { 0.0 },
            plan.unprotected_neighbors.len() as f64,
            plan.protected_neighbors.len() as f64,
        ]);
        for r in &plan.limits {
            s.output.extend([r.left, r.top, r.right, r.bottom]);
        }
        if let Some(core) = plan.core {
            s.output
                .extend([core.left, core.top, core.right, core.bottom]);
        }
        for r in &plan.unprotected_neighbors {
            s.output.extend([r.left, r.top, r.right, r.bottom]);
        }
        for r in &plan.protected_neighbors {
            s.output.extend([r.left, r.top, r.right, r.bottom]);
        }
        s.output.len()
    })
}
