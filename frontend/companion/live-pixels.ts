import type { DetectedLayoutEntry } from '../types/domain.js';
import { wasmU8 } from '../types/wasm.js';
import { editorCore } from '../core/wasm.js';
import { pixelBox } from '../core/geometry.js';
import { t } from '../i18n.js';

/** How far the page was scrolled, and in how many columns from the left the frames match:
 * the scroll bar does not move with the page. */
export type Shift = { rows: number; columns: number };

// Both uploads and the operation must be synchronous: the tile is shared.
export async function shiftedFrame(previous: ImageData, current: ImageData): Promise<Shift | null> {
  const { width, height } = current;
  if (previous.width !== width || previous.height !== height) return null;
  const core = await editorCore();
  wasmU8(core, core.prepare_rgba(width * height), previous.data.length).set(previous.data);
  wasmU8(core, core.prepare_image_mask(width * height), current.data.length).set(current.data);
  const rows = core.live_displacement(width, height);
  return rows === -2147483648 ? null : { rows, columns: core.live_columns() };
}

/** The parts of the frame that differ now, as the app takes them (window_frames/changes.rs). */
export async function changesOf(frame: ImageData, now: ImageData): Promise<Uint8Array<ArrayBuffer>> {
  const { width, height } = frame;
  const core = await editorCore();
  wasmU8(core, core.prepare_rgba(width * height), frame.data.length).set(frame.data);
  wasmU8(core, core.prepare_image_mask(now.width * now.height), now.data.length).set(now.data);
  const length = core.live_changes(width, height);
  if (!length) throw new Error(t('window.error', 'Không xử lý được vùng này. Thử lại hoặc đổi cách dịch trong Studio.'));
  return wasmU8(core, core.live_changes_output(), length).slice();
}

/** Rows of a frame as a picture file that is neither compressed nor changed. */
export async function frameFile({ data, width, height }: ImageData, top = 0, rows = height): Promise<Blob> {
  const core = await editorCore();
  const header = core.picture_header(width, rows);
  if (!header) throw new Error(t('window.error', 'Không xử lý được vùng này. Thử lại hoặc đổi cách dịch trong Studio.'));
  return new Blob([
    wasmU8(core, header, core.picture_header_length()).slice(),
    data.subarray(top * width * 4, (top + rows) * width * 4) as Uint8ClampedArray<ArrayBuffer>,
  ], { type: 'image/bmp' });
}

/** A temporary transparent layer, never written back to a project. */
export async function fastPaper({ data, width, height }: ImageData, entries: readonly DetectedLayoutEntry[]): Promise<Blob> {
  const core = await editorCore();
  wasmU8(core, core.prepare_rgba(width * height), data.length).set(data);
  const mask = core.prepare_image_mask(width * height);
  wasmU8(core, mask, data.length).fill(0);
  for (const entry of entries) {
    const { left, top, right, bottom } = pixelBox(entry.source, width, height);
    core.live_paper(width, height, left, top, right, bottom);
  }
  return frameFile(new ImageData(new Uint8ClampedArray(wasmU8(core, mask, data.length)), width, height));
}
