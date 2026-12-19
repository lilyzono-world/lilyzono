import { trackFeatureUse } from '../analytics.js';
import { isStudioReading } from '../app-mode.js';
import { type PageTool } from '../local-typeset/session.js';
import { setStatus } from '../status.js';
import { byId, maybeById } from '../types/dom.js';
import { altWheelZoom, attachTouchZoom, zoomAround } from './page-zoom.js';

export interface CanvasToolbarBrush {
  size(): number;
  color(): number;
  setColor?(hex: string): void;
}

export interface CanvasToolbarHandle {
  show(next: HTMLImageElement | undefined, mode: PageTool, nextFile: File | undefined): void;
  setBusy(value: boolean): void;
  /** Back to the default size: the whole page while editing, the reading width while reading. */
  fit(): void;
}

export function setupCanvasToolbar(
  surface: HTMLElement,
  selectTool: (tool: PageTool, brush: CanvasToolbarBrush) => Promise<void>,
): CanvasToolbarHandle {
  const rail = byId('canvas-toolrail');
  const tools = [...rail.querySelectorAll<HTMLButtonElement>('[data-page-tool]')];
  const size = byId<HTMLInputElement>('canvas-brush-size');
  const color = byId<HTMLInputElement>('canvas-brush-color');
  const brushOptions = byId('canvas-brush-options');
  const paintUndoBtn = maybeById<HTMLButtonElement>('paint-undo');
  const paintRedoBtn = maybeById<HTMLButtonElement>('paint-redo');
  const zoomLevel = byId('canvas-zoom-level');
  const deskZoom = byId('desk-zoom-value');
  const deskSlider = byId<HTMLInputElement>('desk-zoom-slider');
  const fit = byId<HTMLButtonElement>('canvas-fit');
  let image: HTMLImageElement | undefined;
  let file: File | undefined;
  let active: PageTool;
  let pending = false;
  let busy = false;
  let zoom: number | undefined;

  const brush: CanvasToolbarBrush = {
    size: () => Math.min(256, Math.max(1, size.valueAsNumber || 24)),
    color: () => parseInt(color.value.slice(1) + 'ff', 16),
    setColor(hex: string) {
      color.value = hex;
      color.dispatchEvent(new Event('input', { bubbles: true }));
    },
  };

  function updateTools(): void {
    for (const button of tools) {
      button.setAttribute('aria-pressed', String(button.dataset.pageTool === active));
      button.disabled = busy || pending;
    }
    const isPaintTool = active === 'brush' || active === 'erase' || active === 'clone';
    const isMaskTool = active === 'mask-add' || active === 'mask-erase';
    brushOptions.hidden = !isPaintTool && !isMaskTool;
    color.hidden = active !== 'brush';
    if (paintUndoBtn) paintUndoBtn.hidden = !isPaintTool;
    if (paintRedoBtn) paintRedoBtn.hidden = !isPaintTool;
  }

  for (const button of tools) {
    button.addEventListener('click', async () => {
      if (pending || busy) return;
      const next = button.dataset.pageTool as PageTool;
      pending = true;
      updateTools();
      try {
        await selectTool(next === active ? undefined : next, brush);
      } catch (error) {
        setStatus(error instanceof Error ? error.message : String(error), true);
      } finally {
        pending = false;
        updateTools();
      }
    });
  }

  function updateZoom(): void {
    const width = image?.naturalWidth;
    const shown = width && image ? image.getBoundingClientRect().width : 0;
    const pct = shown && width ? Math.round((100 * shown) / width) : undefined;
    zoomLevel.textContent = pct === undefined ? '—' : `${pct}%`;
    deskZoom.textContent = zoomLevel.textContent;
    deskSlider.disabled = pct === undefined;
    if (pct !== undefined) deskSlider.value = String(pct);
  }

  function fitImage(): void {
    if (image?.naturalWidth && image.naturalHeight) {
      const padding = getComputedStyle(surface);
      const width =
        surface.clientWidth - parseFloat(padding.paddingLeft) - parseFloat(padding.paddingRight);
      const header = image.closest('.qwen-page')?.querySelector<HTMLElement>('.file-selection-head');
      const height =
        surface.clientHeight -
        parseFloat(padding.paddingTop) -
        parseFloat(padding.paddingBottom) -
        (header ? header.offsetHeight + parseFloat(getComputedStyle(header).marginBottom) : 0);
      const byHeight = height >= 220 ? (height * image.naturalWidth) / image.naturalHeight : width;
      const fitted = surface.classList.contains('natural-zoom') || isStudioReading()
        ? width
        : Math.max(Math.min(width, 220), Math.min(width, byHeight));
      if (fitted > 0) surface.style.setProperty('--fitted-page-width', `${Math.floor(fitted)}px`);
    }
    updateZoom();
  }

  function resetZoom(): void {
    zoom = undefined;
    surface.removeAttribute('data-page-zoom');
    surface.style.removeProperty('--zoomed-page-width');
    surface.classList.remove('natural-zoom');
    fit.setAttribute('aria-pressed', 'true');
    fit.textContent = 'Vừa khung';
    fitImage();
  }

  function adjust(factor: number, point?: { x: number; y: number }): boolean | undefined {
    if (!image?.naturalWidth) return;
    const width = image.naturalWidth;
    const shown = image.getBoundingClientRect().width;
    if (!shown) return;
    const next = Math.min(
      Math.max(3, shown / width),
      Math.max(Math.min(0.06, shown / width), (zoom ?? shown / width) * factor),
    );
    if (Math.round(width * next) === Math.round(shown)) return false;
    const bounds = surface.getBoundingClientRect();
    const targetImage = image;
    zoomAround(
      surface,
      targetImage,
      point ?? { x: bounds.left + surface.clientWidth / 2, y: bounds.top + surface.clientHeight / 2 },
      () => {
        zoom = next;
        surface.dataset.pageZoom = 'true';
        surface.style.setProperty('--zoomed-page-width', `${Math.round(width * zoom)}px`);
        fit.setAttribute('aria-pressed', 'false');
        fit.textContent = 'Về vừa khung';
      },
    );
    updateZoom();
    return true;
  }

  const reportZoom = (): void => trackFeatureUse('page_zoom');
  deskSlider.addEventListener('input', () => {
    if (!image?.naturalWidth) return;
    const shown = image.getBoundingClientRect().width;
    if (shown > 0 && adjust((image.naturalWidth * deskSlider.valueAsNumber) / (100 * shown))) reportZoom();
  });
  for (const proxy of document.querySelectorAll<HTMLButtonElement>('#desk-zoom [data-desk-action]')) {
    proxy.addEventListener('click', () => byId(proxy.dataset.deskAction!).click());
  }
  altWheelZoom(surface, adjust, reportZoom);
  surface.addEventListener('wheel', event => {
    if (
      !event.shiftKey ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      (active !== 'brush' && active !== 'erase' && active !== 'clone' && active !== 'mask-add' && active !== 'mask-erase')
    ) {
      return;
    }
    event.preventDefault();
    const cur = brush.size();
    const delta = event.deltaY < 0 ? 4 : -4;
    size.value = String(Math.min(256, Math.max(4, cur + delta)));
  }, { passive: false });
  attachTouchZoom(surface, {
    shouldHandle: () =>
      !busy &&
      active !== 'brush' &&
      active !== 'erase' &&
      active !== 'clone' &&
      active !== 'room' &&
      active !== 'mask-add' &&
      active !== 'mask-erase' &&
      active !== 'mask-rect',
    zoom: (factor, point) => adjust(factor, point),
    onDoubleTap: point => {
      if (zoom !== undefined) {
        resetZoom();
        trackFeatureUse('page_fit');
        return true;
      }
      return adjust(2, point);
    },
    onGesture: reportZoom,
  });
  for (const [id, factor] of [
    ['canvas-zoom-out', 0.8],
    ['canvas-zoom-in', 1.25],
  ] as const) {
    byId(id).addEventListener('click', () => {
      if (adjust(factor)) reportZoom();
    });
  }
  byId('canvas-zoom-reset').addEventListener('click', () => {
    if (zoom !== undefined || surface.classList.contains('natural-zoom')) trackFeatureUse('page_fit');
    resetZoom();
  });
  fit.addEventListener('click', () => {
    if (image?.naturalWidth) trackFeatureUse('page_fit');
    if (zoom !== undefined) {
      resetZoom();
      return;
    }
    const natural = surface.classList.toggle('natural-zoom');
    fit.setAttribute('aria-pressed', String(!natural));
    fit.textContent = natural ? 'Vừa chiều ngang' : 'Vừa khung';
    fitImage();
  });
  const observer = new ResizeObserver(updateZoom);
  new ResizeObserver(fitImage).observe(surface);

  return {
    show(next, mode, nextFile) {
      if (image !== next) {
        if (image) {
          observer.unobserve(image);
          image.removeEventListener('load', fitImage);
        }
        image = next;
        rail.hidden = !image;
        surface.classList.toggle('has-canvas-tools', Boolean(image));
        if (image) {
          observer.observe(image);
          image.addEventListener('load', fitImage);
        }
      }
      if (file !== nextFile) {
        file = nextFile;
        resetZoom();
      }
      active = mode;
      updateTools();
      fitImage();
    },
    fit: resetZoom,
    setBusy(value) {
      busy = value;
      updateTools();
    },
  };
}
