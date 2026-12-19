import { wasmF64, wasmU8 } from '../types/wasm.js';
import { loadedReaderCore, requireReaderCore } from './reader-wasm.js';

/** Carries the window area and frame decisions of `crates/reader-core/src/window_reader.rs`. */

export interface FrameStep {
  /** The area changed: drop the shown result and redraw the preview. */
  moved: boolean;
  cancel?: number;
  start?: number;
}

export interface WindowArea {
  x: number;
  y: number;
  width: number;
  height: number;
  ready: boolean;
}

const job = (id: number): number | undefined => id < 0 ? undefined : id;

function frameStep(call: (len: number) => number, grid: Uint8Array): FrameStep {
  const core = requireReaderCore();
  wasmU8(core, core.reader_u8_input(grid.length), grid.length).set(grid);
  const [moved, cancel, start] = wasmF64(core, call(grid.length), 3);
  return { moved: moved === 1, cancel: job(cancel), start: job(start) };
}

/** `grid` is the luma grid of the area in the current frame, `now` in milliseconds. */
export function sampleWindowFrame(grid: Uint8Array, now: number): FrameStep {
  const core = requireReaderCore();
  return frameStep(len => core.window_frames_sample(len, now), grid);
}

/** Translate this frame now, replacing work in progress. */
export function forceWindowFrame(grid: Uint8Array, now: number): FrameStep {
  const core = requireReaderCore();
  return frameStep(len => core.window_frames_force(len, now), grid);
}

/** Forgets the last frame; returns the job to abort. Before the core loads no frame was sampled. */
export function resetWindowFrames(): number | undefined {
  const core = loadedReaderCore();
  return core ? job(core.window_frames_reset()) : undefined;
}

export function finishWindowFrame(id: number): void {
  requireReaderCore().window_frames_finish(id);
}

/** Anchor and point are pointer positions as fractions of the shown preview. */
export function windowSelection(anchor: [number, number], point: [number, number], width: number, height: number): WindowArea {
  const core = requireReaderCore();
  const [x, y, w, h, ready] = wasmF64(core, core.window_selection_calc(anchor[0], anchor[1], point[0], point[1], width, height), 5);
  return { x, y, width: w, height: h, ready: ready === 1 };
}
