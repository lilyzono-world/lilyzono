import { requireOffscreen2d } from '../types/dom.js';
import { type DialogueEntry } from '../types/domain.js';
import { type EditorCoreExports, type LayoutResult, wasmU8 } from '../types/wasm.js';
import { pixelBox, relativeBox } from './geometry.js';

const BOX_EDGES = ['left', 'top', 'right', 'bottom'] as const;

export function canOpenSfxRoom(entry: DialogueEntry): boolean {
  const text = entry.translation?.trim();
  return Boolean(
    entry.kind === 'free_text' &&
      !entry.manual &&
      !entry.polygon &&
      entry.visible !== false &&
      !entry.style?.size &&
      text &&
      !text.includes('\n') &&
      text !== entry.ja?.trim() &&
      entry.room &&
      entry.source &&
      BOX_EDGES.every(edge => entry.room[edge] === entry.source[edge]),
  );
}

export function openSfxRooms(
  core: EditorCoreExports,
  artwork: HTMLCanvasElement,
  cleanup: CanvasImageSource,
  entries: ReadonlyArray<DialogueEntry>,
  { positions, overflow }: LayoutResult,
  scale = 1,
): DialogueEntry[] {
  const { width, height } = artwork;
  const byIndex = new Map(positions.map(position => [position.index, position]));
  const occupied = positions
    .filter(position => position.visible)
    .map(position => {
      const { index, y, box, leading, lines, stroke } = position;
      const margin = Math.ceil((stroke || 0) / 2) + 2;
      return {
        index,
        left: box.left - margin,
        right: box.left + box.width + margin,
        top: y - leading / 2 - margin,
        bottom: y + (lines.length - 0.5) * leading + margin,
      };
    });
  for (const region of overflow) {
    const entry = entries[region - 1];
    if (!entry.manual && !entry.polygon) {
      occupied.push({ index: region - 1, ...pixelBox(entry.source, width, height, 6) });
    }
  }
  const probe = new OffscreenCanvas(1, 1);
  const context = requireOffscreen2d(probe, { willReadFrequently: true });
  return entries.map((entry, index) => {
    if (!canOpenSfxRoom(entry)) return entry;
    const box = pixelBox(entry.room, width, height);
    const originalWidth = box.right - box.left;
    const originalHeight = box.bottom - box.top;
    if (originalWidth < 8 || (scale === 1 && originalHeight <= originalWidth * 1.65)) return entry;

    const nominalHeight = Math.min(originalHeight, Math.ceil(Math.min(originalWidth * 0.56, width / 30)));
    const lineHeight = (byIndex.get(index)?.leading ?? 0) * scale;
    const laneHeight =
      scale === 1
        ? nominalHeight
        : Math.min(height, Math.max(nominalHeight, Math.ceil(lineHeight / 0.76) + 2));
    const anchor = (box.left + box.right) / 2;
    const reach = Math.max(originalWidth / 2, Math.min(originalWidth * 0.8, width * 0.06)) * scale;
    const left = Math.max(0, Math.floor(anchor - reach));
    const right = Math.min(width, Math.ceil(anchor + reach));
    const laneWidth = right - left;
    const top = Math.max(
      0,
      Math.min(height - laneHeight, Math.floor((box.top + box.bottom - laneHeight) / 2)),
    );
    const bottom = top + laneHeight;
    probe.width = laneWidth;
    probe.height = laneHeight;
    context.drawImage(artwork, left, top, laneWidth, laneHeight, 0, 0, laneWidth, laneHeight);
    context.drawImage(cleanup, left, top, laneWidth, laneHeight, 0, 0, laneWidth, laneHeight);
    for (const taken of occupied) {
      if (
        taken.index === index ||
        taken.right <= left ||
        taken.left >= right ||
        taken.bottom <= top ||
        taken.top >= bottom
      ) {
        continue;
      }
      context.fillRect(
        Math.floor(taken.left) - left,
        0,
        Math.ceil(taken.right) - Math.floor(taken.left),
        laneHeight,
      );
    }
    const pixels = context.getImageData(0, 0, laneWidth, laneHeight).data;
    const ptr = core.prepare_rgba(laneWidth * laneHeight);
    wasmU8(core, ptr, pixels.length).set(pixels);
    const span = core.sfx_panel_span(laneWidth, laneHeight, Math.floor(anchor) - left);
    const margin = Math.max(3, Math.ceil((entry.style?.stroke || 0) / 2) + 1);
    const l = left + (span & 0xffff) + margin;
    const r = left + (span >>> 16) - margin;
    // Preserve the source center, with a small allowance when one side hits a panel edge.
    const drift = originalWidth * (scale === 1 ? 0.22 : 0.49);
    const room = {
      left: Math.max(l, Math.ceil(2 * (anchor - drift) - r)),
      top,
      right: Math.min(r, Math.floor(2 * (anchor + drift) - l)),
      bottom,
    };
    if (room.right - room.left < 8) return entry;

    occupied.push({ index, ...room });
    return { ...entry, room: relativeBox(room, width, height) };
  });
}
