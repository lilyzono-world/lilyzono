export function zoomAround(
  scroller: HTMLElement,
  image: HTMLElement,
  point: { x: number; y: number },
  apply: () => void,
  scrollPage = false,
): void {
  const before = image.getBoundingClientRect();
  if (!before.width || !before.height) return;
  const x = Math.max(0, Math.min(1, (point.x - before.left) / before.width));
  const y = Math.max(0, Math.min(1, (point.y - before.top) / before.height));
  apply();
  const after = image.getBoundingClientRect();
  const dx = after.left + x * after.width - (before.left + x * before.width);
  const dy = after.top + y * after.height - (before.top + y * before.height);
  scroller.scrollLeft += dx;
  if (scrollPage) window.scrollBy(0, dy);
  else scroller.scrollTop += dy;
}

export function altWheelZoom(
  element: HTMLElement,
  zoom: (factor: number, point: { x: number; y: number }, target: EventTarget | null) => boolean | undefined,
  onGesture?: () => void,
): void {
  let lastStep = -Infinity;
  element.addEventListener(
    'wheel',
    event => {
      if (!event.altKey || !event.deltaY) return;
      const factor = event.deltaY < 0 ? 1.2 : 1 / 1.2;
      if (!zoom(factor, { x: event.clientX, y: event.clientY }, event.target)) return;
      event.preventDefault();
      const now = Date.now();
      if (now - lastStep >= 250) onGesture?.();
      lastStep = now;
    },
    { passive: false },
  );
}

export interface TouchZoomOptions {
  shouldHandle?: (target: EventTarget | null) => boolean;
  zoom: (factor: number, point: { x: number; y: number }, target: EventTarget | null) => boolean | undefined;
  onDoubleTap?: (point: { x: number; y: number }, target: EventTarget | null) => boolean | void;
  onGesture?: () => void;
}

export interface TouchZoomHandle {
  isRecentGesture: () => boolean;
}

const TOUCH_ZOOM_IGNORE =
  'button, a, summary, input, select, textarea, .dialogue-inspector, .inline-bubble-editor, .page-output-menu';

export function attachTouchZoom(element: HTMLElement, options: TouchZoomOptions): TouchZoomHandle {
  let pinchDist = 0;
  let pinchTarget: EventTarget | null = null;
  let pinchMid = { x: 0, y: 0 };
  let pinchActive = false;
  let singleMoved = false;
  let singleStart: { x: number; y: number } | undefined;
  let lastTap: { time: number; x: number; y: number } | undefined;
  let recentGestureUntil = 0;
  let lastReport = -Infinity;

  const touchDistance = (a: Touch, b: Touch): number => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
  const touchMidpoint = (a: Touch, b: Touch) => ({
    x: (a.clientX + b.clientX) / 2,
    y: (a.clientY + b.clientY) / 2,
  });

  const markGesture = (): void => {
    recentGestureUntil = Date.now() + 340;
    const now = Date.now();
    if (now - lastReport >= 350) {
      options.onGesture?.();
      lastReport = now;
    }
  };

  element.addEventListener?.(
    'touchstart',
    event => {
      if (options.shouldHandle && !options.shouldHandle(event.target)) return;
      if (event.touches.length === 2) {
        pinchActive = true;
        singleStart = undefined;
        pinchDist = touchDistance(event.touches[0], event.touches[1]);
        pinchMid = touchMidpoint(event.touches[0], event.touches[1]);
        pinchTarget = event.target;
        return;
      }
      if (event.touches.length === 1 && !pinchActive) {
        singleStart = { x: event.touches[0].clientX, y: event.touches[0].clientY };
        singleMoved = false;
      } else {
        singleStart = undefined;
      }
    },
    { passive: true },
  );

  element.addEventListener?.(
    'touchmove',
    event => {
      if (event.touches.length === 2 && pinchActive) {
        const nextDist = touchDistance(event.touches[0], event.touches[1]);
        const mid = touchMidpoint(event.touches[0], event.touches[1]);
        if (pinchDist > 12 && nextDist > 12) {
          const factor = nextDist / pinchDist;
          if (Math.abs(factor - 1) >= 0.015) {
            if (options.zoom(factor, mid, pinchTarget)) {
              markGesture();
            }
            pinchDist = nextDist;
            pinchMid = mid;
          }
        }
        event.preventDefault?.();
        return;
      }
      if (singleStart && event.touches.length === 1) {
        const dx = event.touches[0].clientX - singleStart.x;
        const dy = event.touches[0].clientY - singleStart.y;
        if (Math.hypot(dx, dy) > 12) singleMoved = true;
      }
    },
    { passive: false },
  );

  const endTouch = (event: TouchEvent): void => {
    if (pinchActive && event.touches.length < 2) {
      pinchActive = false;
      pinchDist = 0;
      recentGestureUntil = Date.now() + 340;
      return;
    }
    if (
      options.onDoubleTap &&
      singleStart &&
      !singleMoved &&
      event.touches.length === 0 &&
      event.changedTouches.length === 1
    ) {
      const target = event.target as HTMLElement | null;
      if (target?.closest?.(TOUCH_ZOOM_IGNORE)) {
        singleStart = undefined;
        return;
      }
      const touch = event.changedTouches[0];
      const now = Date.now();
      const prev = lastTap;
      if (
        prev &&
        now - prev.time <= 280 &&
        Math.hypot(touch.clientX - prev.x, touch.clientY - prev.y) <= 28
      ) {
        lastTap = undefined;
        singleStart = undefined;
        if (options.onDoubleTap({ x: touch.clientX, y: touch.clientY }, event.target) !== false) {
          markGesture();
        }
        return;
      }
      lastTap = { time: now, x: touch.clientX, y: touch.clientY };
    }
    singleStart = undefined;
  };

  element.addEventListener?.('touchend', endTouch, { passive: true });
  element.addEventListener?.(
    'touchcancel',
    () => {
      pinchActive = false;
      pinchDist = 0;
      singleStart = undefined;
    },
    { passive: true },
  );

  return {
    isRecentGesture: () => Date.now() < recentGestureUntil,
  };
}
