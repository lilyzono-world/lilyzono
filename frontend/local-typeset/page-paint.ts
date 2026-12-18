import { trackFeatureUse } from '../analytics.js';
import { t, tf } from '../i18n.js';
import { canvas, paintSegment } from '../layer-editor/pixels.js';
import { require2d } from '../types/dom.js';
import { type EditorCoreExports } from '../types/wasm.js';
import { editorCore } from './wasm.js';
import { readerCore } from '../raw/reader-wasm.js';

interface PaintArtworkState {
  blob?: Blob;
  saving?: Promise<void>;
}

const MAX_PAINT_UNDO = 25;

export interface PagePaintSettings {
  size(): number;
  color(): number;
  setColor?: (hex: string) => void;
  erase?: boolean;
  clone?: boolean;
}

export interface PagePaintController {
  mode(next?: PagePaintSettings): Promise<void>;
  refresh(): Promise<void>;
  showOriginal(value: boolean): void;
  undo(): boolean;
  redo(): boolean;
  readonly hasLayer: boolean;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
}

export function rgbToHex(r: number, g: number, b: number): string {
  const hex = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

const artwork = new WeakMap<Blob, PaintArtworkState>();

export async function readPagePaint(image: Blob): Promise<Blob | undefined> {
  const state = artwork.get(image);
  await state?.saving;
  return state?.blob;
}

export function restorePagePaint(image: Blob, blob?: Blob | null): void {
  if (blob) artwork.set(image, { blob });
}

export function setupPagePaint(
  image: HTMLImageElement,
  frame: HTMLElement,
  file: Blob,
  notify: (message: string, error?: boolean) => void,
  onSave: () => void,
  onHistoryChange?: () => void,
): PagePaintController {
  let overlay: HTMLCanvasElement | undefined;
  let displayed: Blob | undefined;
  let core: EditorCoreExports | undefined;
  let settings: PagePaintSettings | undefined;
  let cloneSource: { x: number; y: number } | undefined;
  let stroke:
    | {
        pointer: number;
        previous: { x: number; y: number };
        radius: number;
        color: number;
        tool: number;
        clone?: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D; dx: number; dy: number };
      }
    | undefined;
  let lastPoint: { x: number; y: number } | undefined;
  let opening: Promise<void> | undefined;
  let showingOriginal = false;
  const undoStack: ImageData[] = [];
  const redoStack: ImageData[] = [];

  const cursorRing = document.createElement('div');
  cursorRing.className = 'page-paint-cursor';
  cursorRing.setAttribute('aria-hidden', 'true');
  cursorRing.hidden = true;
  const cloneReticle = document.createElement('div');
  cloneReticle.className = 'page-clone-source';
  cloneReticle.setAttribute('aria-hidden', 'true');
  cloneReticle.hidden = true;
  frame.append(cursorRing, cloneReticle);

  function positionCloneReticle(pt?: { x: number; y: number }): void {
    const w = overlay?.width || image.naturalWidth || 0;
    const h = overlay?.height || image.naturalHeight || 0;
    if (!pt || !w || !h || !settings?.clone || showingOriginal) {
      cloneReticle.hidden = true;
      return;
    }
    if (!cloneReticle.style) (cloneReticle as unknown as { style: Record<string, string> }).style = {};
    Object.assign(cloneReticle.style, {
      left: `${Math.max(0, Math.min(100, (pt.x / w) * 100))}%`,
      top: `${Math.max(0, Math.min(100, (pt.y / h) * 100))}%`,
    });
    cloneReticle.hidden = false;
  }

  function updateCursor(event?: PointerEvent): void {
    if (!settings || !core || showingOriginal || !image.naturalWidth || !event) {
      cursorRing.hidden = true;
      return;
    }
    const rect = image.getBoundingClientRect?.();
    if (!rect || !rect.width || !rect.height) {
      cursorRing.hidden = true;
      return;
    }
    const diameter = Math.max(4, Math.round((settings.size() * rect.width) / image.naturalWidth));
    if (!cursorRing.style) (cursorRing as unknown as { style: Record<string, string> }).style = {};
    Object.assign(cursorRing.style, {
      left: `${((event.clientX - rect.left) / rect.width) * 100}%`,
      top: `${((event.clientY - rect.top) / rect.height) * 100}%`,
      width: `${diameter}px`,
      height: `${diameter}px`,
    });
    cursorRing.classList?.toggle?.('is-erase', Boolean(settings.erase));
    cursorRing.classList?.toggle?.('is-clone', Boolean(settings.clone));
    cursorRing.classList?.toggle?.('is-eyedropper', Boolean(event.altKey));
    cursorRing.hidden = false;
  }

  function syncVisibility(): void {
    if (overlay) overlay.hidden = showingOriginal;
    if (!settings || !core || showingOriginal) cursorRing.hidden = true;
    positionCloneReticle(cloneSource);
    frame.classList?.toggle?.('painting', Boolean(settings && core && !showingOriginal));
  }

  function pushUndo(cvs: HTMLCanvasElement): void {
    redoStack.length = 0;
    if (cvs.width * cvs.height <= 12_000_000) {
      undoStack.push(require2d(cvs, { willReadFrequently: true }).getImageData(0, 0, cvs.width, cvs.height));
      if (undoStack.length > MAX_PAINT_UNDO) undoStack.shift();
    }
    onHistoryChange?.();
  }

  function persistLayer(activeOverlay: HTMLCanvasElement, feature: string): void {
    const state = artwork.get(file) ?? {};
    artwork.set(file, state);
    state.saving = new Promise<void>(resolve =>
      activeOverlay.toBlob(blob => {
        if (blob) state.blob = displayed = blob;
        else notify(t('dyn.paint.saveError', 'Không lưu được lớp vẽ.'), true);
        state.saving = undefined;
        resolve();
        if (blob) {
          trackFeatureUse(feature);
          onHistoryChange?.();
          onSave();
        }
      }, 'image/png'),
    );
  }

  function ensureOverlayCanvas(): HTMLCanvasElement | undefined {
    if (!image.naturalWidth || !image.naturalHeight) return undefined;
    if (!overlay) {
      overlay = canvas(image.naturalWidth, image.naturalHeight);
      overlay.className = 'page-paint-overlay';
      overlay.setAttribute('aria-hidden', 'true');
      frame.append(overlay);
    }
    return overlay;
  }

  async function loadLayer(): Promise<void> {
    const current = await readPagePaint(file);
    if (current === displayed) return;
    if (!current && !overlay) return;
    if (!overlay) {
      overlay = canvas(1, 1);
      overlay.className = 'page-paint-overlay';
      overlay.setAttribute('aria-hidden', 'true');
      frame.append(overlay);
    }
    if (current) {
      const bitmap = await createImageBitmap(current);
      try {
        overlay.width = bitmap.width;
        overlay.height = bitmap.height;
        require2d(overlay, { willReadFrequently: true }).drawImage(bitmap, 0, 0);
      } finally {
        bitmap.close();
      }
    } else {
      require2d(overlay, { willReadFrequently: true }).clearRect(0, 0, overlay.width, overlay.height);
    }
    displayed = current;
    syncVisibility();
  }

  function refresh(): Promise<void> {
    if (stroke) return Promise.resolve();
    opening ??= loadLayer().finally(() => {
      opening = undefined;
    });
    return opening;
  }

  async function mode(next?: PagePaintSettings): Promise<void> {
    settings = next;
    lastPoint = undefined;
    if (settings) {
      core ??= await editorCore();
      await readerCore();
    }
    syncVisibility();
    onHistoryChange?.();
  }

  function point(event: PointerEvent): { x: number; y: number } {
    const bounds = image.getBoundingClientRect();
    const w = overlay?.width || image.naturalWidth || 1;
    const h = overlay?.height || image.naturalHeight || 1;
    return {
      x: ((event.clientX - bounds.left) * w) / Math.max(1, bounds.width),
      y: ((event.clientY - bounds.top) * h) / Math.max(1, bounds.height),
    };
  }

  function sampleEyedropper(event: PointerEvent): void {
    const bounds = image.getBoundingClientRect();
    const w = image.naturalWidth;
    const h = image.naturalHeight;
    if (!bounds.width || !bounds.height || !w || !h) return;
    const px = Math.max(0, Math.min(w - 1, Math.floor(((event.clientX - bounds.left) * w) / bounds.width)));
    const py = Math.max(0, Math.min(h - 1, Math.floor(((event.clientY - bounds.top) * h) / bounds.height)));
    const scratch = canvas(1, 1);
    try {
      const ctx = require2d(scratch, { willReadFrequently: true });
      ctx.drawImage(image, px, py, 1, 1, 0, 0, 1, 1);
      if (overlay) ctx.drawImage(overlay, px, py, 1, 1, 0, 0, 1, 1);
      const pxData = ctx.getImageData(0, 0, 1, 1).data;
      const hex = rgbToHex(pxData[0], pxData[1], pxData[2]);
      settings?.setColor?.(hex);
      trackFeatureUse('page_eyedropper');
      notify(tf('dyn.paint.pickedColor', 'Đã hút màu {color}.', { color: hex }));
    } finally {
      scratch.width = scratch.height = 0;
    }
  }

  function draw(event: PointerEvent): void {
    if (!core || !overlay || !stroke) return;
    const next = point(event);
    paintSegment(
      core,
      overlay,
      stroke.previous,
      next,
      stroke.radius,
      stroke.color,
      stroke.tool,
      stroke.clone ? { source: stroke.clone.ctx, dx: stroke.clone.dx, dy: stroke.clone.dy } : undefined,
    );
    if (stroke.clone) {
      positionCloneReticle({ x: next.x + stroke.clone.dx, y: next.y + stroke.clone.dy });
    }
    stroke.previous = next;
    lastPoint = next;
  }

  frame.addEventListener('pointerdown', event => {
    if (!settings || !core || opening || showingOriginal || stroke || event.button !== 0 || !event.isPrimary) {
      return;
    }
    if (!image.naturalWidth || !image.naturalHeight) return;
    if (event.altKey) {
      event.preventDefault();
      if (settings.clone) {
        cloneSource = point(event);
        positionCloneReticle(cloneSource);
        trackFeatureUse('page_clone_sample');
        notify(t('dyn.paint.cloneSampled', 'Đã lấy điểm mẫu Clone. Kéo chuột để nhân bản vùng ảnh.'));
      } else {
        sampleEyedropper(event);
      }
      updateCursor(event);
      return;
    }
    if (
      image.naturalWidth * image.naturalHeight > 24_000_000 ||
      Math.max(image.naturalWidth, image.naturalHeight) > 16_384
    ) {
      notify(t('dyn.paint.tooBig', 'Ảnh vượt giới hạn dùng cọ trên trình duyệt.'), true);
      return;
    }
    if (settings.clone && !cloneSource) {
      notify(t('dyn.paint.cloneNeedSample', 'Giữ Alt + Click trên ảnh để lấy điểm mẫu cần nhân bản trước.'), true);
      return;
    }
    const state = artwork.get(file);
    if (state?.saving) return;
    const cvs = ensureOverlayCanvas();
    if (!cvs) return;
    if (cvs.width !== image.naturalWidth || cvs.height !== image.naturalHeight) {
      notify(t('dyn.paint.mismatch', 'Lớp vẽ và trang có kích thước khác nhau.'), true);
      return;
    }
    event.preventDefault();
    pushUndo(cvs);
    try {
      frame.setPointerCapture?.(event.pointerId);
    } catch {}
    const pt = point(event);
    let cloneState: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D; dx: number; dy: number } | undefined;
    if (settings.clone && cloneSource) {
      const snap = canvas(cvs.width, cvs.height);
      const snapCtx = require2d(snap, { willReadFrequently: true });
      snapCtx.drawImage(image, 0, 0, cvs.width, cvs.height);
      snapCtx.drawImage(cvs, 0, 0, cvs.width, cvs.height);
      cloneState = {
        canvas: snap,
        ctx: snapCtx,
        dx: Math.round(cloneSource.x - pt.x),
        dy: Math.round(cloneSource.y - pt.y),
      };
    }
    const startPt = !settings.clone && event.shiftKey && lastPoint ? lastPoint : pt;
    stroke = {
      pointer: event.pointerId,
      previous: startPt,
      radius: settings.size() / 2,
      color: settings.color(),
      tool: settings.clone ? 2 : settings.erase ? 1 : 0,
      ...(cloneState ? { clone: cloneState } : {}),
    };
    draw(event);
    updateCursor(event);
  });
  frame.addEventListener('pointermove', event => {
    updateCursor(event);
    if (stroke?.pointer === event.pointerId) draw(event);
  });
  frame.addEventListener('pointerleave', () => {
    cursorRing.hidden = true;
  });
  frame.addEventListener('pointerup', event => {
    if (stroke?.pointer === event.pointerId) draw(event);
  });
  function finish(event: PointerEvent): void {
    if (stroke?.pointer !== event.pointerId || !overlay) return;
    const feature = stroke.tool === 2 ? 'page_clone' : stroke.tool === 1 ? 'page_erase' : 'page_brush';
    if (stroke.clone) {
      stroke.clone.canvas.width = stroke.clone.canvas.height = 0;
      positionCloneReticle(cloneSource);
    }
    stroke = undefined;
    persistLayer(overlay, feature);
  }
  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
    frame.addEventListener(event, finish);
  }

  return {
    mode,
    refresh,
    showOriginal(value: boolean) {
      showingOriginal = value;
      syncVisibility();
    },
    undo() {
      const prev = undoStack.pop();
      if (!prev || !overlay) return false;
      const ctx = require2d(overlay, { willReadFrequently: true });
      if (overlay.width * overlay.height <= 12_000_000) {
        redoStack.push(ctx.getImageData(0, 0, overlay.width, overlay.height));
        if (redoStack.length > MAX_PAINT_UNDO) redoStack.shift();
      }
      ctx.putImageData(prev, 0, 0);
      persistLayer(overlay, 'page_paint_undo');
      onHistoryChange?.();
      return true;
    },
    redo() {
      const next = redoStack.pop();
      if (!next || !overlay) return false;
      const ctx = require2d(overlay, { willReadFrequently: true });
      if (overlay.width * overlay.height <= 12_000_000) {
        undoStack.push(ctx.getImageData(0, 0, overlay.width, overlay.height));
        if (undoStack.length > MAX_PAINT_UNDO) undoStack.shift();
      }
      ctx.putImageData(next, 0, 0);
      persistLayer(overlay, 'page_paint_redo');
      onHistoryChange?.();
      return true;
    },
    get hasLayer() { return Boolean(artwork.get(file)?.blob); },
    get canUndo() {
      return undoStack.length > 0;
    },
    get canRedo() {
      return redoStack.length > 0;
    },
  };
}
