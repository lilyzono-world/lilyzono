import { env, InferenceSession, Tensor } from 'onnxruntime-web/webgpu';
import { inferenceWeights } from '../local-typeset/inference-weights.js';
import { editorCore } from '../local-typeset/wasm.js';
import { relativeBox, letteringRooms } from '../local-typeset/geometry.js';
import { requireOffscreen2d } from '../types/dom.js';
import { asPixelBox, type DetectedLayoutEntry } from '../types/domain.js';
import { wasmF32, wasmU8 } from '../types/wasm.js';
import { visionThreads } from './vision-runtime.js';
import { inferenceGpuDevice, isNvidia } from './gpu-device.js';
import { completeLetterKeylines } from '../local-typeset/letter-keylines.js';
import { useHighResMaskMatmul } from './highres-mask-matmul.js';
import { loadHighResPage, prepareHighResInput } from './highres-input.js';
import { readSelectedMasks } from './highres-readback.js';
import { disableEngine, engineHighResMasks, engineHighResPage, engineReady } from './native-engine.js';
import { fillOutlinedCounters, protectConnectedArtwork, restrictEffectMask, trimDetachedEffectInk, trimLargeEffectIslands } from './highres-artwork.js';
import { HIGHRES_SIDE, HIGHRES_MASK_SIDE, selectedQueries, corroboratedLettering, clipInstanceMask, combineInstanceMasks, projectMask, suppressDetections, mergeEffects, disjointMasks, growMask, intersection, maskAt, type HighResDetection } from './highres-processing.js';

export const HIGHRES_MODEL_URL = 'https://huggingface.co/erdeneetemp/koharu-layout-highres-onnx/resolve/a5818861f184f496c2e45063c9542ffb7abccd37/model.onnx';
type HighResRequest = { image: Blob; rtl: boolean; cpu?: boolean };
const worker = self as unknown as { location: Location; onmessage: (event: MessageEvent<HighResRequest>) => void; postMessage(data: unknown): void };
const version = env.versions.web, file = 'ort-wasm-simd-threaded.asyncify';
env.wasm.numThreads = visionThreads;
env.webgpu.powerPreference = 'high-performance';
env.wasm.wasmPaths = { mjs: new URL(`/assets/${file}.mjs?v=${version}`, worker.location.origin).href,
  wasm: `https://cdn.jsdelivr.net/npm/onnxruntime-web@${version}/dist/${file}.wasm` };
const progress = (message: string) => worker.postMessage({ progress: message });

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
    const native = useEngine && await engineReady('highres');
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
    const { tensor, engine: inputEngine } = page ? { tensor: undefined, engine: 'rust' as const } : prepareHighResInput(core, rgba, width, height);
    const ready = performance.now();
    progress(`Koharu Layout HighRes · nhận diện chữ, SFX và mask trên ${data.cpu ? 'CPU' : 'GPU'}…`);
    let logits: Float32Array, boxes: Float32Array, nativeRun: Awaited<ReturnType<typeof engineHighResPage>> | undefined;
    if (page) {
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
    if (logits.length !== 1500 || boxes.length !== 1200) throw Error('Đầu ra Layout HighRes không đúng kích thước.');
    const square = Math.max(width, height);
    const strong = selectedQueries(logits);
    const recovered = corroboratedLettering(logits, boxes, width, height, new Set(strong.map(d => d.query)));
    const supportByQuery = new Map(recovered.map(d => [d.query, d.support]));
    const recoveredQueries = new Set(supportByQuery.keys());
    const strengthened = new Set<number>();
    let detections = [...strong, ...recovered].map(d => {
      const [x, y, w, h] = boxes.subarray(d.query * 4, d.query * 4 + 4);
      const box = asPixelBox({ left: Math.max(0, (x - w / 2) * square), top: Math.max(0, (y - h / 2) * square),
        right: Math.min(width, (x + w / 2) * square), bottom: Math.min(height, (y + h / 2) * square) });
      return { ...d, box, mask: { box: asPixelBox({ left: 0, top: 0, right: 0, bottom: 0 }), pixels: new Uint8Array() } } as HighResDetection;
    }).filter(d => d.box.right > d.box.left && d.box.bottom > d.box.top);
    detections = suppressDetections(detections);
    const maskQueries = [...new Set(detections.flatMap(d => [d.query, ...(supportByQuery.get(d.query) ?? [])]))];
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
    const logitsFor = (query: number) => {
      const values = selectedMasks?.get(query) ??
        cpuMasks?.subarray(query * HIGHRES_MASK_SIDE ** 2, (query + 1) * HIGHRES_MASK_SIDE ** 2);
      if (!values) throw Error('Không đọc được mask HighRes.');
      return values;
    };
    progress('Đang chiếu và chỉnh mask HighRes theo nét ảnh gốc…');
    for (const d of detections) {
      d.mask = projectMask(logitsFor(d.query), width, height);
      const support = supportByQuery.get(d.query);
      if (support?.length) {
        const { box } = d.mask;
        const pad = Math.ceil(Math.min(box.right - box.left, box.bottom - box.top) * 0.42);
        const allowed = asPixelBox({ left: box.left - pad, top: box.top - pad, right: box.right + pad, bottom: box.bottom + pad });
        for (const query of support) {
          d.mask = combineInstanceMasks(d.mask, clipInstanceMask(projectMask(logitsFor(query), width, height), allowed));
        }
        d.box = d.mask.box;
      }
      if (d.label >= 2 || !d.mask.pixels.length) continue;
      const b = d.mask.box;
      wasmU8(core, core.highres_mask_input(d.mask.pixels.length), d.mask.pixels.length).set(d.mask.pixels);
      const ptr = core.highres_fit_mask(width, height, b.left, b.top, b.right - b.left, b.bottom - b.top, d.box.left, d.box.top, d.box.right, d.box.bottom);
      if (!ptr) throw Error('Không chỉnh được mask HighRes.');
      const [x, y, w, h, left, top, right, bottom] = wasmF32(core, ptr, 8).slice();
      const fitted = { box: asPixelBox({ left: x, top: y, right: x + w, bottom: y + h }), pixels: wasmU8(core, core.highres_mask_output(), w * h).slice() };
      d.mask = d.label === 1 || recoveredQueries.has(d.query) ? restrictEffectMask(fitted, d.mask, width, height) : fitted;
      d.box = asPixelBox({ left, top, right, bottom });
    }
    const primary = detections.filter(d => d.label < 2 && !recoveredQueries.has(d.query));
    detections = detections.filter(d => {
      if (!recoveredQueries.has(d.query)) return true;
      const { box, pixels } = d.mask;
      const stride = box.right - box.left;
      let ink = 0, uncovered = 0, uncoveredDark = 0, dark = 0;
      const overlaps = new Map<HighResDetection, number>();
      for (let i = 0; i < pixels.length; i++) {
        if (!pixels[i]) continue;
        const x = box.left + i % stride, y = box.top + Math.floor(i / stride);
        const isDark = rgba[(y * width + x) * 4] < 100;
        ink++;
        if (isDark) dark++;
        const owner = primary.find(p => maskAt(p.mask, x, y));
        if (owner) overlaps.set(owner, (overlaps.get(owner) ?? 0) + 1);
        else {
          uncovered++;
          if (isDark) uncoveredDark++;
        }
      }
      if (ink < 180 || dark < ink * 0.24) return false;
      const owner = [...overlaps].find(([, count]) => count >= ink * 0.48)?.[0];
      if (owner && d.label === 1 && uncoveredDark >= 40) {
        owner.mask = combineInstanceMasks(owner.mask, d.mask);
        owner.box = asPixelBox({ left: Math.min(owner.box.left, d.box.left), top: Math.min(owner.box.top, d.box.top),
          right: Math.max(owner.box.right, d.box.right), bottom: Math.max(owner.box.bottom, d.box.bottom) });
        strengthened.add(owner.query);
        return false;
      }
      return uncovered >= ink * 0.45;
    });
    detections = mergeEffects(detections); disjointMasks(detections);
    const balloons = detections.filter(d => d.label === 2), panels = detections.filter(d => d.label === 3);
    const texts = detections.filter(d => d.label < 2);
    const holder = (d: HighResDetection, candidates: HighResDetection[]): HighResDetection | undefined => {
      const count = d.mask.pixels.reduce((sum, p) => sum + (p ? 1 : 0), 0);
      return candidates.map(c => {
        let covered = 0;
        for (let y = d.mask.box.top; y < d.mask.box.bottom; y++) for (let x = d.mask.box.left; x < d.mask.box.right; x++)
          if (maskAt(d.mask, x, y) && maskAt(c.mask, x, y)) covered++;
        return { candidate: c, share: count ? covered / count : intersection(d.box, c.box) / Math.max(1, (d.box.right - d.box.left) * (d.box.bottom - d.box.top)) };
      }).filter(c => c.share > 0.5).sort((a, b) => b.share - a.share)[0]?.candidate;
    };
    // Preserve Lilyzono's RTL/LTR ordering without changing model identities.
    texts.sort((a, b) => {
      const overlap = Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top);
      return overlap > Math.min(a.box.bottom - a.box.top, b.box.bottom - b.box.top) * 0.5
        ? (data.rtl ? b.box.right - a.box.right : a.box.left - b.box.left) : a.box.top - b.box.top;
    });
    // HighRes labels dialogue 0; without the flag no room would open into its balloon
    // and Vietnamese text would be squeezed into the original vertical column.
    const rooms = await letteringRooms(texts.map(d => ({ ...d.box, dialogue: d.label === 0 })), balloons.map(d => d.box));
    const entries: DetectedLayoutEntry[] = [];
    for (const [index, d] of texts.entries()) {
      const balloon = holder(d, balloons), panel = holder(d, panels);
      const source = relativeBox(d.box, width, height);
      const entry: DetectedLayoutEntry = {
        kind: d.label === 0 ? 'dialogue' : 'free_text', ja: '', source, room: relativeBox(rooms[index], width, height),
        label: d.label, score: d.score, layoutModel: 'koharu-highres', layoutSource: { ...source },
        ...(balloon ? { balloon: relativeBox(balloon.box, width, height) } : {}),
        ...(panel ? { panel: relativeBox(panel.box, width, height) } : {}),
      };
      entries.push(entry);
      if (d.label === 1) trimDetachedEffectInk(d.mask, d.box);
      const assisted = recoveredQueries.has(d.query) || strengthened.has(d.query);
      const grown = growMask(d.mask, d.box, width, height, d.label === 1 || assisted ? 4 : undefined), b = grown.box;
      if (d.label === 1) trimLargeEffectIslands(grown, width, height);
      protectConnectedArtwork(grown, rgba, width, height, d.label === 1 || strengthened.has(d.query) ? d.mask : undefined);
      if (d.label === 1 && (d.box.right - d.box.left) * (d.box.bottom - d.box.top) >= width * height * 0.30) {
        fillOutlinedCounters(grown, rgba, width);
      }
      if (!grown.pixels.some(v => v)) continue;
      const mask = new OffscreenCanvas(Math.max(1, b.right - b.left), Math.max(1, b.bottom - b.top));
      const m = requireOffscreen2d(mask), pixels = m.createImageData(mask.width, mask.height);
      for (let i = 0; i < grown.pixels.length; i++) { pixels.data[i * 4] = pixels.data[i * 4 + 1] = pixels.data[i * 4 + 2] = 255; pixels.data[i * 4 + 3] = grown.pixels[i]; }
      m.putImageData(pixels, 0, 0);
      if (assisted) {
        const patched = completeLetterKeylines(ctx, d.box, b, target => target.drawImage(mask, b.left, b.top));
        const patch = new OffscreenCanvas(patched.box.right - patched.box.left, patched.box.bottom - patched.box.top);
        const target = requireOffscreen2d(patch);
        target.translate(-patched.box.left, -patched.box.top);
        patched.drawMask(target);
        entry.layoutMask = { box: patched.box, blob: await patch.convertToBlob({ type: 'image/png' }) };
        patch.width = patch.height = 0;
      } else entry.layoutMask = { box: b, blob: await mask.convertToBlob({ type: 'image/png' }) };
      mask.width = mask.height = 0;
    }
    const info = device?.adapterInfo;
    const totalMs = performance.now() - began;
    worker.postMessage({ result: entries, metrics: {
      backend, warm, inputEngine, decodeMs: decoded - began, modelMs: modelReady - decoded,
      inputMs: ready - modelReady, inferenceMs, postprocessMs: totalMs - (ready - began) - inferenceMs,
      maskReadbackBytes: (selectedMasks?.size ?? 300) * HIGHRES_MASK_SIDE ** 2 * 4,
      adapter: info && { vendor: info.vendor, architecture: info.architecture, description: info.description },
      totalMs, blocks: entries.length,
    } });
  } finally {
    if (output) for (const tensor of Object.values(output)) tensor.dispose();
    if (canvas) canvas.width = canvas.height = 0;
    core?.highres_release();
  }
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
