import { env } from 'onnxruntime-web';
import { requireOffscreen2d } from '../types/dom.js';
import { asPixelBox, type BlockRaster, type DialogueEntry, type ImageBlock, type ImageScene, type ProgressCallback } from '../types/domain.js';
import { wasmF64, wasmU8 } from '../types/wasm.js';
import { hasBlockGeometry, blockGeometry, sceneBlock, writableEntries } from './image-scene.js';
import { editorCore, requireEditorCore } from './wasm.js';
import { cleanupBoundaries, maskForGroup } from './cleanup-boundaries.js';
import { maskBounds, traceMask } from './cleanup-mask.js';
import { detectMask, inpaintMask, prepareLaMaForCleanup } from './cleanup.js';
import { pixelBox } from './geometry.js';
import { whiteDialogueInkMask } from './paper-sample.js';
import { isolatedSceneInk } from './automatic-mask.js';
import { koharuLayout } from '../translation/koharu-layout.js';

export interface SceneStageInput {
  image: Blob;
  entries: DialogueEntry[];
  scene: ImageScene;
  ids?: string[];
  cpuOnly?: boolean;
  keepScreentone?: boolean;
}

/** Crop transparent margins, preserving exact pixel alignment and alpha. */
async function cropRaster(canvas: OffscreenCanvas, left = 0, top = 0): Promise<BlockRaster | undefined> {
  const ctx = requireOffscreen2d(canvas, { willReadFrequently: true });
  const { width, height } = canvas;
  const data = ctx.getImageData(0, 0, width, height).data;
  const core = requireEditorCore();
  wasmU8(core, core.prepare_rgba(width * height), data.length).set(data);
  if (!core.studio_alpha_crop_bounds(width, height)) return undefined;
  const [x0, y0, x1, y1] = wasmF64(core, core.studio_output(), 4).slice();
  const crop = new OffscreenCanvas(x1 - x0, y1 - y0);
  try {
    requireOffscreen2d(crop).drawImage(canvas, -x0, -y0);
    return {
      box: asPixelBox({ left: left + x0, top: top + y0, right: left + x1, bottom: top + y1 }),
      blob: await crop.convertToBlob({ type: 'image/png' }),
    };
  } finally { crop.width = crop.height = 0; }
}

/** Detection writes masks only. It never destroys original pixels or runs inpainting. */
export async function detectSceneBlocks(input: SceneStageInput, progress: ProgressCallback, wasmPaths: typeof env.wasm.wasmPaths): Promise<ImageBlock[]> {
  await editorCore();
  const { image, entries, scene, ids } = input;
  const selected = writableEntries(scene, entries, ids);
  if (!selected.length) return [];
  const bitmap = await createImageBitmap(image);
  const page = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = requireOffscreen2d(page, { willReadFrequently: true });
  ctx.drawImage(bitmap, 0, 0); bitmap.close();
  let predicted: ImageBitmap | undefined;
  let prediction: Promise<ImageBitmap> | undefined;
  const model = () => prediction ??= detectMask({ image, dilationPx: 3, adaptive: true }, progress, wasmPaths)
    .then(async result => predicted = await createImageBitmap(result.mask));
  const highres = selected.some(entry => entry.layoutModel === 'koharu-highres')
    ? await koharuLayout(image, true, progress, input.cpuOnly) : [];
  try {
    const groups = await cleanupBoundaries(ctx, entries);
    const blocks: ImageBlock[] = [];
    for (const entry of selected) {
      progress(`Đang tách mask từng khối ${blocks.length + 1}/${selected.length}…`);
      if (entry.layoutModel === 'koharu-highres' && !entry.polygon) {
        let matchedIdx = -1;
        if (highres.length) {
          const core = requireEditorCore();
          const buf = wasmF64(core, core.prepare_studio_input(highres.length * 4), highres.length * 4);
          for (let i = 0; i < highres.length; i++) {
            const b = highres[i].source;
            buf[i * 4] = b.left; buf[i * 4 + 1] = b.top; buf[i * 4 + 2] = b.right; buf[i * 4 + 3] = b.bottom;
          }
          matchedIdx = core.studio_highres_best_match(
            entry.source.left, entry.source.top, entry.source.right, entry.source.bottom, highres.length,
          );
        }
        const mask = matchedIdx >= 0 ? highres[matchedIdx].layoutMask : undefined;
        blocks.push({ id: entry.id!, geometry: blockGeometry(entry), mask, status: mask ? 'detected' : 'needs-mask' });
        continue;
      }
      const source = pixelBox(entry.source, page.width, page.height);
      const bounds = entry.polygon && maskBounds(entry.polygon);
      const frame = pixelBox(bounds || entry.balloon || entry.source, page.width, page.height, entry.balloon ? 4 : 8);
      const box = asPixelBox({
        left: Math.min(frame.left, source.left), top: Math.min(frame.top, source.top),
        right: Math.max(frame.right, source.right), bottom: Math.max(frame.bottom, source.bottom),
      });
      const mask = new OffscreenCanvas(box.right - box.left, box.bottom - box.top);
      const target = requireOffscreen2d(mask, { willReadFrequently: true });
      let paper: ImageBlock['paper'];
      try {
        target.translate(-box.left, -box.top);
        if (entry.polygon && bounds) {
          traceMask(target, entry.polygon, page.width, page.height); target.fill();
        } else {
          const sample = ctx.getImageData(box.left, box.top, mask.width, mask.height);
          const localSource = asPixelBox({ left: source.left - box.left, top: source.top - box.top, right: source.right - box.left, bottom: source.bottom - box.top });
          const whiteInk = entry.kind === 'dialogue' && whiteDialogueInkMask(sample.data, mask.width, mask.height, localSource);
          if (whiteInk) {
            paper = [255, 255, 255];
            // Exact ink, including detached furigana. No rectangle is stored as a glyph mask.
            sample.data.set(whiteInk); target.putImageData(sample, 0, 0);
          } else {
            const tight = pixelBox(entry.source, page.width, page.height, 8);
            const printed = pixelBox(entry.source, page.width, page.height, 2);
            const isolated = await isolatedSceneInk(ctx, printed, entry.kind)
              || (entry.kind === 'free_text' && await isolatedSceneInk(ctx, tight, 'outlined'));
            target.save();
            target.beginPath(); target.rect(tight.left, tight.top, tight.right - tight.left, tight.bottom - tight.top); target.clip();
            if (isolated) {
              maskForGroup(groups, entries.indexOf(entry), box, isolated)(target);
            } else {
              const segmentation = await model();
              maskForGroup(groups, entries.indexOf(entry), box, out => out.drawImage(segmentation, 0, 0))(target);
            }
            target.restore();
          }
        }
        // Ownership is deterministic: a mask cannot consume a neighbor's source core.
        target.globalCompositeOperation = 'destination-out';
        for (const other of entries) {
          if (other.id === entry.id) continue;
          const neighbor = pixelBox(other.source, page.width, page.height);
          if (neighbor.left >= source.left && neighbor.right <= source.right && neighbor.top >= source.top && neighbor.bottom <= source.bottom) continue;
          target.fillRect(neighbor.left, neighbor.top, neighbor.right - neighbor.left, neighbor.bottom - neighbor.top);
        }
        const raster = await cropRaster(mask, box.left, box.top);
        blocks.push({ id: entry.id!, geometry: blockGeometry(entry), mask: raster, paper, status: raster ? 'detected' : 'needs-mask' });
      } finally { mask.width = mask.height = 0; }
    }
    return blocks;
  } finally { predicted?.close(); page.width = page.height = 0; }
}

/** Inpainting reads stored masks. Only selected, unlocked blocks receive new patches. */
export async function inpaintSceneBlocks(input: SceneStageInput, progress: ProgressCallback, wasmPaths: typeof env.wasm.wasmPaths): Promise<ImageBlock[]> {
  const core = await editorCore();
  const { scene, entries, ids, image, keepScreentone } = input;
  const selected = writableEntries(scene, entries, ids).map(entry => {
    const block = sceneBlock(scene, entry);
    if (!block?.mask || !hasBlockGeometry(block, entry)) throw new Error('Hãy tách mask cho vùng đã chọn trước khi xóa chữ.');
    return block;
  });
  if (!selected.length) return [];
  if (selected.some(block => !block.paper)) prepareLaMaForCleanup(input.cpuOnly);
  const maskCanvas = new OffscreenCanvas(scene.width, scene.height);
  const ctx = requireOffscreen2d(maskCanvas);
  const flatCanvas = new OffscreenCanvas(scene.width, scene.height);
  const flat = requireOffscreen2d(flatCanvas);
  let output: ImageBitmap | undefined;
  try {
    // Include all valid masks as model context so neighboring glyphs are not sampled as background.
    const selBuf = wasmF64(core, core.prepare_studio_input(selected.length * 4), selected.length * 4);
    for (let i = 0; i < selected.length; i++) {
      const area = selected[i].mask!.box;
      selBuf[i * 4] = area.left; selBuf[i * 4 + 1] = area.top; selBuf[i * 4 + 2] = area.right; selBuf[i * 4 + 3] = area.bottom;
    }
    for (const entry of entries) {
      const block = sceneBlock(scene, entry);
      if (!block?.mask || !hasBlockGeometry(block, entry)) continue;
      const box = block.mask.box;
      // Include neighbors in the target's LaMa context, not distant page regions.
      if (!core.studio_scene_context_neighbor(box.left, box.top, box.right, box.bottom, selected.length)) continue;
      const bmp = await createImageBitmap(block.mask.blob);
      try {
        if (block.paper) {
          const patch = new OffscreenCanvas(bmp.width, bmp.height);
          const p = requireOffscreen2d(patch);
          p.drawImage(bmp, 0, 0); p.globalCompositeOperation = 'source-in';
          p.fillStyle = `rgb(${block.paper.join(',')})`; p.fillRect(0, 0, patch.width, patch.height);
          flat.drawImage(patch, block.mask.box.left, block.mask.box.top); patch.width = patch.height = 0;
        } else ctx.drawImage(bmp, block.mask.box.left, block.mask.box.top);
      } finally { bmp.close(); }
    }
    const baseClean = await flatCanvas.convertToBlob({ type: 'image/png' });
    if (selected.some(block => !block.paper)) {
      const mask = await maskCanvas.convertToBlob({ type: 'image/png' });
      const artworkRegions = entries.flatMap(entry => {
        if (entry.kind !== 'dialogue' || entry.balloon || entry.polygon || entry.layoutModel !== 'koharu-highres') return [];
        const box = pixelBox(entry.source, scene.width, scene.height);
        return core.studio_scene_artwork_region_fits(box.left, box.top, box.right, box.bottom) ? [box] : [];
      });
      const balloonRegions = entries.flatMap(entry => {
        const block = entry.balloon ? sceneBlock(scene, entry) : undefined;
        return block?.mask ? [block.mask.box] : [];
      });
      // A note crossing the outline can have its own mask, separate from the dialogue.
      const balloonFrames = entries.flatMap(entry => entry.layoutModel === 'koharu-highres' && entry.balloon && !entry.polygon
        ? [pixelBox(entry.balloon, scene.width, scene.height, 12)] : []);
      const recoverLinework = entries.some(entry => entry.kind === 'free_text' && entry.layoutModel === 'koharu-highres' &&
        Boolean(core.studio_scene_recover_linework_fits(entry.source.left, entry.source.top, entry.source.right, entry.source.bottom)));
      const result = await inpaintMask({
        image, mask, baseClean, keepScreentone, protectBorders: false, feather: false, artworkRegions, balloonRegions, balloonFrames, recoverLinework, cpuOnly: input.cpuOnly,
      }, progress, wasmPaths);
      output = await createImageBitmap(result.overlay);
    } else output = await createImageBitmap(baseClean);
    const blocks: ImageBlock[] = [];
    const selectedIds = new Set(selected.map(block => block.id));
    const protectedMasks = entries.flatMap(entry => {
      const block = sceneBlock(scene, entry);
      return block?.mask && !selectedIds.has(block.id) && hasBlockGeometry(block, entry) ? [block.mask] : [];
    });
    for (const block of selected) {
      const { box, blob } = block.mask!;
      const patch = new OffscreenCanvas(box.right - box.left, box.bottom - box.top);
      const p = requireOffscreen2d(patch);
      const alpha = await createImageBitmap(blob);
      try {
        p.drawImage(output, -box.left, -box.top);
        p.globalCompositeOperation = 'destination-in'; p.drawImage(alpha, 0, 0);
        // Dilation can overlap a neighbor. Editing this block must not erase
        // pixels owned by a locked or unselected block.
        p.globalCompositeOperation = 'destination-out';
        for (const raster of protectedMasks) {
          if (raster.box.right <= box.left || raster.box.left >= box.right || raster.box.bottom <= box.top || raster.box.top >= box.bottom) continue;
          const protectedMask = await createImageBitmap(raster.blob);
          try { p.drawImage(protectedMask, raster.box.left - box.left, raster.box.top - box.top); }
          finally { protectedMask.close(); }
        }
        blocks.push({ ...block, cleanup: { box, blob: await patch.convertToBlob({ type: 'image/png' }) }, status: 'cleaned' });
      } finally { alpha.close(); patch.width = patch.height = 0; }
    }
    return blocks;
  } finally { output?.close(); maskCanvas.width = maskCanvas.height = flatCanvas.width = flatCanvas.height = 0; }
}

export async function paintSceneMask(input: SceneStageInput & { mask: Blob }): Promise<ImageBlock[]> {
  await editorCore();
  const targets = writableEntries(input.scene, input.entries, input.ids);
  if (targets.length !== 1) throw new Error('Chọn một vùng để lưu mask đang vẽ.');
  const bitmap = await createImageBitmap(input.mask);
  const canvas = new OffscreenCanvas(input.scene.width, input.scene.height);
  try {
    requireOffscreen2d(canvas).drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const mask = await cropRaster(canvas);
    const entry = targets[0];
    return [{ id: entry.id!, geometry: blockGeometry(entry), mask, status: mask ? 'detected' : 'needs-mask' }];
  } finally { bitmap.close(); canvas.width = canvas.height = 0; }
}

export async function recognizeSceneBlocks(input: SceneStageInput & { sourceLang?: import('../types/domain.js').SourceLanguage }, progress: ProgressCallback): Promise<Array<{ id: string; text: string }>> {
  await editorCore();
  const { recognizeRegions } = await import('../translation/manga-ocr.js');
  const { recognizeCjkRegions } = await import('../translation/cjk-ocr.js');
  const bitmap = await createImageBitmap(input.image);
  const page = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = requireOffscreen2d(page);
  const texts: Array<{ id: string; text: string }> = [];
  try {
    for (const entry of writableEntries(input.scene, input.entries, input.ids)) {
      ctx.drawImage(bitmap, 0, 0);
      // OCR sees the original scan with neighboring glyph masks blanked.
      for (const other of input.entries) {
        if (other.id === entry.id) continue;
        const block = sceneBlock(input.scene, other);
        if (!block?.mask || !hasBlockGeometry(block, other)) continue;
        const { box, blob } = block.mask;
        const alpha = await createImageBitmap(blob);
        const white = new OffscreenCanvas(alpha.width, alpha.height);
        try {
          const w = requireOffscreen2d(white);
          w.drawImage(alpha, 0, 0); w.globalCompositeOperation = 'source-in'; w.fillStyle = '#fff'; w.fillRect(0, 0, white.width, white.height);
          ctx.drawImage(white, box.left, box.top);
        } finally { alpha.close(); white.width = white.height = 0; }
      }
      const result = input.sourceLang && input.sourceLang !== 'ja'
        ? await recognizeCjkRegions(page, [entry], input.sourceLang, progress, recognizeRegions)
        : await recognizeRegions(page, [entry], progress);
      texts.push({ id: entry.id!, text: result[0] ?? '' });
    }
    return texts;
  } finally { bitmap.close(); page.width = page.height = 0; }
}
