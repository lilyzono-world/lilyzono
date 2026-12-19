import type { DetectedLayoutEntry, SfxMode } from '../types/domain.js';
import { wasmU8, wasmU8Copy } from '../types/wasm.js';
import { ReaderJsonOp } from '../types/wasm-reader.js';
import { readerJson, requireReaderCore } from './reader-wasm.js';

export function computeLumaGridFromRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): Uint8Array {
  const core = requireReaderCore();
  const ptr = core.reader_u8_input(rgba.length);
  wasmU8(core, ptr, rgba.length).set(rgba);
  const len = core.live_luma_grid(width, height);
  return wasmU8Copy(core, core.reader_u8_output(), len);
}

export function syncDocumentPipStyles(sourceDoc: Document, pipDoc: Document): void {
  const theme = sourceDoc.documentElement?.getAttribute?.('data-theme');
  if (theme) pipDoc.documentElement?.setAttribute?.('data-theme', theme);
  pipDoc.body?.classList?.add?.('live-pip-body');
  if (!pipDoc.head || !sourceDoc.head) return;

  const links = Array.from(
    sourceDoc.head.querySelectorAll?.<HTMLLinkElement>('link[rel="stylesheet"]') ?? [],
  );
  for (const link of links) {
    const href = link.href || link.getAttribute('href') || '';
    if (!href) continue;
    const clone = pipDoc.createElement('link') as HTMLLinkElement;
    clone.rel = 'stylesheet';
    clone.href = href;
    pipDoc.head.append?.(clone);
  }
}

export async function encodeLiveTabImage(canvas: HTMLCanvasElement): Promise<Blob> {
  for (const type of ['image/webp', 'image/jpeg']) {
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, type, 0.92));
    // Browsers can silently return PNG when WebP encoding is unavailable.
    if (blob?.type === type) return blob;
  }
  throw new Error('Could not encode captured frame.');
}

export function filterLiveTabRegions(regions: DetectedLayoutEntry[], sfxMode: SfxMode): DetectedLayoutEntry[] {
  if (!regions.length) return [];
  const keep = readerJson(requireReaderCore(), ReaderJsonOp.LIVE_FILTER_CLIPPED, {
    regions,
    sfxMode,
  });
  return regions.filter((_, index) => keep[index]);
}
