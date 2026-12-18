import { env } from 'onnxruntime-web';
import { inpaintMask } from '../local-typeset/cleanup.js';
import { editorCore } from '../local-typeset/wasm.js';
import { requireOffscreen2d } from '../types/dom.js';
import type { WorkerScope } from '../types/worker.js';
import { normalizeMaskAlpha } from './mask.js';

/** Restore an explicit, page-sized selection. `mask` must match the image size. */
export interface RestoreRequest {
  image: Blob;
  mask: Blob;
  cpuOnly?: boolean;
  keepScreentone?: boolean;
}
export type RestoreResponse = { progress: string } | { result: Blob } | { error: string };

const worker = self as unknown as WorkerScope<RestoreRequest, RestoreResponse>;
const file = 'ort-wasm-simd-threaded';
const version = env.versions.web;
const wasmPaths = {
  mjs: new URL(`/assets/${file}.mjs?v=${version}`, worker.location.origin).href,
  wasm: new URL(`/assets/${file}.wasm?v=${version}`, worker.location.origin).href,
};

/** The Studio pipeline returns a transparent patch layer; the library API returns a complete PNG. */
async function restore({ image, mask, cpuOnly = false, keepScreentone = true }: RestoreRequest): Promise<Blob> {
  if (!(image instanceof Blob) || !(mask instanceof Blob)) throw new Error('Provide both an image and a mask as Blobs.');
  const [page, selection] = await Promise.all([createImageBitmap(image), createImageBitmap(mask)]);
  try {
    if (selection.width !== page.width || selection.height !== page.height) {
      throw new Error('The mask must have the same dimensions as the image.');
    }
    await editorCore();
    const selectionCanvas = new OffscreenCanvas(page.width, page.height);
    const selectionContext = requireOffscreen2d(selectionCanvas, { willReadFrequently: true });
    selectionContext.drawImage(selection, 0, 0);
    const pixels = selectionContext.getImageData(0, 0, page.width, page.height);
    normalizeMaskAlpha(pixels.data);
    selectionContext.putImageData(pixels, 0, 0);
    const binaryMask = await selectionCanvas.convertToBlob({ type: 'image/png' });
    const { overlay } = await inpaintMask(
      { image, mask: binaryMask, cpuOnly, keepScreentone },
      progress => worker.postMessage({ progress }),
      wasmPaths,
    );
    const patch = await createImageBitmap(overlay);
    const canvas = new OffscreenCanvas(page.width, page.height);
    const context = requireOffscreen2d(canvas);
    context.drawImage(page, 0, 0);
    context.drawImage(patch, 0, 0);
    patch.close();
    return canvas.convertToBlob({ type: 'image/png' });
  } finally {
    page.close();
    selection.close();
  }
}

// The editor's WASM scratch buffers and the GPU worker are shared by all pages.
// Finish a request (including an error response) before starting the next one.
let pending = Promise.resolve();
worker.onmessage = ({ data }) => {
  pending = pending.then(async () => {
    try {
      worker.postMessage({ progress: 'Reading image and selection…' });
      worker.postMessage({ result: await restore(data) });
    } catch (error) {
      worker.postMessage({ error: error instanceof Error ? error.message : String(error) });
    }
  });
  return pending;
};
