import { InferenceSession, Tensor } from 'onnxruntime-web';
import { inferenceWeights } from '../local-typeset/inference-weights.js';
import { requireOffscreen2d } from '../types/dom.js';
import { type DrawMask, type OcrEvidenceRead, type ProgressCallback, type RawBox } from '../types/domain.js';

// Baberu OCR v1.2 by genshiai-daichi (Apache-2.0).
const MODEL = 'https://huggingface.co/genshiai-daichi/baberu-ocr/resolve/b9868433dbda3ed9ba1357d008599ff4ada873d5/';
const FILES = ['vision_int4.onnx', 'decoder_prefill_int8.onnx', 'decoder_step_int8.onnx'] as const;
const CACHE_NAMES = ['k', 'v'].flatMap(kind => Array.from({ length: 6 }, (_, i) => kind + i));
const SIDE = 224;
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

interface SceneReader {
  vocab: string[];
  vision: InferenceSession;
  prefill: InferenceSession;
  step: InferenceSession;
}

let loading: Promise<SceneReader> | undefined;

async function loadSceneReader(): Promise<SceneReader> {
  const sessions: InferenceSession[] = [];
  try {
    const [vocabBytes, ...weights] = await Promise.all([
      inferenceWeights(MODEL + 'tokenizer/vocab.json'),
      ...FILES.map(file => inferenceWeights(MODEL + 'onnx/' + file)),
    ]);
    const vocab = JSON.parse(new TextDecoder().decode(vocabBytes)) as unknown;
    if (!Array.isArray(vocab) || vocab.length !== 14626) {
      throw new Error('Từ điển OCR chữ cảnh không hợp lệ.');
    }
    for (const bytes of weights) {
      sessions.push(await InferenceSession.create(bytes, { executionProviders: ['wasm'] }));
    }
    const [vision, prefill, step] = sessions;
    return { vocab: vocab as string[], vision, prefill, step };
  } catch (error) {
    await Promise.allSettled(sessions.map(session => session.release()));
    throw error;
  }
}

function imageInput(
  image: OffscreenCanvas,
  box: RawBox,
  margin: number,
  drawMask?: DrawMask,
  inverse = false,
): Tensor {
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
  const area = SIDE * SIDE;
  const channels = new Float32Array(3 * area);
  for (let c = 0; c < 3; c++) {
    for (let i = 0; i < area; i++) {
      const value = data[4 * i + c] / 255;
      const onPaper = alpha
        ? 1 - (inverse ? value : 1 - value) * (alpha[4 * i + 3] / 255)
        : inverse
          ? 1 - value
          : value;
      channels[c * area + i] = (onPaper - MEAN[c]) / STD[c];
    }
  }
  return new Tensor('float32', channels, [1, 3, SIDE, SIDE]);
}

const ids = (value: number): Tensor => new Tensor('int64', [BigInt(value)], [1, 1]);
const dispose = (outputs?: InferenceSession.OnnxValueMapType): void => {
  if (outputs) Object.values(outputs).forEach(tensor => tensor.dispose());
};

function bestToken(
  tensor: Tensor,
  used: Set<number>,
  previous: number,
  repeated: number,
  vocab: ReadonlyArray<string>,
): { best: number; logConfidence: number } {
  const width = vocab.length + 4;
  const data = tensor.data as Float32Array;
  const raw = data.subarray(data.length - width);
  const symbol = vocab[previous - 4];
  const cap = symbol && /^[\p{L}\p{N}]$/u.test(symbol) && symbol !== 'ー' ? 12 : 16;
  let best = 2;
  let score = raw[2];
  for (let i = 4; i < width; i++) {
    if (i === previous && repeated >= cap) continue;
    const value = used.has(i) ? (raw[i] < 0 ? raw[i] * 1.2 : raw[i] / 1.2) : raw[i];
    if (value > score) {
      best = i;
      score = value;
    }
  }
  let total = 0;
  for (const logit of raw) total += Math.exp(logit - raw[best]);
  return { best, logConfidence: -Math.log(total) };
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
  const { vocab, vision, prefill, step } = await loading;
  const pixels = imageInput(image, box, margin, drawMask, inverse);
  const bos = ids(1);
  let encoded: InferenceSession.OnnxValueMapType | undefined;
  let outputs: InferenceSession.OnnxValueMapType | undefined;
  try {
    encoded = await vision.run({ pixel_values: pixels });
    const { vision_embeds: embeds } = encoded;
    outputs = await prefill.run({ vision_embeds: embeds, input_ids: bos });
    const used = new Set<number>();
    const text: string[] = [];
    let logConfidence = 0, previous = 0, repeated = 0;
    for (let position = embeds.dims[1] + 1; text.length < 96; position++) {
      const { best, logConfidence: tokenConfidence } = bestToken(
        outputs.logits,
        used,
        previous,
        repeated,
        vocab,
      );
      if (best === 2) break;
      logConfidence += tokenConfidence;
      text.push(vocab[best - 4]);
      used.add(best);
      repeated = best === previous ? repeated + 1 : 1;
      previous = best;
      if (text.length === 96) break;
      const token = ids(best), offset = ids(position);
      try {
        const feed: Record<string, Tensor> = { input_ids: token, position_ids: offset };
        for (const name of CACHE_NAMES) feed['past_' + name] = outputs['present_' + name];
        const next = await step.run(feed);
        dispose(outputs);
        outputs = next;
      } finally {
        token.dispose();
        offset.dispose();
      }
    }
    return { text: text.join(''), confidence: text.length ? Math.exp(logConfidence / text.length) : 0 };
  } finally {
    pixels.dispose();
    bos.dispose();
    dispose(encoded);
    dispose(outputs);
  }
}
