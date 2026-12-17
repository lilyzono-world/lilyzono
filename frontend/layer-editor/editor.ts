import { trackFeatureUse } from '../analytics.js';
import { t, tf } from '../i18n.js';
import { writePsd } from '../local-typeset/psd.js';
import { editorCore } from '../local-typeset/wasm.js';
import { photoshopTarget, type PhotoshopTarget, sendPhotoshop } from '../photoshop.js';
import { setStatus } from '../status.js';
import { cleanJapanesePage } from '../translation/japanese-page.js';
import { byId, require2d } from '../types/dom.js';
import { asNormalizedBox, type LayerNode, type Polygon, type PsdDocument } from '../types/domain.js';
import { type EditorCoreExports } from '../types/wasm.js';
import {
  blends,
  canvas,
  composite,
  paintSegment,
  paintSelection,
  placement,
  psdLayers,
  readPsd,
  selectionPath,
  textInk,
} from './pixels.js';

const control = <T extends HTMLElement = HTMLElement>(id: string): T => byId<T>(`layer-${id}`);
const MAX_IMAGE = 24_000_000;
const MAX_HISTORY = 100 * 1024 * 1024;
let opening = false;

export function setupLayerEditor(): void {
  const file = control<HTMLInputElement>('file');
  byId('open-layer-file').addEventListener('click', () => file.click());
  file.addEventListener('change', async () => {
    const selection = file.files?.[0];
    file.value = '';
    if (!selection) return;
    try {
      if (await openLayerEditor(selection)) {
        const format = /\.psb$/i.test(selection.name)
          ? 'psb'
          : /\.psd$/i.test(selection.name) || selection.type === 'image/vnd.adobe.photoshop'
            ? 'psd'
            : 'image';
        trackFeatureUse(`layer_import_${format}`);
      }
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error), true);
    }
  });
}

export async function openLayerEditor(file: File | Blob, displayName = file instanceof File ? file.name : 'layer.png'): Promise<boolean> {
  const dialog = control<HTMLDialogElement>('dialog');
  if (opening || dialog.open) return false;
  opening = true;
  try {
    const core = await editorCore();
    let doc: PsdDocument;
    if (/\.(?:psd|psb)$/i.test(displayName) || file.type === 'image/vnd.adobe.photoshop') {
      if (file.size > 180 * 1024 * 1024) throw new Error(t('dyn.layer.psdTooBig', 'Tệp PSD/PSB vượt 180 MB.'));
      doc = readPsd(core, new Uint8Array(await file.arrayBuffer()));
    } else {
      const image = await createImageBitmap(file);
      try {
        const { width, height } = image;
        if (width * height > MAX_IMAGE || Math.max(width, height) > 16384) {
          throw new Error(t('dyn.layer.imageTooBig', 'Ảnh vượt giới hạn chỉnh sửa.'));
        }
        const ink = canvas(width, height);
        require2d(ink).drawImage(image, 0, 0);
        doc = { width, height, layers: [{ ...baseLayer(displayName, ink), ink }] };
      } finally {
        image.close();
      }
    }
    mount(dialog, core, doc, displayName, photoshopTarget(file));
    trackFeatureUse('layer_editor');
    return true;
  } finally {
    opening = false;
  }
}

function baseLayer(name: string, ink: HTMLCanvasElement): LayerNode {
  return {
    name,
    ink,
    width: ink.width,
    height: ink.height,
    left: 0,
    top: 0,
    angle: 0,
    opacity: 255,
    visible: true,
    blend: 'norm',
    text: null,
    size: 24,
    font: 'Arial',
    color: '#000000',
  };
}

interface HistoryStep {
  undo(): void;
  redo(): void;
  bytes?: number;
}

type GestureState =
  | { layer: LayerNode; pointer: number; tool: 'move'; start: DOMPoint; before: { left: number; top: number } }
  | { layer: LayerNode; pointer: number; tool: 'lasso'; points: DOMPoint[] }
  | {
      layer: LayerNode;
      pointer: number;
      tool: 0 | 1 | 2;
      inverse: DOMMatrix;
      last: DOMPoint;
      radius: number;
      color: number;
      sample?: { source: CanvasRenderingContext2D; dx: number; dy: number };
      before: { ink: HTMLCanvasElement };
    };

function mount(
  dialog: HTMLDialogElement,
  core: EditorCoreExports,
  doc: PsdDocument,
  name: string,
  target?: PhotoshopTarget,
): void {
  const listeners = new AbortController();
  const listen = <K extends keyof HTMLElementEventMap>(
    element: HTMLElement,
    event: K,
    handler: (ev: HTMLElementEventMap[K]) => void,
  ): void => element.addEventListener(event, handler as EventListener, { signal: listeners.signal });
  const on = <K extends keyof HTMLElementEventMap>(
    id: string,
    event: K,
    handler: (ev: HTMLElementEventMap[K]) => void,
  ): void => listen(control(id), event, handler);
  const preview = control<HTMLCanvasElement>('preview');
  const context = require2d(preview);
  const workspace = dialog.querySelector<HTMLElement>('.layer-workspace')!;
  const list = control<HTMLSelectElement>('list');
  const history: HistoryStep[] = [];
  const future: HistoryStep[] = [];
  const { width, height, simplified } = doc;
  let active: LayerNode | undefined;
  let rows: Array<{ layer: LayerNode; siblings: LayerNode[]; depth: number }> = [];
  let frame: number | undefined;
  let gesture: GestureState | undefined;
  let clonePoint: DOMPoint | undefined;
  let selection: { layer: LayerNode; points: DOMPoint[] } | undefined;
  let chooseSample = false;
  let modified = false;
  let saving = false;
  const notice = (message = '', error = false): void => {
    const label = control('status');
    label.textContent = message;
    label.dataset.error = String(error);
    label.hidden = !message;
  };
  control('title').textContent = name;
  control<HTMLSelectElement>('tool').value = 'move';
  control<HTMLInputElement>('zoom').value = '100';
  preview.style.width = '100%';
  preview.width = width;
  preview.height = height;
  if (simplified) {
    notice(
      t(
        'dyn.layer.simplifiedNotice',
        'Khi chỉnh sửa, ảnh dùng 8 bit mỗi kênh và mặt nạ được gộp vào lớp. Một số hiệu ứng Photoshop và lớp cắt có thể hiển thị khác.',
      ),
    );
  } else {
    notice();
  }

  function draw(): void {
    context.clearRect(0, 0, width, height);
    composite(context, doc.layers);
    const points = gesture?.tool === 'lasso' ? gesture.points : selection?.points;
    if (points && points.length > 1) {
      context.save();
      selectionPath(context, points);
      context.lineWidth = Math.max(1, width / (preview.clientWidth || width));
      context.setLineDash([5 * context.lineWidth, 4 * context.lineWidth]);
      context.strokeStyle = '#fff';
      context.stroke();
      context.lineDashOffset = 5 * context.lineWidth;
      context.strokeStyle = '#152033';
      context.stroke();
      context.restore();
    }
  }
  function schedule(): void {
    frame ??= requestAnimationFrame(() => {
      frame = undefined;
      draw();
    });
  }
  function entries(layers: LayerNode[], depth = 0): Array<{ layer: LayerNode; siblings: LayerNode[]; depth: number }> {
    return [...layers]
      .reverse()
      .flatMap(layer => [{ layer, siblings: layers, depth }, ...(layer.children ? entries(layer.children, depth + 1) : [])]);
  }
  function fields(): void {
    control<HTMLFieldSetElement>('properties').disabled = !active;
    control('transform').hidden = !active?.ink;
    control('text-controls').hidden = !active?.ink || active.text === null;
    control<HTMLButtonElement>('up').disabled =
      control<HTMLButtonElement>('down').disabled =
      control<HTMLButtonElement>('remove').disabled =
        !active;
    for (const key of ['name', 'left', 'top', 'width', 'height', 'angle', 'text', 'font'] as const) {
      const value = active?.[key];
      control<HTMLInputElement | HTMLTextAreaElement>(key).value =
        value !== undefined && value !== null ? String(value) : '';
    }
    const blend = control<HTMLSelectElement>('blend');
    blend.querySelector('[data-imported]')?.remove();
    if (active?.blend && ![...blend.options].some(option => option.value === active!.blend)) {
      const option = new Option(
        blends[active.blend] || tf('dyn.layer.blendMode', 'Chế độ PSD ({blend})', { blend: active.blend }),
        active.blend,
      );
      option.dataset.imported = 'true';
      blend.append(option);
    }
    blend.value = active?.blend ?? 'norm';
    control<HTMLInputElement>('visible').checked = active?.visible ?? false;
    control<HTMLInputElement>('opacity').value = String(Math.round(((active?.opacity ?? 0) * 100) / 255));
    control<HTMLInputElement>('text-size').value = String(active?.size ?? 24);
    control<HTMLInputElement>('text-color').value = active?.color ?? '#000000';
  }
  function sync(): void {
    rows = entries(doc.layers);
    if (!rows.some(({ layer }) => layer === active)) {
      active = rows.find(({ layer }) => layer.ink)?.layer ?? rows[0]?.layer;
    }
    list.replaceChildren(
      ...rows.map(
        ({ layer, depth }, i) =>
          new Option(
            `${'\u00a0\u00a0'.repeat(depth)}${layer.visible ? '' : t('dyn.layer.hiddenPrefix', 'Ẩn · ')}${layer.name}`,
            String(i),
            false,
            layer === active,
          ),
      ),
    );
    if (active) list.value = String(rows.findIndex(({ layer }) => layer === active));
    if (selection?.layer !== active) selection = undefined;
    control('selection-actions').hidden = !selection;
    control<HTMLButtonElement>('undo').disabled = !history.length;
    control<HTMLButtonElement>('redo').disabled = !future.length;
    fields();
    schedule();
  }
  function remember(step: HistoryStep): void {
    history.push(step);
    future.length = 0;
    while (
      history.length > 1 &&
      (history.length > 40 || history.reduce((total, edit) => total + (edit.bytes || 0), 0) > MAX_HISTORY)
    ) {
      history.shift();
    }
    modified = true;
    sync();
  }
  function replace(
    layer: LayerNode,
    patch: Partial<LayerNode>,
    bytes = 0,
    before: Partial<LayerNode> = Object.fromEntries(
      (Object.keys(patch) as Array<keyof LayerNode>).map(key => [key, layer[key]]),
    ) as Partial<LayerNode>,
  ): boolean {
    const keys = Object.keys(patch) as Array<keyof LayerNode>;
    if (keys.every(key => patch[key] === before[key])) return false;
    Object.assign(layer, patch);
    remember({ undo: () => Object.assign(layer, before), redo: () => Object.assign(layer, patch), bytes });
    return true;
  }
  function restore(from: HistoryStep[], to: HistoryStep[], action: 'undo' | 'redo'): void {
    if (gesture || saving || !from.length) return;
    const step = from.pop()!;
    step[action]();
    to.push(step);
    modified = true;
    sync();
    trackFeatureUse(action === 'undo' ? 'layer_undo' : 'layer_redo');
  }
  on('undo', 'click', () => restore(history, future, 'undo'));
  on('redo', 'click', () => restore(future, history, 'redo'));
  on('list', 'change', () => {
    active = rows[Number(list.value)]?.layer;
    clonePoint = selection = undefined;
    sync();
  });
  on('tool', 'change', () => {
    chooseSample = false;
    control('clone-source').hidden = control<HTMLSelectElement>('tool').value !== 'clone';
  });
  control('clone-source').hidden = true;
  on('clone-source', 'click', () => {
    chooseSample = true;
    notice(t('dyn.layer.pickClone', 'Bấm vào vị trí lấy mẫu trên lớp đã chọn.'));
  });
  on('zoom', 'input', event => {
    preview.style.width = `${(event.target as HTMLInputElement).value}%`;
    schedule();
  });
  on('zoom', 'change', () => trackFeatureUse('layer_zoom'));
  on('drop-selection', 'click', () => {
    if (!selection) return;
    selection = undefined;
    sync();
    trackFeatureUse('layer_drop_selection');
  });
  const brushColor = (): number => parseInt(control<HTMLInputElement>('brush-color').value.slice(1) + 'ff', 16);
  for (const [id, erase] of [
    ['fill-selection', false],
    ['clear-selection', true],
  ] as const) {
    on(id, 'click', () => {
      if (!selection || gesture || !active?.ink || active.text !== null) return;
      const { ink } = active;
      const copy = canvas(ink.width, ink.height);
      require2d(copy).drawImage(ink, 0, 0);
      const inverse = placement(active).inverse();
      const points = selection.points.map(point => inverse.transformPoint(point));
      if (paintSelection(core, copy, points, brushColor(), erase)) {
        replace(active, { ink: copy }, ink.width * ink.height * 4);
        trackFeatureUse(erase ? 'layer_clear_selection' : 'layer_fill_selection');
      }
    });
  }
  on('clean-selection', 'click', async () => {
    if (!selection || gesture || saving || !active?.ink || active.text !== null) return;
    const layer = active;
    const { ink } = layer;
    const inverse = placement(layer).inverse();
    const points = selection.points.map(point => inverse.transformPoint(point));
    if (!ink.width || !ink.height) return;
    const edge = (value: number, limit: number): number => Math.max(0, Math.min(1, value / limit));
    const xs = points.map(point => point.x);
    const ys = points.map(point => point.y);
    const source = asNormalizedBox({
      left: edge(Math.min(...xs), ink.width),
      top: edge(Math.min(...ys), ink.height),
      right: edge(Math.max(...xs), ink.width),
      bottom: edge(Math.max(...ys), ink.height),
    });
    if (source.left >= source.right || source.top >= source.bottom) return;
    saving = true;
    workspace.inert = true;
    try {
      notice(t('dyn.layer.preparingClean', 'Đang chuẩn bị xóa chữ…'));
      const image = await new Promise<Blob | null>(resolve => ink.toBlob(resolve, 'image/png'));
      if (!image) throw new Error(t('dyn.layer.cantReadLayer', 'Không đọc được lớp ảnh.'));
      const polygon: Polygon = points.map(({ x, y }) => [x / ink.width, y / ink.height]);
      const { overlay: cleaned } = await cleanJapanesePage(image, [{ source, polygon }], message =>
        notice(message),
      );
      if (cleaned) {
        const bitmap = await createImageBitmap(cleaned);
        try {
          const copy = canvas(ink.width, ink.height);
          const pixels = require2d(copy);
          pixels.drawImage(ink, 0, 0);
          pixels.drawImage(bitmap, 0, 0);
          replace(layer, { ink: copy }, ink.width * ink.height * 4);
        } finally {
          bitmap.close();
        }
      }
      notice(t('dyn.layer.cleanedSelection', 'Đã xóa chữ trong vùng chọn.'));
      trackFeatureUse('cleanup_selection');
    } catch (error) {
      notice(error instanceof Error ? error.message : String(error), true);
    } finally {
      workspace.inert = saving = false;
    }
  });
  const propertyFeatures = {
    name: 'layer_rename',
    blend: 'layer_blend',
    visible: 'layer_visibility',
    opacity: 'layer_opacity',
    left: 'layer_move',
    top: 'layer_move',
    width: 'layer_resize',
    height: 'layer_resize',
    angle: 'layer_rotate',
  } as const;
  for (const [key, feature] of Object.entries(propertyFeatures) as Array<[keyof typeof propertyFeatures, string]>) {
    on(key, 'change', event => {
      if (!active || gesture) return;
      const field = event.target as HTMLInputElement;
      if (!field.checkValidity() || field.value === '') {
        fields();
        return;
      }
      const value =
        key === 'visible'
          ? field.checked
          : key === 'opacity'
            ? Math.round((field.valueAsNumber * 255) / 100)
            : field.type === 'number'
              ? Math.round(Math.max(-32768, Math.min(32768, field.valueAsNumber)))
              : field.value;
      if (replace(active, { [key]: value } as Partial<LayerNode>)) trackFeatureUse(feature);
    });
  }
  function add(text: boolean): void {
    const ink = text ? canvas(Math.min(width, 360), Math.min(height, 160)) : canvas(width, height);
    const layer = baseLayer(
      text ? t('dyn.layer.newText', 'Chữ mới') : t('dyn.layer.newImage', 'Lớp ảnh mới'),
      ink,
    );
    if (text) Object.assign(layer, { text: '', size: 24, font: 'Arial', color: '#000000' });
    const index = doc.layers.length;
    const redo = (): void => {
      doc.layers.splice(index, 0, layer);
      active = layer;
    };
    redo();
    remember({ undo: () => doc.layers.splice(index, 1), redo, bytes: ink.width * ink.height * 4 });
    trackFeatureUse(text ? 'layer_add_text' : 'layer_add_image');
    if (text) control('text').focus();
  }
  on('add', 'click', () => add(false));
  on('add-text', 'click', () => add(true));
  on('apply-text', 'click', () => {
    const sizeInput = control<HTMLInputElement>('text-size');
    if (!active?.ink || active.text === null || !sizeInput.checkValidity()) return;
    const font = control<HTMLInputElement>('font').value.trim() || 'Arial';
    const textValue = control<HTMLTextAreaElement>('text').value;
    const sizeValue = sizeInput.valueAsNumber;
    const colorValue = control<HTMLInputElement>('text-color').value;
    if (!Number.isFinite(sizeValue)) return;
    const w = active.ink.width || active.width || Math.min(doc.width, 360);
    const h = active.ink.height || active.height || Math.min(doc.height, 160);
    const patch: Partial<LayerNode> = {
      text: textValue,
      font,
      size: sizeValue,
      color: colorValue,
      typeData: undefined,
      ...(!active.width || !active.height ? { width: w, height: h } : {}),
    };
    patch.ink = textInk({
      text: textValue,
      font,
      size: sizeValue,
      color: colorValue,
      width: w,
      height: h,
      ink: { width: w, height: h },
    });
    replace(active, patch, patch.ink.width * patch.ink.height * 4);
    trackFeatureUse('layer_edit_text');
  });
  for (const [id, delta] of [
    ['up', 1],
    ['down', -1],
    ['remove', 0],
  ] as const) {
    on(id, 'click', () => {
      const row = rows.find(({ layer }) => layer === active);
      if (!row) return;
      const { layer, siblings } = row;
      const index = siblings.indexOf(layer);
      const next = index + delta;
      if (next < 0 || next >= siblings.length) return;
      const move = (from: number, to: number): LayerNode[] =>
        siblings.splice(to, 0, siblings.splice(from, 1)[0]);
      const redo = delta ? () => move(index, next) : () => siblings.splice(index, 1);
      const undo = delta
        ? () => move(next, index)
        : () => {
            siblings.splice(index, 0, layer);
            active = layer;
          };
      redo();
      remember({ undo, redo });
      trackFeatureUse(delta ? 'layer_reorder' : 'layer_remove');
    });
  }

  const point = (event: PointerEvent): DOMPoint => {
    const rect = preview.getBoundingClientRect();
    return new DOMPoint(
      ((event.clientX - rect.x) * width) / rect.width,
      ((event.clientY - rect.y) * height) / rect.height,
    );
  };
  function stroke(event: PointerEvent): void {
    if (!gesture) return;
    const at = point(event);
    if (gesture.tool === 'move') {
      gesture.layer.left = Math.round(gesture.before.left + at.x - gesture.start.x);
      gesture.layer.top = Math.round(gesture.before.top + at.y - gesture.start.y);
    } else if (gesture.tool === 'lasso') {
      if (gesture.points.length < 4096) gesture.points.push(at);
    } else {
      const to = gesture.inverse.transformPoint(at);
      paintSegment(
        core,
        gesture.layer.ink,
        gesture.last,
        to,
        gesture.radius,
        gesture.color,
        gesture.tool,
        gesture.sample,
      );
      gesture.last = to;
    }
    schedule();
  }
  listen(preview, 'pointerdown', event => {
    if (event.button !== 0 || gesture || saving || !active?.ink) return;
    const tool = control<HTMLSelectElement>('tool').value as 'move' | 'lasso' | 'brush' | 'erase' | 'clone';
    const at = point(event);
    if (tool === 'move') {
      gesture = {
        layer: active,
        pointer: event.pointerId,
        tool,
        start: at,
        before: { left: active.left, top: active.top },
      };
    } else if (tool === 'lasso') {
      if (active.text !== null) {
        notice(t('dyn.layer.selectImageForLasso', 'Chọn lớp ảnh để tạo vùng chọn.'), true);
        return;
      }
      gesture = { layer: active, pointer: event.pointerId, tool, points: [] };
    } else {
      if (!active.visible || active.text !== null || !active.ink.width || !active.ink.height) {
        notice(t('dyn.layer.selectVisibleForPaint', 'Chọn một lớp ảnh đang hiện để vẽ, tẩy hoặc lấy mẫu.'), true);
        return;
      }
      const inverse = placement(active).inverse();
      const last = inverse.transformPoint(at);
      if (tool === 'clone' && (event.altKey || chooseSample)) {
        clonePoint = last;
        chooseSample = false;
        notice(t('dyn.layer.sampledClone', 'Đã lấy mẫu. Kéo trên lớp để sao chép vùng ảnh.'));
        trackFeatureUse('layer_clone_sample');
        return;
      }
      if (tool === 'clone' && !clonePoint) {
        notice(t('dyn.layer.needClonePoint', 'Bấm Lấy mẫu trên ảnh hoặc Alt + bấm để chọn điểm mẫu.'), true);
        return;
      }
      const radius = Math.max(
        0.5,
        Math.min(150, Number(control<HTMLInputElement>('brush-size').value) / 2 || 0.5),
      );
      const color = brushColor();
      const original = active.ink;
      const ink = canvas(original.width, original.height);
      require2d(ink, { willReadFrequently: true }).drawImage(original, 0, 0);
      active.ink = ink;
      const sample =
        tool === 'clone'
          ? {
              source: require2d(original),
              dx: Math.round(clonePoint!.x - last.x),
              dy: Math.round(clonePoint!.y - last.y),
            }
          : undefined;
      const toolId = ({ brush: 0, erase: 1, clone: 2 } as const)[tool];
      gesture = {
        layer: active,
        pointer: event.pointerId,
        tool: toolId,
        inverse,
        last,
        radius,
        color,
        sample,
        before: { ink: original },
      };
    }
    preview.setPointerCapture(event.pointerId);
    stroke(event);
  });
  listen(preview, 'pointermove', event => {
    if (gesture?.pointer === event.pointerId) stroke(event);
  });
  function finish(event: PointerEvent, cancel = false): void {
    if (gesture?.pointer !== event.pointerId) return;
    const currentGesture = gesture;
    gesture = undefined;
    if (currentGesture.tool === 'lasso') {
      if (!cancel && currentGesture.points.length >= 3) {
        selection = { layer: currentGesture.layer, points: currentGesture.points };
        trackFeatureUse('layer_lasso');
      }
      sync();
      return;
    }
    if (cancel) {
      Object.assign(currentGesture.layer, currentGesture.before);
      schedule();
      return;
    }
    const patch =
      currentGesture.tool === 'move'
        ? { left: currentGesture.layer.left, top: currentGesture.layer.top }
        : { ink: currentGesture.layer.ink };
    if (
      replace(
        currentGesture.layer,
        patch,
        currentGesture.tool === 'move' ? 0 : currentGesture.layer.ink.width * currentGesture.layer.ink.height * 4,
        currentGesture.before,
      )
    ) {
      trackFeatureUse(
        currentGesture.tool === 'move'
          ? 'layer_move'
          : (['layer_brush', 'layer_erase', 'layer_clone'] as const)[currentGesture.tool],
      );
    }
  }
  listen(preview, 'pointerup', event => finish(event));
  listen(preview, 'pointercancel', event => finish(event, true));
  listen(preview, 'lostpointercapture', event => finish(event, true));
  listen(dialog, 'keydown', event => {
    const tag = (event.target as { tagName?: string } | null)?.tagName ?? '';
    if (!(event.ctrlKey || event.metaKey) || /^(INPUT|TEXTAREA|SELECT)$/.test(tag)) return;
    if (event.key.toLowerCase() === 'z') {
      event.preventDefault();
      if (event.shiftKey) restore(future, history, 'redo');
      else restore(history, future, 'undo');
    }
  });

  const send = control<HTMLButtonElement>('send-photoshop');
  send.hidden = !target;
  const formats: Array<[string, 'png' | 'psd']> = [
    ['png', 'png'],
    ['save', 'psd'],
  ];
  if (target) formats.push(['send-photoshop', 'psd']);
  for (const [id, format] of formats) {
    on(id, 'click', async () => {
      if (saving || gesture) return;
      saving =
        control<HTMLButtonElement>('png').disabled =
        control<HTMLButtonElement>('save').disabled =
        send.disabled =
          true;
      workspace.inert = true;
      try {
        const exported = canvas(width, height);
        composite(require2d(exported), doc.layers);
        const blob =
          format === 'png'
            ? await new Promise<Blob | null>(resolve => exported.toBlob(resolve, 'image/png'))
            : await writePsd(exported, psdLayers(doc.layers, width, height));
        if (!blob) throw new Error(t('dyn.layer.cantCreateImage', 'Không tạo được tệp ảnh.'));
        if (id === 'send-photoshop' && target) {
          await sendPhotoshop(target, blob);
          modified = false;
          notice(t('dyn.layer.sentPs', 'Đã gửi PSD. Chạy Lilyzono.jsx trong Photoshop để nhận kết quả.'));
          return;
        }
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `${name.replace(/\.[^.]+$/, '')}-edited.${format}`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1500);
        if (format === 'psd') modified = false;
        notice(tf('dyn.layer.createdFile', 'Đã tạo tệp {ext}.', { ext: format.toUpperCase() }));
        trackFeatureUse(format === 'psd' ? 'layer_export_psd' : 'layer_export_png');
      } catch (error) {
        notice(error instanceof Error ? error.message : String(error), true);
      } finally {
        workspace.inert = false;
        saving =
          control<HTMLButtonElement>('png').disabled =
          control<HTMLButtonElement>('save').disabled =
          send.disabled =
            false;
        schedule();
      }
    });
  }
  const canClose = (): boolean =>
    !saving &&
    (!modified || confirm(t('dyn.layer.confirmClose', 'Đóng và bỏ các thay đổi chưa lưu vào PSD?')));
  on('close', 'click', () => {
    if (canClose()) dialog.close();
  });
  listen(dialog, 'cancel', event => {
    if (!canClose()) event.preventDefault();
  });
  listen(dialog, 'close', () => {
    listeners.abort();
    if (frame !== undefined) cancelAnimationFrame(frame);
    preview.width = 0;
    preview.height = 0;
    list.replaceChildren();
  });
  dialog.showModal();
  sync();
}
