import { asPixelBox, type BlockRaster, type ImageBlock, type ImageScene, type SceneSnapshot } from '../types/domain.js';
import { wasmU8 } from '../types/wasm.js';
import { requireEditorCore } from '../core/wasm.js';

let encoder: TextEncoder | undefined;

export function serializeScene(scene: ImageScene | undefined, prefix: string, files: Array<{ filename: string; image: Blob }>): unknown {
  if (!scene) return undefined;
  const stored = new Map<Blob, string>();
  const asset = (blob?: Blob | null) => {
    if (!blob) return undefined;
    if (!stored.has(blob)) {
      const filename = `${prefix}scene/${stored.size}.png`;
      stored.set(blob, filename); files.push({ filename, image: blob });
    }
    return stored.get(blob);
  };
  const raster = (value?: BlockRaster) => value && { box: value.box, file: asset(value.blob) };
  const snapshot = (value: SceneSnapshot) => ({ label: value.label, retouch: asset(value.retouch), base: asset(value.base), blocks: value.blocks.map(block => ({
    ...block, mask: raster(block.mask), cleanup: raster(block.cleanup),
  })) });
  return { ...scene, ...snapshot(scene), base: asset(scene.base), past: scene.past.map(snapshot), future: scene.future.map(snapshot) };
}

export function deserializeScene(value: unknown, prefix: string, read: (path: string) => Blob): ImageScene | undefined {
  if (value === undefined) return undefined;
  const bad = (): never => { throw new Error('Dữ liệu khối ảnh trong dự án không hợp lệ.'); };
  if (!value || typeof value !== 'object') return bad();
  const core = requireEditorCore();
  const encode = (encoder ??= new TextEncoder());
  const data = value as Record<string, unknown>;
  const width = data.width as number, height = data.height as number;
  if (
    typeof data.version !== 'number' ||
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    !core.studio_scene_dimensions_valid(data.version, width, height)
  ) {
    return bad();
  }
  const prefixBytes = encode.encode(prefix);
  const assets = new Map<string, Blob>();
  const asset = (path: unknown): Blob => {
    if (typeof path !== 'string') return bad();
    const pathBytes = encode.encode(path);
    const buf = wasmU8(core, core.prepare_studio_text(pathBytes.length + prefixBytes.length), pathBytes.length + prefixBytes.length);
    buf.set(pathBytes, 0);
    buf.set(prefixBytes, pathBytes.length);
    if (!core.studio_scene_asset_path_valid(pathBytes.length, prefixBytes.length)) return bad();
    if (!assets.has(path)) assets.set(path, read(path));
    return assets.get(path)!;
  };
  const raster = (value: unknown): BlockRaster | undefined => {
    if (value === undefined) return undefined;
    if (!value || typeof value !== 'object') return bad();
    const { box, file } = value as { box: Record<string, unknown>; file: unknown };
    if (
      !box ||
      typeof box.left !== 'number' ||
      typeof box.top !== 'number' ||
      typeof box.right !== 'number' ||
      typeof box.bottom !== 'number' ||
      !core.studio_scene_raster_box_valid(box.left, box.top, box.right, box.bottom, width, height)
    ) {
      return bad();
    }
    return { box: asPixelBox({ left: box.left, top: box.top, right: box.right, bottom: box.bottom }), blob: asset(file) };
  };
  const snapshot = (value: unknown): SceneSnapshot => {
    if (!value || typeof value !== 'object') return bad();
    const { label, blocks, retouch, base } = value as { label: unknown; blocks: unknown; retouch?: unknown; base?: unknown };
    if (typeof label !== 'string' || !Array.isArray(blocks) || blocks.length > 1000) return bad();
    const ids = new Set<string>();
    return { label: label.slice(0, 160), retouch: retouch ? asset(retouch) : undefined, base: base ? asset(base) : undefined, blocks: blocks.map((block): ImageBlock => {
      if (
        !block ||
        typeof block.id !== 'string' ||
        ids.has(block.id) ||
        typeof block.geometry !== 'string' ||
        typeof block.status !== 'string'
      ) {
        return bad();
      }
      ids.add(block.id);
      const mask = raster(block.mask), cleanup = raster(block.cleanup);
      const hasPaper = block.paper !== undefined;
      if (hasPaper && (!Array.isArray(block.paper) || block.paper.length !== 3 || !block.paper.every((n: unknown) => typeof n === 'number'))) {
        return bad();
      }
      const idBytes = encode.encode(block.id);
      const statusBytes = encode.encode(block.status);
      const buf = wasmU8(core, core.prepare_studio_text(idBytes.length + statusBytes.length), idBytes.length + statusBytes.length);
      buf.set(idBytes, 0);
      buf.set(statusBytes, idBytes.length);
      if (
        !core.studio_scene_block_meta_valid(
          idBytes.length,
          statusBytes.length,
          block.geometry.length,
          Boolean(mask),
          Boolean(cleanup),
          hasPaper,
          hasPaper ? block.paper[0] : 0,
          hasPaper ? block.paper[1] : 0,
          hasPaper ? block.paper[2] : 0,
        )
      ) {
        return bad();
      }
      return { id: block.id, geometry: block.geometry, mask, cleanup, paper: block.paper, locked: block.locked === true, status: block.status };
    }) };
  };
  const timeline = (list: unknown): SceneSnapshot[] => {
    if (!Array.isArray(list) || list.length > 10) return bad();
    return list.map(snapshot);
  };
  return { version: 1, width, height, revision: 0, ...snapshot(data), base: data.base ? asset(data.base) : undefined, past: timeline(data.past), future: timeline(data.future) };
}
