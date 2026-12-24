import { wasmU8, wasmU8Copy } from '../types/wasm.js';
import { editorCore } from '../core/wasm.js';

export interface ChapterArchiveEntry {
  filename: string;
  image: Blob;
}

let writing: Promise<void> = Promise.resolve();

export async function createRawChapterArchive(entries: readonly ChapterArchiveEntry[], signal?: AbortSignal): Promise<Blob> {
  return new Blob(await locked(() => packArchive(entries, signal)), { type: 'application/zip' });
}

// Rust has one ZIP state, so archives are made one after another.
function locked<T>(task: () => T | Promise<T>): Promise<T> {
  const result = writing.then(task);
  // The idle lock must not retain the previous archive's directory.
  writing = result.then(() => {}, () => {});
  return result;
}

async function packArchive(entries: readonly ChapterArchiveEntry[], signal?: AbortSignal): Promise<BlobPart[]> {
  signal?.throwIfAborted();
  const core = await editorCore();
  const encoder = new TextEncoder();
  const invalid = () => new Error('Không tạo được ZIP cho chương này.');
  const output = (length: number): Uint8Array<ArrayBuffer> => {
    if (!length) throw invalid();
    return wasmU8Copy(core, core.zip_output(), length);
  };
  const chunkSize = 4 * 1024 * 1024;
  const files: BlobPart[] = [];
  core.zip_reset();
  try {
    for (const { filename, image } of entries) {
      signal?.throwIfAborted();
      const name = encoder.encode(filename);
      if (!name.length || name.length > 0xffff || !image.size || name.length + image.size > 0xffffffff) throw invalid();
      // An older core expects name + body together. New cores hash the body in
      // bounded chunks and accept just the name at append time.
      const consume = core.zip_chunk;
      const legacy = consume ? 0 : core.zip_input(name.length + image.size);
      for (let offset = 0; offset < image.size; offset += chunkSize) {
        const part = image.size <= chunkSize ? image : image.slice(offset, offset + chunkSize);
        const bytes = new Uint8Array(await part.arrayBuffer());
        signal?.throwIfAborted();
        if (bytes.length !== Math.min(chunkSize, image.size - offset)) throw invalid();
        const ptr = consume ? core.zip_input(bytes.length) : legacy + name.length + offset;
        wasmU8(core, ptr, bytes.length).set(bytes);
        if (consume && consume() !== offset + bytes.length) throw invalid();
      }
      wasmU8(core, consume ? core.zip_input(name.length) : legacy, name.length).set(name);
      files.push(output(core.zip_append(name.length)), image);
    }
    files.push(output(core.zip_finish()));
    return files;
  } finally {
    core.zip_reset();
  }
}
