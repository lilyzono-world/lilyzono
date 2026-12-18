import { asPixelBox, type PixelBox } from '../types/domain.js';
import { type EditorCoreExports, wasmF32, wasmF64, wasmU32, wasmU8 } from '../types/wasm.js';
import { HIGHRES_MASK_SIDE } from './highres-input.js';

/**
 * The page's layout from Koharu Layout HighRes output, worked out by the
 * core (crates/pipeline/src/highres/layout.rs). Load the page first with
 * loadHighResPage. This file only moves values across the WASM boundary.
 */
export interface HighResText {
  /** 0 dialogue, 1 effect. */
  label: number;
  score: number;
  box: PixelBox;
  balloon?: PixelBox;
  panel?: PixelBox;
  /** Pixels to clean, 255 where set; absent when nothing is left to clean. */
  mask?: { box: PixelBox; pixels: Uint8Array };
  /** Recovered or strengthened from weak evidence: complete its keylines. */
  assisted: boolean;
}

export interface HighResLayout {
  texts: HighResText[];
  balloons: PixelBox[];
}

/** Chooses the page's detections; returns the queries whose masks are needed. */
export function planHighResLayout(
  core: EditorCoreExports, logits: Float32Array, boxes: Float32Array, width: number, height: number,
): number[] {
  if (logits.length !== 1500 || boxes.length !== 1200) throw Error('Đầu ra Layout HighRes không đúng kích thước.');
  const input = wasmF32(core, core.highres_layout_input(), 2700);
  input.set(logits);
  input.set(boxes, 1500);
  const count = core.highres_layout_plan(width, height);
  if (count < 0) throw Error('Đầu ra Layout HighRes không đúng kích thước.');
  return count ? Array.from(wasmU32(core, core.highres_layout_queries(), count)) : [];
}

/** Hands one query's 480x480 mask logits to the core. */
export function projectHighResMask(core: EditorCoreExports, query: number, logits: Float32Array): void {
  const area = HIGHRES_MASK_SIDE ** 2;
  if (logits.length !== area) throw Error('Không đọc được mask HighRes.');
  wasmF32(core, core.highres_layout_mask_input(), area).set(logits);
  if (!core.highres_layout_project(query)) throw Error('Không đọc được mask HighRes.');
}

export function finishHighResLayout(core: EditorCoreExports, rtl: boolean): HighResLayout {
  const count = core.highres_layout_finish(rtl);
  if (count < 0) throw Error('Không chỉnh được mask HighRes.');
  const header = wasmF64(core, core.highres_layout_meta(), 2);
  const balloonCount = header[1];
  const meta = wasmF64(core, core.highres_layout_meta(), 2 + balloonCount * 4 + count * 22).slice();
  const rect = (at: number): PixelBox => asPixelBox({ left: meta[at], top: meta[at + 1], right: meta[at + 2], bottom: meta[at + 3] });
  const balloons = Array.from({ length: balloonCount }, (_, i) => rect(2 + i * 4));
  const sizes: number[] = [];
  let at = 2 + balloonCount * 4;
  const records = Array.from({ length: count }, () => {
    const record = at;
    at += 22;
    const hasMask = meta[record + 16] === 1;
    const box = rect(record + 17);
    sizes.push(hasMask ? (box.right - box.left) * (box.bottom - box.top) : 0);
    return record;
  });
  const total = sizes.reduce((sum, size) => sum + size, 0);
  const masks = total ? wasmU8(core, core.highres_layout_masks(), total).slice() : new Uint8Array();
  let offset = 0;
  const texts = records.map((record, index): HighResText => {
    const text: HighResText = { label: meta[record], score: meta[record + 1], box: rect(record + 2), assisted: meta[record + 21] === 1 };
    if (meta[record + 6] === 1) text.balloon = rect(record + 7);
    if (meta[record + 11] === 1) text.panel = rect(record + 12);
    if (sizes[index]) {
      text.mask = { box: rect(record + 17), pixels: masks.subarray(offset, offset + sizes[index]) };
      offset += sizes[index];
    }
    return text;
  });
  return { texts, balloons };
}
