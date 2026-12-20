//! WASM bindings for `lilyzono_pipeline::window_frames`. One Translate window
//! dialog is open at a time, so one state is kept.

use lilyzono_pipeline::window_frames::{self, FrameStep, WindowFrames};
use std::cell::RefCell;

#[derive(Default)]
struct State {
    frames: WindowFrames,
    rgba: Vec<u8>,
    output: [f64; 5],
}

thread_local! {
    static STATE: RefCell<State> = RefCell::default();
}

/// The RGBA sample of the area, written before `window_frames_sample` or `window_frames_force`.
#[unsafe(no_mangle)]
pub extern "C" fn window_frame_input(len: usize) -> *mut u8 {
    STATE.with_borrow_mut(|state| {
        state.rgba.resize(len, 0);
        state.rgba.as_mut_ptr()
    })
}

/// Writes `[moved, cancel, start]`, with -1 for no job.
fn write(state: &mut State, step: FrameStep) -> *const f64 {
    let job = |id: Option<u32>| id.map_or(-1.0, f64::from);
    state.output[..3].copy_from_slice(&[
        f64::from(u8::from(step.moved)),
        job(step.cancel),
        job(step.start),
    ]);
    state.output.as_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn window_frames_sample(width: f64, height: f64, now: f64) -> *const f64 {
    STATE.with_borrow_mut(|state| {
        let grid = window_frames::luma_grid(&state.rgba, width, height);
        let step = state.frames.sample(&grid, now);
        write(state, step)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn window_frames_force(width: f64, height: f64, now: f64) -> *const f64 {
    STATE.with_borrow_mut(|state| {
        let grid = window_frames::luma_grid(&state.rgba, width, height);
        let step = state.frames.force(&grid, now);
        write(state, step)
    })
}

/// The job to abort, or -1.
#[unsafe(no_mangle)]
pub extern "C" fn window_frames_reset() -> f64 {
    STATE
        .with_borrow_mut(|state| state.frames.reset())
        .map_or(-1.0, f64::from)
}

#[unsafe(no_mangle)]
pub extern "C" fn window_frames_finish(job: u32) {
    STATE.with_borrow_mut(|state| state.frames.finish(job));
}

/// Writes `[x, y, width, height, ready]` of the dragged area, in window pixels.
#[unsafe(no_mangle)]
pub extern "C" fn window_selection(
    ax: f64,
    ay: f64,
    bx: f64,
    by: f64,
    width: f64,
    height: f64,
) -> *const f64 {
    let area = window_frames::window_selection((ax, ay), (bx, by), width, height);
    STATE.with_borrow_mut(|state| {
        state.output = [
            area.x,
            area.y,
            area.width,
            area.height,
            f64::from(u8::from(area.is_ready())),
        ];
        state.output.as_ptr()
    })
}
