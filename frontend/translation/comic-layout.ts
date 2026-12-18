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
  type DetectionBoxTuple,
  type DetectorView,
  effectViews,
  nextFaintEffect,
  regionTraits,
  supplementalEffects,
  uncertainEffects,
  wholeDetections,
  zoomView,
} from './comic-detections.js';

const DETECTOR = 'ogkalu/comic-text-and-bubble-detector';
const DETECTOR_SIZE = 640;

type DetectorModel = PreTrainedModel & ((inputs: {
  images: Tensor;
  orig_target_sizes: Tensor;
}) => Promise<{ labels: Tensor; boxes: Tensor; scores: Tensor }>);

let detector: DetectorModel | undefined;

const edges = ([left, top, right, bottom]: DetectionBoxTuple): PixelBox => asPixelBox({ left, top, right, bottom });

async function detect(
  image: OffscreenCanvas,
  context: OffscreenCanvasRenderingContext2D,
  { left: x, top: y, width, height }: DetectorView,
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

async function findRegions(
  image: OffscreenCanvas,
  rtl: boolean,
  progress: ProgressCallback,
  reviewStartedAt?: number,
  sfxMode: 'keep' | 'remove' = 'remove',
): Promise<{ regions: DetectionBoxTuple[]; balloons: DetectionBoxTuple[] }> {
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
  const core = await editorCore();
  const { width, height } = image;
  const primary = await detect(image, context, { left: 0, top: 0, width, height });
  const slices = spreadSlices(width, height);
  if (slices.length > 1) {
    progress('Đang quét từng trang đôi…');
    for (const slice of slices) {
      primary.push(...wholeDetections(await detect(image, context, slice), slice, width, height));
    }
  }
  const crops: DetectionBoxTuple[][] = [];
  const views = sfxMode === 'keep' ? [] : effectViews(width, height);
  if (views.length) progress('Đang dò thêm SFX nhỏ…');
  for (const view of views) {
    crops.push(wholeDetections(await detect(image, context, view), view, width, height));
  }

  const reviewing = Number.isFinite(reviewStartedAt);
  const all = [...primary, ...supplementalEffects(primary, crops, reviewing)];
  if (sfxMode !== 'keep') {
    const imageContext = requireOffscreen2d(image);
    for (let faint = nextFaintEffect(primary, all, 0, width, height); faint;
      faint = nextFaintEffect(primary, all, faint.index + 1, width, height)) {
      if (await isolatedSceneInk(imageContext, faint.crop, 'repeated')) {
        const [left, top, right, bottom] = primary[faint.index];
        all.push([left, top, right, bottom, 0.30, 2]);
      }
    }
  }
  if (sfxMode !== 'keep' && reviewing) {
    const pending = uncertainEffects([primary, ...crops], all);
    if (pending.length) progress('Đang phóng vùng nghi có SFX để kiểm tra lại…');
    for (const proposal of pending) {
      const enlarged = await detect(image, context, zoomView(proposal, width, height));
      const confirmed = confirmedZoomEffect(proposal, enlarged);
      if (confirmed) all.push(confirmed);
    }
  }
  const ptr = core.prepare_detections(all.length);
  const input = wasmF64(core, ptr, all.length * 6);
  all.forEach((box, index) => input.set(box, index * 6));
  const kept = core.order_detections_in_direction(width, height, true, rtl);
  const result = wasmF64(core, ptr, kept * 6);
  const regions: DetectionBoxTuple[] = [];
  const balloons: DetectionBoxTuple[] = [];
  for (let i = 0; i < kept; i++) {
    const box = Array.from(result.subarray(i * 6, i * 6 + 6)) as DetectionBoxTuple;
    (box[5] === 0 ? balloons : regions).push(box);
  }
  const text: DetectionBoxTuple[] = [];
  for (const region of regions) {
    if (sfxMode === 'keep' && region[5] !== 1) continue;
    if (region[5] !== 2 || !(await isNonTextLineRegion(image, edges(region)))) text.push(region);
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
  const rooms = await letteringRooms(
    regions.map(region => ({ ...edges(region), label: region[5] })),
    balloons.map(edges),
  );
  const panels: Array<PixelBox | null> =
    regions.length && reviewStartedAt === undefined
      ? await detectRectangularPanels(requireOffscreen2d(image), regions.map(edges))
      : [];
  const traits = regionTraits(regions, balloons);
  return regions.map((region, index) => {
    const { support, balloon } = traits[index];
    const panel = panels[index];
    return {
      kind: region[5] === 1 ? 'dialogue' : 'free_text',
      ...(panel ? { panel: relativeBox(panel, image.width, image.height) } : {}),
      // Supplemental detections promoted by corroborating views or stroke shape.
      ...(support === 'detected' ? {} : { outlinedEffect: true }),
      ...(support === 'small' ? { corroboratedSmall: true } : {}),
      ...(balloon ? { balloon: relativeBox(edges(balloon), image.width, image.height) } : {}),
      ja: '',
      source: relativeBox(edges(region), image.width, image.height),
      room: relativeBox(rooms[index], image.width, image.height),
    };
  });
}
