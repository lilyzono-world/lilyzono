// Exports with several files are saved as a folder. The Windows app writes it
// (desktop/src/save.rs): the page can only hand WebView2 one file at a time.
import { pageJson, requireEditorCore } from '../core/wasm.js';
import { ProjectJsonOp } from '../types/wasm-project.js';
import { t, tf } from '../i18n.js';
import type { ChapterArchiveEntry } from './archive.js';

export const SAVE_ORIGIN = 'https://lilyzono-save.localhost';
/** A chapter as one PDF or CBZ can be large, so files go over in parts. */
const PART = 8 * 1024 * 1024;

export function pageExportStems(names: string[]): string[] {
  return pageJson(requireEditorCore(), ProjectJsonOp.PAGE_EXPORT_STEMS, names);
}

export interface FolderOptions {
  /** The folder to make. Without it the files go straight into the place. */
  name?: string;
  /** Let the user choose the place; Downloads otherwise. */
  ask?: boolean;
  signal?: AbortSignal;
}

async function call(action: string, query: Record<string, string>, body?: ArrayBuffer): Promise<{ job?: number | null; folder?: string } | null> {
  let response: Response;
  try {
    response = await fetch(`${SAVE_ORIGIN}/${action}?${new URLSearchParams(query)}`, { method: 'POST', body });
  } catch {
    throw new Error(t('dyn.save.noApp', 'Chỉ lưu được thành thư mục trong app Lilyzono cho Windows.'));
  }
  if (!response.ok) throw new Error(tf('dyn.save.failed', 'Không lưu được: {reason}', { reason: await response.text() }));
  return response.json();
}

/**
 * Saves the files one by one, so a chapter is never held in memory as a whole.
 * Returns the folder they are in, or undefined when the user chose no place.
 * An export that fails or is cancelled leaves nothing behind.
 */
export async function saveFolder(
  files: Iterable<ChapterArchiveEntry> | AsyncIterable<ChapterArchiveEntry>, { name, ask, signal }: FolderOptions,
): Promise<string | undefined> {
  const started = await call('start', { ...(name && { name }), ...(ask && { ask: '1' }) });
  if (!started?.job) return undefined;
  const job = String(started.job);
  try {
    for await (const { filename, image } of files) {
      if (!image.size) throw new Error(tf('dyn.save.failed', 'Không lưu được: {reason}', { reason: filename }));
      for (let offset = 0; offset < image.size; offset += PART) {
        signal?.throwIfAborted();
        await call('write', { job, path: filename }, await image.slice(offset, offset + PART).arrayBuffer());
      }
    }
    signal?.throwIfAborted();
    return (await call('finish', { job }))!.folder;
  } catch (error) {
    // The reason of the failure is the one to tell.
    await call('discard', { job }).catch(() => {});
    throw error;
  }
}

/** Shows the folder of the last export in Explorer. */
export async function openSavedFolder(): Promise<void> {
  await call('open', {});
}
