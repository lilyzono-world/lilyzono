import { env, InferenceSession, Tensor } from 'onnxruntime-web/webgpu';
import { inferenceWeights } from '../local-typeset/inference-weights.js';
import { reportModelDownloads } from '../local-typeset/model-fetch.js';
import { editorCore, requireEditorCore } from '../local-typeset/wasm.js';
import { relativeBox, letteringRooms } from '../local-typeset/geometry.js';
import { requireOffscreen2d } from '../types/dom.js';
import type { BlockRaster, DetectedLayoutEntry } from '../types/domain.js';
import { visionThreads } from './vision-runtime.js';
import { inferenceGpuDevice, isNvidia } from './gpu-device.js';
import { completeLetterKeylines } from '../local-typeset/letter-keylines.js';
import { coverOutline, maskInkBounds } from '../local-typeset/mask-ops.js';
import { sceneBoxes } from '../local-typeset/probes.js';
import { useHighResMaskMatmul } from './highres-mask-matmul.js';
import { HIGHRES_MASK_SIDE, HIGHRES_SIDE, loadHighResPage, prepareHighResInput } from './highres-input.js';
import { decodeEngineLayout, finishHighResLayout, planHighResLayout, projectHighResMask, type HighResLayout } from './highres-layout.js';
import { readSelectedMasks } from './highres-readback.js';
import { disableEngine, engineHasLayout, engineHighResLayout, engineHighResMasks, engineHighResPage, engineReady } from './native-engine.js';

const HIGHRES_MODEL_URL = 'https://huggingface.co/erdeneetemp/koharu-layout-highres-onnx/resolve/a5818861f184f496c2e45063c9542ffb7abccd37/model.onnx';
type HighResRequest = { image: Blob; rtl: boolean; cpu?: boolean };
const worker = self as unknown as { location: Location; onmessage: (event: MessageEvent<HighResRequest>) => void; postMessage(data: unknown): void };
const version = env.versions.web, file = 'ort-wasm-simd-threaded.asyncify';
env.wasm.numThreads = visionThreads;
env.webgpu.powerPreference = 'high-performance';
env.wasm.wasmPaths = { mjs: new URL(`/assets/${file}.mjs?v=${version}`, worker.location.origin).href,
  wasm: `https://cdn.jsdelivr.net/npm/onnxruntime-web@${version}/dist/${file}.wasm` };
const progress = (message: string) => worker.postMessage({ progress: message });
reportModelDownloads(progress);

let model: InferenceSession | undefined;
let device: GPUDevice | undefined;
// ?original=1 skips the MatMul rewrite, for timing comparisons.
let useOriginalGraph = /[?&]original=1(?:&|$)/.test(worker.location.search);
let useEngine = true;

async function loadModel(weights: ArrayBuffer): Promise<InferenceSession> {
  const makeSession = (graph: ArrayBuffer, nhwc: boolean) => InferenceSession.create(graph, {
    executionProviders: device ? [{ name: 'webgpu', device, preferredLayout: nhwc ? 'NHWC' : 'NCHW' }] : ['wasm'],
    enableCpuMemArena: false,
    enableMemPattern: false,
    // Keep outputs on the CPU. With preferredOutputLocation masks:'gpu-buffer',
    // ORT 1.31 fails in OrtRun ("Failed to find allocator for device") on both
    // graphs, so every page fell back to WASM and took ~55 s instead of ~5 s.
  });
  if (!useOriginalGraph && (!device || isNvidia(device.adapterInfo))) {
    try { return await makeSession(useHighResMaskMatmul(weights), Boolean(device)); }
    catch (error) {
      useOriginalGraph = true;
      console.warn('Lilyzono HighRes MatMul session:', error);
    }
  }
  return makeSession(weights, false);
}

async function detectPage(data: HighResRequest): Promise<void> {
  let output: InferenceSession.ReturnType | undefined;
  let canvas: OffscreenCanvas | undefined;
  let core: Awaited<ReturnType<typeof editorCore>> | undefined;
  try {
    core = await editorCore();
    const began = performance.now();
    const bitmap = await createImageBitmap(data.image), width = bitmap.width, height = bitmap.height;
    let ctx: OffscreenCanvasRenderingContext2D;
    try {
      canvas = new OffscreenCanvas(width, height);
      ctx = requireOffscreen2d(canvas);
      ctx.drawImage(bitmap, 0, 0);
    } finally { bitmap.close(); }
    const rgba = ctx.getImageData(0, 0, width, height).data;
    const decoded = performance.now();
    // Inside Lilyzono Desktop the app's engine runs the model natively.
    const native = useEngine && await engineReady('highres', progress);
    progress(native ? 'Koharu Layout HighRes trong app…' : 'Đang nạp Koharu Layout HighRes (~175 MB lần đầu)…');
    const warm = native || Boolean(model);
    let backend = data.cpu ? 'wasm' : 'webgpu';
    if (!native) {
      const weights = model ? undefined : await inferenceWeights(HIGHRES_MODEL_URL);
      if (!data.cpu && !device) device = await inferenceGpuDevice();
      model ??= await loadModel(weights!);
    }
    const modelReady = performance.now();
    // The app's engine resizes the page itself; only the browser path needs the tensor here.
    const page = native ? loadHighResPage(core, rgba, width, height) : undefined;
    const tensor = page ? undefined : prepareHighResInput(core, rgba, width, height);
    const ready = performance.now();
    worker.postMessage({ progress: `Koharu Layout HighRes · nhận diện chữ, SFX và mask trên ${data.cpu ? 'CPU' : 'GPU'}…`, running: true });
    let layout: HighResLayout | undefined, logits: Float32Array | undefined, boxes: Float32Array | undefined;
    let nativeRun: Awaited<ReturnType<typeof engineHighResPage>> | undefined;
    if (page && await engineHasLayout()) {
      // The app runs the model and the whole layout; only the result crosses.
      const run = await engineHighResLayout(page, width, height, Boolean(data.cpu), data.rtl);
      layout = decodeEngineLayout(run.body);
      backend = `engine-${run.provider}`;
    } else if (page) {
      nativeRun = await engineHighResPage(page, width, height, Boolean(data.cpu));
      ({ labels: logits, boxes } = nativeRun);
      backend = `engine-${nativeRun.provider}`;
    } else {
      const input = new Tensor('float32', tensor!, [1, 3, HIGHRES_SIDE, HIGHRES_SIDE]);
      try { output = await model!.run({ input }); } finally { input.dispose(); }
      logits = output.labels.data as Float32Array;
      boxes = output.dets.data as Float32Array;
      if (output.masks.size !== 300 * HIGHRES_MASK_SIDE ** 2) throw Error('Đầu ra Layout HighRes không đúng kích thước.');
    }
    const inferenceMs = performance.now() - ready;
    let readbackMasks = 0;
    if (!layout) {
      // Selection, mask fitting and reading order run in the core
      // (crates/pipeline/src/highres/layout.rs); only the needed masks cross.
      const maskQueries = planHighResLayout(core, logits!, boxes!, width, height);
      let selectedMasks: Map<number, Float32Array> | undefined, cpuMasks: Float32Array | undefined;
      if (nativeRun) selectedMasks = await engineHighResMasks(nativeRun.id, maskQueries, HIGHRES_MASK_SIDE);
      else if (output) {
        selectedMasks = device && output.masks.location === 'gpu-buffer'
          ? await readSelectedMasks(device, output.masks.gpuBuffer, maskQueries, HIGHRES_MASK_SIDE) : undefined;
        cpuMasks = selectedMasks ? undefined : await output.masks.getData() as Float32Array;
        // Release the full GPU result as soon as the selected masks have been copied.
        for (const tensor of Object.values(output)) tensor.dispose();
        output = undefined;
      }
      readbackMasks = selectedMasks?.size ?? 300;
      progress('Đang chiếu và chỉnh mask HighRes theo nét ảnh gốc…');
      for (const query of maskQueries) {
        const values = selectedMasks?.get(query) ??
          cpuMasks?.subarray(query * HIGHRES_MASK_SIDE ** 2, (query + 1) * HIGHRES_MASK_SIDE ** 2);
        if (!values) throw Error('Không đọc được mask HighRes.');
        projectHighResMask(core, query, values);
      }
      layout = finishHighResLayout(core, data.rtl);
    }
    const { texts, balloons } = layout;
    // HighRes labels dialogue 0; without the flag no room would open into its balloon
    // and Vietnamese text would be squeezed into the original vertical column.
    const rooms = await letteringRooms(texts.map(d => ({ ...d.box, dialogue: d.label === 0 })), balloons);
    const entries: DetectedLayoutEntry[] = [];
    for (const [index, d] of texts.entries()) {
      const source = relativeBox(d.box, width, height);
      const entry: DetectedLayoutEntry = {
        kind: d.label === 0 ? 'dialogue' : 'free_text', ja: '', source, room: relativeBox(rooms[index], width, height),
        label: d.label, score: d.score, layoutModel: 'koharu-highres', layoutSource: { ...source },
        ...(d.balloon ? { balloon: relativeBox(d.balloon, width, height) } : {}),
        ...(d.panel ? { panel: relativeBox(d.panel, width, height) } : {}),
      };
      entries.push(entry);
      if (!d.mask) continue;
      const b = d.mask.box;
      const mask = new OffscreenCanvas(Math.max(1, b.right - b.left), Math.max(1, b.bottom - b.top));
      const m = requireOffscreen2d(mask), pixels = m.createImageData(mask.width, mask.height);
      for (let i = 0; i < d.mask.pixels.length; i++) { pixels.data[i * 4] = pixels.data[i * 4 + 1] = pixels.data[i * 4 + 2] = 255; pixels.data[i * 4 + 3] = d.mask.pixels[i]; }
      m.putImageData(pixels, 0, 0);
      if (d.assisted) {
        const patched = completeLetterKeylines(ctx, d.box, b, target => target.drawImage(mask, b.left, b.top));
        const patch = new OffscreenCanvas(patched.box.right - patched.box.left, patched.box.bottom - patched.box.top);
        const target = requireOffscreen2d(patch);
        target.translate(-patched.box.left, -patched.box.top);
        patched.drawMask(target);
        entry.layoutMask = { box: patched.box, blob: await patch.convertToBlob({ type: 'image/png' }) };
        patch.width = patch.height = 0;
      } else entry.layoutMask = { box: b, blob: await mask.convertToBlob({ type: 'image/png' }) };
      mask.width = mask.height = 0;
      if (!d.balloon && !d.exact) entry.layoutMask = await includeOutline(ctx, entry.layoutMask);
    }
    const info = device?.adapterInfo;
    const totalMs = performance.now() - began;
    worker.postMessage({ result: entries, metrics: {
      backend, warm, decodeMs: decoded - began, modelMs: modelReady - decoded,
      inputMs: ready - modelReady, inferenceMs, postprocessMs: totalMs - (ready - began) - inferenceMs,
      maskReadbackBytes: readbackMasks * HIGHRES_MASK_SIDE ** 2 * 4,
      adapter: info && { vendor: info.vendor, architecture: info.architecture, description: info.description },
      totalMs, blocks: entries.length,
    } });
  } finally {
    if (output) for (const tensor of Object.values(output)) tensor.dispose();
    if (canvas) canvas.width = canvas.height = 0;
    core?.highres_release();
  }
}

/** Text on the picture is often printed with a white outline, which has to go with it. */
async function includeOutline(page: OffscreenCanvasRenderingContext2D, { box, blob }: BlockRaster): Promise<BlockRaster> {
  const core = requireEditorCore();
  const reach = core.outline_probe(box.left, box.top, box.right, box.bottom, page.canvas.width, page.canvas.height);
  const [{ left, top, right, bottom }] = sceneBoxes(core, 1);
  const width = right - left, height = bottom - top;
  const canvas = new OffscreenCanvas(width, height);
  const target = requireOffscreen2d(canvas, { willReadFrequently: true });
  const bitmap = await createImageBitmap(blob);
  try { target.drawImage(bitmap, box.left - left, box.top - top); } finally { bitmap.close(); }
  const mask = target.getImageData(0, 0, width, height);
  mask.data.set(coverOutline(page.getImageData(left, top, width, height).data, mask.data, width, height, reach));
  const bounds = maskInkBounds(mask.data, width, height, left, top) ?? box;
  canvas.width = bounds.right - bounds.left; canvas.height = bounds.bottom - bounds.top;
  target.putImageData(mask, left - bounds.left, top - bounds.top);
  const covered = { box: bounds, blob: await canvas.convertToBlob({ type: 'image/png' }) };
  canvas.width = canvas.height = 0;
  return covered;
}

async function releaseModel(): Promise<void> {
  const previous = model;
  model = undefined;
  await previous?.release().catch(() => {});
}

worker.onmessage = async ({ data }) => {
  try {
    try {
      await detectPage(data);
    } catch (error) {
      if (!useEngine || !await engineReady('highres')) throw error;
      // Fall back to the browser models for the rest of this session.
      useEngine = false;
      disableEngine(error);
      await detectPage(data);
    }
  } catch (error) {
    await releaseModel();
    if (!useOriginalGraph && (!device || isNvidia(device.adapterInfo))) {
      useOriginalGraph = true;
      // Retry on the same backend with the original graph.
      console.warn('Lilyzono HighRes MatMul inference:', error);
      try { await detectPage(data); return; } catch (retryError) { error = retryError; }
      await releaseModel();
    }
    device?.destroy();
    device = undefined;
    worker.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
