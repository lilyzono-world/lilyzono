import { requireOffscreen2d } from '../types/dom.js';
import { type DialogueEntry } from '../types/domain.js';
import { type EditorCoreExports, type LayoutResult, wasmF64, wasmU8 } from '../types/wasm.js';
import { pixelBox, relativeBox } from '../core/geometry.js';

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
      const [left, top, right, bottom] = wasmF64(
        core,
        core.studio_sfx_occupied_box(box.left, box.width, y, leading, lines.length, stroke || 0),
        4,
      );
      return { index, left, right, top, bottom };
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
    const leading = byIndex.get(index)?.leading ?? 0;
    if (!core.studio_sfx_room_lane(box.left, box.top, box.right, box.bottom, width, height, scale, leading)) {
      return entry;
    }
    const [left, top, laneWidth, laneHeight, anchor, originalWidth] = wasmF64(
      core,
      core.studio_output(),
      6,
    ).slice();
    const right = left + laneWidth;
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
    if (
      !core.studio_sfx_room_bounds(
        span,
        left,
        top,
        laneHeight,
        anchor,
        originalWidth,
        scale,
        entry.style?.stroke || 0,
      )
    ) {
      return entry;
    }
    const [rl, rt, rr, rb] = wasmF64(core, core.studio_output(), 4);
    const room = { left: rl, top: rt, right: rr, bottom: rb };
    occupied.push({ index, ...room });
    return { ...entry, room: relativeBox(room, width, height) };
  });
}
