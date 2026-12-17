import { requireOffscreen2d } from '../types/dom.js';
import {
  asPixelBox,
  type BoxBoundsTuple,
  type CleanupGroup,
  type CleanupRegionInput,
  type DrawMask,
  type PixelBox,
} from '../types/domain.js';
import { wasmU32, wasmU8 } from '../types/wasm.js';
import { pixelBox } from './geometry.js';
import { uploadPixels } from './imaging.js';
import { overlaps } from './redraw-windows.js';

const contains = (a: PixelBox, b: PixelBox): boolean =>
  a.left <= b.left && a.top <= b.top && a.right >= b.right && a.bottom >= b.bottom;

const offset = (box: PixelBox, x: number, y: number): BoxBoundsTuple => [
  box.left - x,
  box.top - y,
  box.right - x,
  box.bottom - y,
];

async function balloonInterior(
  context: OffscreenCanvasRenderingContext2D,
  source: PixelBox,
  balloon: PixelBox,
): Promise<{ mask: OffscreenCanvas; x: number; y: number } | null> {
  const { left, top, right, bottom } = balloon;
  const x = Math.max(0, Math.min(left, source.left) - 12);
  const y = Math.max(0, Math.min(top, source.top) - 12);
  const width = Math.min(context.canvas.width, Math.max(right, source.right) + 12) - x;
  const height = Math.min(context.canvas.height, Math.max(bottom, source.bottom) + 12) - y;
  if (width * height > 512 * 768) return null;
  const patch = context.getImageData(x, y, width, height);
  const core = await uploadPixels(patch.data);
  const address = core.cleanup_balloon(width, height, ...offset(source, x, y));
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
  // Use a bounded probe on very large scans. At ordinary manga resolutions
  // keep the original raster so even a one-pixel rule is visible.
  const scale = Math.min(1, Math.sqrt(4_000_000 / (width * height)));
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  let probe = context;
  if (scale < 1) {
    probe = requireOffscreen2d(new OffscreenCanvas(w, h), { willReadFrequently: true });
    probe.drawImage(context.canvas, 0, 0, w, h);
  }
  const core = await uploadPixels(probe.getImageData(0, 0, w, h).data);
  return sources.map(source => {
    if (!source) return null;
    const { left, top, right, bottom } = source;
    const address = core.cleanup_panel(
      w,
      h,
      Math.floor((left * w) / width),
      Math.floor((top * h) / height),
      Math.ceil((right * w) / width),
      Math.ceil((bottom * h) / height),
    );
    if (!address) return null;
    const [l, t, r, b] = wasmU32(core, address, 4);
    return asPixelBox({
      left: Math.ceil((l * width) / w),
      top: Math.ceil((t * height) / h),
      right: Math.floor((r * width) / w),
      bottom: Math.floor((b * height) / h),
    });
  });
}

export async function cleanupBoundaries(
  context: OffscreenCanvasRenderingContext2D,
  entries: ReadonlyArray<CleanupRegionInput>,
): Promise<CleanupGroup[]> {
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
      if (!contains(group.balloon, group.source)) group.balloon = null;
    }
  }
  return groups;
}

function rectangle(context: OffscreenCanvasRenderingContext2D, { left, top, right, bottom }: PixelBox): void {
  context.rect(left, top, right - left, bottom - top);
}

export function maskForGroup(
  groups: ReadonlyArray<CleanupGroup>,
  index: number,
  box: PixelBox,
  drawMask: DrawMask,
): DrawMask {
  const { source, manual, panel, balloon, interior, confirmedInk } = groups[index];
  if (manual) return drawMask;
  const neighbors = groups.filter(
    (other, i) => i !== index && (other.protected || !contains(source, other.source)) && overlaps(other.source, box),
  );
  const limits = [panel, balloon].filter(
    (limit): limit is PixelBox => Boolean(limit && !contains(limit, box)),
  );
  if (!neighbors.length && !limits.length && !interior) return drawMask;

  const mask = new OffscreenCanvas(box.right - box.left, box.bottom - box.top);
  const context = requireOffscreen2d(mask);
  context.translate(-box.left, -box.top);
  for (const limit of limits) {
    context.beginPath();
    rectangle(context, limit);
    context.clip();
  }
  drawMask(context);
  if (interior) {
    context.globalCompositeOperation = 'destination-in';
    context.drawImage(interior.mask, interior.x, interior.y);
  }
  // Keep the group's own source ink where two tight boxes intersect, but do
  // not let optional padding claim pixels from the neighbor's source box.
  if (neighbors.length) {
    context.save();
    context.beginPath();
    rectangle(context, box);
    const core = asPixelBox({
      left: Math.max(box.left, source.left),
      top: Math.max(box.top, source.top),
      right: Math.min(box.right, source.right),
      bottom: Math.min(box.bottom, source.bottom),
    });
    if (core.left < core.right && core.top < core.bottom) rectangle(context, core);
    context.clip('evenodd');
    context.globalCompositeOperation = 'destination-out';
    for (const { source: neighbor, protected: keep } of neighbors) {
      if (keep) continue;
      context.fillRect(neighbor.left, neighbor.top, neighbor.right - neighbor.left, neighbor.bottom - neighbor.top);
    }
    context.restore();
  }
  context.globalCompositeOperation = 'destination-out';
  const protectedNeighbors = neighbors.filter(other => other.protected);
  if (confirmedInk && protectedNeighbors.length) {
    // A rejected box can overlap a confirmed instance, for example when
    // the layout detector mistakes its tail for a nearby panel rule.
    const guard = new OffscreenCanvas(mask.width, mask.height);
    const exclude = requireOffscreen2d(guard);
    exclude.translate(-box.left, -box.top);
    for (const { source: neighbor } of protectedNeighbors) {
      exclude.fillRect(neighbor.left, neighbor.top, neighbor.right - neighbor.left, neighbor.bottom - neighbor.top);
    }
    exclude.globalCompositeOperation = 'destination-out';
    confirmedInk(exclude);
    context.drawImage(guard, box.left, box.top);
  } else {
    for (const { source: neighbor } of protectedNeighbors) {
      context.fillRect(neighbor.left, neighbor.top, neighbor.right - neighbor.left, neighbor.bottom - neighbor.top);
    }
  }
  return target => target.drawImage(mask, box.left, box.top);
}
