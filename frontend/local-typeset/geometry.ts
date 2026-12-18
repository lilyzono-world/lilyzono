import {
  asNormalizedBox,
  asPixelBox,
  type NormalizedBox,
  type PixelBox,
  type RawBox,
} from '../types/domain.js';
import { wasmF64 } from '../types/wasm.js';
import { LetteringJsonOp } from '../types/wasm-lettering.js';
import { editorCore, pageJson, requireEditorCore } from './wasm.js';

export interface RoomRegionInput extends RawBox {
  /** Legacy detector label: 1 marks dialogue. */
  label?: number;
  /** Set by detectors whose labels mean something else (HighRes uses 0 for dialogue). */
  dialogue?: boolean;
}

/** Only dialogue regions take a share of the balloon that holds them. */
export const opensBalloonRoom = (region: RoomRegionInput): boolean => region.dialogue ?? region.label === 1;

export async function letteringRooms(
  regions: ReadonlyArray<RoomRegionInput>,
  balloons: ReadonlyArray<RawBox>,
): Promise<NormalizedBox[]> {
  const core = await editorCore();
  const ptr = core.prepare_rooms(regions.length, balloons.length);
  const coords = (box: RawBox): [number, number, number, number] => [
    box.left,
    box.top,
    box.right,
    box.bottom,
  ];
  const length = regions.length * 5 + balloons.length * 4;
  const input = wasmF64(core, ptr, length);
  regions.forEach((box, i) => input.set([...coords(box), opensBalloonRoom(box) ? 1 : 0], i * 5));
  balloons.forEach((box, i) => input.set(coords(box), regions.length * 5 + i * 4));
  core.assign_rooms(regions.length);
  const result = wasmF64(core, ptr, length);
  return regions.map((_, i) => {
    const [left, top, right, bottom] = result.subarray(i * 5, i * 5 + 4);
    return asNormalizedBox({ left, top, right, bottom });
  });
}

export function relativeBox(box: PixelBox | RawBox, width: number, height: number): NormalizedBox {
  return asNormalizedBox({
    left: box.left / width,
    top: box.top / height,
    right: box.right / width,
    bottom: box.bottom / height,
  });
}

export function pixelBox(box: NormalizedBox | RawBox, width: number, height: number, padding = 0): PixelBox {
  return asPixelBox({
    left: Math.max(0, Math.floor(box.left * width) - padding),
    top: Math.max(0, Math.floor(box.top * height) - padding),
    right: Math.min(width, Math.ceil(box.right * width) + padding),
    bottom: Math.min(height, Math.ceil(box.bottom * height) + padding),
  });
}

export function elongatedStripChunks(box: PixelBox): PixelBox[] {
  return pageJson(requireEditorCore(), LetteringJsonOp.ELONGATED_STRIP_CHUNKS, { box });
}
