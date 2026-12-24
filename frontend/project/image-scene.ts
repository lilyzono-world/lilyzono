import { pictureBlob } from '../core/picture-blob.js';
import type { DialogueEntry, ImageBlock, ImageScene, SceneSnapshot } from '../types/domain.js';
import { requireOffscreen2d } from '../types/dom.js';

function geometryKey(value: unknown): string {
  // Rust/WASM serializes object keys in a different order from JavaScript.
  // Geometry depends on coordinates, never on insertion order of those keys.
  return JSON.stringify(value, (_, item) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
}

export function blockGeometry(entry: DialogueEntry): string {
  return geometryKey([entry.source, entry.balloon, entry.panel, entry.polygon, entry.kind]);
}

export function hasBlockGeometry(block: ImageBlock | undefined, entry: DialogueEntry): boolean {
  if (!block) return false;
  const expected = blockGeometry(entry);
  if (block.geometry === expected) return true;
  // Projects saved before canonical keys remain editable without losing masks.
  try { return geometryKey(JSON.parse(block.geometry)) === expected; } catch { return false; }
}

/** Assign once. Reordering, translations, fonts and history retain the identity. */
export function identifyBlocks(entries: readonly DialogueEntry[]): DialogueEntry[] {
  const used = new Set<string>();
  return entries.map(entry => {
    const id = entry.id && !used.has(entry.id) ? entry.id : crypto.randomUUID();
    used.add(id);
    return id === entry.id ? entry : { ...entry, id };
  });
}

export function emptyScene(width: number, height: number, base?: Blob | null): ImageScene {
  return { version: 1, width, height, base, revision: 0, blocks: [], past: [], future: [], label: 'Ảnh gốc' };
}

export function sceneBlock(scene: ImageScene | undefined, entry: DialogueEntry): ImageBlock | undefined {
  return scene?.blocks.find(block => block.id === entry.id);
}

export function writableEntries(scene: ImageScene | undefined, entries: readonly DialogueEntry[], ids?: readonly string[]): DialogueEntry[] {
  const target = ids && new Set(ids);
  return entries.filter(entry => entry.id && (!target || target.has(entry.id)) && !sceneBlock(scene, entry)?.locked);
}

/** The worker returns a candidate; the caller commits once, only if still current. */
export function commitScene(scene: ImageScene, replacements: readonly ImageBlock[], label: string): ImageScene {
  const changes = new Map(replacements.map(block => [block.id, block]));
  const blocks = scene.blocks.map(block => {
    const next = changes.get(block.id);
    changes.delete(block.id);
    return block.locked ? block : next ?? block;
  });
  blocks.push(...changes.values());
  return replaceScene(scene, blocks, label);
}

export function replaceScene(scene: ImageScene, blocks: ImageBlock[], label: string): ImageScene {
  return {
    ...scene, blocks, label, revision: scene.revision + 1,
    past: [...scene.past, { blocks: scene.blocks, label: scene.label, retouch: scene.retouch, base: scene.base }].slice(-10), future: [],
  };
}

export function travelScene(scene: ImageScene, direction: 'undo' | 'redo'): ImageScene {
  const from = direction === 'undo' ? scene.past : scene.future;
  const snapshot = from.at(-1);
  if (!snapshot) return scene;
  const current: SceneSnapshot = { blocks: scene.blocks, label: scene.label, retouch: scene.retouch, base: scene.base };
  return {
    ...scene, ...snapshot, revision: scene.revision + 1,
    past: direction === 'undo' ? from.slice(0, -1) : [...scene.past, current].slice(-10),
    future: direction === 'redo' ? from.slice(0, -1) : [...scene.future, current].slice(-10),
  };
}

export function sceneRenderKey(scene: ImageScene, entries: readonly DialogueEntry[]): string {
  return `scene:1:${scene.revision}:${JSON.stringify(entries.map(entry => [entry.id, blockGeometry(entry)]))}`;
}

/** One compositor for preview, clean view and all exports. */
export async function composeScene(scene: ImageScene, entries: readonly DialogueEntry[], maskOnly = false): Promise<Blob> {
  const canvas = new OffscreenCanvas(scene.width, scene.height);
  const ctx = requireOffscreen2d(canvas);
  const draw = async (blob: Blob, x = 0, y = 0) => {
    const bitmap = await createImageBitmap(blob);
    try { ctx.drawImage(bitmap, x, y); } finally { bitmap.close(); }
  };
  try {
    if (!maskOnly && scene.base) await draw(scene.base);
    const active = new Map(entries.map(entry => [entry.id, entry]));
    for (const block of scene.blocks) {
      const entry = active.get(block.id);
      if (!entry || !hasBlockGeometry(block, entry)) continue;
      const raster = maskOnly ? block.mask : block.cleanup;
      if (raster) await draw(raster.blob, raster.box.left, raster.box.top);
    }
    if (!maskOnly && scene.retouch) await draw(scene.retouch);
    return await pictureBlob(canvas);
  } finally { canvas.width = canvas.height = 0; }
}
