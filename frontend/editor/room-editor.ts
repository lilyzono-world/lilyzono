import { localize, onUiLanguageChange, t, tf } from '../i18n.js';
import { asNormalizedBox, type DialogueEntry, type NormalizedBox, type Point } from '../types/domain.js';
import { type EditorCoreExports, wasmF64 } from '../types/wasm.js';
import { editorCore } from '../core/wasm.js';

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

interface RoomEditorHandle {
  frame: HTMLDivElement;
  readonly boxesVisible: boolean;
  activate(): Promise<void>;
  deactivate(): void;
  draw(): void;
  /** The picture on screen now includes the last change. */
  settle(): void;
  block(value: boolean): void;
  setBoxesVisible(visible: boolean): void;
  setHovered(index: number): void;
  openInlineEditor(index: number): void;
  closeInlineEditor(): void;
  syncInlineEditor(): void;
}

/** A line's text taken off the page: what is left behind it, and the text alone. Both are page-sized. */
interface LiftedText {
  backdrop: HTMLCanvasElement;
  text: HTMLCanvasElement;
}

interface ShownLift {
  id: number;
  index: number;
  layers?: LiftedText;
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
    lift,
    closed,
  }: {
    rooms: () => ReadonlyArray<DialogueEntry>;
    selected: () => number;
    choose: (index: number, focus?: boolean) => void;
    change: (index: number, room: NormalizedBox, fontSize?: number) => void;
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
    lift?: (index: number) => Promise<LiftedText | undefined>;
    /** Aborted when the page is closed. */
    closed?: AbortSignal;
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
  const outlineBadge = document.createElement('span');
  outlineBadge.className = 'lettering-badge';
  outline.append(...handles, outlineBadge);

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
  inlineHead.append(inlineBadge, inlineSource, inlineDone);

  const inlineTextarea = document.createElement('textarea');
  inlineTextarea.className = 'inline-bubble-textarea';
  inlineTextarea.rows = 3;

  const inlineTools = document.createElement('div');
  inlineTools.className = 'inline-bubble-actions';
  const makeInlineBtn = (label: string, action: string, title = ''): HTMLButtonElement => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn btn-secondary btn-sm';
    b.textContent = label;
    b.dataset.action = action;
    if (title) b.title = title;
    return b;
  };
  const inlineDecSize = makeInlineBtn('A−', 'inline_size_dec');
  const inlineIncSize = makeInlineBtn('A+', 'inline_size_inc');
  const inlineAutoSize = makeInlineBtn('Auto', 'inline_size_auto');
  const inlinePresetSelect = document.createElement('select');
  inlinePresetSelect.className = 'inline-preset-select';
  inlinePresetSelect.setAttribute('aria-label', localize('Mẫu kiểu chữ'));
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

  // The browser would otherwise drag the picture itself instead of the box under the pointer.
  image.draggable = false;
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
  let drag: { id: number; index: number } | undefined;
  /** The pointer that pressed a box while the editor was still opening. */
  let opening: number | undefined;

  function applyInlineLabels(): void {
    for (const handle of handles) {
      handle.title = t('dyn.room.resizeHint', 'Kéo góc để đổi cỡ khung và chữ. Giữ Shift để khóa tỉ lệ khung.');
    }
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
  }, closed);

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

  // While a box is dragged its text travels with it. The page is only laid out again after the drop,
  // and the moved text stays up until that picture is on screen. Rust (room_drag) decides where the
  // box and the text are and when the text leaves the page; this part draws what it says.
  let editorId = 0;
  let lifted: ShownLift | undefined;
  let offset: Point = [0, 0];
  const movingLayers = document.createElement('div');
  movingLayers.className = 'lettering-moving';

  function placeLifted(): void {
    const style = lifted?.layers?.text.style;
    if (!style) return;
    style.left = `${offset[0] * 100}%`;
    style.top = `${offset[1] * 100}%`;
  }

  function showLifted(id: number, index: number): void {
    if (lifted?.id !== id) {
      for (const layer of Object.values(lifted?.layers ?? {})) layer.width = layer.height = 0;
      movingLayers.remove();
      lifted = undefined;
      if (!id || !lift) return;
      const current: ShownLift = { id, index };
      lifted = current;
      void lift(index).then(layers => {
        if (!layers) return;
        if (lifted !== current) {
          layers.backdrop.width = layers.text.width = 0;
          return;
        }
        current.layers = layers;
        placeLifted();
        movingLayers.replaceChildren(layers.backdrop, layers.text);
        image.after(movingLayers);
      }).catch(() => {});
    }
    placeLifted();
  }

  function readDrag(activeCore: EditorCoreExports, ptr: number) {
    const [left, top, right, bottom, hasX, snapX, hasY, snapY, outcome, id, dx, dy, index, fontSize] =
      wasmF64(activeCore, ptr, 14);
    offset = [dx, dy];
    showLifted(id, index);
    return {
      box: asNormalizedBox({ left, top, right, bottom }),
      snapX: hasX ? snapX : null,
      snapY: hasY ? snapY : null,
      outcome,
      fontSize: fontSize > 0 ? fontSize : undefined,
    };
  }

  function restLifted(redrawn: boolean): void {
    if (!core || !lifted) return;
    const room = rooms()[lifted.index]?.room;
    readDrag(core, core.room_drag_rest(
      editorId, redrawn, Boolean(room), room?.left ?? 0, room?.top ?? 0, room?.right ?? 0, room?.bottom ?? 0,
    ));
  }

  function draw(): void {
    const entries = rooms();
    if (!drag) restLifted(false);
    const sel = selected();
    const box = entries[sel]?.room;
    guides.hidden = !enabled && !boxesVisible;
    outline.hidden = !enabled || !box;
    if (!enabled && !boxesVisible) return;
    if (enabled && box) place(outline, box);
    outlineBadge.textContent = String(sel + 1);
    for (const handle of handles) handle.hidden = !enabled;
    const markers = entries.flatMap((item, i) => {
      if (enabled && i === sel) return [];
      const label = document.createElement('span');
      label.className = 'lettering-guide';
      if (label.dataset) label.dataset.boxIndex = String(i);
      if (i === sel) label.classList?.add?.('is-selected');
      if (i === hoveredIndex && i !== sel) label.classList?.add?.('is-hovered');
      if (item.visible === false) label.classList?.add?.('is-hidden-box');
      const badge = document.createElement('span');
      badge.className = 'lettering-badge';
      badge.textContent = String(i + 1);
      label.append(badge);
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
    opening = undefined;
    endDrag();
    core?.room_drag_cancel(editorId);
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

  /** The box at a point. Where boxes overlap, the selected one, or else the smallest. */
  function hit([x, y]: Point): number {
    const entries = rooms();
    const area = ({ room }: DialogueEntry): number => (room.right - room.left) * (room.bottom - room.top);
    const under = entries.flatMap(({ room }, i) =>
      x >= room.left && x <= room.right && y >= room.top && y <= room.bottom ? [i] : []);
    if (under.includes(selected())) return selected();
    return under.reduce((best, i) => (best < 0 || area(entries[i]) < area(entries[best]) ? i : best), -1);
  }

  function endDrag(): void {
    drag = undefined;
    frame.classList?.remove?.('dragging');
  }

  function beginDrag(activeCore: EditorCoreExports, id: number, index: number, corner: string | undefined, start: Point): void {
    const entries = rooms();
    const room = entries[index]?.room;
    drag = { id, index };
    const peers = entries.filter((_, i) => i !== index);
    const input = wasmF64(activeCore, activeCore.room_drag_peers(peers.length), peers.length * 4);
    peers.forEach(({ room: peer }, i) => input.set([peer.left, peer.top, peer.right, peer.bottom], i * 4));
    editorId ||= activeCore.room_drag_editor();
    activeCore.room_drag_press(
      editorId,
      !room ? 0 : corner ? 2 + corners.indexOf(corner as typeof corners[number]) : 1,
      Math.max(0, index),
      room?.left ?? 0, room?.top ?? 0, room?.right ?? 0, room?.bottom ?? 0,
      ...start,
      image.naturalWidth, image.naturalHeight,
      entries[index]?.style?.size ?? 0,
    );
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
      if (index < 0) return;
      choose(index);
      // A finger may be scrolling the page, so it only selects the box.
      if (event.pointerType === 'touch') {
        void activate();
        return;
      }
      event.preventDefault();
      frame.setPointerCapture?.(event.pointerId);
      opening = event.pointerId;
      void activate().then(() => {
        if (opening !== event.pointerId) return;
        opening = undefined;
        if (enabled && core && !drag) beginDrag(core, event.pointerId, index, undefined, start);
      });
      return;
    }
    if (!core || drag) return;
    event.preventDefault();
    frame.focus?.({ preventScroll: true });
    frame.setPointerCapture?.(event.pointerId);
    if (index >= 0) choose(index);
    beginDrag(core, event.pointerId, index, corner, start);
  });

  frame.addEventListener('pointermove', event => {
    if (core && drag?.id === event.pointerId) {
      const { box, snapX, snapY, fontSize } = readDrag(core, core.room_drag_move(editorId, ...point(event), !event.altKey, event.shiftKey));
      outlineBadge.textContent = fontSize === undefined ? String(drag.index + 1) : `${fontSize} px`;
      frame.classList?.add?.('dragging');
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
    if (!blocked && image.naturalWidth) {
      const idx = hit(point(event));
      frame.classList?.toggle?.('over-box', idx >= 0);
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
    if (opening === event.pointerId) opening = undefined;
    if (!core || drag?.id !== event.pointerId) return;
    const { index } = drag;
    const { box, outcome, fontSize } = readDrag(core, core.room_drag_release(editorId, ...point(event), !event.altKey, event.shiftKey));
    endDrag();
    hideSnapGuides();
    if (outcome === 1) change(index, box, fontSize);
    else if (outcome === 2) add(box);
    draw();
  });
  frame.addEventListener('lostpointercapture', () => {
    opening = undefined;
    if (drag) {
      endDrag();
      core?.room_drag_cancel(editorId);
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
      // The frame handles this edit; don't undo it again in the workbench.
      event.stopPropagation();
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
    settle: () => restLifted(true),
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
