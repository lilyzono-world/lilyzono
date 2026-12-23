import { requireOffscreen2d } from '../types/dom.js';
import { type PixelBox } from '../types/domain.js';
import { wasmU8 } from '../types/wasm.js';
import { sceneBoxes } from './probes.js';
import { editorCore } from '../core/wasm.js';

/** Whether a box holds ruled tone, one line or speed lines and no effect. */
export async function isNonTextLineRegion(
  image: OffscreenCanvas,
  box: PixelBox,
): Promise<boolean> {
  const core = await editorCore();
  const count = core.line_probes(box.left, box.top, box.right, box.bottom, image.width, image.height);
  const context = requireOffscreen2d(image, { willReadFrequently: true });
  return sceneBoxes(core, count).some(({ left, top, right, bottom }, index) => {
    const { data } = context.getImageData(left, top, right - left, bottom - top);
    wasmU8(core, core.prepare_rgba(data.length / 4), data.length).set(data);
    return Boolean(core.line_probe_matches(index));
  });
}
