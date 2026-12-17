import {
  AutoModel,
  AutoProcessor,
  AutoTokenizer,
  type PreTrainedModel,
  type PreTrainedTokenizer,
  type Processor,
  RawImage,
  Tensor,
} from '@huggingface/transformers';
import { isolatedSceneInk } from '../local-typeset/automatic-mask.js';
import { pixelBox } from '../local-typeset/geometry.js';
import { uploadPixels } from '../local-typeset/imaging.js';
import { sampleAround } from '../local-typeset/paper-sample.js';
import { editorCore } from '../local-typeset/wasm.js';
import { requireOffscreen2d } from '../types/dom.js';
import {
  type DetectedLayoutEntry,
  type DrawMask,
  type NormalizedBox,
  type OcrEvidenceRead,
  type PixelBox,
  type ProgressCallback,
} from '../types/domain.js';
import { wasmF32, wasmU8 } from '../types/wasm.js';
import { whiteCanvas } from './ocr-image.js';

const OCR = 'kimchireader/manga-ocr-onnx-q8';
const OCR_REVISION = '8e15f1319f1ed70b9560a39f42340dd19ee49f92';
export const JAPANESE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

interface OnnxSessionLike {
  run(feeds: Record<string, unknown>): Promise<Record<string, { dims: readonly number[]; data: Float32Array; ort_tensor?: unknown }>>;
}

interface OcrPipeline {
  processor: Processor;
  tokenizer: PreTrainedTokenizer;
  encoder: OnnxSessionLike;
  decoder: OnnxSessionLike;
}

let ocr: OcrPipeline | undefined;

async function loadOCR(): Promise<OcrPipeline> {
  const files = { revision: OCR_REVISION };
  const [processor, tokenizer, model] = await Promise.all([
    AutoProcessor.from_pretrained(OCR, files),
    AutoTokenizer.from_pretrained(OCR, files),
    AutoModel.from_pretrained(OCR, { ...files, device: 'wasm', dtype: 'q8' }),
  ]);
  const sessions = (model as PreTrainedModel & { sessions: { model: OnnxSessionLike; decoder_model_merged: OnnxSessionLike } }).sessions;
  return { processor, tokenizer, encoder: sessions.model, decoder: sessions.decoder_model_merged };
}

async function recognizeCrop(image: RawImage, withConfidence: true): Promise<OcrEvidenceRead>;
async function recognizeCrop(image: RawImage, withConfidence?: false): Promise<string>;
async function recognizeCrop(
  image: RawImage,
  withConfidence = false,
): Promise<string | OcrEvidenceRead> {
  const activeOcr = ocr!;
  const { pixel_values: pixels } = (await activeOcr.processor(image.grayscale().rgb())) as {
    pixel_values: Tensor & { ort_tensor?: unknown };
  };
  const { last_hidden_state: encoded } = await activeOcr.encoder.run({ pixel_values: pixels.ort_tensor });
  // The exported decoder expects the entire token prefix on each step.
  const core = await editorCore();
  const tokens = [BigInt(2)];
  let logConfidence = 0;
  while (tokens.length < 192) {
    const ids = new Tensor('int64', tokens, [1, tokens.length]) as Tensor & { ort_tensor?: unknown };
    const { logits } = await activeOcr.decoder.run({
      input_ids: ids.ort_tensor,
      encoder_hidden_states: encoded,
    });
    const vocabSize = logits.dims[logits.dims.length - 1];
    const last = logits.data.subarray(logits.data.length - vocabSize);
    const ptr = core.ocr_token_input(vocabSize);
    wasmF32(core, ptr, vocabSize).set(last);
    const best = core.ocr_best_token();
    if (best === 3) break;
    if (withConfidence) {
      let total = 0;
      for (const value of last) total += Math.exp(value - last[best]);
      logConfidence -= Math.log(total);
    }
    tokens.push(BigInt(best));
  }
  const text = activeOcr.tokenizer
    .decode(tokens.map(Number), { skip_special_tokens: true })
    .replace(/\s+/gu, '')
    .replace(/^[、，]+/u, '');
  if (!withConfidence) return text;
  return { text, confidence: tokens.length > 1 ? Math.exp(logConfidence / (tokens.length - 1)) : 0 };
}

function cleanupCrop(
  image: OffscreenCanvas,
  source: NormalizedBox,
  scale: number,
  padding: number,
  lightInk = false,
  inset = 0,
): RawImage | null {
  const box = pixelBox(source, image.width, image.height);
  const { right, bottom } = box;
  const left = box.left + inset, top = box.top + inset;
  const w = right - left, h = bottom - top;
  if (Math.min(w, h) < 3) return null;
  const side = Math.max(w, h);
  const size = Math.min(512, Math.ceil(side * scale));
  const width = Math.max(1, Math.round((w / side) * size));
  const height = Math.max(1, Math.round((h / side) * size));
  const px = Math.max(2, Math.round(padding * width));
  const py = Math.max(2, Math.round(padding * height));
  const context = whiteCanvas(new OffscreenCanvas(1, 1), width + 2 * px, height + 2 * py);
  context.drawImage(image, left, top, w, h, px, py, width, height);
  if (lightInk) {
    const inverse = context.getImageData(px, py, width, height);
    for (let i = 0; i < inverse.data.length; i += 4) {
      const gray = (inverse.data[i] + inverse.data[i + 1] + inverse.data[i + 2]) / 3;
      inverse.data.fill(Math.max(0, Math.min(255, (215 - gray) * 4)), i, i + 3);
    }
    context.putImageData(inverse, px, py);
  }
  const { data, width: dw, height: dh } = context.getImageData(0, 0, context.canvas.width, context.canvas.height);
  return new RawImage(data, dw, dh, 4);
}

async function outlinedCleanupCrop(image: OffscreenCanvas, source: NormalizedBox): Promise<RawImage | null> {
  const box = pixelBox(source, image.width, image.height, 4);
  const { left, top, right, bottom } = box;
  const width = right - left, height = bottom - top;
  const original = requireOffscreen2d(image);
  const outline = await isolatedSceneInk(original, box, 'outlined');
  if (!outline) return null;
  const mask = requireOffscreen2d(new OffscreenCanvas(width, height), { willReadFrequently: true });
  mask.translate(-left, -top);
  outline(mask);
  const selected = mask.getImageData(0, 0, width, height).data;
  const pixels = original.getImageData(left, top, width, height).data;
  const margin = 4, w = width + 2 * margin, h = height + 2 * margin;
  const isolated = new Uint8ClampedArray(w * h * 4).fill(255);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (!selected[i + 3]) continue;
      const j = ((y + margin) * w + x + margin) * 4;
      isolated.set(pixels.subarray(i, i + 3), j);
    }
  }
  return new RawImage(isolated, w, h, 4);
}

export async function readCleanupRegion(
  image: OffscreenCanvas,
  source: NormalizedBox,
  progress: ProgressCallback,
  view = 0,
): Promise<OcrEvidenceRead> {
  const padding = [0.05, 0.18, 0.10, 0, 0.12, 0.12][view];
  const crop =
    view === 3
      ? await outlinedCleanupCrop(image, source)
      : cleanupCrop(image, source, view === 0 ? 1 : 1.65, padding, view >= 4, Number(view === 5));
  if (!crop) return { text: '', confidence: 0 };
  if (!ocr) {
    progress('Đang tải MangaOCR để xác nhận chữ Nhật…');
    ocr = await loadOCR();
  }
  return recognizeCrop(crop, true);
}

// OCR a text detector's pixels on paper instead of reading the surrounding art.
// White and black lettering need opposite polarity on a grayscale scan.
export async function readMaskedCleanupRegion(
  image: OffscreenCanvas,
  box: PixelBox,
  drawMask: DrawMask,
  progress: ProgressCallback,
  lightInk = false,
): Promise<OcrEvidenceRead> {
  const { left, top, right, bottom } = box;
  const w = right - left, h = bottom - top;
  if (Math.min(w, h) < 6 || w * h > 500_000) return { text: '', confidence: 0 };
  const margin = Math.max(4, Math.round(Math.min(w, h) * 0.12));
  const width = w + 2 * margin, height = h + 2 * margin;
  const mask = requireOffscreen2d(new OffscreenCanvas(w, h), { willReadFrequently: true });
  mask.translate(-left, -top);
  drawMask(mask);
  const selected = mask.getImageData(0, 0, w, h).data;
  const source = requireOffscreen2d(image).getImageData(left, top, w, h).data;
  const pixels = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const alpha = selected[i + 3] / 255;
      if (!alpha) continue;
      const gray = (source[i] + source[i + 1] + source[i + 2]) / 3;
      const ink = lightInk ? Math.max(0, (gray - 182) * 3.5) : 255 - gray;
      const j = ((y + margin) * width + x + margin) * 4;
      pixels.fill(255 - Math.min(255, ink) * alpha, j, j + 3);
    }
  }
  if (!ocr) {
    progress('Đang tải MangaOCR để xác nhận chữ Nhật…');
    ocr = await loadOCR();
  }
  return recognizeCrop(new RawImage(pixels, width, height, 4), true);
}

async function isolatedSoundEffect(image: OffscreenCanvas, source: NormalizedBox): Promise<RawImage | null> {
  const box = pixelBox(source, image.width, image.height, 4);
  const w = box.right - box.left;
  const h = box.bottom - box.top;
  if (w <= 0 || h <= 0 || w > 512 || h > 512) return null;
  const {
    pixels: { width, height, data },
    bounds,
  } = sampleAround(requireOffscreen2d(image), box);
  const core = await uploadPixels(data);
  const ptr = core.balloon_fill(width, height, ...bounds, false);
  if (!ptr) return null;
  const mask = wasmU8(core, ptr, data.length);
  for (let i = 0; i < data.length; i += 4) {
    if (!mask[i + 3]) data.fill(255, i, i + 4);
  }
  const side = Math.max(width, height);
  const square = new OffscreenCanvas(side, side);
  const context = whiteCanvas(square, side, side);
  context.putImageData(
    new ImageData(data, width, height),
    Math.floor((side - width) / 2),
    Math.floor((side - height) / 2),
  );
  return new RawImage(context.getImageData(0, 0, side, side).data, side, side, 4);
}

export async function recognizeRegions(
  image: OffscreenCanvas,
  regions: ReadonlyArray<DetectedLayoutEntry>,
  progress: ProgressCallback,
): Promise<string[]> {
  if (!regions.length) return [];
  if (!ocr) {
    progress('Đang tải MangaOCR dự phòng…');
    ocr = await loadOCR();
  }
  const crop = new OffscreenCanvas(1, 1);
  const texts: string[] = [];
  for (const [index, { source, kind }] of regions.entries()) {
    progress(`Đang đọc vùng chữ ${index + 1}/${regions.length}…`);
    if (kind === 'free_text') {
      const isolated = await isolatedSoundEffect(image, source);
      if (isolated) {
        const text = await recognizeCrop(isolated);
        if (JAPANESE.test(text)) {
          texts.push(text);
          continue;
        }
      }
    }
    const { left, top, right, bottom } = pixelBox(source, image.width, image.height);
    const w = right - left;
    const h = bottom - top;
    if (w < 1 || h < 1) {
      texts.push('');
      continue;
    }
    const padding = Math.max(2, Math.round(Math.min(w, h) * 0.08));
    const width = w + padding * 2;
    const height = h + padding * 2;
    const context = whiteCanvas(crop, width, height);
    context.drawImage(image, left, top, w, h, padding, padding, w, h);
    const pixels = new RawImage(context.getImageData(0, 0, width, height).data, width, height, 4);
    texts.push(await recognizeCrop(pixels));
  }
  return texts;
}
