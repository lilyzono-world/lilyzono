import { InferenceSession, Tensor } from 'onnxruntime-web';
import { pixelBox } from '../local-typeset/geometry.js';
import { inferenceWeights } from '../local-typeset/inference-weights.js';
import { requireOffscreen2d } from '../types/dom.js';
import {
  type DetectedLayoutEntry,
  type NormalizedBox,
  type ProgressCallback,
  type SourceLanguage,
} from '../types/domain.js';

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

/** Parse UTF-8 PP-OCR character dictionary while preserving exact 1-based line alignment. */
export function parsePpOcrDict(raw: string): string[] {
  return raw.replace(/\r?\n$/u, '').split(/\r?\n/u);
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
  let prev = 0;
  let raw = '';
  let confSum = 0;
  let confCount = 0;

  for (let step = 0; step < timeSteps; step++) {
    const offset = step * numClasses;
    let best = 0;
    let bestVal = -Infinity;
    for (let c = 0; c < numClasses; c++) {
      const val = outputData[offset + c];
      if (val > bestVal) {
        bestVal = val;
        best = c;
      }
    }
    if (best !== 0 && best !== prev) {
      let prob = bestVal;
      if (bestVal > 1.001 || bestVal < 0) {
        let expSum = 0;
        for (let c = 0; c < numClasses; c++) {
          expSum += Math.exp(outputData[offset + c] - bestVal);
        }
        prob = expSum > 0 ? 1 / expSum : 0;
      } else {
        prob = Math.max(0, Math.min(1, bestVal));
      }
      const ch =
        best - 1 < dict.length
          ? dict[best - 1]
          : best === dict.length + 1
            ? ' '
            : '';
      if (ch) {
        raw += ch;
        confSum += prob;
        confCount++;
      }
    }
    prev = best;
  }

  const text = raw.replace(/\s+/gu, ' ').trim();
  const confidence = confCount > 0 ? confSum / confCount : 0;
  return { text, confidence };
}

function estimateBackgroundLuminance(rgba: Uint8ClampedArray, width: number, height: number): number {
  const hist = new Int32Array(256);
  let count = 0;
  const sample = (x: number, y: number): void => {
    const idx = (y * width + x) * 4;
    if (rgba[idx + 3] < 16) {
      hist[255]++;
      count++;
      return;
    }
    const lum = Math.max(0, Math.min(255, Math.round(0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2])));
    hist[lum]++;
    count++;
  };
  for (let x = 0; x < width; x++) {
    sample(x, 0);
    if (height > 1) sample(x, height - 1);
  }
  for (let y = 1; y < height - 1; y++) {
    sample(0, y);
    if (width > 1) sample(width - 1, y);
  }
  if (!count) return 255;
  const mid = Math.floor(count / 2);
  let seen = 0;
  for (let lum = 0; lum < 256; lum++) {
    seen += hist[lum];
    if (seen > mid) return lum;
  }
  return 255;
}

function findProjectionBands(
  counts: Float32Array,
  length: number,
  threshold: number,
  maxGap: number,
): Array<[number, number]> {
  const raw: Array<[number, number]> = [];
  let start = -1;
  for (let i = 0; i < length; i++) {
    if (counts[i] >= threshold) {
      if (start < 0) start = i;
    } else if (start >= 0) {
      raw.push([start, i]);
      start = -1;
    }
  }
  if (start >= 0) raw.push([start, length]);
  if (raw.length <= 1) return raw;

  const merged: Array<[number, number]> = [raw[0]];
  for (let i = 1; i < raw.length; i++) {
    const prev = merged[merged.length - 1];
    const curr = raw[i];
    if (curr[0] - prev[1] <= maxGap) {
      prev[1] = curr[1];
    } else {
      merged.push([curr[0], curr[1]]);
    }
  }
  return merged;
}

function segmentVerticalColumnChars(
  ink: Uint8Array,
  imgWidth: number,
  imgHeight: number,
  colLeft: number,
  colRight: number,
  colTop: number,
  colBottom: number,
): SplitTextBox[] {
  const colWidth = Math.max(1, colRight - colLeft);
  const colHeight = Math.max(1, colBottom - colTop);
  const rowCounts = new Float32Array(colHeight);
  for (let y = colTop; y < colBottom; y++) {
    let sum = 0;
    const rowOff = y * imgWidth;
    for (let x = colLeft; x < colRight; x++) sum += ink[rowOff + x];
    rowCounts[y - colTop] = sum;
  }

  const charBands = findProjectionBands(rowCounts, colHeight, 1, Math.max(1, Math.round(colWidth * 0.12)));
  if (charBands.length <= 1) {
    return [{
      left: Math.max(0, colLeft - 2),
      top: Math.max(0, colTop - 2),
      right: Math.min(imgWidth, colRight + 2),
      bottom: Math.min(imgHeight, colBottom + 2),
    }];
  }

  // Merge small radical parts whose combined height stays square-ish like a CJK glyph.
  const maxMergedH = Math.max(10, Math.round(colWidth * 1.28));
  const combined: Array<[number, number]> = [[colTop + charBands[0][0], colTop + charBands[0][1]]];
  for (let i = 1; i < charBands.length; i++) {
    const prev = combined[combined.length - 1];
    const nextTop = colTop + charBands[i][0];
    const nextBottom = colTop + charBands[i][1];
    const prevH = prev[1] - prev[0];
    const nextH = nextBottom - nextTop;
    const minFrag = Math.max(4, Math.round(colWidth * 0.42));
    if (
      (prevH < minFrag || nextH < minFrag) &&
      nextBottom - prev[0] <= maxMergedH
    ) {
      prev[1] = nextBottom;
    } else {
      combined.push([nextTop, nextBottom]);
    }
  }

  return combined
    .filter(([t, b]) => b - t >= 4)
    .map(([t, b]) => {
      let minX = colRight;
      let maxX = colLeft;
      for (let y = t; y < b; y++) {
        const rowOff = y * imgWidth;
        for (let x = colLeft; x < colRight; x++) {
          if (ink[rowOff + x]) {
            if (x < minX) minX = x;
            if (x + 1 > maxX) maxX = x + 1;
          }
        }
      }
      if (minX >= maxX) {
        minX = colLeft;
        maxX = colRight;
      }
      const pad = 2;
      return {
        left: Math.max(0, minX - pad),
        top: Math.max(0, t - pad),
        right: Math.min(imgWidth, maxX + pad),
        bottom: Math.min(imgHeight, b + pad),
      };
    });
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
  if (width < 4 || height < 4) return { lines: [], invertToDarkOnWhite: false };

  const bgLum = estimateBackgroundLuminance(rgba, width, height);
  const invertToDarkOnWhite = bgLum < 110;
  const pixelCount = width * height;
  const diffs = new Float32Array(pixelCount);
  let maxDiff = 0;

  for (let i = 0; i < pixelCount; i++) {
    const off = i * 4;
    if (rgba[off + 3] < 16) continue;
    const lum = 0.299 * rgba[off] + 0.587 * rgba[off + 1] + 0.114 * rgba[off + 2];
    const d = Math.abs(lum - bgLum);
    diffs[i] = d;
    if (d > maxDiff) maxDiff = d;
  }

  const threshold = Math.max(26, maxDiff * 0.30);
  const ink = new Uint8Array(pixelCount);
  let inkTotal = 0;
  for (let i = 0; i < pixelCount; i++) {
    if (diffs[i] >= threshold) {
      ink[i] = 1;
      inkTotal++;
    }
  }
  if (inkTotal < 4) {
    return { lines: [], invertToDarkOnWhite };
  }

  const rowInk = new Float32Array(height);
  const colInk = new Float32Array(width);
  for (let y = 0; y < height; y++) {
    const off = y * width;
    let sum = 0;
    for (let x = 0; x < width; x++) {
      const v = ink[off + x];
      if (v) {
        sum++;
        colInk[x]++;
      }
    }
    rowInk[y] = sum;
  }

  // Smooth horizontal projection slightly to suppress 1px gaps.
  const smoothRow = new Float32Array(height);
  for (let y = 0; y < height; y++) {
    const prev = y > 0 ? rowInk[y - 1] : rowInk[y];
    const next = y + 1 < height ? rowInk[y + 1] : rowInk[y];
    smoothRow[y] = (prev + 2 * rowInk[y] + next) / 4;
  }

  const smoothCol = new Float32Array(width);
  for (let x = 0; x < width; x++) {
    const prev = x > 0 ? colInk[x - 1] : colInk[x];
    const next = x + 1 < width ? colInk[x + 1] : colInk[x];
    smoothCol[x] = (prev + 2 * colInk[x] + next) / 4;
  }

  const rowThresh = Math.max(1, width * 0.015);
  const hGap = Math.max(2, Math.round(height * 0.032));
  let rowBands = findProjectionBands(smoothRow, height, rowThresh, hGap);

  // Check for vertical Chinese columns inside tall bubbles (right-to-left column order).
  if (lang === 'zh' && height > width * 1.35) {
    const colThresh = Math.max(1, height * 0.018);
    const colGap = Math.max(1, Math.round(width * 0.025));
    const colBands = findProjectionBands(smoothCol, width, colThresh, colGap);
    if (colBands.length >= 1 && colBands.length <= 4) {
      const columnsWithBounds = colBands
        .map(([l, r]) => {
          let top = height;
          let bottom = 0;
          for (let y = 0; y < height; y++) {
            const off = y * width;
            for (let x = l; x < r; x++) {
              if (ink[off + x]) {
                if (y < top) top = y;
                if (y + 1 > bottom) bottom = y + 1;
              }
            }
          }
          return { left: l, top, right: r, bottom };
        })
        .filter(c => c.bottom > c.top && c.bottom - c.top > (c.right - c.left) * 1.55);

      const singleTallHorizBand =
        rowBands.length === 1 && rowBands[0][1] - rowBands[0][0] > width * 1.35;
      if (
        columnsWithBounds.length >= 1 &&
        columnsWithBounds.length === colBands.length &&
        (columnsWithBounds.length >= 2 || singleTallHorizBand)
      ) {
        // Vertical CJK reads right-to-left across columns, top-to-bottom within each column.
        columnsWithBounds.sort((a, b) => b.left - a.left);
        const verticalLines = columnsWithBounds.map(col => ({
          ...col,
          verticalChars: segmentVerticalColumnChars(
            ink,
            width,
            height,
            col.left,
            col.right,
            col.top,
            col.bottom,
          ),
        }));
        return { lines: verticalLines, invertToDarkOnWhite };
      }
    }
  }

  // Merge split Korean syllable sub-bands (e.g., 그, 고, 무 where bottom vowel detaches cleanly).
  if (rowBands.length > 1) {
    const refHeight = Math.max(...rowBands.map(([t, b]) => b - t));
    const maxComboHeight = Math.max(refHeight * 1.35, 36);
    const merged: Array<[number, number]> = [rowBands[0]];
    for (let i = 1; i < rowBands.length; i++) {
      const prev = merged[merged.length - 1];
      const curr = rowBands[i];
      const prevH = prev[1] - prev[0];
      const currH = curr[1] - curr[0];
      if (
        (Math.min(prevH, currH) < refHeight * 0.56 || lang === 'ko' && Math.min(prevH, currH) < refHeight * 0.65) &&
        curr[1] - prev[0] <= maxComboHeight &&
        curr[0] - prev[1] <= Math.max(4, Math.round(refHeight * 0.35))
      ) {
        prev[1] = curr[1];
      } else {
        merged.push([curr[0], curr[1]]);
      }
    }
    rowBands = merged;
  }

  const lines: SplitTextBox[] = [];
  for (const [bandTop, bandBottom] of rowBands) {
    const bandH = bandBottom - bandTop;
    let minX = width;
    let maxX = 0;
    for (let y = bandTop; y < bandBottom; y++) {
      const off = y * width;
      for (let x = 0; x < width; x++) {
        if (ink[off + x]) {
          if (x < minX) minX = x;
          if (x + 1 > maxX) maxX = x + 1;
        }
      }
    }
    const bandW = maxX - minX;
    if (bandH < 5 || bandW < 4) continue;
    const padY = Math.max(2, Math.round(bandH * 0.18));
    const padX = Math.max(3, Math.round(bandH * 0.25));
    lines.push({
      left: Math.max(0, minX - padX),
      top: Math.max(0, bandTop - padY),
      right: Math.min(width, maxX + padX),
      bottom: Math.min(height, bandBottom + padY),
    });
    if (lines.length >= 14) break;
  }

  if (!lines.length && width >= 4 && height >= 5) {
    lines.push({ left: 0, top: 0, right: width, bottom: height });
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
  const H = 48;
  const safeW = Math.max(1, srcWidth);
  const safeH = Math.max(1, srcHeight);
  const scaledW = Math.max(1, Math.min(960, Math.round((safeW / safeH) * H)));
  const tensorWidth = Math.max(H, Math.min(960, Math.ceil((safeW / safeH) * H)));
  const plane = H * tensorWidth;
  const data = new Float32Array(3 * plane);
  // Fill tensor with normalized white background (+1.0) so right-side padding stays white.
  data.fill(1);

  const scaleX = safeW / scaledW;
  const scaleY = safeH / H;

  for (let y = 0; y < H; y++) {
    const sy = Math.min(safeH - 1, Math.max(0, (y + 0.5) * scaleY - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(safeH - 1, y0 + 1);
    const fy = sy - y0;

    for (let x = 0; x < scaledW; x++) {
      const sx = Math.min(safeW - 1, Math.max(0, (x + 0.5) * scaleX - 0.5));
      const x0 = Math.floor(sx);
      const x1 = Math.min(safeW - 1, x0 + 1);
      const fx = sx - x0;

      const i00 = (y0 * safeW + x0) * 4;
      const i10 = (y0 * safeW + x1) * 4;
      const i01 = (y1 * safeW + x0) * 4;
      const i11 = (y1 * safeW + x1) * 4;

      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const a = rgba[i00 + 3] * w00 + rgba[i10 + 3] * w10 + rgba[i01 + 3] * w01 + rgba[i11 + 3] * w11;
      const alpha = a / 255;
      let r = (rgba[i00] * w00 + rgba[i10] * w10 + rgba[i01] * w01 + rgba[i11] * w11) * alpha + 255 * (1 - alpha);
      let g = (rgba[i00 + 1] * w00 + rgba[i10 + 1] * w10 + rgba[i01 + 1] * w01 + rgba[i11 + 1] * w11) * alpha + 255 * (1 - alpha);
      let b = (rgba[i00 + 2] * w00 + rgba[i10 + 2] * w10 + rgba[i01 + 2] * w01 + rgba[i11 + 2] * w11) * alpha + 255 * (1 - alpha);

      if (invertToDarkOnWhite) {
        r = 255 - r;
        g = 255 - g;
        b = 255 - b;
      }

      const dst = y * tensorWidth + x;
      data[dst] = (b / 255 - 0.5) / 0.5;
      data[plane + dst] = (g / 255 - 0.5) / 0.5;
      data[2 * plane + dst] = (r / 255 - 0.5) / 0.5;
    }
  }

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

  let resolved: SourceLanguage = sourceLang;
  if (sourceLang === 'auto') {
    const sample = [...regions]
      .sort((a, b) => {
        if (a.kind !== b.kind) return a.kind === 'dialogue' ? -1 : 1;
        const areaA = (a.source.right - a.source.left) * (a.source.bottom - a.source.top);
        const areaB = (b.source.right - b.source.left) * (b.source.bottom - b.source.top);
        return areaB - areaA;
      })
      .slice(0, 3);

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
