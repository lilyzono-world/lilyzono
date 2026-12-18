import { InferenceSession, Tensor } from 'onnxruntime-web';
import { pixelBox } from '../local-typeset/geometry.js';
import { inferenceWeights } from '../local-typeset/inference-weights.js';
import { editorCore, requireEditorCore } from '../local-typeset/wasm.js';
import { requireOffscreen2d } from '../types/dom.js';
import {
  type DetectedLayoutEntry,
  type NormalizedBox,
  type ProgressCallback,
  type SourceLanguage,
} from '../types/domain.js';
import { wasmF32, wasmF64, wasmU32, wasmU8 } from '../types/wasm.js';

import {
  CJK_SCRIPT,
  HANGUL,
  hasSourceScript,
  KANA_SCRIPT,
} from './source-scripts.js';

export { CJK_SCRIPT, HANGUL, hasSourceScript, KANA_SCRIPT };

export const KO_REC_ONNX_URL =
  'https://huggingface.co/monkt/paddleocr-onnx/resolve/7b02d0a30a07ba2b92ad1ff5a8941ae2c633de65/languages/korean/rec.onnx';
export const KO_REC_DICT_URL =
  'https://huggingface.co/monkt/paddleocr-onnx/resolve/7b02d0a30a07ba2b92ad1ff5a8941ae2c633de65/languages/korean/dict.txt';

export const ZH_REC_ONNX_URL =
  'https://huggingface.co/deepghs/paddleocr/resolve/e7bd63d9c674c96bd4fdab435af0efb383919c18/rec/ch_PP-OCRv4_rec/model.onnx';
export const ZH_REC_DICT_URL =
  'https://huggingface.co/deepghs/paddleocr/resolve/e7bd63d9c674c96bd4fdab435af0efb383919c18/rec/ch_PP-OCRv4_rec/dict.txt';

export type CjkRecLang = 'ko' | 'zh';

interface PpOcrModel {
  session: InferenceSession;
  inputName: string;
  outputName: string;
}

const modelCache = new Map<CjkRecLang, Promise<PpOcrModel>>();

// Splitting a region into lines, the model's input and the decoding are in
// crates/pipeline (ocr::lines). This file draws the crops, runs the model and
// works out the confidence.

/** A line of text drawn on white paper, copied from the region in one or more parts. */
interface LineImage {
  width: number;
  height: number;
  /** Left, top, width and height in the region, then in the image. */
  draws: number[][];
}

/** Leaves bytes of UTF-8 for the core to read. */
function putText(bytes: Uint8Array): void {
  const core = requireEditorCore();
  wasmU8(core, core.ocr_text_input(bytes.length), bytes.length).set(bytes);
}

function putPixels(rgba: Uint8ClampedArray): void {
  const core = requireEditorCore();
  wasmU8(core, core.prepare_rgba(rgba.length / 4), rgba.length).set(rgba);
}

/** Keeps a model's dictionary, one character per line, for {@link decodeLine}. */
export function loadLineDictionary(bytes: Uint8Array, lang: CjkRecLang): number {
  putText(bytes);
  return requireEditorCore().ocr_line_dictionary(lang === 'ko');
}

async function getPpOcrModel(lang: CjkRecLang, progress?: ProgressCallback): Promise<PpOcrModel> {
  const cached = modelCache.get(lang);
  if (cached) return cached;

  const task = (async () => {
    progress?.(lang === 'ko' ? 'Đang tải bộ đọc chữ Hàn (PP-OCR)…' : 'Đang tải bộ đọc chữ Trung (PP-OCR)…');
    const onnxUrl = lang === 'ko' ? KO_REC_ONNX_URL : ZH_REC_ONNX_URL;
    const dictUrl = lang === 'ko' ? KO_REC_DICT_URL : ZH_REC_DICT_URL;
    const [onnxBytes, dictBytes] = await Promise.all([
      inferenceWeights(onnxUrl),
      inferenceWeights(dictUrl),
    ]);
    await editorCore();
    loadLineDictionary(new Uint8Array(dictBytes), lang);
    const session = await InferenceSession.create(new Uint8Array(onnxBytes), {
      executionProviders: ['wasm'],
    });
    return {
      session,
      inputName: session.inputNames[0] || 'x',
      outputName: session.outputNames[0] || 'fetch_name_0',
    };
  })().catch(error => {
    modelCache.delete(lang);
    throw error;
  });

  modelCache.set(lang, task);
  return task;
}

/** The text in the model's output, logits or probabilities, and the mean confidence of its characters. */
export function decodeLine(output: Float32Array, classes: number, lang: CjkRecLang): { text: string; confidence: number } {
  const core = requireEditorCore();
  wasmF32(core, core.ocr_token_input(output.length), output.length).set(output);
  const length = core.ocr_line_decode(lang === 'ko', classes);
  const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(wasmU8(core, core.ocr_text_output(), length));
  const count = core.ocr_line_kept_count();
  const kept = wasmU32(core, core.ocr_line_kept(), count * 2);
  let sum = 0;
  for (let i = 0; i < count; i++) {
    const offset = kept[i * 2] * classes;
    const best = output[offset + kept[i * 2 + 1]];
    if (best > 1.001 || best < 0) {
      let total = 0;
      for (let c = 0; c < classes; c++) total += Math.exp(output[offset + c] - best);
      sum += total > 0 ? 1 / total : 0;
    } else {
      sum += Math.min(1, best);
    }
  }
  return { text, confidence: count ? sum / count : 0 };
}

/** The lines of text in a region, in reading order. */
export function splitLines(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  lang: CjkRecLang,
): { lines: LineImage[]; invert: boolean } {
  const core = requireEditorCore();
  putPixels(rgba);
  const length = core.ocr_line_split(width, height, lang === 'ko');
  if (!length) throw new Error('Kích thước vùng chữ không khớp.');
  const values = wasmF64(core, core.ocr_line_images(), length);
  const lines: LineImage[] = [];
  for (let at = 1; at < length;) {
    const [lineWidth, lineHeight, count] = values.subarray(at, at + 3);
    at += 3;
    const draws = Array.from({ length: count }, (_, i) => Array.from(values.subarray(at + i * 8, at + i * 8 + 8)));
    at += count * 8;
    lines.push({ width: lineWidth, height: lineHeight, draws });
  }
  return { lines, invert: values[0] !== 0 };
}

/** The model's input for a line's image: 1 × 3 × height × width. */
export function lineInput(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  invert: boolean,
): { data: Float32Array<ArrayBuffer>; width: number; height: number } {
  const core = requireEditorCore();
  putPixels(rgba);
  const inputWidth = core.ocr_line_tensor(width, height, invert);
  if (!inputWidth) throw new Error('Kích thước dòng chữ không khớp.');
  const inputHeight = core.ocr_line_height();
  return {
    data: wasmF32(core, core.ocr_line_input(), 3 * inputHeight * inputWidth).slice(),
    width: inputWidth,
    height: inputHeight,
  };
}

function drawLine(page: OffscreenCanvas, originX: number, originY: number, { width, height, draws }: LineImage): ImageData {
  const context = requireOffscreen2d(new OffscreenCanvas(width, height), { willReadFrequently: true });
  context.fillStyle = '#fff';
  context.fillRect(0, 0, width, height);
  for (const [x, y, w, h, left, top, drawnWidth, drawnHeight] of draws) {
    context.drawImage(page, originX + x, originY + y, w, h, left, top, drawnWidth, drawnHeight);
  }
  return context.getImageData(0, 0, width, height);
}

/** Regions to read first when the language is unknown. */
function languageSample(regions: readonly DetectedLayoutEntry[]): DetectedLayoutEntry[] {
  const core = requireEditorCore();
  const ptr = core.ocr_sample_input(regions.length);
  const input = wasmF64(core, ptr, regions.length * 2);
  regions.forEach(({ kind, source }, i) => {
    input.set([kind === 'dialogue' ? 1 : 0, (source.right - source.left) * (source.bottom - source.top)], i * 2);
  });
  const count = core.ocr_language_sample();
  return Array.from(wasmF64(core, ptr, count), index => regions[index]);
}

function isKorean({ text, confidence }: { text: string; confidence: number }): boolean {
  putText(new TextEncoder().encode(text));
  return !!requireEditorCore().ocr_is_korean(confidence);
}

function cropRegionBox(
  pageCanvasEl: OffscreenCanvas,
  source: NormalizedBox,
): { x: number; y: number; width: number; height: number; rgba: Uint8ClampedArray } | null {
  const { left: x, top: y, right, bottom } = pixelBox(source, pageCanvasEl.width, pageCanvasEl.height, 2);
  const width = right - x;
  const height = bottom - y;
  if (width < 4 || height < 4) return null;
  const ctx = requireOffscreen2d(pageCanvasEl, { willReadFrequently: true });
  const img = ctx.getImageData(x, y, width, height);
  return { x, y, width, height, rgba: img.data };
}

async function recognizeSingleRegion(
  pageCanvasEl: OffscreenCanvas,
  region: DetectedLayoutEntry,
  model: PpOcrModel,
  lang: CjkRecLang,
): Promise<{ text: string; confidence: number }> {
  const cropped = cropRegionBox(pageCanvasEl, region.source);
  if (!cropped) return { text: '', confidence: 0 };

  await editorCore();
  const { lines, invert } = splitLines(cropped.rgba, cropped.width, cropped.height, lang);
  if (!lines.length) return { text: '', confidence: 0 };

  const lineTexts: string[] = [];
  let confSum = 0;
  let confCount = 0;

  for (const line of lines) {
    const pixels = drawLine(pageCanvasEl, cropped.x, cropped.y, line);
    const { data, width, height } = lineInput(pixels.data, pixels.width, pixels.height, invert);
    const inputTensor = new Tensor('float32', data, [1, 3, height, width]);
    try {
      const outputs = await model.session.run({ [model.inputName]: inputTensor });
      const outTensor = outputs[model.outputName];
      try {
        const [, steps, classes] = outTensor?.dims ?? [];
        if (!steps || !classes || outTensor.data.length !== steps * classes) {
          throw new Error('Kết quả OCR không hợp lệ. Hãy tải lại trang rồi thử lại.');
        }
        const decoded = decodeLine(outTensor.data as Float32Array, classes, lang);
        if (decoded.text) {
          lineTexts.push(decoded.text);
          confSum += decoded.confidence;
          confCount++;
        }
      } finally {
        outTensor?.dispose?.();
      }
    } finally {
      inputTensor.dispose?.();
    }
  }

  const joined = lang === 'ko' ? lineTexts.join(' ').trim() : lineTexts.join('').trim();
  const confidence = confCount > 0 ? confSum / confCount : 0;
  return { text: joined, confidence };
}

/** Recognize text inside detected regions for Korean ('ko'), Chinese ('zh'), or 'auto'. */
export async function recognizeCjkRegions(
  image: OffscreenCanvas,
  regions: readonly DetectedLayoutEntry[],
  sourceLang: 'ko' | 'zh' | 'auto',
  progress: ProgressCallback,
  fallbackJa?: (
    image: OffscreenCanvas,
    regions: DetectedLayoutEntry[],
    progress: ProgressCallback,
  ) => Promise<string[]>,
): Promise<string[]> {
  if (!regions.length) return [];

  let resolved: SourceLanguage = sourceLang;
  if (sourceLang === 'auto') {
    await editorCore();
    const sample = languageSample(regions);
    progress('Đang tự động nhận diện ngôn ngữ trang…');
    const koModel = await getPpOcrModel('ko', progress);
    let korean = false;
    for (const region of sample) {
      if (isKorean(await recognizeSingleRegion(image, region, koModel, 'ko'))) korean = true;
    }

    if (korean) {
      resolved = 'ko';
    } else if (fallbackJa) {
      const jaTexts = await fallbackJa(image, sample, () => {});
      if (jaTexts.some(t => KANA_SCRIPT.test(t))) {
        const allJa = await fallbackJa(image, [...regions], progress);
        return allJa.map(text => (hasSourceScript(text, 'ja') ? text : ''));
      }
      resolved = 'zh';
    } else {
      resolved = 'zh';
    }
  }

  const cjkLang: CjkRecLang = resolved === 'ko' ? 'ko' : 'zh';
  const model = await getPpOcrModel(cjkLang, progress);
  const label = cjkLang === 'ko' ? 'Đang đọc chữ Hàn' : 'Đang đọc chữ Trung';
  const results: string[] = new Array(regions.length);

  for (let i = 0; i < regions.length; i++) {
    progress(`${label} vùng ${i + 1}/${regions.length}…`);
    const { text } = await recognizeSingleRegion(image, regions[i], model, cjkLang);
    results[i] = hasSourceScript(text, cjkLang) ? text : '';
  }

  return results;
}
