import { canvas as makeCanvas } from '../layer-editor/pixels.js';
import { require2d } from '../types/dom.js';
import type { NormalizedBox } from '../types/domain.js';

export type MaskToolKind = 'mask-add' | 'mask-erase' | 'mask-rect';

export interface MaskEditorController {
  mode(tool?: MaskToolKind, getSize?: () => number): void;
  setVisible(visible: boolean): void;
  setOpacity(opacity: number): void;
  fillBoxes(boxes: ReadonlyArray<NormalizedBox>, padPx?: number): boolean;
  setMaskBlob(blob: Blob): Promise<void>;
  exportMaskBlob(): Promise<Blob | null>;
  dilate(radius?: number): boolean;
  erode(radius?: number): boolean;
  undo(): boolean;
  redo(): boolean;
  clear(): void;
  readonly hasMask: boolean;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
}

interface MaskCacheEntry {
  blob?: Blob;
  saving?: Promise<void>;
}

const MASK_CACHE = new WeakMap<Blob, MaskCacheEntry>();
const MAX_MASK_UNDO = 25;

export async function readPageMask(image: Blob): Promise<Blob | undefined> {
  // A new stroke, reset or restore may supersede the encode we are waiting for.
  let entry = MASK_CACHE.get(image);
  while (entry?.saving) {
    await entry.saving;
    entry = MASK_CACHE.get(image);
  }
  return entry?.blob;
}

export function restorePageMask(image: Blob, blob?: Blob | null): void {
  if (blob) MASK_CACHE.set(image, { blob });
  else MASK_CACHE.delete(image);
}

/** Morphologically dilates the alpha channel of an RGBA pixel buffer by `radius` pixels. */
export function dilateAlphaBuffer(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  radius: number,
): Uint8ClampedArray {
  const r = Math.max(0, Math.min(12, Math.round(radius)));
  if (r <= 0 || width <= 0 || height <= 0) return rgba.slice();
  const horiz = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      let maxA = 0;
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(width - 1, x + r);
      for (let kx = x0; kx <= x1; kx++) {
        const a = rgba[(row + kx) * 4 + 3];
        if (a > maxA) {
          maxA = a;
          if (maxA === 255) break;
        }
      }
      horiz[row + x] = maxA;
    }
  }
  const out = new Uint8ClampedArray(rgba.length);
  out.set(rgba);
  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(height - 1, y + r);
    const row = y * width;
    for (let x = 0; x < width; x++) {
      let maxA = 0;
      for (let ky = y0; ky <= y1; ky++) {
        const a = horiz[ky * width + x];
        if (a > maxA) {
          maxA = a;
          if (maxA === 255) break;
        }
      }
      out[(row + x) * 4 + 3] = maxA;
    }
  }
  return out;
}

function morphMaskCanvas(targetCanvas: HTMLCanvasElement, radius: number, expand: boolean): boolean {
  const { width, height } = targetCanvas;
  if (width <= 0 || height <= 0) return false;
  const ctx = require2d(targetCanvas, { willReadFrequently: true });
  const img = ctx.getImageData(0, 0, width, height);
  let hasAlpha = false;
  for (let i = 3; i < img.data.length; i += 4) {
    if (img.data[i] > 0) {
      hasAlpha = true;
      break;
    }
  }
  if (!hasAlpha) return false;
  const transformed = expand
    ? dilateAlphaBuffer(img.data, width, height, radius)
    : erodeAlphaBuffer(img.data, width, height, radius);
  for (let i = 0; i < transformed.length; i += 4) {
    if (transformed[i + 3] >= 16) {
      img.data[i] = 239;
      img.data[i + 1] = 68;
      img.data[i + 2] = 68;
      img.data[i + 3] = 255;
    } else {
      img.data[i] = 0;
      img.data[i + 1] = 0;
      img.data[i + 2] = 0;
      img.data[i + 3] = 0;
    }
  }
  ctx.putImageData(img, 0, 0);
  return true;
}

/** Morphologically erodes (shrinks) the alpha channel of an RGBA pixel buffer by `radius` pixels. */
export function erodeAlphaBuffer(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  radius: number,
): Uint8ClampedArray {
  const r = Math.max(0, Math.min(12, Math.round(radius)));
  if (r <= 0 || width <= 0 || height <= 0) return rgba.slice();
  const horiz = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      let minA = 255;
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(width - 1, x + r);
      if (x - r < 0 || x + r >= width) minA = 0;
      for (let kx = x0; kx <= x1 && minA > 0; kx++) {
        const a = rgba[(row + kx) * 4 + 3];
        if (a < minA) minA = a;
      }
      horiz[row + x] = minA;
    }
  }
  const out = new Uint8ClampedArray(rgba.length);
  out.set(rgba);
  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(height - 1, y + r);
    const row = y * width;
    for (let x = 0; x < width; x++) {
      let minA = y - r < 0 || y + r >= height ? 0 : 255;
      for (let ky = y0; ky <= y1 && minA > 0; ky++) {
        const a = horiz[ky * width + x];
        if (a < minA) minA = a;
      }
      out[(row + x) * 4 + 3] = minA;
    }
  }
  return out;
}

export function dilateMaskCanvas(targetCanvas: HTMLCanvasElement, radius = 2): boolean {
  return morphMaskCanvas(targetCanvas, radius, true);
}

export function erodeMaskCanvas(targetCanvas: HTMLCanvasElement, radius = 2): boolean {
  return morphMaskCanvas(targetCanvas, radius, false);
}

export function fillBoxesOnMaskCanvas(
  targetCanvas: HTMLCanvasElement,
  boxes: ReadonlyArray<NormalizedBox>,
  padPx = 4,
): boolean {
  const { width, height } = targetCanvas;
  if (width <= 0 || height <= 0 || !boxes.length) return false;
  const ctx = require2d(targetCanvas, { willReadFrequently: true });
  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = '#ef4444';
  let drew = false;
  for (const box of boxes) {
    const left = Math.max(0, Math.floor(box.left * width) - padPx);
    const top = Math.max(0, Math.floor(box.top * height) - padPx);
    const right = Math.min(width, Math.ceil(box.right * width) + padPx);
    const bottom = Math.min(height, Math.ceil(box.bottom * height) + padPx);
    if (right > left && bottom > top) {
      ctx.fillRect(left, top, right - left, bottom - top);
      drew = true;
    }
  }
  ctx.restore();
  return drew;
}

export function fillRectOnMaskCanvas(
  targetCanvas: HTMLCanvasElement,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): boolean {
  const { width, height } = targetCanvas;
  if (width <= 0 || height <= 0) return false;
  const left = Math.max(0, Math.min(width, Math.floor(Math.min(x0, x1))));
  const top = Math.max(0, Math.min(height, Math.floor(Math.min(y0, y1))));
  const right = Math.max(0, Math.min(width, Math.ceil(Math.max(x0, x1))));
  const bottom = Math.max(0, Math.min(height, Math.ceil(Math.max(y0, y1))));
  if (right - left < 2 || bottom - top < 2) return false;
  const ctx = require2d(targetCanvas, { willReadFrequently: true });
  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = '#ef4444';
  ctx.fillRect(left, top, right - left, bottom - top);
  ctx.restore();
  return true;
}

function canvasHasAlpha(targetCanvas?: HTMLCanvasElement): boolean {
  if (!targetCanvas || targetCanvas.width <= 0 || targetCanvas.height <= 0) return false;
  const data = require2d(targetCanvas, { willReadFrequently: true }).getImageData(
    0,
    0,
    targetCanvas.width,
    targetCanvas.height,
  ).data;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] > 0) return true;
  }
  return false;
}

export function setupMaskEditor(
  image: HTMLImageElement,
  frame: HTMLElement,
  file: Blob,
  notify: (message: string, error?: boolean) => void,
  onMaskChange: () => void,
  onSave?: () => void,
): MaskEditorController {
  let overlay: HTMLCanvasElement | undefined;
  let visible = false;
  let maskOpacity = 0.52;
  let activeTool: MaskToolKind | undefined;
  let readBrushSize: (() => number) | undefined;
  let hasPixels = false;
  let stroke:
    | {
        pointer: number;
        prev: { x: number; y: number };
        start: { x: number; y: number };
        radius: number;
        erase: boolean;
        rectDrag?: boolean;
      }
    | undefined;
  let lastPoint: { x: number; y: number } | undefined;
  const undoStack: ImageData[] = [];
  const redoStack: ImageData[] = [];

  const cursorRing = document.createElement('div');
  cursorRing.className = 'koharu-brush-cursor';
  cursorRing.setAttribute('aria-hidden', 'true');
  cursorRing.hidden = true;
  const rectPreview = document.createElement('div');
  rectPreview.className = 'koharu-mask-rect-preview';
  rectPreview.setAttribute('aria-hidden', 'true');
  rectPreview.hidden = true;
  frame.append(cursorRing, rectPreview);

  const ensureCanvas = (): HTMLCanvasElement | null => {
    const w = image.naturalWidth || 0;
    const h = image.naturalHeight || 0;
    if (!w || !h) return null;
    if (!overlay) {
      overlay = makeCanvas(w, h);
      overlay.className = 'koharu-mask-overlay';
      overlay.setAttribute('aria-hidden', 'true');
      overlay.hidden = !visible;
      if (overlay.style) overlay.style.opacity = String(maskOpacity);
      frame.append(overlay);
    } else if (overlay.width !== w || overlay.height !== h) {
      overlay.width = w;
      overlay.height = h;
    }
    return overlay;
  };

  const updateCursorRing = (event: PointerEvent): void => {
    if (!activeTool || activeTool === 'mask-rect') {
      cursorRing.hidden = true;
      return;
    }
    const cvs = ensureCanvas();
    const rect = image.getBoundingClientRect?.();
    if (!cvs || !rect || !rect.width || !rect.height) {
      cursorRing.hidden = true;
      return;
    }
    const radius = Math.max(2, Math.min(128, Math.round((readBrushSize?.() ?? 24) / 2)));
    const diameterPx = Math.max(6, Math.round((radius * 2 * rect.width) / cvs.width));
    if (!cursorRing.style) (cursorRing as unknown as { style: Record<string, string> }).style = {};
    Object.assign(cursorRing.style, {
      left: `${((event.clientX - rect.left) / rect.width) * 100}%`,
      top: `${((event.clientY - rect.top) / rect.height) * 100}%`,
      width: `${diameterPx}px`,
      height: `${diameterPx}px`,
    });
    cursorRing.classList?.toggle?.('is-erase', activeTool === 'mask-erase');
    cursorRing.hidden = false;
  };

  const syncClass = (): void => {
    const active = Boolean(activeTool);
    if (visible || active) ensureCanvas();
    if (overlay) {
      overlay.hidden = !(visible || active);
      if (overlay.style) overlay.style.opacity = String(maskOpacity);
    }
    if (!active) {
      cursorRing.hidden = true;
      rectPreview.hidden = true;
    }
    frame.classList?.toggle?.('mask-editing', active);
    frame.classList?.toggle?.('show-mask', visible || active);
  };

  const pushUndo = (cvs: HTMLCanvasElement): void => {
    redoStack.length = 0;
    if (cvs.width * cvs.height > 12_000_000) return;
    const snap = require2d(cvs, { willReadFrequently: true }).getImageData(0, 0, cvs.width, cvs.height);
    undoStack.push(snap);
    if (undoStack.length > MAX_MASK_UNDO) undoStack.shift();
  };

  const persistMaskCache = (): Promise<void> => {
    if (!overlay || !hasPixels) {
      MASK_CACHE.delete(file);
      return Promise.resolve();
    }
    const target = overlay;
    const entry: MaskCacheEntry = { blob: MASK_CACHE.get(file)?.blob };
    entry.saving = new Promise<Blob | null>(resolve => target.toBlob(resolve, 'image/png')).then(blob => {
      // Only update this encode's entry. Never put a superseded or cleared mask back.
      if (blob) entry.blob = blob;
      entry.saving = undefined;
    });
    MASK_CACHE.set(file, entry);
    return entry.saving;
  };

  const cached = MASK_CACHE.get(file);
  if (cached?.blob) {
    void setMaskBlobInternal(cached.blob, false);
  }

  async function setMaskBlobInternal(blob: Blob, shouldSave = true): Promise<void> {
    const bmp = await createImageBitmap(blob);
    try {
      const cvs = overlay ?? makeCanvas(bmp.width, bmp.height);
      if (!overlay) {
        overlay = cvs;
        overlay.className = 'koharu-mask-overlay';
        overlay.setAttribute('aria-hidden', 'true');
        overlay.hidden = !visible;
        frame.append(overlay);
      } else if (cvs.width !== bmp.width || cvs.height !== bmp.height) {
        cvs.width = bmp.width;
        cvs.height = bmp.height;
      }
      const ctx = require2d(cvs, { willReadFrequently: true });
      ctx.clearRect(0, 0, cvs.width, cvs.height);
      ctx.drawImage(bmp, 0, 0);
      hasPixels = canvasHasAlpha(cvs);
      MASK_CACHE.set(file, { blob });
      syncClass();
      onMaskChange();
      if (shouldSave) onSave?.();
    } finally {
      bmp.close();
    }
  }

  const pointerPoint = (event: PointerEvent, cvs: HTMLCanvasElement): { x: number; y: number } => {
    const rect = image.getBoundingClientRect();
    if (!rect.width || !rect.height) return { x: 0, y: 0 };
    return {
      x: ((event.clientX - rect.left) * cvs.width) / rect.width,
      y: ((event.clientY - rect.top) * cvs.height) / rect.height,
    };
  };

  const drawSegment = (
    cvs: HTMLCanvasElement,
    from: { x: number; y: number },
    to: { x: number; y: number },
    radius: number,
    erase: boolean,
  ): void => {
    const ctx = require2d(cvs, { willReadFrequently: true });
    ctx.save();
    ctx.globalCompositeOperation = erase ? 'destination-out' : 'source-over';
    ctx.strokeStyle = '#ef4444';
    ctx.fillStyle = '#ef4444';
    ctx.lineWidth = Math.max(2, radius * 2);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(to.x, to.y, Math.max(1, radius), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  };

  frame.addEventListener?.('pointerdown', event => {
    if (!activeTool || stroke || event.button !== 0 || !event.isPrimary) return;
    if (
      image.naturalWidth * image.naturalHeight > 24_000_000 ||
      Math.max(image.naturalWidth, image.naturalHeight) > 16_384
    ) {
      notify('Ảnh vượt giới hạn dùng cọ Mask trên trình duyệt.', true);
      return;
    }
    const cvs = ensureCanvas();
    if (!cvs) return;
    const pt = pointerPoint(event, cvs);
    if (activeTool === 'mask-rect') {
      stroke = { pointer: event.pointerId, prev: pt, start: pt, radius: 0, erase: false, rectDrag: true };
      try {
        frame.setPointerCapture?.(event.pointerId);
      } catch {}
      if (!rectPreview.style) (rectPreview as unknown as { style: Record<string, string> }).style = {};
      Object.assign(rectPreview.style, {
        left: `${(pt.x / cvs.width) * 100}%`,
        top: `${(pt.y / cvs.height) * 100}%`,
        width: '0%',
        height: '0%',
      });
      rectPreview.hidden = false;
      cursorRing.hidden = true;
      event.preventDefault();
      return;
    }
    pushUndo(cvs);
    const radius = Math.max(2, Math.min(128, Math.round((readBrushSize?.() ?? 24) / 2)));
    const erase = activeTool === 'mask-erase';
    stroke = { pointer: event.pointerId, prev: pt, start: pt, radius, erase };
    try {
      frame.setPointerCapture?.(event.pointerId);
    } catch {}
    const startPt = event.shiftKey && lastPoint ? lastPoint : pt;
    drawSegment(cvs, startPt, pt, radius, erase);
    lastPoint = pt;
    updateCursorRing(event);
    if (!erase) hasPixels = true;
    event.preventDefault();
  });

  frame.addEventListener?.('pointermove', event => {
    updateCursorRing(event);
    if (!stroke || stroke.pointer !== event.pointerId || !overlay) return;
    const pt = pointerPoint(event, overlay);
    if (stroke.rectDrag) {
      const l = Math.max(0, Math.min(stroke.start.x, pt.x));
      const t = Math.max(0, Math.min(stroke.start.y, pt.y));
      const r = Math.min(overlay.width, Math.max(stroke.start.x, pt.x));
      const b = Math.min(overlay.height, Math.max(stroke.start.y, pt.y));
      if (!rectPreview.style) (rectPreview as unknown as { style: Record<string, string> }).style = {};
      Object.assign(rectPreview.style, {
        left: `${(l / overlay.width) * 100}%`,
        top: `${(t / overlay.height) * 100}%`,
        width: `${((r - l) / overlay.width) * 100}%`,
        height: `${((b - t) / overlay.height) * 100}%`,
      });
      stroke.prev = pt;
      return;
    }
    drawSegment(overlay, stroke.prev, pt, stroke.radius, stroke.erase);
    stroke.prev = pt;
    lastPoint = pt;
  });

  frame.addEventListener?.('pointerleave', () => {
    cursorRing.hidden = true;
  });

  const endStroke = (event: PointerEvent): void => {
    if (!stroke || stroke.pointer !== event.pointerId) return;
    const current = stroke;
    stroke = undefined;
    if (current.rectDrag && overlay) {
      rectPreview.hidden = true;
      pushUndo(overlay);
      const drew = fillRectOnMaskCanvas(
        overlay,
        current.start.x,
        current.start.y,
        current.prev.x,
        current.prev.y,
      );
      if (drew) {
        hasPixels = true;
        void persistMaskCache();
        onMaskChange();
        onSave?.();
      } else {
        undoStack.pop();
      }
      return;
    }
    if (current.erase && overlay) hasPixels = canvasHasAlpha(overlay);
    void persistMaskCache();
    onMaskChange();
    onSave?.();
  };

  frame.addEventListener?.('pointerup', endStroke);
  frame.addEventListener?.('pointercancel', endStroke);

  return {
    mode(tool, getSize) {
      activeTool = tool;
      readBrushSize = getSize;
      lastPoint = undefined;
      if (tool) visible = true;
      syncClass();
    },
    setVisible(next) {
      visible = next;
      syncClass();
    },
    setOpacity(next) {
      maskOpacity = Math.max(0.15, Math.min(0.95, Number.isFinite(next) ? next : 0.52));
      if (overlay?.style) overlay.style.opacity = String(maskOpacity);
    },
    fillBoxes(boxes, padPx = 4) {
      const cvs = ensureCanvas();
      if (!cvs || !boxes.length) return false;
      pushUndo(cvs);
      const drew = fillBoxesOnMaskCanvas(cvs, boxes, padPx);
      if (drew) {
        hasPixels = true;
        visible = true;
        syncClass();
        void persistMaskCache();
        onMaskChange();
        onSave?.();
      } else {
        undoStack.pop();
      }
      return drew;
    },
    async setMaskBlob(blob) {
      const cvs = ensureCanvas();
      if (cvs) pushUndo(cvs);
      await setMaskBlobInternal(blob, true);
    },
    async exportMaskBlob() {
      if (!overlay || !hasPixels) return null;
      return new Promise<Blob | null>(resolve => overlay!.toBlob(resolve, 'image/png'));
    },
    dilate(radius = 2) {
      const cvs = ensureCanvas();
      if (!cvs || !hasPixels) return false;
      pushUndo(cvs);
      const changed = dilateMaskCanvas(cvs, radius);
      if (changed) {
        hasPixels = true;
        void persistMaskCache();
        onMaskChange();
        onSave?.();
      } else {
        undoStack.pop();
      }
      return changed;
    },
    erode(radius = 2) {
      const cvs = ensureCanvas();
      if (!cvs || !hasPixels) return false;
      pushUndo(cvs);
      const changed = erodeMaskCanvas(cvs, radius);
      if (changed) {
        hasPixels = canvasHasAlpha(cvs);
        void persistMaskCache();
        onMaskChange();
        onSave?.();
      } else {
        undoStack.pop();
      }
      return changed;
    },
    undo() {
      const prev = undoStack.pop();
      const cvs = overlay;
      if (!prev || !cvs) return false;
      const ctx = require2d(cvs, { willReadFrequently: true });
      if (cvs.width * cvs.height <= 12_000_000) {
        redoStack.push(ctx.getImageData(0, 0, cvs.width, cvs.height));
        if (redoStack.length > MAX_MASK_UNDO) redoStack.shift();
      }
      ctx.putImageData(prev, 0, 0);
      hasPixels = canvasHasAlpha(cvs);
      void persistMaskCache();
      onMaskChange();
      onSave?.();
      return true;
    },
    redo() {
      const next = redoStack.pop();
      const cvs = overlay;
      if (!next || !cvs) return false;
      const ctx = require2d(cvs, { willReadFrequently: true });
      if (cvs.width * cvs.height <= 12_000_000) {
        undoStack.push(ctx.getImageData(0, 0, cvs.width, cvs.height));
        if (undoStack.length > MAX_MASK_UNDO) undoStack.shift();
      }
      ctx.putImageData(next, 0, 0);
      hasPixels = canvasHasAlpha(cvs);
      void persistMaskCache();
      onMaskChange();
      onSave?.();
      return true;
    },
    clear() {
      if (!overlay || !hasPixels) return;
      pushUndo(overlay);
      require2d(overlay, { willReadFrequently: true }).clearRect(0, 0, overlay.width, overlay.height);
      hasPixels = false;
      MASK_CACHE.delete(file);
      onMaskChange();
      onSave?.();
    },
    get hasMask() {
      return hasPixels;
    },
    get canUndo() {
      return undoStack.length > 0;
    },
    get canRedo() {
      return redoStack.length > 0;
    },
  };
}
