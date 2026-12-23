import { type BoxBoundsTuple } from '../types/domain.js';
import { type EditorCoreExports, wasmF32, wasmU8 } from '../types/wasm.js';
import { editorCore } from './wasm.js';

export { editorCore };

// Keep views inside synchronous calls. Inference can yield or grow WASM memory.
export async function uploadPixels(data: ArrayLike<number>): Promise<EditorCoreExports> {
  const core = await editorCore();
  const ptr = core.prepare_rgba(data.length / 4);
  wasmU8(core, ptr, data.length).set(data);
  return core;
}

export function uploadMask(core: EditorCoreExports, maskPixels: ArrayLike<number>): number {
  const address = core.prepare_image_mask(maskPixels.length / 4);
  wasmU8(core, address, maskPixels.length).set(maskPixels);
  return address;
}

export function tensors(
  core: EditorCoreExports,
  width: number,
  area: number,
  bounds: BoxBoundsTuple = [0, 0, 0, 0],
  maskPixels?: ArrayLike<number>,
): { rgb: Float32Array<ArrayBuffer>; mask: Float32Array<ArrayBuffer> | null } {
  if (maskPixels) uploadMask(core, maskPixels);
  const ptr = maskPixels ? core.masked_image_tensor() : core.image_tensor(width, ...bounds);
  const rgb = wasmF32(core, ptr, area * 3).slice();
  const mask =
    maskPixels || (bounds[2] > bounds[0] && bounds[3] > bounds[1])
      ? wasmF32(core, ptr + area * 12, area).slice()
      : null;
  return { rgb, mask };
}
