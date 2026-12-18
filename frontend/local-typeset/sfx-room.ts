import { requireOffscreen2d } from '../types/dom.js';
import { type DialogueEntry, type PixelBox } from '../types/domain.js';
import { type EditorCoreExports, type LayoutResult, wasmU8 } from '../types/wasm.js';
import { LetteringJsonOp } from '../types/wasm-lettering.js';
import { pageJson, requireEditorCore } from './wasm.js';

export function canOpenSfxRoom(entry: DialogueEntry): boolean {
  return pageJson(requireEditorCore(), LetteringJsonOp.CAN_OPEN_SFX_ROOM, { entry });
}

export function openSfxRooms(
  core: EditorCoreExports,
  artwork: HTMLCanvasElement,
  cleanup: CanvasImageSource,
  entries: ReadonlyArray<DialogueEntry>,
  layout: LayoutResult,
  scale = 1,
): DialogueEntry[] {
  const { width, height } = artwork;
  const { probes } = pageJson(core, LetteringJsonOp.PLAN_SFX_PROBES, {
    width,
    height,
    entries,
    layout,
    scale,
  });
  if (!probes.length) return [...entries];

  const probe = new OffscreenCanvas(1, 1);
  const context = requireOffscreen2d(probe, { willReadFrequently: true });
  const result = [...entries];
  const extraOccupied: Array<{ index: number } & PixelBox> = [];

  for (const plan of probes) {
    const right = plan.left + plan.laneWidth;
    probe.width = plan.laneWidth;
    probe.height = plan.laneHeight;
    context.drawImage(artwork, plan.left, plan.top, plan.laneWidth, plan.laneHeight, 0, 0, plan.laneWidth, plan.laneHeight);
    context.drawImage(cleanup, plan.left, plan.top, plan.laneWidth, plan.laneHeight, 0, 0, plan.laneWidth, plan.laneHeight);
    for (const [rx, ry, rw, rh] of plan.rects) {
      context.fillRect(rx, ry, rw, rh);
    }
    for (const taken of extraOccupied) {
      if (
        taken.index === plan.index ||
        taken.right <= plan.left ||
        taken.left >= right ||
        taken.bottom <= plan.top ||
        taken.top >= plan.bottom
      ) {
        continue;
      }
      context.fillRect(
        Math.floor(taken.left) - plan.left,
        0,
        Math.ceil(taken.right) - Math.floor(taken.left),
        plan.laneHeight,
      );
    }
    const pixels = context.getImageData(0, 0, plan.laneWidth, plan.laneHeight).data;
    const ptr = core.prepare_rgba(plan.laneWidth * plan.laneHeight);
    wasmU8(core, ptr, pixels.length).set(pixels);
    const span = core.sfx_panel_span(plan.laneWidth, plan.laneHeight, plan.anchorOffset);
    const { resolved } = pageJson(core, LetteringJsonOp.RESOLVE_SFX_ROOMS, {
      width,
      height,
      scale,
      probes: [{
        index: plan.index,
        left: plan.left,
        top: plan.top,
        bottom: plan.bottom,
        anchor: plan.anchor,
        margin: plan.margin,
        originalWidth: plan.originalWidth,
        span,
      }],
    });
    const item = resolved[0];
    if (item?.room && item.pixel) {
      extraOccupied.push({ index: plan.index, ...item.pixel });
      result[plan.index] = { ...result[plan.index], room: item.room };
    }
  }
  return result;
}
