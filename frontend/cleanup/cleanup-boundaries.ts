import { requireOffscreen2d } from '../types/dom.js';
import {
  asPixelBox,
  type CleanupGroup,
  type CleanupRegionInput,
  type DrawMask,
  type PixelBox,
} from '../types/domain.js';
import { wasmF64, wasmU8 } from '../types/wasm.js';
import { pixelBox } from '../core/geometry.js';
import { uploadPixels } from '../core/imaging.js';
import { editorCore, requireEditorCore } from '../core/wasm.js';

async function balloonInterior(
  context: OffscreenCanvasRenderingContext2D,
  source: PixelBox,
  balloon: PixelBox,
): Promise<{ mask: OffscreenCanvas; x: number; y: number } | null> {
  const ready = requireEditorCore();
  if (
    !ready.cleanup_balloon_patch(
      source.left,
      source.top,
      source.right,
      source.bottom,
      balloon.left,
      balloon.top,
      balloon.right,
      balloon.bottom,
      context.canvas.width,
      context.canvas.height,
    )
  ) {
    return null;
  }
  const [x, y, width, height, sl, st, sr, sb] = wasmF64(ready, ready.boundaries_output(), 8).slice();
  const patch = context.getImageData(x, y, width, height);
  const core = await uploadPixels(patch.data);
  const address = core.cleanup_balloon(width, height, sl, st, sr, sb);
  if (!address) return null;
  patch.data.set(wasmU8(core, address, patch.data.length));
  const mask = new OffscreenCanvas(width, height);
  requireOffscreen2d(mask).putImageData(patch, 0, 0);
  return { mask, x, y };
}

export async function detectRectangularPanels(
  context: OffscreenCanvasRenderingContext2D,
  sources: ReadonlyArray<PixelBox | null>,
): Promise<Array<PixelBox | null>> {
  const { width, height } = context.canvas;
  const ready = await editorCore();
  // Use a bounded probe on very large scans. At ordinary manga resolutions
  // keep the original raster so even a one-pixel rule is visible.
  const [w, h, scaled] = wasmF64(ready, ready.cleanup_panel_probe_size(width, height), 3).slice();
  let probe = context;
  if (scaled) {
    probe = requireOffscreen2d(new OffscreenCanvas(w, h), { willReadFrequently: true });
    probe.drawImage(context.canvas, 0, 0, w, h);
  }
  const core = await uploadPixels(probe.getImageData(0, 0, w, h).data);
  return sources.map(source => {
    if (!source) return null;
    if (
      !core.cleanup_detect_panel(w, h, width, height, source.left, source.top, source.right, source.bottom)
    ) {
      return null;
    }
    const [left, top, right, bottom] = wasmF64(core, core.boundaries_output(), 4);
    return asPixelBox({ left, top, right, bottom });
  });
}

export async function cleanupBoundaries(
  context: OffscreenCanvasRenderingContext2D,
  entries: ReadonlyArray<CleanupRegionInput>,
): Promise<CleanupGroup[]> {
  const core = await editorCore();
  const { width, height } = context.canvas;
  const groups: CleanupGroup[] = entries.map(entry => ({
    source: pixelBox(entry.source, width, height),
    manual: !!entry.polygon,
    balloon: entry.kind === 'dialogue' && entry.balloon && pixelBox(entry.balloon, width, height, 4),
  }));
  if (groups.every(group => group.manual)) return groups;
  const panels = await detectRectangularPanels(
    context,
    groups.map(group => (group.manual ? null : group.source)),
  );
  for (const [index, group] of groups.entries()) {
    if (panels[index]) group.panel = panels[index];
    if (group.balloon && !group.manual) {
      group.interior = await balloonInterior(context, group.source, group.balloon);
      // A transparent balloon may have no white interior to trace. Its
      // detector box can limit padding if the entire text box fits in it.
      if (
        !core.cleanup_box_contains(
          group.balloon.left,
          group.balloon.top,
          group.balloon.right,
          group.balloon.bottom,
          group.source.left,
          group.source.top,
          group.source.right,
          group.source.bottom,
        )
      ) {
        group.balloon = null;
      }
    }
  }
  return groups;
}

function rectangle(
  context: OffscreenCanvasRenderingContext2D,
  left: number,
  top: number,
  right: number,
  bottom: number,
): void {
  context.rect(left, top, right - left, bottom - top);
}

export function maskForGroup(
  groups: ReadonlyArray<CleanupGroup>,
  index: number,
  box: PixelBox,
  drawMask: DrawMask,
): DrawMask {
  const { manual, interior, confirmedInk } = groups[index];
  if (manual) return drawMask;
  const core = requireEditorCore();
  const input = wasmF64(core, core.prepare_boundaries_input(groups.length * 16), groups.length * 16);
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    const at = i * 16;
    input[at] = g.source.left;
    input[at + 1] = g.source.top;
    input[at + 2] = g.source.right;
    input[at + 3] = g.source.bottom;
    input[at + 4] = g.manual ? 1 : 0;
    input[at + 5] = g.protected ? 1 : 0;
    if (g.panel) {
      input[at + 6] = 1;
      input[at + 7] = g.panel.left;
      input[at + 8] = g.panel.top;
      input[at + 9] = g.panel.right;
      input[at + 10] = g.panel.bottom;
    } else {
      input[at + 6] = 0;
    }
    if (g.balloon) {
      input[at + 11] = 1;
      input[at + 12] = g.balloon.left;
      input[at + 13] = g.balloon.top;
      input[at + 14] = g.balloon.right;
      input[at + 15] = g.balloon.bottom;
    } else {
      input[at + 11] = 0;
    }
  }
  const len = core.cleanup_group_clip_plan(
    groups.length,
    index,
    box.left,
    box.top,
    box.right,
    box.bottom,
    Boolean(interior),
  );
  if (!len) return drawMask;
  const out = wasmF64(core, core.boundaries_output(), len).slice();
  const limitCount = out[0];
  const hasCore = out[1] !== 0;
  const unprotectedCount = out[2];
  const protectedCount = out[3];
  let cursor = 4;

  const mask = new OffscreenCanvas(box.right - box.left, box.bottom - box.top);
  const context = requireOffscreen2d(mask);
  context.translate(-box.left, -box.top);
  for (let i = 0; i < limitCount; i++, cursor += 4) {
    context.beginPath();
    rectangle(context, out[cursor], out[cursor + 1], out[cursor + 2], out[cursor + 3]);
    context.clip();
  }
  drawMask(context);
  if (interior) {
    context.globalCompositeOperation = 'destination-in';
    context.drawImage(interior.mask, interior.x, interior.y);
  }
  const coreAt = cursor;
  if (hasCore) cursor += 4;
  // Keep the group's own source ink where two tight boxes intersect, but do
  // not let optional padding claim pixels from the neighbor's source box.
  if (unprotectedCount) {
    context.save();
    context.beginPath();
    rectangle(context, box.left, box.top, box.right, box.bottom);
    if (hasCore) {
      rectangle(context, out[coreAt], out[coreAt + 1], out[coreAt + 2], out[coreAt + 3]);
    }
    context.clip('evenodd');
    context.globalCompositeOperation = 'destination-out';
    for (let i = 0; i < unprotectedCount; i++, cursor += 4) {
      context.fillRect(out[cursor], out[cursor + 1], out[cursor + 2] - out[cursor], out[cursor + 3] - out[cursor + 1]);
    }
    context.restore();
  }
  context.globalCompositeOperation = 'destination-out';
  if (confirmedInk && protectedCount) {
    // A rejected box can overlap a confirmed instance, for example when
    // the layout detector mistakes its tail for a nearby panel rule.
    const guard = new OffscreenCanvas(mask.width, mask.height);
    const exclude = requireOffscreen2d(guard);
    exclude.translate(-box.left, -box.top);
    for (let i = 0; i < protectedCount; i++, cursor += 4) {
      exclude.fillRect(out[cursor], out[cursor + 1], out[cursor + 2] - out[cursor], out[cursor + 3] - out[cursor + 1]);
    }
    exclude.globalCompositeOperation = 'destination-out';
    confirmedInk(exclude);
    context.drawImage(guard, box.left, box.top);
  } else {
    for (let i = 0; i < protectedCount; i++, cursor += 4) {
      context.fillRect(out[cursor], out[cursor + 1], out[cursor + 2] - out[cursor], out[cursor + 3] - out[cursor + 1]);
    }
  }
  return target => target.drawImage(mask, box.left, box.top);
}
