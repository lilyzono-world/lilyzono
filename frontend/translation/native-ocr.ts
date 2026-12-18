import { editorCore, pageJson } from '../local-typeset/wasm.js';
import { require2d } from '../types/dom.js';
import { asNormalizedBox, type DetectedLayoutEntry, type SourceLanguage } from '../types/domain.js';
import { decodeWasmU16, wasmU16, writeWasmU16 } from '../types/wasm-rules.js';
import {
  type NativeOcrAssignResult,
  type NativeOcrDetectedBox,
  PageJsonOp,
  wasmF64,
  wasmU32,
} from '../types/wasm.js';

let detector: TextDetector | undefined;
const MAX_SIDE = 3000;

export async function nativeText(image: Blob): Promise<NativeOcrDetectedBox[] | null> {
  if (typeof globalThis.TextDetector !== 'function') return null;
  let bitmap: ImageBitmap | undefined;
  try {
    detector ??= new globalThis.TextDetector();
    bitmap = await createImageBitmap(image);
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const source = document.createElement('canvas');
    source.width = width;
    source.height = height;
    const context = require2d(source);
    context.fillStyle = '#fff';
    context.fillRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);
    const results = await detector.detect(source);
    return results.slice(0, 512).flatMap(({ rawValue, boundingBox }) => {
      if (!rawValue || !boundingBox) return [];
      const { x, y, width: w, height: h } = boundingBox;
      return [
        {
          text: rawValue,
          bounds: {
            left: x / width,
            top: y / height,
            right: (x + w) / width,
            bottom: (y + h) / height,
          },
        },
      ];
    });
  } catch {
    return null;
  } finally {
    bitmap?.close();
  }
}

export async function assignNativeText(
  detected: NativeOcrDetectedBox[],
  regions: DetectedLayoutEntry[],
  rtl: boolean,
): Promise<NativeOcrAssignResult> {
  return pageJson(await editorCore(), PageJsonOp.OCR_ASSIGN, { detected, regions, rtl });
}

const SOURCE_LANG_CODE: Record<SourceLanguage, number> = {
  ja: 0,
  ko: 1,
  zh: 2,
  auto: 3,
};

export async function assignMultilangNativeText(
  detected: readonly NativeOcrDetectedBox[],
  regions: readonly DetectedLayoutEntry[],
  rtl: boolean,
  sourceLang: SourceLanguage,
): Promise<NativeOcrAssignResult> {
  const core = await editorCore();
  const nDetected = detected.length;
  const nRegions = regions.length;
  let totalU16 = 0;
  for (let i = 0; i < nDetected; i++) {
    totalU16 += detected[i].text.length;
  }

  // Allocate every input buffer before constructing TypedArray views so a
  // later memory.grow cannot detach an earlier view.
  const coordsPtr = core.native_ocr_f64_input((nDetected + nRegions) * 4);
  const lensPtr = core.native_ocr_lens_input(nDetected);
  const u16Ptr = core.native_ocr_u16_input(totalU16);

  const coords = wasmF64(core, coordsPtr, (nDetected + nRegions) * 4);
  const lens = wasmU32(core, lensPtr, nDetected);
  const u16In = wasmU16(core, u16Ptr, totalU16);

  let offset = 0;
  for (let i = 0; i < nDetected; i++) {
    const box = detected[i];
    const base = i * 4;
    coords[base] = box.bounds.left;
    coords[base + 1] = box.bounds.top;
    coords[base + 2] = box.bounds.right;
    coords[base + 3] = box.bounds.bottom;
    lens[i] = box.text.length;
    offset = writeWasmU16(u16In, offset, box.text);
  }
  const regBase = nDetected * 4;
  for (let i = 0; i < nRegions; i++) {
    const target = regions[i].source;
    const base = regBase + i * 4;
    coords[base] = target.left;
    coords[base + 1] = target.top;
    coords[base + 2] = target.right;
    coords[base + 3] = target.bottom;
  }

  const count = core.native_ocr_assign(nDetected, nRegions, rtl ? 1 : 0, SOURCE_LANG_CODE[sourceLang]);
  if (count < 0 || count === 0xffff_ffff) {
    throw new Error('Dữ liệu OCR của trình duyệt không hợp lệ.');
  }
  if (!nRegions) {
    const outLensPtr = core.native_ocr_lens_output();
    const outU16Ptr = core.native_ocr_u16_output();
    const outLens = wasmU32(core, outLensPtr, count * 2);
    let outTotal = 0;
    for (let i = 0; i < count; i++) outTotal += outLens[i * 2 + 1];
    const outU16 = wasmU16(core, outU16Ptr, outTotal);
    const native: DetectedLayoutEntry[] = [];
    let pos = 0;
    for (let i = 0; i < count; i++) {
      const origIndex = outLens[i * 2];
      const textLen = outLens[i * 2 + 1];
      const box = detected[origIndex];
      const ja = decodeWasmU16(outU16.subarray(pos, pos + textLen));
      pos += textLen;
      native.push({
        kind: 'dialogue',
        ja,
        source: asNormalizedBox({ ...box.bounds }),
        room: asNormalizedBox({ ...box.bounds }),
      });
    }
    return { native };
  }

  const outLensPtr = core.native_ocr_lens_output();
  const outU16Ptr = core.native_ocr_u16_output();
  const outLens = wasmU32(core, outLensPtr, count);
  let outTotal = 0;
  for (let i = 0; i < count; i++) outTotal += outLens[i];
  const outU16 = wasmU16(core, outU16Ptr, outTotal);
  const texts: string[] = [];
  let pos = 0;
  for (let i = 0; i < count; i++) {
    const textLen = outLens[i];
    texts.push(decodeWasmU16(outU16.subarray(pos, pos + textLen)));
    pos += textLen;
  }
  return { texts };
}
