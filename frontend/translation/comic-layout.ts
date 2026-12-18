import { AutoModel, Tensor, type PreTrainedModel } from '@huggingface/transformers';
import { isolatedSceneInk } from '../local-typeset/automatic-mask.js';
import { detectRectangularPanels } from '../local-typeset/cleanup-boundaries.js';
import { letteringRooms } from '../local-typeset/geometry.js';
import { tensors, uploadPixels } from '../local-typeset/imaging.js';
import { isNonTextLineRegion } from '../local-typeset/line-filter.js';
import { spreadSlices } from '../local-typeset/spread-split.js';
import { editorCore, pageJson } from '../local-typeset/wasm.js';
import { requireOffscreen2d } from '../types/dom.js';
import { asPixelBox, type DetectedLayoutEntry, type PixelBox, type ProgressCallback } from '../types/domain.js';
import { wasmF64 } from '../types/wasm.js';
import { TranslationJsonOp } from '../types/wasm-translation.js';
import {
  confirmedZoomEffect,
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

async function findRegions(
  image: OffscreenCanvas,
  rtl: boolean,
  progress: ProgressCallback,
  reviewStartedAt?: number,
  sfxMode: 'keep' | 'remove' = 'remove',
): Promise<{ regions: DetectionBoxTuple[]; balloons: DetectionBoxTuple[] }> {
  const core = await editorCore();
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
        ...(pageJson(core, TranslationJsonOp.COMIC_LAYOUT, {
          kind: 'filter_slice',
          boxes: half,
          sliceLeft: slice.left,
          sliceWidth: slice.width,
          imageWidth: image.width,
        }).boxes ?? []),
      );
    }
  }
  const tiles: DetectionBoxTuple[][] = [];
  if (sfxMode !== 'keep' && Math.min(image.width, image.height) >= 320) {
    progress('Đang dò thêm SFX nhỏ…');
    const width = Math.round(image.width * 0.60);
    const height = Math.round(image.height * 0.51);
    const yOffsets =
      pageJson(core, TranslationJsonOp.COMIC_LAYOUT, {
        kind: 'offsets',
        length: image.height,
        tileSize: height,
      }).offsets ?? [];
    const xOffsets =
      pageJson(core, TranslationJsonOp.COMIC_LAYOUT, {
        kind: 'offsets',
        length: image.width,
        tileSize: width,
      }).offsets ?? [];
    for (const y of yOffsets) {
      for (const x of xOffsets) {
        const crop = await detect(image, context, { x, y, width, height });
        tiles.push(
          pageJson(core, TranslationJsonOp.COMIC_LAYOUT, {
            kind: 'filter_tile',
            boxes: crop,
            x,
            y,
            width,
            height,
            imageWidth: image.width,
            imageHeight: image.height,
          }).boxes ?? [],
        );
      }
    }
  }

  const all: DetectionBoxTuple[] = [
    ...primary,
    ...supplementalEffects(primary, tiles, Number.isFinite(reviewStartedAt)),
  ];
  const weakCrops = sfxMode === 'keep'
    ? []
    : (pageJson(core, TranslationJsonOp.COMIC_LAYOUT, {
        kind: 'weak_crops',
        primary,
        all,
        imageWidth: image.width,
        imageHeight: image.height,
      }).crops ?? []);
  const imageContext = requireOffscreen2d(image);
  for (const { proposal, crop } of weakCrops) {
    if (await isolatedSceneInk(imageContext, asPixelBox(crop), 'repeated')) {
      all.push([proposal[0], proposal[1], proposal[2], proposal[3], 0.30, 2]);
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
      const { x = 0, y = 0, width = 0, height = 0 } = pageJson(
        core,
        TranslationJsonOp.COMIC_LAYOUT,
        { kind: 'zoom_box', proposal, imageWidth: image.width, imageHeight: image.height },
      );
      const enlarged = await detect(image, context, { x, y, width, height });
      const confirmed = confirmedZoomEffect(proposal, enlarged);
      if (confirmed) all.push(confirmed);
    }
  }
  const ptr = core.prepare_detections(all.length);
  const input = wasmF64(core, ptr, all.length * 6);
  all.forEach((box, index) => input.set(box, index * 6));
  const kept = core.order_detections_in_direction(image.width, image.height, true, rtl);
  const result = wasmF64(core, ptr, kept * 6);
  const regions: DetectionBoxTuple[] = [];
  const balloons: DetectionBoxTuple[] = [];
  for (let i = 0; i < kept; i++) {
    const tuple = Array.from(result.subarray(i * 6, i * 6 + 6)) as DetectionBoxTuple;
    (tuple[5] === 0 ? balloons : regions).push(tuple);
  }
  const text: DetectionBoxTuple[] = [];
  for (const region of regions) {
    if (sfxMode === 'keep' && region[5] !== 1) continue;
    const pixel = { left: region[0], top: region[1], right: region[2], bottom: region[3] };
    if (region[5] !== 2 || !(await isNonTextLineRegion(image, asPixelBox(pixel)))) text.push(region);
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
  const core = await editorCore();
  const { regions, balloons } = await findRegions(image, rtl, progress, reviewStartedAt, sfxMode);
  const roomInputs = regions.map(([left, top, right, bottom, , label]) => ({
    left,
    top,
    right,
    bottom,
    label,
  }));
  const rooms = await letteringRooms(roomInputs, balloons.map(([left, top, right, bottom]) => ({ left, top, right, bottom })));
  const panels: Array<PixelBox | null> =
    regions.length && reviewStartedAt === undefined
      ? await detectRectangularPanels(
          requireOffscreen2d(image),
          regions.map(([left, top, right, bottom]) => asPixelBox({ left, top, right, bottom })),
        )
      : [];
  return (
    pageJson(core, TranslationJsonOp.COMIC_LAYOUT, {
      kind: 'build_entries',
      regions,
      balloons,
      rooms,
      panels,
      imageWidth: image.width,
      imageHeight: image.height,
    }).entries ?? []
  );
}
