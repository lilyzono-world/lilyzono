import { trackFeatureUse, trackUsage } from '../analytics.js';
import { onUiLanguageChange, t, tf } from '../i18n.js';
import { asNormalizedBox, type DialogueEntry, type NormalizedBox, type Point } from '../types/domain.js';
import { type EditorCoreExports } from '../types/wasm.js';
import { editorCore } from './wasm.js';

const corners = ['nw', 'ne', 'sw', 'se'] as const;

function place(element: HTMLElement, box: NormalizedBox): void {
  if (!element.style) (element as unknown as { style: Record<string, string> }).style = {};
  Object.assign(element.style, {
    left: box.left * 100 + '%',
    top: box.top * 100 + '%',
    width: (box.right - box.left) * 100 + '%',
    height: (box.bottom - box.top) * 100 + '%',
  });
}

export function snapMovedBox(
  box: NormalizedBox,
  peers: ReadonlyArray<NormalizedBox>,
  threshold = 0.008,
): { box: NormalizedBox; snapX: number | null; snapY: number | null } {
  const xTargets = [0.5];
  const yTargets = [0.5];
  for (const peer of peers) {
    xTargets.push(peer.left, (peer.left + peer.right) / 2, peer.right);
    yTargets.push(peer.top, (peer.top + peer.bottom) / 2, peer.bottom);
  }
  const boxXs = [box.left, (box.left + box.right) / 2, box.right];
  let bestDx = 0;
  let bestDistX = threshold + 1e-9;
  let snapX: number | null = null;
  for (const bx of boxXs) {
    for (const tx of xTargets) {
      const dx = tx - bx;
      const dist = Math.abs(dx);
      if (dist < bestDistX && box.left + dx >= -1e-6 && box.right + dx <= 1 + 1e-6) {
        bestDistX = dist;
        bestDx = dx;
        snapX = tx;
      }
    }
  }
  const boxYs = [box.top, (box.top + box.bottom) / 2, box.bottom];
  let bestDy = 0;
  let bestDistY = threshold + 1e-9;
  let snapY: number | null = null;
  for (const by of boxYs) {
    for (const ty of yTargets) {
      const dy = ty - by;
      const dist = Math.abs(dy);
      if (dist < bestDistY && box.top + dy >= -1e-6 && box.bottom + dy <= 1 + 1e-6) {
        bestDistY = dist;
        bestDy = dy;
        snapY = ty;
      }
    }
  }
  if (snapX === null && snapY === null) {
    return { box, snapX: null, snapY: null };
  }
  return {
    box: asNormalizedBox({
      left: Math.max(0, Math.min(1, box.left + bestDx)),
      right: Math.max(0, Math.min(1, box.right + bestDx)),
      top: Math.max(0, Math.min(1, box.top + bestDy)),
      bottom: Math.max(0, Math.min(1, box.bottom + bestDy)),
    }),
    snapX,
    snapY,
  };
}

export interface RoomEditorHandle {
  frame: HTMLDivElement;
  readonly boxesVisible: boolean;
  activate(): Promise<void>;
  deactivate(): void;
  draw(): void;
  block(value: boolean): void;
  setBoxesVisible(visible: boolean): void;
  setHovered(index: number): void;
  openInlineEditor(index: number): void;
  closeInlineEditor(): void;
  syncInlineEditor(): void;
}

export function setupRoomEditor(
  image: HTMLImageElement,
  {
    rooms,
    selected,
    choose,
    change,
    add,
    action,
    onMode,
    notify,
    onHover,
    onTextChange,
    onRetranslate,
    onNudgeSize,
    onResetAutoSize,
    onApplyPreset,
    onToggleVisible,
    onBoxesChange,
  }: {
    rooms: () => ReadonlyArray<DialogueEntry>;
    selected: () => number;
    choose: (index: number, focus?: boolean) => void;
    change: (index: number, room: NormalizedBox) => void;
    add: (room: NormalizedBox) => void;
    action: (name: 'remove' | 'undo' | 'redo') => void;
    onMode: (enabled: boolean) => void;
    notify: (message: string, error?: boolean) => void;
    onHover?: (index: number) => void;
    onTextChange?: (index: number, text: string) => void;
    onRetranslate?: (index: number) => void;
    onNudgeSize?: (delta: number) => void;
    onResetAutoSize?: () => void;
    onApplyPreset?: (presetId: string) => void;
    onToggleVisible?: (index: number) => void;
    onBoxesChange?: (visible: boolean) => void;
  },
): RoomEditorHandle {
  const frame = document.createElement('div');
  frame.className = 'lettering-frame';
  frame.tabIndex = 0;
  frame.setAttribute('aria-label', t('dyn.room.aria', 'Vùng chỉnh thoại trên ảnh'));
  const guides = document.createElement('div');
  guides.className = 'lettering-guides';
  const outline = document.createElement('div');
  outline.className = 'lettering-outline';
  outline.hidden = true;
  const handles = corners.map(corner => {
    const handle = document.createElement('span');
    handle.className = 'lettering-handle';
    handle.dataset.corner = corner;
    return handle;
  });
  outline.append(...handles);

  // Floating Koharu-style on-canvas inline bubble editor
  const inlinePopover = document.createElement('div');
  inlinePopover.className = 'inline-bubble-editor';
  inlinePopover.hidden = true;

  const inlineHead = document.createElement('div');
  inlineHead.className = 'inline-bubble-head';
  const inlineBadge = document.createElement('strong');
  inlineBadge.className = 'inline-bubble-badge';
  const inlineSource = document.createElement('span');
  inlineSource.className = 'inline-bubble-source';
  const inlineDone = document.createElement('button');
  inlineDone.type = 'button';
  inlineDone.className = 'btn btn-ghost btn-sm inline-bubble-done';
  inlineDone.dataset.gaButton = 'inline_bubble_done';
  inlineHead.append(inlineBadge, inlineSource, inlineDone);

  const inlineTextarea = document.createElement('textarea');
  inlineTextarea.className = 'inline-bubble-textarea';
  inlineTextarea.rows = 3;

  const inlineTools = document.createElement('div');
  inlineTools.className = 'inline-bubble-actions';
  const makeInlineBtn = (label: string, gaName: string, title = ''): HTMLButtonElement => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn btn-secondary btn-sm';
    b.textContent = label;
    b.dataset.gaButton = gaName;
    if (title) b.title = title;
    return b;
  };
  const inlineDecSize = makeInlineBtn('A−', 'inline_size_dec');
  const inlineIncSize = makeInlineBtn('A+', 'inline_size_inc');
  const inlineAutoSize = makeInlineBtn('Auto', 'inline_size_auto');
  const inlinePresetSelect = document.createElement('select');
  inlinePresetSelect.className = 'inline-preset-select';
  inlinePresetSelect.setAttribute('aria-label', 'Mẫu kiểu chữ');
  const inlineVisBtn = makeInlineBtn('👁', 'inline_visibility');
  const inlineRetranslateBtn = onRetranslate ? makeInlineBtn('↻', 'inline_retranslate') : null;
  const inlineDeleteBtn = makeInlineBtn('✕', 'inline_delete');
  inlineTools.append(
    inlineDecSize,
    inlineIncSize,
    inlineAutoSize,
    ...(onApplyPreset ? [inlinePresetSelect] : []),
    inlineVisBtn,
    ...(inlineRetranslateBtn ? [inlineRetranslateBtn] : []),
    inlineDeleteBtn,
  );
  inlinePopover.append(inlineHead, inlineTextarea, inlineTools);

  const snapGuideV = document.createElement('div');
  snapGuideV.className = 'room-snap-guide is-vertical';
  snapGuideV.setAttribute('aria-hidden', 'true');
  snapGuideV.hidden = true;
  const snapGuideH = document.createElement('div');
  snapGuideH.className = 'room-snap-guide is-horizontal';
  snapGuideH.setAttribute('aria-hidden', 'true');
  snapGuideH.hidden = true;

  frame.append(image, guides, snapGuideV, snapGuideH, outline, inlinePopover);

  function hideSnapGuides(): void {
    snapGuideV.hidden = true;
    snapGuideH.hidden = true;
  }

  let core: EditorCoreExports | undefined;
  let enabled = false;
  let boxesVisible = false;
  let blocked = false;
  let hoveredIndex = -1;
  let inlineIndex = -1;
  let drag:
    | {
        id: number;
        start: Point;
        index: number;
        initial?: NormalizedBox;
        corner?: string;
      }
    | undefined;

  function applyInlineLabels(): void {
    inlineDone.textContent = t('dyn.inline.done', 'Xong');
    inlineTextarea.placeholder = t('dyn.inline.placeholder', 'Nhập lời thoại dịch…');
    inlineDecSize.title = t('dyn.inline.sizeMinus', 'Giảm cỡ chữ');
    inlineIncSize.title = t('dyn.inline.sizePlus', 'Tăng cỡ chữ');
    inlineAutoSize.title = t('dyn.inline.sizeAuto', 'Cỡ chữ tự động vừa khung');
    inlineVisBtn.title = t('dyn.inline.toggleVis', 'Ẩn / Hiện chữ');
    if (inlineRetranslateBtn) inlineRetranslateBtn.title = t('dyn.inline.retranslate', 'Dịch lại vùng này');
    inlineDeleteBtn.title = t('dyn.inline.delete', 'Xóa vùng');
    inlinePresetSelect.replaceChildren(
      new Option(t('dyn.inline.presetPrompt', 'Mẫu kiểu…'), ''),
      new Option(t('dyn.inspector.presetDialogue', 'Thoại'), 'dialogue'),
      new Option(t('dyn.inspector.presetMangaVi', 'Manga Việt'), 'manga-vi'),
      new Option(t('dyn.inspector.presetThought', 'Suy nghĩ'), 'thought'),
      new Option(t('dyn.inspector.presetNarration', 'Tường thuật'), 'narration'),
      new Option(t('dyn.inspector.presetShout', 'Hét / Nhấn'), 'shout'),
      new Option(t('dyn.inspector.presetDark', 'Nền tối'), 'dark'),
      new Option(t('dyn.inspector.presetSfx', 'SFX'), 'sfx'),
    );
    inlinePresetSelect.value = '';
  }
  applyInlineLabels();
  onUiLanguageChange(() => {
    applyInlineLabels();
    syncInlineEditor();
  });

  function positionInlinePopover(room: NormalizedBox): void {
    const centerX = Math.max(8, Math.min(82, ((room.left + room.right) / 2) * 100));
    const preferTop = room.bottom > 0.68 && room.top > 0.28;
    if (!inlinePopover.style) {
      (inlinePopover as unknown as { style: Record<string, string> }).style = {};
    }
    Object.assign(inlinePopover.style, {
      left: `${centerX}%`,
      top: preferTop ? `${Math.max(4, room.top * 100 - 2)}%` : `${Math.min(92, room.bottom * 100 + 2)}%`,
      transform: preferTop ? 'translate(-50%, -100%)' : 'translate(-50%, 0)',
    });
  }

  function syncInlineEditor(): void {
    if (inlineIndex < 0) return;
    const entries = rooms();
    const entry = entries[inlineIndex];
    if (!entry) {
      closeInlineEditor();
      return;
    }
    inlineBadge.textContent = tf('dyn.inline.boxBadge', 'Vùng #{num}', { num: inlineIndex + 1 });
    inlineSource.textContent = entry.ja?.trim() || '';
    inlineSource.hidden = !entry.ja?.trim();
    if (document.activeElement !== inlineTextarea && inlineTextarea.value !== entry.translation) {
      inlineTextarea.value = entry.translation;
    }
    inlineVisBtn.setAttribute('aria-pressed', String(entry.visible === false));
    if (inlineRetranslateBtn) inlineRetranslateBtn.disabled = !entry.ja?.trim();
    positionInlinePopover(entry.room);
  }

  function openInlineEditor(index: number): void {
    const entry = rooms()[index];
    if (!entry || blocked) return;
    choose(index, false);
    inlineIndex = index;
    inlinePopover.hidden = false;
    inlineTextarea.value = entry.translation;
    syncInlineEditor();
    inlineTextarea.focus?.({ preventScroll: true });
    inlineTextarea.select?.();
    trackFeatureUse('inline_bubble_edit');
    trackUsage('edit', { surface: 'studio', format: 'inline_bubble', page_count: 1 });
  }

  function closeInlineEditor(): void {
    if (inlineIndex < 0 && inlinePopover.hidden) return;
    inlineIndex = -1;
    inlinePopover.hidden = true;
  }

  for (const evName of ['pointerdown', 'click', 'dblclick'] as const) {
    inlinePopover.addEventListener(evName, event => {
      event.stopPropagation();
    });
  }
  inlinePopover.addEventListener('keydown', event => {
    event.stopPropagation();
    if (event.key === 'Escape' || ((event.ctrlKey || event.metaKey) && event.key === 'Enter')) {
      event.preventDefault();
      closeInlineEditor();
      frame.focus?.({ preventScroll: true });
    }
  });
  inlineTextarea.addEventListener('input', () => {
    if (inlineIndex < 0) return;
    onTextChange?.(inlineIndex, inlineTextarea.value);
  });
  inlineDone.addEventListener('click', () => closeInlineEditor());
  inlineDecSize.addEventListener('click', () => onNudgeSize?.(-2));
  inlineIncSize.addEventListener('click', () => onNudgeSize?.(2));
  inlineAutoSize.addEventListener('click', () => onResetAutoSize?.());
  inlinePresetSelect.addEventListener('change', () => {
    const val = inlinePresetSelect.value;
    if (val) {
      onApplyPreset?.(val);
      inlinePresetSelect.value = '';
      syncInlineEditor();
    }
  });
  inlineVisBtn.addEventListener('click', () => {
    if (inlineIndex >= 0) {
      onToggleVisible?.(inlineIndex);
      syncInlineEditor();
    }
  });
  inlineRetranslateBtn?.addEventListener('click', () => {
    if (inlineIndex >= 0) onRetranslate?.(inlineIndex);
  });
  inlineDeleteBtn.addEventListener('click', () => {
    if (inlineIndex >= 0) {
      choose(inlineIndex, false);
      action('remove');
      closeInlineEditor();
    }
  });

  function updateGuideHighlightClasses(): void {
    const sel = selected();
    for (const node of Array.from(guides.children ?? []) as HTMLElement[]) {
      const idx = Number(node.dataset?.boxIndex ?? -1);
      node.classList?.toggle?.('is-selected', idx === sel);
      node.classList?.toggle?.('is-hovered', idx === hoveredIndex && idx !== sel);
    }
    outline.classList?.toggle?.('is-hovered', hoveredIndex >= 0 && hoveredIndex === sel);
  }

  function draw(): void {
    const entries = rooms();
    const sel = selected();
    const box = entries[sel]?.room;
    guides.hidden = !enabled && !boxesVisible;
    outline.hidden = !enabled || !box;
    if (!enabled && !boxesVisible) return;
    if (enabled && box) place(outline, box);
    for (const handle of handles) handle.hidden = !enabled;
    const markers = entries.flatMap((item, i) => {
      if (enabled && i === sel) return [];
      const label = document.createElement('span');
      label.className = 'lettering-guide';
      if (label.dataset) label.dataset.boxIndex = String(i);
      if (i === sel) label.classList?.add?.('is-selected');
      if (i === hoveredIndex && i !== sel) label.classList?.add?.('is-hovered');
      if (item.visible === false) label.classList?.add?.('is-hidden-box');
      label.textContent = String(i + 1);
      place(label, item.room);
      return [label];
    });
    guides.replaceChildren(...markers);
    updateGuideHighlightClasses();
    syncInlineEditor();
  }

  function setBoxesVisible(visible: boolean): void {
    const next = Boolean(visible);
    if (boxesVisible === next) return;
    boxesVisible = next;
    frame.classList?.toggle?.('show-boxes', boxesVisible);
    draw();
    onBoxesChange?.(boxesVisible);
  }

  function setHovered(index: number): void {
    const next = index >= 0 && index < rooms().length ? index : -1;
    if (hoveredIndex === next) return;
    hoveredIndex = next;
    updateGuideHighlightClasses();
  }

  async function activate(): Promise<void> {
    if (blocked) return;
    enabled = true;
    frame.classList?.add?.('editing');
    onMode(true);
    draw();
    try {
      core ??= await editorCore();
    } catch {
      deactivate();
      onMode(false);
      notify(t('dyn.room.loadError', 'Không tải được bộ chỉnh khung. Hãy thử lại.'), true);
    }
  }

  function deactivate(): void {
    enabled = false;
    drag = undefined;
    hideSnapGuides();
    frame.classList?.remove?.('editing');
    draw();
  }

  function point(event: PointerEvent | MouseEvent): Point {
    const bounds = image.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return [0, 0];
    return [
      (event.clientX - bounds.left) / bounds.width,
      (event.clientY - bounds.top) / bounds.height,
    ];
  }

  function hit([x, y]: Point): number {
    const entries = rooms();
    for (let i = entries.length - 1; i >= 0; i--) {
      const { left, right, top, bottom } = entries[i].room;
      if (x >= left && x <= right && y >= top && y <= bottom) return i;
    }
    return -1;
  }

  frame.addEventListener('pointerdown', event => {
    if (
      blocked ||
      frame.classList?.contains?.('painting') ||
      !event.isPrimary ||
      event.button !== 0 ||
      !image.naturalWidth
    ) {
      return;
    }
    const targetNode = event.target as HTMLElement | null;
    if (inlineIndex >= 0 && !inlinePopover.contains?.(targetNode)) {
      closeInlineEditor();
    }
    const start = point(event);
    const corner = targetNode?.dataset?.corner;
    const index = corner ? selected() : hit(start);
    if (!enabled) {
      if (index >= 0) {
        choose(index);
        void activate();
      }
      return;
    }
    if (!core || drag) return;
    event.preventDefault();
    frame.focus?.({ preventScroll: true });
    frame.setPointerCapture?.(event.pointerId);
    if (index >= 0) choose(index);
    drag = { id: event.pointerId, start, index, initial: rooms()[index]?.room, corner };
  });

  function dragBox([x, y]: Point): NormalizedBox {
    const {
      start: [sx, sy],
      initial,
      corner,
    } = drag!;
    const activeCore = core!;
    if (!initial) {
      return asNormalizedBox({
        left: activeCore.edge(sx, x, false),
        top: activeCore.edge(sy, y, false),
        right: activeCore.edge(sx, x, true),
        bottom: activeCore.edge(sy, y, true),
      });
    }
    const { left, top, right, bottom } = initial;
    if (corner) {
      const east = corner.endsWith('e');
      const south = corner.startsWith('s');
      const edgeX = activeCore.room_resize(left, right, x, image.naturalWidth, east);
      const edgeY = activeCore.room_resize(top, bottom, y, image.naturalHeight, south);
      return asNormalizedBox({
        left: east ? left : edgeX,
        right: east ? edgeX : right,
        top: south ? top : edgeY,
        bottom: south ? edgeY : bottom,
      });
    }
    const dx = activeCore.room_shift(left, right, x - sx);
    const dy = activeCore.room_shift(top, bottom, y - sy);
    return asNormalizedBox({
      left: Math.max(0, left + dx),
      right: Math.min(1, right + dx),
      top: Math.max(0, top + dy),
      bottom: Math.min(1, bottom + dy),
    });
  }

  function computeDraggedBox(pt: Point, disableSnap: boolean): { box: NormalizedBox; snapX: number | null; snapY: number | null } {
    const raw = dragBox(pt);
    if (!drag?.initial || drag.corner || disableSnap) {
      return { box: raw, snapX: null, snapY: null };
    }
    const peers = rooms()
      .filter((_, i) => i !== drag!.index)
      .map(r => r.room);
    return snapMovedBox(raw, peers);
  }

  frame.addEventListener('pointermove', event => {
    if (drag?.id === event.pointerId) {
      const { box, snapX, snapY } = computeDraggedBox(point(event), event.altKey);
      outline.hidden = false;
      place(outline, box);
      for (const handle of handles) handle.hidden = drag.index < 0;
      if (snapX !== null) {
        if (!snapGuideV.style) (snapGuideV as unknown as { style: Record<string, string> }).style = {};
        snapGuideV.style.left = `${snapX * 100}%`;
        snapGuideV.hidden = false;
      } else {
        snapGuideV.hidden = true;
      }
      if (snapY !== null) {
        if (!snapGuideH.style) (snapGuideH as unknown as { style: Record<string, string> }).style = {};
        snapGuideH.style.top = `${snapY * 100}%`;
        snapGuideH.hidden = false;
      } else {
        snapGuideH.hidden = true;
      }
      return;
    }
    if (!blocked && (enabled || boxesVisible) && image.naturalWidth) {
      const idx = hit(point(event));
      if (idx !== hoveredIndex) {
        setHovered(idx);
        onHover?.(idx);
      }
    }
  });
  frame.addEventListener('pointerleave', () => {
    if (hoveredIndex >= 0) {
      setHovered(-1);
      onHover?.(-1);
    }
  });
  frame.addEventListener('pointerup', event => {
    if (drag?.id !== event.pointerId) return;
    const end = point(event);
    const { box } = computeDraggedBox(end, event.altKey);
    const { index, start } = drag;
    drag = undefined;
    hideSnapGuides();
    if (
      Math.hypot((end[0] - start[0]) * image.naturalWidth, (end[1] - start[1]) * image.naturalHeight) >=
      2
    ) {
      if (index >= 0) change(index, box);
      else if (
        core?.valid_box(box.left, box.top, box.right, box.bottom, image.naturalWidth, image.naturalHeight)
      ) {
        add(box);
      }
    }
    draw();
  });
  frame.addEventListener('lostpointercapture', () => {
    if (drag) {
      drag = undefined;
      hideSnapGuides();
      draw();
    }
  });
  frame.addEventListener('dblclick', event => {
    if (blocked || (!enabled && !boxesVisible)) return;
    const index = hit(point(event));
    if (index >= 0) {
      event.preventDefault();
      openInlineEditor(index);
    }
  });
  frame.addEventListener('keydown', event => {
    if (!enabled && !boxesVisible) return;
    if (event.key === 'Escape') {
      if (inlineIndex >= 0) {
        event.preventDefault();
        closeInlineEditor();
      } else if (enabled) {
        event.preventDefault();
        deactivate();
        onMode(false);
      }
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      action(event.shiftKey ? 'redo' : 'undo');
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;

    const entries = rooms();
    const sel = selected();
    if (event.key === 'Tab' && entries.length > 0) {
      event.preventDefault();
      const next = (Math.max(0, sel) + (event.shiftKey ? entries.length - 1 : 1)) % entries.length;
      choose(next, false);
      draw();
      return;
    }
    if (event.key === 'Enter' && sel >= 0 && entries[sel]) {
      event.preventDefault();
      openInlineEditor(sel);
      return;
    }
    if (event.key === 'Delete' || event.key === 'Backspace') {
      if (sel >= 0 && entries[sel]) {
        event.preventDefault();
        action('remove');
        closeInlineEditor();
      }
      return;
    }
    if (
      (event.key === 'ArrowUp' ||
        event.key === 'ArrowDown' ||
        event.key === 'ArrowLeft' ||
        event.key === 'ArrowRight') &&
      sel >= 0 &&
      entries[sel]
    ) {
      event.preventDefault();
      const px = event.shiftKey ? 10 : 2;
      const w = image.naturalWidth || 1000;
      const h = image.naturalHeight || 1400;
      const dx = event.key === 'ArrowLeft' ? -px / w : event.key === 'ArrowRight' ? px / w : 0;
      const dy = event.key === 'ArrowUp' ? -px / h : event.key === 'ArrowDown' ? px / h : 0;
      const cur = entries[sel].room;
      const boxW = cur.right - cur.left;
      const boxH = cur.bottom - cur.top;
      const left = Math.max(0, Math.min(1 - boxW, cur.left + dx));
      const top = Math.max(0, Math.min(1 - boxH, cur.top + dy));
      change(
        sel,
        asNormalizedBox({
          left,
          top,
          right: left + boxW,
          bottom: top + boxH,
        }),
      );
    }
  });

  return {
    frame,
    get boxesVisible() {
      return boxesVisible;
    },
    activate,
    deactivate,
    draw,
    block(value: boolean) {
      blocked = value;
      if (value) {
        closeInlineEditor();
        deactivate();
      }
    },
    setBoxesVisible,
    setHovered,
    openInlineEditor,
    closeInlineEditor,
    syncInlineEditor,
  };
}
