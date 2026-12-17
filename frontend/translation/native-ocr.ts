import { editorCore, pageJson } from '../local-typeset/wasm.js';
import { require2d } from '../types/dom.js';
import { asNormalizedBox, type DetectedLayoutEntry, type SourceLanguage } from '../types/domain.js';
import { type NativeOcrAssignResult, type NativeOcrDetectedBox, PageJsonOp } from '../types/wasm.js';
import { HANGUL, hasSourceScript } from './source-scripts.js';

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

/**
 * Pure TypeScript assignment for Korean / Chinese / Auto native TextDetector boxes,
 * avoiding koharu-page.wasm's Japanese-only character filter without modifying WASM binary.
 */
export function assignMultilangNativeText(
  detected: readonly NativeOcrDetectedBox[],
  regions: readonly DetectedLayoutEntry[],
  rtl: boolean,
  sourceLang: SourceLanguage,
): NativeOcrAssignResult {
  const valid = detected.filter(box => hasSourceScript(box.text, sourceLang));
  if (!regions.length) {
    const sorted = [...valid].sort((a, b) => {
      const overlapY = Math.min(a.bounds.bottom, b.bounds.bottom) - Math.max(a.bounds.top, b.bounds.top);
      const minH = Math.min(a.bounds.bottom - a.bounds.top, b.bounds.bottom - b.bounds.top);
      if (overlapY > minH * 0.5) {
        return rtl ? b.bounds.right - a.bounds.right : a.bounds.left - b.bounds.left;
      }
      return a.bounds.top - b.bounds.top;
    });
    return {
      native: sorted.map(box => ({
        kind: 'dialogue',
        ja: box.text.trim(),
        source: asNormalizedBox({ ...box.bounds }),
        room: asNormalizedBox({ ...box.bounds }),
      })),
    };
  }

  const assigned: NativeOcrDetectedBox[][] = regions.map(() => []);
  for (const box of valid) {
    const area = Math.max(1e-6, (box.bounds.right - box.bounds.left) * (box.bounds.bottom - box.bounds.top));
    let bestIndex = -1;
    let bestCoverage = 0.45;
    for (let i = 0; i < regions.length; i++) {
      const target = regions[i].source;
      const ix = Math.max(0, Math.min(box.bounds.right, target.right) - Math.max(box.bounds.left, target.left));
      const iy = Math.max(0, Math.min(box.bounds.bottom, target.bottom) - Math.max(box.bounds.top, target.top));
      const coverage = (ix * iy) / area;
      if (coverage > bestCoverage) {
        bestCoverage = coverage;
        bestIndex = i;
      }
    }
    if (bestIndex >= 0) assigned[bestIndex].push(box);
  }

  const texts = assigned.map(group => {
    if (!group.length) return '';
    const isVerticalGroup =
      group.some(b => (b.bounds.bottom - b.bounds.top) > (b.bounds.right - b.bounds.left) * 1.4);
    const ordered = [...group].sort((a, b) => {
      if (isVerticalGroup && (sourceLang === 'zh' || sourceLang === 'ja' || sourceLang === 'auto')) {
        const overlapX = Math.min(a.bounds.right, b.bounds.right) - Math.max(a.bounds.left, b.bounds.left);
        const minW = Math.min(a.bounds.right - a.bounds.left, b.bounds.right - b.bounds.left);
        if (overlapX > minW * 0.45) return a.bounds.top - b.bounds.top;
        return b.bounds.right - a.bounds.right;
      }
      const overlapY = Math.min(a.bounds.bottom, b.bounds.bottom) - Math.max(a.bounds.top, b.bounds.top);
      const minH = Math.min(a.bounds.bottom - a.bounds.top, b.bounds.bottom - b.bounds.top);
      if (overlapY > minH * 0.45) return a.bounds.left - b.bounds.left;
      return a.bounds.top - b.bounds.top;
    });
    const hasHangul = ordered.some(b => HANGUL.test(b.text));
    const joined = ordered
      .map(b => b.text.trim())
      .filter(Boolean)
      .join(sourceLang === 'ko' || hasHangul ? ' ' : '');
    return joined.replace(/\s+/gu, ' ').trim();
  });

  return { texts };
}
