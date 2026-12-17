import { AutoModel, Tensor, type PreTrainedModel } from '@huggingface/transformers';
import { isolatedSceneInk } from '../local-typeset/automatic-mask.js';
import { detectRectangularPanels } from '../local-typeset/cleanup-boundaries.js';
import { letteringRooms, relativeBox } from '../local-typeset/geometry.js';
import { tensors, uploadPixels } from '../local-typeset/imaging.js';
import { isNonTextLineRegion } from '../local-typeset/line-filter.js';
import { spreadSlices } from '../local-typeset/spread-split.js';
import { editorCore } from '../local-typeset/wasm.js';
import { requireOffscreen2d } from '../types/dom.js';
import { asPixelBox, type DetectedLayoutEntry, type PixelBox, type ProgressCallback } from '../types/domain.js';
import { wasmF64 } from '../types/wasm.js';
import {
  confirmedZoomEffect,
  CORROBORATED_SMALL_SCORE,
  type DetectionBoxTuple,
  supplementalEffects,
  uncertainEffects,
} from './sfx-detections.js';

const DETECTOR = 'ogkalu/comic-text-and-bubble-detector';
const DETECTOR_SIZE = 640;

type DetectorModel = PreTrainedModel & ((inputs: {
  images: Tensor;
  orig_target_sizes: Tensor;
}) => Promise<{ labels: Tensor; boxes: Tensor; scores: Tensor }>);

let detector: DetectorModel | undefined;

interface DetectedRegion {
  left: number;
  top: number;
  right: number;
  bottom: number;
  score: number;
  label: number;
}

async function detect(
  image: OffscreenCanvas,
  context: OffscreenCanvasRenderingContext2D,
  { x, y, width, height }: { x: number; y: number; width: number; height: number },
): Promise<DetectionBoxTuple[]> {
  context.drawImage(image, x, y, width, height, 0, 0, DETECTOR_SIZE, DETECTOR_SIZE);
  const { data } = context.getImageData(0, 0, DETECTOR_SIZE, DETECTOR_SIZE);
  const plane = DETECTOR_SIZE ** 2;
  const core = await uploadPixels(data);
  const { rgb: pixels } = tensors(core, DETECTOR_SIZE, plane);
  const { labels, boxes, scores } = await detector!({
    images: new Tensor('float32', pixels, [1, 3, DETECTOR_SIZE, DETECTOR_SIZE]),
    orig_target_sizes: new Tensor('int64', [BigInt(width), BigInt(height)], [1, 2]),
  });
  try {
    const scoreData = scores.data as Float32Array;
    const boxData = boxes.data as Float32Array;
    const labelData = labels.data as BigInt64Array | Int32Array | Float32Array;
    return Array.from(scoreData, (score, i): DetectionBoxTuple => {
      const [left, top, right, bottom] = boxData.subarray(i * 4, i * 4 + 4);
      return [x + left, y + top, x + right, y + bottom, score, Number(labelData[i])];
    });
  } finally {
    for (const output of [labels, boxes, scores]) output.dispose();
  }
}

function offsets(length: number, tileSize: number): number[] {
  const positions: number[] = [];
  const last = length - tileSize;
  for (let position = 0; position < last; position += Math.floor(tileSize * 0.7)) {
    positions.push(position);
  }
  return [...positions, last];
}

async function findRegions(
  image: OffscreenCanvas,
  rtl: boolean,
  progress: ProgressCallback,
  reviewStartedAt?: number,
  sfxMode: 'keep' | 'remove' = 'remove',
): Promise<{ regions: DetectedRegion[]; balloons: DetectedRegion[] }> {
  if (!detector) {
    progress('Đang tải bộ nhận diện vùng chữ…');
    detector = (await AutoModel.from_pretrained(DETECTOR, {
      revision: '16e8a622f91fabc6b5b65c96d32d1183f8843546',
      model_file_name: 'detector-v4-s_int8',
      subfolder: '',
      device: 'wasm',
      dtype: 'fp32',
    })) as DetectorModel;
  }
  progress('Đang tìm vùng chữ…');
  const preview = new OffscreenCanvas(DETECTOR_SIZE, DETECTOR_SIZE);
  const context = requireOffscreen2d(preview, { willReadFrequently: true });
  const primary = await detect(image, context, { x: 0, y: 0, width: image.width, height: image.height });
  const slices = spreadSlices(image.width, image.height);
  if (slices.length > 1) {
    progress('Đang quét từng trang đôi…');
    for (const slice of slices) {
      const half = await detect(image, context, {
        x: slice.left,
        y: slice.top,
        width: slice.width,
        height: slice.height,
      });
      primary.push(
        ...half.filter(
          ([left, , right]) =>
            !(
              (slice.left > 0 && left < slice.left + 5) ||
              (slice.left + slice.width < image.width && right > slice.left + slice.width - 5)
            ),
        ),
      );
    }
  }
  const tiles: DetectionBoxTuple[][] = [];
  if (sfxMode !== 'keep' && Math.min(image.width, image.height) >= 320) {
    progress('Đang dò thêm SFX nhỏ…');
    const width = Math.round(image.width * 0.60);
    const height = Math.round(image.height * 0.51);
    for (const y of offsets(image.height, height)) {
      for (const x of offsets(image.width, width)) {
        const crop = await detect(image, context, { x, y, width, height });
        tiles.push(
          crop.filter(
            ([left, top, right, bottom]) =>
              !(
                (x && left < x + 5) ||
                (y && top < y + 5) ||
                (x + width < image.width && right > x + width - 5) ||
                (y + height < image.height && bottom > y + height - 5)
              ),
          ),
        );
      }
    }
  }

  const all: DetectionBoxTuple[] = [
    ...primary,
    ...supplementalEffects(primary, tiles, Number.isFinite(reviewStartedAt)),
  ];
  const known = all.filter(b => b[5] !== 0 && b[4] >= 0.30);
  const weak = sfxMode === 'keep' ? [] : primary.filter(([l, t, r, b, s, k]) => k === 2 && s >= 0.055 && s < 0.30 && b - t > (r - l) * 1.5);
  const imageContext = requireOffscreen2d(image);
  for (const proposal of weak) {
    const [l, t, r, b] = proposal;
    if (known.some(([x, y, u, v]) => Math.min(r, u) - Math.max(l, x) > (r - l) * 0.6 && Math.min(b, v) - Math.max(t, y) > (b - t) * 0.6)) {
      continue;
    }
    const crop = asPixelBox({
      left: Math.max(0, Math.floor(l) - 4),
      top: Math.max(0, Math.floor(t) - 4),
      right: Math.min(image.width, Math.ceil(r) + 4),
      bottom: Math.min(image.height, Math.ceil(b) + 4),
    });
    if (await isolatedSceneInk(imageContext, crop, 'repeated')) {
      const effect: DetectionBoxTuple = [proposal[0], proposal[1], proposal[2], proposal[3], 0.30, 2];
      known.push(effect);
      all.push(effect);
    }
  }
  if (sfxMode !== 'keep' && Number.isFinite(reviewStartedAt)) {
    const pending = uncertainEffects([primary, ...tiles], all);
    let announced = false;
    for (const proposal of pending) {
      if (!announced) {
        progress('Đang phóng vùng nghi có SFX để kiểm tra lại…');
        announced = true;
      }
      const [left, top, right, bottom] = proposal;
      const width = Math.min(image.width, Math.ceil(Math.max(110, (right - left) * 2.4)));
      const height = Math.min(image.height, Math.ceil(Math.max(110, (bottom - top) * 2.4)));
      const x = Math.max(0, Math.min(image.width - width, Math.floor((left + right - width) / 2)));
      const y = Math.max(0, Math.min(image.height - height, Math.floor((top + bottom - height) / 2)));
      const enlarged = await detect(image, context, { x, y, width, height });
      const confirmed = confirmedZoomEffect(proposal, enlarged);
      if (confirmed) all.push(confirmed);
    }
  }
  const core = await editorCore();
  const ptr = core.prepare_detections(all.length);
  const input = wasmF64(core, ptr, all.length * 6);
  all.forEach((box, index) => input.set(box, index * 6));
  const kept = core.order_detections_in_direction(image.width, image.height, true, rtl);
  const result = wasmF64(core, ptr, kept * 6);
  const regions: DetectedRegion[] = [];
  const balloons: DetectedRegion[] = [];
  for (let i = 0; i < kept; i++) {
    const [left, top, right, bottom, score, label] = result.subarray(i * 6, i * 6 + 6);
    (label === 0 ? balloons : regions).push({ left, top, right, bottom, score, label });
  }
  const text: DetectedRegion[] = [];
  for (const region of regions) {
    if (sfxMode === 'keep' && region.label !== 1) continue;
    if (region.label !== 2 || !(await isNonTextLineRegion(image, asPixelBox(region)))) text.push(region);
  }
  return { regions: text, balloons };
}

export async function comicLayout(
  image: OffscreenCanvas,
  rtl: boolean,
  progress: ProgressCallback,
  reviewStartedAt?: number,
  sfxMode: 'keep' | 'remove' = 'remove',
): Promise<DetectedLayoutEntry[]> {
  const { regions, balloons } = await findRegions(image, rtl, progress, reviewStartedAt, sfxMode);
  const rooms = await letteringRooms(regions, balloons);
  const panels: Array<PixelBox | null> =
    regions.length && reviewStartedAt === undefined
      ? await detectRectangularPanels(
          requireOffscreen2d(image),
          regions.map(region => asPixelBox(region)),
        )
      : [];
  const area = (box: DetectedRegion): number => (box.right - box.left) * (box.bottom - box.top);
  const overlap = (a: DetectedRegion, b: DetectedRegion): number =>
    Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
    Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  return regions.map((region, index) => {
    const balloon =
      region.label === 1
        ? balloons.reduce<DetectedRegion | null>(
            (best, candidate) =>
              overlap(region, candidate) >= 0.85 * area(region) && (!best || area(candidate) < area(best))
                ? candidate
                : best,
            null,
          )
        : null;
    const panel = panels[index];
    return {
      kind: region.label === 1 ? 'dialogue' : 'free_text',
      ...(panel ? { panel: relativeBox(panel, image.width, image.height) } : {}),
      // Supplemental detections promoted by corroborating views or stroke shape.
      ...(region.label === 2 && region.score === CORROBORATED_SMALL_SCORE
        ? { outlinedEffect: true, corroboratedSmall: true }
        : region.label === 2 && region.score === 0.30
          ? { outlinedEffect: true }
          : {}),
      ...(balloon ? { balloon: relativeBox(balloon, image.width, image.height) } : {}),
      ja: '',
      source: relativeBox(region, image.width, image.height),
      room: relativeBox(rooms[index], image.width, image.height),
    };
  });
}
