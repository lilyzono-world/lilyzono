import { asPixelBox, type BlockRaster, type ImageBlock, type ImageScene, type SceneSnapshot } from '../types/domain.js';
import { LetteringJsonOp } from '../types/wasm-lettering.js';
import { pageJson, requireEditorCore } from './wasm.js';

export function serializeScene(scene: ImageScene | undefined, prefix: string, files: Array<{ filename: string; image: Blob }>): unknown {
  if (!scene) return undefined;
  const stored = new Map<Blob, number>();
  const assetId = (blob?: Blob | null): number | undefined => {
    if (!blob) return undefined;
    if (!stored.has(blob)) {
      const id = stored.size;
      stored.set(blob, id);
      files.push({ filename: `${prefix}scene/${id}.png`, image: blob });
    }
    return stored.get(blob);
  };
  const raster = (value?: BlockRaster) => value && { box: value.box, assetId: assetId(value.blob) };
  const snapshot = (value: SceneSnapshot) => ({
    label: value.label,
    retouchAssetId: assetId(value.retouch),
    baseAssetId: assetId(value.base),
    blocks: value.blocks.map(block => ({
      ...block,
      mask: raster(block.mask),
      cleanup: raster(block.cleanup),
    })),
  });
  return pageJson(requireEditorCore(), LetteringJsonOp.SERIALIZE_SCENE, {
    prefix,
    scene: {
      ...scene,
      ...snapshot(scene),
      baseAssetId: assetId(scene.base),
      past: scene.past.map(snapshot),
      future: scene.future.map(snapshot),
    },
  });
}

export function deserializeScene(value: unknown, prefix: string, read: (path: string) => Blob): ImageScene | undefined {
  if (value === undefined) return undefined;
  const res = pageJson(requireEditorCore(), LetteringJsonOp.DESERIALIZE_SCENE, { value, prefix });
  if (!res.ok) throw new Error(res.error);
  if (!res.scene) return undefined;

  const assets = new Map<string, Blob>();
  for (const path of res.assets) assets.set(path, read(path));

  const hydrateRaster = (raw?: { box: { left: number; top: number; right: number; bottom: number }; file: string }): BlockRaster | undefined =>
    raw ? { box: asPixelBox(raw.box), blob: assets.get(raw.file)! } : undefined;
  const hydrateSnapshot = (raw: {
    label: string;
    retouch?: string;
    base?: string;
    blocks: Array<{
      id: string;
      geometry: string;
      mask?: { box: { left: number; top: number; right: number; bottom: number }; file: string };
      cleanup?: { box: { left: number; top: number; right: number; bottom: number }; file: string };
      paper?: [number, number, number];
      locked?: boolean;
      status: ImageBlock['status'];
    }>;
  }): SceneSnapshot => ({
    label: raw.label,
    retouch: raw.retouch ? assets.get(raw.retouch) : undefined,
    base: raw.base ? assets.get(raw.base) : undefined,
    blocks: raw.blocks.map(block => ({
      id: block.id,
      geometry: block.geometry,
      mask: hydrateRaster(block.mask),
      cleanup: hydrateRaster(block.cleanup),
      paper: block.paper,
      locked: block.locked === true,
      status: block.status,
    })),
  });

  const data = res.scene as {
    version: 1;
    width: number;
    height: number;
    revision: number;
    label: string;
    retouch?: string;
    base?: string;
    blocks: Parameters<typeof hydrateSnapshot>[0]['blocks'];
    past: Array<Parameters<typeof hydrateSnapshot>[0]>;
    future: Array<Parameters<typeof hydrateSnapshot>[0]>;
  };
  return {
    version: 1,
    width: data.width,
    height: data.height,
    revision: 0,
    ...hydrateSnapshot(data),
    base: data.base ? assets.get(data.base) : undefined,
    past: data.past.map(hydrateSnapshot),
    future: data.future.map(hydrateSnapshot),
  };
}
