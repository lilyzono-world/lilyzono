import { CLEANUP_REVISION } from '../local-typeset/cleanup-version.js';
import type { DialogueEntry, PageState, ReadingOrder, SavedPageData, SourceLanguage, TargetLanguage } from '../types/domain.js';
import { findMatchingCachedFrameIndex, liveTabCacheKey } from './live-tab-helpers.js';

const STORE = 'frames';
const MAX_FRAMES = 100;
const MAX_BYTES = 50 * 1024 * 1024;

export interface LiveTabCachedFrame {
  dHash: string;
  settingsSig: string;
  sampleGrid: Uint8Array;
  strip: Uint8Array;
  original: File;
  rendered: Blob;
  editorPage?: SavedPageData;
  editorOutput?: Blob;
  entries: DialogueEntry[];
  width: number;
  height: number;
}

/** Older cache entries kept the translation and output but did not include layers. */
export function liveTabFrameForStudio(frame: LiveTabCachedFrame): PageState {
  let saved = frame.editorPage;
  if (!saved) {
    const signature = JSON.parse(frame.settingsSig) as
      [number, string, string, SourceLanguage, TargetLanguage, ReadingOrder, boolean, ...unknown[]];
    const [, , , sourceLang, language, readingOrder, keepScreentone] = signature;
    saved = {
      entries: frame.entries,
      clean: null,
      cleanupSkipped: [],
      font: 'Arial',
      sourceLang,
      language,
      readingOrder,
      keepScreentone,
      sfxMode: signature.at(-1) === 'remove' ? 'remove' : 'keep',
      ocr: true,
    };
  }
  return {
    ...structuredClone(saved),
    image: frame.original,
    output: frame.editorOutput ?? frame.rendered,
    // A Studio edit can reuse the initial flat fill for unchanged source boxes.
    cleanKey: saved.cleanKey?.replace(/:live$/, ''),
  };
}

interface CacheRecord extends LiveTabCachedFrame {
  key: string;
  touchedAt: number;
  bytes: number;
  cleanupRevision?: number;
}

/** IndexedDB is optional in private mode and under storage pressure. */
export function createLiveTabCache() {
  let connection: Promise<IDBDatabase | null> | undefined;
  const open = (): Promise<IDBDatabase | null> => connection ??= new Promise(resolve => {
    if (!globalThis.indexedDB) {
      resolve(null);
      return;
    }
    const request = indexedDB.open('lilyzono-live-tab', 1);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore(STORE, { keyPath: 'key' });
      store.createIndex('used', ['touchedAt', 'bytes']);
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        connection = undefined;
      };
      db.onclose = () => { connection = undefined; };
      db.onerror = event => event.preventDefault();
      resolve(db);
    };
    request.onerror = request.onblocked = () => resolve(null);
  });

  return {
    async get(dHash: string, settingsSig: string, grid: Uint8Array): Promise<LiveTabCachedFrame | null> {
      try {
        const db = await open();
        if (!db) return null;
        return await new Promise(resolve => {
          const tx = db.transaction(STORE, 'readwrite');
          const store = tx.objectStore(STORE);
          const request = store.get(liveTabCacheKey(dHash, settingsSig));
          request.onsuccess = () => {
            const record = request.result as CacheRecord | undefined;
            // Studio saves PNG previews with user edits. Keep those when the
            // automatic cleanup changes; retry older machine-generated frames.
            if (!record || (record.cleanupRevision !== CLEANUP_REVISION && record.rendered.type !== 'image/png') ||
                findMatchingCachedFrameIndex([record], grid, settingsSig, 0.038, dHash) < 0) {
              resolve(null);
              return;
            }
            store.put({ ...record, touchedAt: Date.now() });
            resolve(record);
          };
          tx.onabort = tx.onerror = () => resolve(null);
        });
      } catch {
        return null;
      }
    },
    async put(frame: LiveTabCachedFrame): Promise<void> {
      try {
        const db = await open();
        if (!db) return;
        const editor = frame.editorPage;
        const layers = [editor?.clean, editor?.baseClean, editor?.paint, editor?.mask, frame.editorOutput];
        if (editor?.scene) {
          layers.push(editor.scene.base, editor.scene.retouch);
          for (const snapshot of [editor.scene, ...editor.scene.past, ...editor.scene.future]) {
            layers.push(snapshot.retouch, snapshot.base);
            for (const block of snapshot.blocks) layers.push(block.mask?.blob, block.cleanup?.blob);
          }
        }
        const bytes = frame.original.size + frame.rendered.size + frame.strip.byteLength + frame.sampleGrid.byteLength +
          [...new Set(layers)].reduce((sum, blob) => sum + (blob?.size ?? 0), 0) +
          2 * (JSON.stringify(editor ?? frame.entries).length + frame.settingsSig.length);
        if (bytes > MAX_BYTES) return;
        const tx = db.transaction(STORE, 'readwrite');
        const store = tx.objectStore(STORE);
        store.put({
          ...frame, key: liveTabCacheKey(frame.dHash, frame.settingsSig),
          touchedAt: Date.now(), bytes, cleanupRevision: CLEANUP_REVISION,
        });
        // Traverse newest-first via the index so eviction never reads image blobs.
        let count = 0;
        let usedBytes = 0;
        const cursor = store.index('used').openKeyCursor(null, 'prev');
        cursor.onsuccess = () => {
          const current = cursor.result;
          if (!current) return;
          count++;
          usedBytes += (current.key as [number, number])[1];
          if (count > MAX_FRAMES || usedBytes > MAX_BYTES) store.delete(current.primaryKey);
          current.continue();
        };
        await new Promise<void>(resolve => { tx.oncomplete = tx.onabort = tx.onerror = () => resolve(); });
      } catch {}
    },
    async clear(): Promise<boolean> {
      try {
        const db = await open();
        if (!db) return true;
        const tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).clear();
        return await new Promise<boolean>(resolve => {
          tx.oncomplete = () => resolve(true);
          tx.onabort = tx.onerror = () => resolve(false);
        });
      } catch {
        return false;
      }
    },
  };
}
