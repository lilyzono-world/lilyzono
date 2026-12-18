import { InferenceSession, Tensor } from 'onnxruntime-web';
import { pixelBox } from '../local-typeset/geometry.js';
import { inferenceWeights } from '../local-typeset/inference-weights.js';
import { editorCore, pageJson, requireEditorCore } from '../local-typeset/wasm.js';
import { requireOffscreen2d } from '../types/dom.js';
import {
  type DetectedLayoutEntry,
  type NormalizedBox,
  type ProgressCallback,
  type SourceLanguage,
} from '../types/domain.js';
import { wasmF32, wasmMemory, wasmU8 } from '../types/wasm.js';
import { TranslationJsonOp } from '../types/wasm-translation.js';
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

export interface SplitTextBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
  verticalChars?: SplitTextBox[];
}

interface PpOcrModel {
  session: InferenceSession;
  dict: string[];
  inputName: string;
  outputName: string;
}

const modelCache = new Map<CjkRecLang, Promise<PpOcrModel>>();
const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();
let cachedDictRef: readonly string[] | undefined;
let cachedDictLen = -1;

/** Parse UTF-8 PP-OCR character dictionary while preserving exact 1-based line alignment. */
export function parsePpOcrDict(raw: string): string[] {
  return (
    pageJson(requireEditorCore(), TranslationJsonOp.OCR_HELPERS, {
      kind: 'parse_dict',
      raw,
    }).dict ?? []
  );
}

async function getPpOcrModel(lang: CjkRecLang, progress?: ProgressCallback): Promise<PpOcrModel> {
  const cached = modelCache.get(lang);
  if (cached) return cached;

  const task = (async () => {
    await editorCore();
    progress?.(lang === 'ko' ? 'Đang tải bộ đọc chữ Hàn (PP-OCR)…' : 'Đang tải bộ đọc chữ Trung (PP-OCR)…');
    const onnxUrl = lang === 'ko' ? KO_REC_ONNX_URL : ZH_REC_ONNX_URL;
    const dictUrl = lang === 'ko' ? KO_REC_DICT_URL : ZH_REC_DICT_URL;
    const [onnxBytes, dictBytes] = await Promise.all([
      inferenceWeights(onnxUrl),
      inferenceWeights(dictUrl),
    ]);
    const dict = parsePpOcrDict(new TextDecoder('utf-8').decode(dictBytes));
    const session = await InferenceSession.create(new Uint8Array(onnxBytes), {
      executionProviders: ['wasm'],
    });
    return {
      session,
      dict,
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

/** Greedy CTC decode for PP-OCR logits or post-softmax outputs. */
export function decodePpOcrCtc(
  outputData: Float32Array,
  timeSteps: number,
  numClasses: number,
  dict: readonly string[],
): { text: string; confidence: number } {
  const core = requireEditorCore();
  if (dict !== cachedDictRef || dict.length !== cachedDictLen) {
    const dictBytes = utf8Encoder.encode(dict.join('\0'));
    const dictPtr = core.ocr_dict_input(dictBytes.length);
    wasmU8(core, dictPtr, dictBytes.length).set(dictBytes);
    cachedDictRef = dict;
    cachedDictLen = dict.length;
  }
  const f32Ptr = core.ocr_f32_input(outputData.length);
  wasmF32(core, f32Ptr, outputData.length).set(outputData);
  const textLen = core.ocr_cjk_ctc_decode(timeSteps, numClasses);
  const text = textLen ? utf8Decoder.decode(wasmU8(core, core.ocr_u8_output_ptr(), textLen)) : '';
  return { text, confidence: core.ocr_last_confidence() };
}

/**
 * Split a speech-bubble RGBA crop into individual text lines for PP-OCRv4/v5.
 * Handles horizontal Manhwa/Manhua multi-line text (without breaking Korean intra-syllable
 * vowel gaps) as well as Right-to-Left vertical Chinese columns inside tall bubbles.
 */
export function splitBubbleTextLines(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  lang: CjkRecLang,
): { lines: SplitTextBox[]; invertToDarkOnWhite: boolean } {
  const core = requireEditorCore();
  if (width < 4 || height < 4) return { lines: [], invertToDarkOnWhite: false };
  const inPtr = core.ocr_rgba_input(rgba.length);
  wasmU8(core, inPtr, rgba.length).set(rgba);
  const lineCount = core.ocr_cjk_split_lines(width, height, lang === 'zh');
  const invertToDarkOnWhite = Boolean(core.ocr_cjk_invert_flag());
  const flatLen = core.ocr_i32_output_len();
  const flat = new Int32Array(wasmMemory(core), core.ocr_i32_output_ptr(), flatLen);
  const lines: SplitTextBox[] = [];
  let pos = 0;
  for (let i = 0; i < lineCount; i++) {
    const box: SplitTextBox = {
      left: flat[pos++],
      top: flat[pos++],
      right: flat[pos++],
      bottom: flat[pos++],
    };
    const vcCount = flat[pos++];
    if (vcCount > 0) {
      box.verticalChars = [];
      for (let k = 0; k < vcCount; k++) {
        box.verticalChars.push({
          left: flat[pos++],
          top: flat[pos++],
          right: flat[pos++],
          bottom: flat[pos++],
        });
      }
    }
    lines.push(box);
  }
  return { lines, invertToDarkOnWhite };
}

/** Resize an RGBA line image to height=48 and pack BGR float32 tensor [1, 3, 48, W]. */
export function buildPpOcrLineTensor(
  rgba: Uint8ClampedArray,
  srcWidth: number,
  srcHeight: number,
  invertToDarkOnWhite: boolean,
): { data: Float32Array; tensorWidth: number } {
  const core = requireEditorCore();
  const inPtr = core.ocr_rgba_input(rgba.length);
  wasmU8(core, inPtr, rgba.length).set(rgba);
  const tensorWidth = core.ocr_cjk_build_tensor(srcWidth, srcHeight, invertToDarkOnWhite);
  const data = wasmF32(core, core.ocr_f32_output_ptr(), 3 * 48 * tensorWidth).slice();
  return { data, tensorWidth };
}

function cropLinePixels(
  pageCanvasEl: OffscreenCanvas,
  regionOriginX: number,
  regionOriginY: number,
  line: SplitTextBox,
): { rgba: Uint8ClampedArray; width: number; height: number } | null {
  if (line.verticalChars?.length) {
    const H = 48;
    const gap = 4;
    const charWidths = line.verticalChars.map(c =>
      Math.max(12, Math.round(((c.right - c.left) / Math.max(1, c.bottom - c.top)) * (H - 8))),
    );
    const totalW = charWidths.reduce((s, w) => s + w + gap, gap);
    const strip = new OffscreenCanvas(Math.min(960, totalW), H);
    const ctx = requireOffscreen2d(strip, { willReadFrequently: true });
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, strip.width, strip.height);
    let cursorX = gap;
    line.verticalChars.forEach((ch, idx) => {
      const cw = charWidths[idx];
      if (cursorX + cw > strip.width) return;
      ctx.drawImage(
        pageCanvasEl,
        regionOriginX + ch.left,
        regionOriginY + ch.top,
        Math.max(1, ch.right - ch.left),
        Math.max(1, ch.bottom - ch.top),
        cursorX,
        4,
        cw,
        H - 8,
      );
      cursorX += cw + gap;
    });
    const img = ctx.getImageData(0, 0, strip.width, strip.height);
    return { rgba: img.data, width: strip.width, height: strip.height };
  }

  const w = Math.max(1, line.right - line.left);
  const h = Math.max(1, line.bottom - line.top);
  const crop = new OffscreenCanvas(w, h);
  const ctx = requireOffscreen2d(crop, { willReadFrequently: true });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(
    pageCanvasEl,
    regionOriginX + line.left,
    regionOriginY + line.top,
    w,
    h,
    0,
    0,
    w,
    h,
  );
  const img = ctx.getImageData(0, 0, w, h);
  return { rgba: img.data, width: w, height: h };
}

function cropRegionBox(
  pageCanvasEl: OffscreenCanvas,
  source: NormalizedBox,
): { x: number; y: number; width: number; height: number; rgba: Uint8ClampedArray } | null {
  const box = pixelBox(source, pageCanvasEl.width, pageCanvasEl.height);
  const pad = 2;
  const x = Math.max(0, box.left - pad);
  const y = Math.max(0, box.top - pad);
  const right = Math.min(pageCanvasEl.width, box.right + pad);
  const bottom = Math.min(pageCanvasEl.height, box.bottom + pad);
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

  const { lines, invertToDarkOnWhite } = splitBubbleTextLines(
    cropped.rgba,
    cropped.width,
    cropped.height,
    lang,
  );
  if (!lines.length) return { text: '', confidence: 0 };

  const lineTexts: string[] = [];
  let confSum = 0;
  let confCount = 0;

  for (const line of lines) {
    const pixels = cropLinePixels(pageCanvasEl, cropped.x, cropped.y, line);
    if (!pixels) continue;
    const { data, tensorWidth } = buildPpOcrLineTensor(
      pixels.rgba,
      pixels.width,
      pixels.height,
      invertToDarkOnWhite,
    );
    const inputTensor = new Tensor('float32', data, [1, 3, 48, tensorWidth]);
    try {
      const outputs = await model.session.run({ [model.inputName]: inputTensor });
      const outTensor = outputs[model.outputName];
      if (!outTensor) continue;
      try {
        const dims = outTensor.dims;
        const timeSteps = dims[1] ?? 0;
        const numClasses = dims[2] ?? 0;
        if (!timeSteps || !numClasses) continue;
        const decoded = decodePpOcrCtc(
          outTensor.data as Float32Array,
          timeSteps,
          numClasses,
          model.dict,
        );
        if (decoded.text) {
          lineTexts.push(decoded.text);
          confSum += decoded.confidence;
          confCount++;
        }
      } finally {
        outTensor.dispose?.();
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
  const core = await editorCore();

  let resolved: SourceLanguage = sourceLang;
  if (sourceLang === 'auto') {
    const sampleIndices =
      pageJson(core, TranslationJsonOp.OCR_HELPERS, {
        kind: 'cjk_auto_sample',
        regions: regions.map(r => ({
          dialogue: r.kind === 'dialogue',
          area: (r.source.right - r.source.left) * (r.source.bottom - r.source.top),
        })),
      }).indices ?? [];
    const sample = sampleIndices.map(i => regions[i]);

    progress('Đang tự động nhận diện ngôn ngữ trang…');
    const koModel = await getPpOcrModel('ko', progress);
    let hangulCount = 0;
    let koHighConf = false;
    for (const region of sample) {
      const read = await recognizeSingleRegion(image, region, koModel, 'ko');
      const matches = read.text.match(/[\uac00-\ud7a3]/gu);
      if (matches) hangulCount += matches.length;
      if (matches && matches.length >= 2 && read.confidence >= 0.76) {
        koHighConf = true;
      }
    }

    if (hangulCount >= 2 && koHighConf) {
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
