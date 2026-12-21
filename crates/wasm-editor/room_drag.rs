//! WASM bindings for `lilyzono_pipeline::room_drag`. Each page editor has a
//! number of its own; its state exists only while something is off the page.

use lilyzono_pipeline::cleanup::windows::Rect;
use lilyzono_pipeline::room_drag::{Dragged, Drop, Grip, RoomDrag};
use std::cell::RefCell;
use std::collections::HashMap;

#[derive(Default)]
struct State {
    editors: u32,
    drags: HashMap<u32, RoomDrag>,
    peers: Vec<f64>,
    output: [f64; 14],
}

thread_local! {
    static STATE: RefCell<State> = RefCell::default();
}

fn peers(state: &State) -> Vec<Rect> {
    let (boxes, _) = state.peers.as_chunks::<4>();
    boxes
        .iter()
        .map(|&[left, top, right, bottom]| Rect::new(left, top, right, bottom))
        .collect()
}

/// Writes `[left, top, right, bottom, has_snap_x, snap_x, has_snap_y, snap_y,
/// outcome, lift, dx, dy, lifted index, resized font size (0 = unchanged)]`; outcome is 1 for a changed box and 2
/// for a new one, lift is 0 while no text is off the page.
fn write(state: &mut State, editor: u32, dragged: Option<Dragged>, outcome: Drop) -> *const f64 {
    let mut out = [0.0; 14];
    if let Some(Dragged {
        box_,
        snap_x,
        snap_y,
        font_size,
    }) = dragged
    {
        out[..4].copy_from_slice(&[box_.left, box_.top, box_.right, box_.bottom]);
        out[4] = f64::from(u8::from(snap_x.is_some()));
        out[5] = snap_x.unwrap_or(0.0);
        out[6] = f64::from(u8::from(snap_y.is_some()));
        out[7] = snap_y.unwrap_or(0.0);
        out[13] = font_size.unwrap_or(0.0);
    }
    out[8] = match outcome {
        Drop::Nothing => 0.0,
        Drop::Changed => 1.0,
        Drop::Added => 2.0,
    };
    if let Some(drag) = state.drags.get(&editor) {
        if let (Some(lift), Some(index)) = (drag.lifted(), drag.lifted_index()) {
            out[9..13].copy_from_slice(&[f64::from(lift.id), lift.dx, lift.dy, index as f64]);
        }
        if drag.is_idle() {
            state.drags.remove(&editor);
        }
    }
    state.output = out;
    state.output.as_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn room_drag_editor() -> u32 {
    STATE.with_borrow_mut(|s| {
        s.editors += 1;
        s.editors
    })
}

/// Four numbers for each box the dragged one may snap to.
#[unsafe(no_mangle)]
pub extern "C" fn room_drag_peers(count: usize) -> *mut f64 {
    STATE.with_borrow_mut(|s| {
        s.peers.clear();
        s.peers.resize(count.saturating_mul(4), 0.0);
        s.peers.as_mut_ptr()
    })
}

/// `grip`: 0 draws a new box, 1 moves one, 2 to 5 drag its nw, ne, sw, se corner.
#[unsafe(no_mangle)]
pub extern "C" fn room_drag_press(
    editor: u32,
    grip: u32,
    index: usize,
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    x: f64,
    y: f64,
    page_width: f64,
    page_height: f64,
    font_size: f64,
) {
    let grip = match grip {
        0 => Grip::New,
        1 => Grip::Move,
        corner => Grip::Corner {
            east: corner == 3 || corner == 5,
            south: corner >= 4,
        },
    };
    STATE.with_borrow_mut(|s| {
        s.drags.entry(editor).or_default().press(
            grip,
            index,
            Rect::new(left, top, right, bottom),
            (x, y),
            (page_width, page_height),
            (font_size > 0.0).then_some(font_size),
        );
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn room_drag_move(
    editor: u32,
    x: f64,
    y: f64,
    snap: bool,
    lock_aspect: bool,
) -> *const f64 {
    STATE.with_borrow_mut(|s| {
        let peers = peers(s);
        let drag = s.drags.entry(editor).or_default();
        let dragged = drag.drag((x, y), &peers, snap, lock_aspect);
        write(s, editor, dragged, Drop::Nothing)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn room_drag_release(
    editor: u32,
    x: f64,
    y: f64,
    snap: bool,
    lock_aspect: bool,
) -> *const f64 {
    STATE.with_borrow_mut(|s| {
        let peers = peers(s);
        let drag = s.drags.entry(editor).or_default();
        let (outcome, dragged) = drag.release((x, y), &peers, snap, lock_aspect);
        write(s, editor, dragged, outcome)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn room_drag_cancel(editor: u32) {
    STATE.with_borrow_mut(|s| {
        if let Some(drag) = s.drags.get_mut(&editor) {
            drag.cancel();
        }
    });
}

/// Tells the drag where the lifted line's box is now. `redrawn` is set once the
/// picture on screen has every change; without it the box may have moved alone.
#[unsafe(no_mangle)]
pub extern "C" fn room_drag_rest(
    editor: u32,
    redrawn: bool,
    has_room: bool,
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
) -> *const f64 {
    STATE.with_borrow_mut(|s| {
        let room = has_room.then(|| Rect::new(left, top, right, bottom));
        if let Some(drag) = s.drags.get_mut(&editor) {
            if redrawn {
                drag.page_redrawn(room);
            } else {
                drag.rest(room);
            }
        }
        write(s, editor, None, Drop::Nothing)
    })
}
