import {
  AutoModel,
  AutoProcessor,
  AutoTokenizer,
  type PreTrainedModel,
  type PreTrainedTokenizer,
  type Processor,
  RawImage,
  Tensor,
  env,
} from '@huggingface/transformers';
import { isolatedSceneInk } from '../local-typeset/automatic-mask.js';
import { pixelBox } from '../local-typeset/geometry.js';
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
import { wasmF32 } from '../types/wasm.js';
import {
  cleanOcrText,
  darkenLightInk,
  effectFitsOcr,
  effectOnSquare,
  inkOnPaper,
  maskedOcrMargin,
  ocrCropLayout,
  outlinedOcrCrop,
  plainOcrPadding,
  type OcrCropLayout,
  type OcrPixels,
} from './ocr-crops.js';
import { whiteCanvas } from './ocr-image.js';
import { pinnedFetch } from './pinned-fetch.js';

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
  env.fetch = pinnedFetch(OCR, OCR_REVISION, env.cacheKey);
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
  let looped = 0;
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
    wasmF32(core, core.ocr_token_input(tokens.length), tokens.length).set(tokens.map(Number));
    const kept = core.ocr_before_loop();
    if (kept < tokens.length) {
      looped = tokens.length - kept;
      break;
    }
  }
  const read = tokens.slice(0, tokens.length - looped).map(Number);
  const text = cleanOcrText(activeOcr.tokenizer.decode(read, { skip_special_tokens: true }));
  if (!withConfidence) return text;
  return { text, confidence: tokens.length > 1 ? Math.exp(logConfidence / (tokens.length - 1)) : 0 };
}

const rawImage = ({ data, width, height }: OcrPixels): RawImage => new RawImage(data, width, height, 4);

/** Draws part of the page on white paper, leaving a border around it. */
function drawCrop(
  canvas: OffscreenCanvas,
  image: OffscreenCanvas,
  { left, top, sourceWidth, sourceHeight, width, height, padX, padY }: Omit<OcrCropLayout, 'lightInk'>,
): OcrPixels {
  const context = whiteCanvas(canvas, width + 2 * padX, height + 2 * padY);
  context.drawImage(image, left, top, sourceWidth, sourceHeight, padX, padY, width, height);
  return context.getImageData(0, 0, canvas.width, canvas.height);
}

function cleanupCrop(image: OffscreenCanvas, source: NormalizedBox, view: number): RawImage | null {
  const layout = ocrCropLayout(pixelBox(source, image.width, image.height), view);
  if (!layout) return null;
  const crop = drawCrop(new OffscreenCanvas(1, 1), image, layout);
  return rawImage(layout.lightInk ? darkenLightInk(crop, layout.padX, layout.padY) : crop);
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
  return rawImage(outlinedOcrCrop(
    original.getImageData(left, top, width, height).data,
    mask.getImageData(0, 0, width, height).data,
    width,
    height,
  ));
}

export async function readCleanupRegion(
  image: OffscreenCanvas,
  source: NormalizedBox,
  progress: ProgressCallback,
  view = 0,
): Promise<OcrEvidenceRead> {
  await editorCore();
  const crop = view === 3 ? await outlinedCleanupCrop(image, source) : cleanupCrop(image, source, view);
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
  await editorCore();
  const margin = maskedOcrMargin(w, h);
  if (!margin) return { text: '', confidence: 0 };
  const mask = requireOffscreen2d(new OffscreenCanvas(w, h), { willReadFrequently: true });
  mask.translate(-left, -top);
  drawMask(mask);
  const selected = mask.getImageData(0, 0, w, h).data;
  const source = requireOffscreen2d(image).getImageData(left, top, w, h).data;
  const crop = inkOnPaper(source, selected, w, h, margin, lightInk);
  if (!ocr) {
    progress('Đang tải MangaOCR để xác nhận chữ Nhật…');
    ocr = await loadOCR();
  }
  return recognizeCrop(rawImage(crop), true);
}

function isolatedSoundEffect(image: OffscreenCanvas, source: NormalizedBox): RawImage | null {
  const box = pixelBox(source, image.width, image.height, 4);
  if (!effectFitsOcr(box.right - box.left, box.bottom - box.top)) return null;
  const { pixels, bounds } = sampleAround(requireOffscreen2d(image), box);
  const square = effectOnSquare(pixels, bounds);
  return square && rawImage(square);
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
  await editorCore();
  const crop = new OffscreenCanvas(1, 1);
  const texts: string[] = [];
  for (const [index, { source, kind }] of regions.entries()) {
    progress(`Đang đọc vùng chữ ${index + 1}/${regions.length}…`);
    if (kind === 'free_text') {
      const isolated = isolatedSoundEffect(image, source);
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
    const padding = plainOcrPadding(w, h);
    if (!padding) {
      texts.push('');
      continue;
    }
    const pixels = rawImage(drawCrop(crop, image, {
      left, top, sourceWidth: w, sourceHeight: h, width: w, height: h, padX: padding, padY: padding,
    }));
    texts.push(await recognizeCrop(pixels));
  }
  return texts;
}
