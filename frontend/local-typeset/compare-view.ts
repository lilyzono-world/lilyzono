import { t, tf } from '../i18n.js';

/** Horizontal extent of something on screen, in CSS pixels. */
interface Span {
  left: number;
  right: number;
}

export interface CompareView {
  /** Where the divider stands, in percent of the page width: left of it is the original. */
  readonly percent: number;
  show(on: boolean): void;
  /** Cover the page with the original and no divider, whatever else is shown. */
  peek(on: boolean): void;
  /** Move the divider for a key pressed on the page. False when the key means nothing here. */
  move(key: string, large: boolean): boolean;
  relabel(): void;
}

const clampPercent = (percent: number): number => Math.max(0, Math.min(100, Math.round(percent * 10) / 10));

/** Left and right only: up and down keep scrolling the page, which compares it further down. */
export function splitAfterKey(percent: number, key: string, large = false): number | undefined {
  const step = large ? 10 : 1;
  if (key === 'ArrowLeft') return clampPercent(percent - step);
  if (key === 'ArrowRight') return clampPercent(percent + step);
  if (key === 'Home') return 0;
  if (key === 'End') return 100;
  return undefined;
}

/** The percentage nearest to the chosen one whose divider is on the visible part of a zoomed page. */
export function splitInView(percent: number, page: Span, canvas: Span, clear: Span): number {
  const width = page.right - page.left;
  const from = page.left >= canvas.left ? page.left : clear.left;
  const to = page.right <= canvas.right ? page.right : clear.right;
  if (width <= 0 || from > to) return percent;
  const x = page.left + (width * percent) / 100;
  return clampPercent(((Math.max(from, Math.min(to, x)) - page.left) / width) * 100);
}

/** The original over the result, split at a divider the user drags. Built the first time it is needed. */
export function setupCompareView(frame: HTMLElement, originalUrl: string): CompareView {
  let chosen = 50;
  let shown = 50;
  let open = false;
  let peeking = false;
  let parts: ReturnType<typeof build> | undefined;
  let drag: { pointer: number; offset: number } | undefined;
  let dragged = false;
  let scroller: HTMLElement | null = null;
  let focused: HTMLElement | null = null;
  let sizes: ResizeObserver | undefined;

  function build() {
    const layer = document.createElement('div');
    layer.className = 'split-compare-layer';
    layer.hidden = true;
    const side = (name: string) => {
      const part = document.createElement('div');
      part.className = `split-compare-side is-${name}`;
      const badge = document.createElement('span');
      badge.className = 'split-compare-badge';
      part.append(badge);
      return { part, badge };
    };
    const before = side('before');
    const after = side('after');
    const original = document.createElement('img');
    original.className = 'split-compare-before';
    original.alt = '';
    // Decoded with the frame that shows it, so the result never flashes in its place.
    original.decoding = 'sync';
    original.draggable = false;
    original.src = originalUrl;
    before.part.prepend(original);
    const divider = document.createElement('div');
    divider.className = 'split-compare-divider';
    divider.tabIndex = 0;
    divider.setAttribute('role', 'slider');
    divider.setAttribute('aria-orientation', 'horizontal');
    divider.setAttribute('aria-valuemin', '0');
    divider.setAttribute('aria-valuemax', '100');
    const knob = document.createElement('span');
    knob.className = 'split-compare-knob';
    divider.append(knob);
    layer.append(before.part, after.part, divider);
    layer.addEventListener('pointerdown', startDrag);
    layer.addEventListener('pointermove', event => {
      if (drag?.pointer === event.pointerId) dragTo(event.clientX);
    });
    for (const end of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
      layer.addEventListener(end, event => {
        if (drag?.pointer === event.pointerId) drag = undefined;
      });
    }
    // Letting go of the divider is not a click on the page, which hides the bars in full screen.
    layer.addEventListener('click', event => {
      if (dragged) event.stopPropagation();
    });
    divider.addEventListener('keydown', event => {
      if (event.ctrlKey || event.metaKey || event.altKey || !move(event.key, event.shiftKey)) return;
      event.preventDefault();
      event.stopPropagation();
    });
    frame.append(layer);
    return { layer, divider, before: before.badge, after: after.badge };
  }

  function draw(percent: number): void {
    shown = percent;
    if (!parts) return;
    parts.layer.style.setProperty('--split-pct', `${percent}%`);
    parts.divider.setAttribute('aria-valuenow', String(Math.round(percent)));
    parts.divider.setAttribute('aria-valuetext', tf('dyn.compare.value', '{percent}% bản gốc', { percent: Math.round(percent) }));
  }

  /** The canvas on screen, and the part of it clear of the tool rail and the bars beside the page. */
  function view(surface: HTMLElement): { canvas: Span; clear: Span } {
    const { left } = surface.getBoundingClientRect();
    const right = left + surface.clientWidth;
    const { paddingLeft, paddingRight } = getComputedStyle(surface);
    return { canvas: { left, right }, clear: { left: left + parseFloat(paddingLeft), right: right - parseFloat(paddingRight) } };
  }

  /** A zoomed page takes the divider along when it scrolls; stop it at the edge of the view, within reach. */
  function follow(): void {
    if (!parts || !scroller || drag) return;
    const { canvas, clear } = view(scroller);
    draw(splitInView(chosen, parts.layer.getBoundingClientRect(), canvas, clear));
  }

  function dragTo(clientX: number): void {
    const page = parts!.layer.getBoundingClientRect();
    if (page.width <= 0) return;
    chosen = clampPercent(((clientX - drag!.offset - page.left) / page.width) * 100);
    draw(chosen);
  }

  function startDrag(event: PointerEvent): void {
    const { layer, divider } = parts!;
    const held = divider.contains(event.target as Node);
    dragged = false;
    // Beside the divider a finger scrolls and pinches the page; a mouse has the wheel for that.
    if (!open || event.button !== 0 || !event.isPrimary || (event.pointerType === 'touch' && !held)) return;
    event.preventDefault();
    event.stopPropagation();
    dragged = true;
    const page = layer.getBoundingClientRect();
    drag = { pointer: event.pointerId, offset: held ? event.clientX - (page.left + (page.width * shown) / 100) : 0 };
    divider.setPointerCapture(event.pointerId);
    divider.focus({ preventScroll: true });
    dragTo(event.clientX);
  }

  function move(key: string, large: boolean): boolean {
    const next = open ? splitAfterKey(shown, key, large) : undefined;
    if (next === undefined) return false;
    chosen = next;
    draw(next);
    if (parts && scroller) {
      // Past the edge of the view the page scrolls along with the divider.
      const page = parts.layer.getBoundingClientRect();
      const x = page.left + (page.width * next) / 100;
      const { left, right } = view(scroller).clear;
      scroller.scrollLeft += Math.max(0, x - right) + Math.min(0, x - left);
    }
    return true;
  }

  function sync(): void {
    if (!parts) {
      if (!open && !peeking) return;
      parts = build();
      relabel();
    }
    parts.layer.hidden = !open && !peeking;
    parts.layer.classList.toggle('is-peek', peeking);
  }

  function relabel(): void {
    if (!parts) return;
    parts.before.textContent = t('dyn.compare.original', 'Bản gốc');
    parts.after.textContent = t('dyn.compare.result', 'Thành phẩm');
    parts.divider.setAttribute('aria-label', t('dyn.compare.divider', 'Vạch chia bản gốc và thành phẩm'));
    draw(shown);
  }

  return {
    get percent() {
      return shown;
    },
    show(on) {
      if (on === open) return;
      open = on;
      drag = undefined;
      if (on) {
        focused = document.activeElement as HTMLElement | null;
        // Opened again it is where it was, unless one of the pages would hardly be seen.
        if (chosen < 5 || chosen > 95) chosen = 50;
        draw(chosen);
      } else if (parts && parts.divider === document.activeElement) {
        focused?.focus({ preventScroll: true });
      }
      sync();
      scroller?.removeEventListener('scroll', follow);
      sizes?.disconnect();
      scroller = on ? frame.closest<HTMLElement>('.canvas-surface') : null;
      if (!on || !scroller) return;
      scroller.addEventListener('scroll', follow, { passive: true });
      sizes = new ResizeObserver(follow);
      sizes.observe(frame);
      sizes.observe(scroller);
    },
    peek(on) {
      peeking = on;
      sync();
    },
    move,
    relabel,
  };
}
