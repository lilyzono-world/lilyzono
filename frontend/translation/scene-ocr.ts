import { InferenceSession, Tensor } from 'onnxruntime-web';
import { inferenceWeights } from '../local-typeset/inference-weights.js';
import { editorCore, requireEditorCore } from '../local-typeset/wasm.js';
import { requireOffscreen2d } from '../types/dom.js';
import { type DrawMask, type OcrEvidenceRead, type ProgressCallback, type RawBox } from '../types/domain.js';
import { wasmF32, wasmU8 } from '../types/wasm.js';

// Baberu OCR v1.2 by genshiai-daichi (Apache-2.0).
const MODEL = 'https://huggingface.co/genshiai-daichi/baberu-ocr/resolve/b9868433dbda3ed9ba1357d008599ff4ada873d5/';
const FILES = ['vision_int4.onnx', 'decoder_prefill_int8.onnx', 'decoder_step_int8.onnx'] as const;
const CACHE_NAMES = ['k', 'v'].flatMap(kind => Array.from({ length: 6 }, (_, i) => kind + i));
/** The token that ends a text. */
const END = 2;

// The model's input and the choice of tokens are in crates/pipeline
// (ocr::scene). This file draws the crop, runs the model and works out the
// confidence.

interface SceneReader {
  vision: InferenceSession;
  prefill: InferenceSession;
  step: InferenceSession;
}

let loading: Promise<SceneReader> | undefined;

/** Keeps the model's vocabulary, a JSON array, for {@link nextToken}. */
export function loadSceneVocabulary(bytes: Uint8Array): void {
  const core = requireEditorCore();
  wasmU8(core, core.ocr_text_input(bytes.length), bytes.length).set(bytes);
  if (!core.scene_ocr_vocabulary()) throw new Error('Từ điển OCR chữ cảnh không hợp lệ.');
}

async function loadSceneReader(): Promise<SceneReader> {
  const sessions: InferenceSession[] = [];
  try {
    const [vocabBytes, ...weights] = await Promise.all([
      inferenceWeights(MODEL + 'tokenizer/vocab.json'),
      ...FILES.map(file => inferenceWeights(MODEL + 'onnx/' + file)),
    ]);
    await editorCore();
    loadSceneVocabulary(new Uint8Array(vocabBytes));
    for (const bytes of weights) {
      sessions.push(await InferenceSession.create(bytes, { executionProviders: ['wasm'] }));
    }
    const [vision, prefill, step] = sessions;
    return { vision, prefill, step };
  } catch (error) {
    await Promise.allSettled(sessions.map(session => session.release()));
    throw error;
  }
}

export function sceneInput(
  image: OffscreenCanvas,
  box: RawBox,
  margin: number,
  drawMask?: DrawMask,
  inverse = false,
): Tensor {
  const core = requireEditorCore();
  const SIDE = core.scene_ocr_side();
  const { left, top, right, bottom } = box;
  const context = requireOffscreen2d(new OffscreenCanvas(SIDE, SIDE), { willReadFrequently: true });
  context.fillStyle = '#fff';
  context.fillRect(0, 0, SIDE, SIDE);
  context.imageSmoothingQuality = 'high';
  const span = SIDE - 2 * margin;
  context.drawImage(image, left, top, right - left, bottom - top, margin, margin, span, span);
  const { data } = context.getImageData(0, 0, SIDE, SIDE);
  let alpha: Uint8ClampedArray | undefined;
  if (drawMask) {
    const mask = requireOffscreen2d(new OffscreenCanvas(SIDE, SIDE), { willReadFrequently: true });
    mask.translate(margin, margin);
    mask.scale(span / (right - left), span / (bottom - top));
    mask.translate(-left, -top);
    drawMask(mask);
    alpha = mask.getImageData(0, 0, SIDE, SIDE).data;
  }
  // Drawing the mask may use the core's buffers, so they are filled after it.
  wasmU8(core, core.prepare_rgba(SIDE * SIDE), data.length).set(data);
  if (alpha) wasmU8(core, core.prepare_image_mask(SIDE * SIDE), alpha.length).set(alpha);
  const ptr = core.scene_ocr_input(Boolean(alpha), inverse);
  if (!ptr) throw new Error('Kích thước ảnh và mask không khớp.');
  return new Tensor('float32', wasmF32(core, ptr, 3 * SIDE * SIDE).slice(), [1, 3, SIDE, SIDE]);
}

const ids = (value: number): Tensor => new Tensor('int64', [BigInt(value)], [1, 1]);
const dispose = (outputs?: InferenceSession.OnnxValueMapType): void => {
  if (outputs) Object.values(outputs).forEach(tensor => tensor.dispose());
};

/** Adds the next token to a text started with scene_ocr_start; {@link END} when the text is complete. */
export function nextToken(text: number, logits: Float32Array): { token: number; logConfidence: number } {
  const core = requireEditorCore();
  wasmF32(core, core.ocr_token_input(logits.length), logits.length).set(logits);
  const token = core.scene_ocr_next(text);
  if (token < 0) throw new Error('Kết quả OCR chữ cảnh không hợp lệ.');
  let total = 0;
  for (const logit of logits) total += Math.exp(logit - logits[token]);
  return { token, logConfidence: -Math.log(total) };
}

/** Ends a text and returns it. */
export function finishSceneText(text: number): string {
  const core = requireEditorCore();
  const length = core.scene_ocr_finish(text);
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(wasmU8(core, core.ocr_text_output(), length));
}

export async function readSceneText(
  image: OffscreenCanvas,
  box: RawBox,
  progress: ProgressCallback,
  margin = 0,
  drawMask?: DrawMask,
  inverse = false,
): Promise<OcrEvidenceRead> {
  if (!loading) {
    progress('Đang tải OCR chuyên đọc SFX và chữ trên hình (~122 MB lần đầu)…');
    loading = loadSceneReader().catch(error => {
      loading = undefined;
      throw error;
    });
  }
  const { vision, prefill, step } = await loading;
  const pixels = sceneInput(image, box, margin, drawMask, inverse);
  const bos = ids(1);
  const reading = requireEditorCore().scene_ocr_start();
  let text: string | undefined;
  let encoded: InferenceSession.OnnxValueMapType | undefined;
  let outputs: InferenceSession.OnnxValueMapType | undefined;
  try {
    encoded = await vision.run({ pixel_values: pixels });
    const { vision_embeds: embeds } = encoded;
    outputs = await prefill.run({ vision_embeds: embeds, input_ids: bos });
    let length = 0, logConfidence = 0;
    for (let position = embeds.dims[1] + 1; length < 96; position++) {
      const { dims, data } = outputs.logits;
      const logits = (data as Float32Array).subarray(data.length - dims[dims.length - 1]);
      const next = nextToken(reading, logits);
      if (next.token === END) break;
      logConfidence += next.logConfidence;
      length++;
      if (length === 96) break;
      const token = ids(next.token), offset = ids(position);
      try {
        const feed: Record<string, Tensor> = { input_ids: token, position_ids: offset };
        for (const name of CACHE_NAMES) feed['past_' + name] = outputs['present_' + name];
        const following = await step.run(feed);
        dispose(outputs);
        outputs = following;
      } finally {
        token.dispose();
        offset.dispose();
      }
    }
    text = finishSceneText(reading);
    return { text, confidence: length ? Math.exp(logConfidence / length) : 0 };
  } finally {
    if (text === undefined) finishSceneText(reading);
    pixels.dispose();
    bos.dispose();
    dispose(encoded);
    dispose(outputs);
  }
}
