import { require2d } from '../types/dom.js';
import { type PsdExportLayer, type PsdStrokeEffect, type PsdTextData, type PsdTextSpec } from '../types/domain.js';
import { wasmU8, wasmU8Copy } from '../types/wasm.js';
import { editorCore } from '../core/wasm.js';

const channels = ({ r, g, b }: { r: number; g: number; b: number }): [number, number, number] => [r, g, b];

function textMetadata(
  { text, style, transform, boxBounds, paragraphStyle }: PsdTextData,
  effect?: PsdStrokeEffect,
): PsdTextSpec {
  return {
    text,
    font: style.font.name,
    size: style.fontSize,
    leading: style.leading,
    bounds: [transform[4], transform[5], boxBounds[3], boxBounds[2]],
    fill: channels(style.fillColor),
    align: paragraphStyle.justification,
    italic: style.fauxItalic === true,
    bold: style.fauxBold === true,
    stroke: effect && { width: effect.size.value, color: channels(effect.color) },
  };
}

function pixels(canvas?: HTMLCanvasElement | null): Uint8ClampedArray | null {
  if (!canvas || !canvas.width || !canvas.height) return null;
  return require2d(canvas).getImageData(0, 0, canvas.width, canvas.height).data;
}

function layerMetadata(item: PsdExportLayer): Record<string, unknown> {
  const baseText = item.text ? textMetadata(item.text, item.effects?.stroke?.[0]) : undefined;
  return {
    name: item.name,
    visible: item.visible !== false,
    opacity: item.opacity,
    blend: item.blend,
    left: item.offsetX ?? 0,
    top: item.offsetY ?? 0,
    width: item.canvas?.width ?? 0,
    height: item.canvas?.height ?? 0,
    text: item.textSpec ? { ...(baseText ?? {}), ...item.textSpec } : baseText,
    type_data: item.typeData?.length ? Array.from(item.typeData) : undefined,
  };
}

export async function writePsd(
  preview: HTMLCanvasElement,
  layers: ReadonlyArray<PsdExportLayer>,
): Promise<Blob> {
  const core = await editorCore();
  const failed = (): Error => new Error('Không tạo được tệp PSD.');
  function submit(operation: number, metadata?: unknown, rgba?: Uint8ClampedArray | null): void {
    const data =
      metadata === undefined ? new Uint8Array(0) : new TextEncoder().encode(JSON.stringify(metadata));
    const length = data.length + (rgba?.length ?? 0);
    const ptr = core.psd_prepare(length);
    const view = wasmU8(core, ptr, length);
    view.set(data);
    if (rgba) view.set(rgba, data.length);
    if (!core.psd_operation(operation, data.length)) throw failed();
  }
  function layer(item: PsdExportLayer): void {
    if (item.children) {
      if (item.opacity === undefined) submit(1, item.name);
      else submit(4, { name: item.name, visible: item.visible, opacity: item.opacity, blend: item.blend });
      item.children.forEach(layer);
      submit(2);
    } else {
      submit(0, layerMetadata(item), pixels(item.canvas));
    }
  }
  try {
    if (!core.psd_begin(preview.width, preview.height)) throw failed();
    layers.forEach(layer);
    submit(3, undefined, pixels(preview));
    return new Blob([wasmU8Copy(core, core.psd_output_ptr(), core.psd_output_len())], {
      type: 'image/vnd.adobe.photoshop',
    });
  } finally {
    core.psd_clear();
  }
}
