import { wasmF64, wasmU8 } from '../types/wasm.js';
import { loadedEditorCore, requireEditorCore } from './wasm.js';

/** Carries the area and frame decisions of `crates/pipeline/src/window_frames.rs`. */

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

function frameStep(pixels: ImageData, call: (width: number, height: number) => number): FrameStep {
  const core = requireEditorCore();
  const { data } = pixels;
  wasmU8(core, core.window_frame_input(data.length), data.length).set(data);
  const [moved, cancel, start] = wasmF64(core, call(pixels.width, pixels.height), 3);
  return { moved: moved === 1, cancel: job(cancel), start: job(start) };
}

/** `pixels` is the sampled area of the current frame, `now` in milliseconds. */
export function sampleWindowFrame(pixels: ImageData, now: number): FrameStep {
  const core = requireEditorCore();
  return frameStep(pixels, (width, height) => core.window_frames_sample(width, height, now));
}

/** Translate this frame now, replacing work in progress. */
export function forceWindowFrame(pixels: ImageData, now: number): FrameStep {
  const core = requireEditorCore();
  return frameStep(pixels, (width, height) => core.window_frames_force(width, height, now));
}

/** Forgets the last frame; returns the job to abort. Before the core loads no frame was sampled. */
export function resetWindowFrames(): number | undefined {
  const core = loadedEditorCore();
  return core ? job(core.window_frames_reset()) : undefined;
}

export function finishWindowFrame(id: number): void {
  requireEditorCore().window_frames_finish(id);
}

/** Anchor and point are pointer positions as fractions of the shown preview. */
export function windowSelection(anchor: [number, number], point: [number, number], width: number, height: number): WindowArea {
  const core = requireEditorCore();
  const [x, y, w, h, ready] = wasmF64(core, core.window_selection(anchor[0], anchor[1], point[0], point[1], width, height), 5);
  return { x, y, width: w, height: h, ready: ready === 1 };
}
