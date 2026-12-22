import { asPixelBox, type PixelBox } from '../types/domain.js';
import { type EditorCoreExports, wasmF32, wasmF64, wasmU32, wasmU8 } from '../types/wasm.js';
import { HIGHRES_MASK_SIDE } from './highres-input.js';

/**
 * The page's layout from Koharu Layout HighRes output, worked out by the
 * core (crates/pipeline/src/highres/layout.rs), in the browser through WASM
 * or in the app's engine. Load the page first with loadHighResPage. This
 * file only moves values across those boundaries.
 */
interface HighResText {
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
  /** The mask already follows the strokes and their white rim. */
  exact: boolean;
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
  if (count < 0) throw Error('Đầu ra Layout HighRes không hợp lệ.');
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
  const balloons = wasmF64(core, core.highres_layout_meta(), 2)[1];
  const numbers = wasmF64(core, core.highres_layout_meta(), 2 + balloons * 4 + count * TEXT_FIELDS).slice();
  const total = maskBytes(numbers);
  return decodeHighResLayout(numbers, total ? wasmU8(core, core.highres_layout_masks(), total).slice() : new Uint8Array());
}

/** The app engine's /highres/layout answer: the numbers as little-endian f64, then the mask bytes. */
export function decodeEngineLayout(body: ArrayBuffer): HighResLayout {
  const view = new DataView(body);
  const read = (count: number) => Float64Array.from({ length: count }, (_, i) => view.getFloat64(i * 8, true));
  if (body.byteLength < 16) throw Error('Engine HighRes layout has the wrong size');
  const header = read(2);
  const length = 2 + header[1] * 4 + header[0] * TEXT_FIELDS;
  if (body.byteLength < length * 8) throw Error('Engine HighRes layout has the wrong size');
  const numbers = read(length);
  const masks = new Uint8Array(body, length * 8);
  if (masks.length !== maskBytes(numbers)) throw Error('Engine HighRes layout has the wrong size');
  return decodeHighResLayout(numbers, masks);
}

/** Values per text; see Layout::encode in crates/pipeline/src/highres/layout.rs. */
const TEXT_FIELDS = 22;

function textRecords(numbers: Float64Array): number[] {
  return Array.from({ length: numbers[0] }, (_, i) => 2 + numbers[1] * 4 + i * TEXT_FIELDS);
}

function maskSize(numbers: Float64Array, record: number): number {
  return numbers[record + 16] === 1
    ? (numbers[record + 19] - numbers[record + 17]) * (numbers[record + 20] - numbers[record + 18]) : 0;
}

function maskBytes(numbers: Float64Array): number {
  return textRecords(numbers).reduce((sum, record) => sum + maskSize(numbers, record), 0);
}

function decodeHighResLayout(numbers: Float64Array, masks: Uint8Array): HighResLayout {
  const rect = (at: number): PixelBox => asPixelBox({ left: numbers[at], top: numbers[at + 1], right: numbers[at + 2], bottom: numbers[at + 3] });
  const balloons = Array.from({ length: numbers[1] }, (_, i) => rect(2 + i * 4));
  let offset = 0;
  const texts = textRecords(numbers).map((record): HighResText => {
    const text: HighResText = { label: numbers[record], score: numbers[record + 1], box: rect(record + 2), assisted: numbers[record + 21] === 1, exact: numbers[record + 21] === 2 };
    if (numbers[record + 6] === 1) text.balloon = rect(record + 7);
    if (numbers[record + 11] === 1) text.panel = rect(record + 12);
    const size = maskSize(numbers, record);
    if (size) {
      text.mask = { box: rect(record + 17), pixels: masks.subarray(offset, offset + size) };
      offset += size;
    }
    return text;
  });
  return { texts, balloons };
}
