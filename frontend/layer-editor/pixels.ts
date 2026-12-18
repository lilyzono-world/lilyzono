import { require2d } from '../types/dom.js';
import { type LayerNode, type PsdDocument, type PsdExportLayer } from '../types/domain.js';
import { type EditorCoreExports, wasmClampedCopy, wasmF64, wasmU8, wasmU8Copy } from '../types/wasm.js';
import { requireEditorCore } from '../local-typeset/wasm.js';

export function canvas(width: number, height: number): HTMLCanvasElement {
  const result = document.createElement('canvas');
  result.width = width;
  result.height = height;
  return result;
}

export function readPsd(core: EditorCoreExports, bytes: Uint8Array): PsdDocument {
  const data = (): Uint8Array<ArrayBuffer> => wasmU8(core, core.psd_read_pointer(), core.psd_read_length());
  const decoder = new TextDecoder();
  function load(layer: LayerNode): LayerNode {
    if (layer.children) return { ...layer, children: layer.children.map(load) };
    const { width, height, index } = layer;
    const ink = canvas(width, height);
    if (width && height) {
      if (!core.psd_read_layer(index ?? -1, false) || core.psd_read_length() !== width * height * 4) {
        throw new Error(`Không đọc được lớp ${layer.name}.`);
      }
      require2d(ink).putImageData(
        new ImageData(wasmClampedCopy(core, core.psd_read_pointer(), width * height * 4), width, height),
        0,
        0,
      );
    }
    let typeData: Uint8Array | undefined;
    if (layer.text !== null && index !== undefined && core.psd_read_layer(index, true)) {
      typeData = wasmU8Copy(core, core.psd_read_pointer(), core.psd_read_length());
    }
    const lines = layer.text?.split('\n').length || 1;
    return {
      ...layer,
      ink,
      typeData,
      originalLeft: layer.left,
      originalTop: layer.top,
      angle: 0,
      size: core.studio_psd_layer_font_size(height, lines),
      font: 'Arial',
      color: '#000000',
    };
  }
  try {
    const ptr = core.psd_read_input(bytes.length);
    wasmU8(core, ptr, bytes.length).set(bytes);
    if (!core.psd_read_open()) throw new Error(`Không mở được PSD. ${decoder.decode(data())}`);
    const info = JSON.parse(decoder.decode(data())) as PsdDocument;
    return { ...info, layers: info.layers.map(load) };
  } finally {
    core.psd_read_clear();
  }
}

export function placement(layer: Pick<LayerNode, 'angle' | 'width' | 'height' | 'left' | 'top' | 'ink'>): DOMMatrix {
  const radians = (layer.angle * Math.PI) / 180;
  const [cos, sin] = [Math.cos(radians), Math.sin(radians)];
  const x = layer.width / (layer.ink.width || 1);
  const y = layer.height / (layer.ink.height || 1);
  return new DOMMatrix([cos * x, sin * x, -sin * y, cos * y, layer.left, layer.top]);
}

export const blends: Record<string, GlobalCompositeOperation> = {
  norm: 'source-over',
  pass: 'source-over',
  'mul ': 'multiply',
  scrn: 'screen',
  dark: 'darken',
  lite: 'lighten',
  over: 'overlay',
  sLit: 'soft-light',
  hLit: 'hard-light',
  diff: 'difference',
  smud: 'exclusion',
  idiv: 'color-burn',
  div: 'color-dodge',
  'hue ': 'hue',
  'sat ': 'saturation',
  colr: 'color',
  lum: 'luminosity',
};

export function composite(context: CanvasRenderingContext2D, layers: ReadonlyArray<LayerNode>): void {
  for (const layer of layers) {
    if (!layer.visible || !layer.opacity) continue;
    if (layer.children && layer.blend === 'pass' && layer.opacity === 255) {
      composite(context, layer.children);
      continue;
    }
    context.save();
    context.globalAlpha = layer.opacity / 255;
    context.globalCompositeOperation = blends[layer.blend] || 'source-over';
    if (layer.children) {
      const isolated = canvas(context.canvas.width, context.canvas.height);
      composite(require2d(isolated), layer.children);
      context.drawImage(isolated, 0, 0);
      isolated.width = 0;
    } else if (layer.ink.width && layer.ink.height) {
      context.setTransform(placement(layer));
      context.drawImage(layer.ink, 0, 0);
    }
    context.restore();
  }
}

export function textInk(layer: {
  ink: { width: number; height: number };
  width: number;
  height: number;
  color: string;
  size: number;
  font: string;
  text: string;
}): HTMLCanvasElement {
  const ink = canvas(layer.ink.width || layer.width, layer.ink.height || layer.height);
  const context = require2d(ink);
  context.fillStyle = layer.color;
  context.font = `${layer.size}px "${layer.font.replace(/["\\\r\n]/g, '')}", Arial, sans-serif`;
  context.textBaseline = 'top';
  const leading = layer.size * 1.18;
  layer.text.split('\n').forEach((line, i) => {
    if (line) context.fillText(line, 0, leading * i);
  });
  return ink;
}

export function psdLayers(
  layers: ReadonlyArray<LayerNode>,
  pageWidth: number,
  pageHeight: number,
): PsdExportLayer[] {
  return layers.map(layer => {
    const { name, visible, opacity, blend } = layer;
    const shared = { name, visible, opacity, blend };
    if (layer.children) return { ...shared, children: psdLayers(layer.children, pageWidth, pageHeight) };
    const transform = placement(layer);
    const { ink, left, top } = layer;
    let result: PsdExportLayer = { ...shared, canvas: ink, offsetX: left, offsetY: top };
    if ((transform.a !== 1 || transform.d !== 1 || transform.b || transform.c) && ink.width && ink.height) {
      const core = requireEditorCore();
      const [x, y, rw, rh] = wasmF64(
        core,
        core.studio_transformed_layer_bounds(
          transform.a,
          transform.b,
          transform.c,
          transform.d,
          transform.e,
          transform.f,
          ink.width,
          ink.height,
          pageWidth,
          pageHeight,
        ),
        4,
      );
      const raster = canvas(rw, rh);
      if (raster.width && raster.height) {
        const context = require2d(raster);
        context.translate(-x, -y);
        context.transform(transform.a, transform.b, transform.c, transform.d, transform.e, transform.f);
        context.drawImage(ink, 0, 0);
      }
      result = { ...shared, canvas: raster, offsetX: x, offsetY: y };
    }
    let patchedTypeData = false;
    if (layer.typeData) {
      const core = requireEditorCore();
      const slice = layer.typeData.subarray(2, 50);
      wasmU8(core, core.prepare_project_bytes(slice.length), slice.length).set(slice);
      if (
        core.project_psd_update_type_data(
          transform.a,
          transform.b,
          transform.c,
          transform.d,
          transform.e,
          transform.f,
          layer.originalLeft ?? 0,
          layer.originalTop ?? 0,
          layer.typeData.length,
        )
      ) {
        const data = layer.typeData.slice();
        data.set(wasmU8(core, core.project_ops_output_ptr(), 48), 2);
        result.typeData = data;
        patchedTypeData = true;
      }
    }
    if (!patchedTypeData && layer.text !== null) {
      const core = requireEditorCore();
      const colorBytes = new TextEncoder().encode(layer.color);
      wasmU8(core, core.prepare_project_bytes(colorBytes.length), colorBytes.length).set(colorBytes);
      const rgbLen = core.project_parse_hex_rgb(colorBytes.length);
      const rgb = Array.from(wasmU8(core, core.project_ops_output_ptr(), rgbLen)) as [number, number, number];
      result.textSpec = {
        text: layer.text,
        font: layer.font,
        size: layer.size,
        leading: layer.size * 1.18,
        fill: rgb,
        align: 'left',
        bold: false,
        italic: false,
        bounds: [left, top, ink.width, ink.height],
        transform: [transform.a, transform.b, transform.c, transform.d, left, top],
      };
    }
    return result;
  });
}

export function paintSegment(
  core: EditorCoreExports,
  ink: HTMLCanvasElement,
  from: { x: number; y: number },
  to: { x: number; y: number },
  radius: number,
  color: number,
  tool: number,
  clone?: { source: CanvasRenderingContext2D; dx: number; dy: number },
): void {
  if (!core.studio_paint_segment_bounds(from.x, from.y, to.x, to.y, radius, ink.width, ink.height)) return;
  const [left, top, width, height] = wasmF64(core, core.studio_output(), 4).slice();
  const context = require2d(ink, { willReadFrequently: true });
  const target = context.getImageData(left, top, width, height);
  const sample = clone?.source.getImageData(left + clone.dx, top + clone.dy, width, height);
  const length = target.data.length;
  const ptr = core.paint_input(length + (sample?.data.length ?? 0));
  const buffer = wasmU8(core, ptr, length + (sample?.data.length ?? 0));
  buffer.set(target.data);
  if (sample) buffer.set(sample.data, length);
  if (
    core.paint_segment(
      width,
      height,
      from.x - left,
      from.y - top,
      to.x - left,
      to.y - top,
      radius,
      color,
      tool,
    )
  ) {
    target.data.set(buffer.subarray(0, length));
    context.putImageData(target, left, top);
  }
}

export function selectionPath(
  context: CanvasRenderingContext2D,
  points: ReadonlyArray<{ x: number; y: number }>,
): void {
  context.beginPath();
  context.moveTo(points[0].x, points[0].y);
  for (const { x, y } of points.slice(1)) context.lineTo(x, y);
  context.closePath();
}

export function paintSelection(
  core: EditorCoreExports,
  ink: HTMLCanvasElement,
  points: ReadonlyArray<{ x: number; y: number }>,
  color: number,
  erase: boolean,
): boolean {
  if (!points.length) return false;
  const ptBuf = wasmF64(core, core.prepare_studio_input(points.length * 2), points.length * 2);
  for (let i = 0; i < points.length; i++) {
    ptBuf[i * 2] = points[i].x;
    ptBuf[i * 2 + 1] = points[i].y;
  }
  if (!core.studio_paint_selection_bounds(points.length, ink.width, ink.height)) return false;
  const [left, top, width, height] = wasmF64(core, core.studio_output(), 4).slice();
  const mask = canvas(width, height);
  const raster = require2d(mask);
  raster.translate(-left, -top);
  selectionPath(raster, points);
  raster.fill('evenodd');
  const context = require2d(ink);
  const target = context.getImageData(left, top, width, height);
  const length = target.data.length;
  const ptr = core.paint_input(length * 2);
  const buffer = wasmU8(core, ptr, length * 2);
  buffer.set(target.data);
  buffer.set(raster.getImageData(0, 0, width, height).data, length);
  if (!core.paint_selection(length, color, erase)) return false;
  target.data.set(buffer.subarray(0, length));
  context.putImageData(target, left, top);
  return true;
}
