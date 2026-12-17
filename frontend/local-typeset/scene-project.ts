import { asPixelBox, type BlockRaster, type ImageBlock, type ImageScene, type SceneSnapshot } from '../types/domain.js';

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
  const data = value as Record<string, unknown>;
  const width = data.width as number, height = data.height as number;
  if (data.version !== 1 || !Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width * height > 64_000_000) return bad();
  const assets = new Map<string, Blob>();
  const asset = (path: unknown): Blob => {
    if (typeof path !== 'string' || !path.startsWith(prefix + 'scene/') || !/^\d+\.png$/.test(path.slice((prefix + 'scene/').length))) return bad();
    if (!assets.has(path)) assets.set(path, read(path));
    return assets.get(path)!;
  };
  const raster = (value: unknown): BlockRaster | undefined => {
    if (value === undefined) return undefined;
    if (!value || typeof value !== 'object') return bad();
    const { box, file } = value as { box: Record<string, number>; file: unknown };
    if (!box || !['left', 'top', 'right', 'bottom'].every(key => Number.isInteger(box[key])) || box.left < 0 || box.top < 0 || box.right > width || box.bottom > height || box.right <= box.left || box.bottom <= box.top) return bad();
    return { box: asPixelBox({ left: box.left, top: box.top, right: box.right, bottom: box.bottom }), blob: asset(file) };
  };
  const snapshot = (value: unknown): SceneSnapshot => {
    if (!value || typeof value !== 'object') return bad();
    const { label, blocks, retouch, base } = value as { label: unknown; blocks: unknown; retouch?: unknown; base?: unknown };
    if (typeof label !== 'string' || !Array.isArray(blocks) || blocks.length > 1000) return bad();
    const ids = new Set<string>();
    return { label: label.slice(0, 160), retouch: retouch ? asset(retouch) : undefined, base: base ? asset(base) : undefined, blocks: blocks.map((block): ImageBlock => {
      if (!block || typeof block.id !== 'string' || block.id.length > 128 || !block.id || ids.has(block.id) || typeof block.geometry !== 'string' || block.geometry.length > 256_000 || !['detected', 'cleaned', 'needs-mask', 'original'].includes(block.status)) return bad();
      ids.add(block.id);
      const mask = raster(block.mask), cleanup = raster(block.cleanup);
      if (cleanup && !mask) return bad();
      if (block.paper !== undefined && (!Array.isArray(block.paper) || block.paper.length !== 3 || !block.paper.every((n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 255))) return bad();
      return { id: block.id, geometry: block.geometry, mask, cleanup, paper: block.paper, locked: block.locked === true, status: block.status };
    }) };
  };
  const timeline = (list: unknown): SceneSnapshot[] => {
    if (!Array.isArray(list) || list.length > 10) return bad();
    return list.map(snapshot);
  };
  return { version: 1, width, height, revision: 0, ...snapshot(data), base: data.base ? asset(data.base) : undefined, past: timeline(data.past), future: timeline(data.future) };
}
