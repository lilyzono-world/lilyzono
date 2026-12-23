import { wasmU8, wasmU8Copy } from '../types/wasm.js';
import { editorCore } from '../core/wasm.js';

export interface ChapterArchiveEntry {
  filename: string;
  image: Blob;
}

let writing: Promise<void> = Promise.resolve();

type Entries = Iterable<ChapterArchiveEntry> | AsyncIterable<ChapterArchiveEntry>;
type Write = (part: Uint8Array<ArrayBuffer> | Blob) => void | Promise<void>;

export async function createRawChapterArchive(entries: readonly ChapterArchiveEntry[], signal?: AbortSignal): Promise<Blob> {
  const files: BlobPart[] = [];
  await streamRawChapterArchive(entries, part => { files.push(part); }, signal);
  return new Blob(files, { type: 'application/zip' });
}

export async function streamRawChapterArchive(entries: Entries, write: Write, signal?: AbortSignal): Promise<void> {
  const directory = await locked(() => writeArchive(entries, write, signal));
  signal?.throwIfAborted();
  await write(directory);
}

// Rust has one ZIP state. Never recursively acquire this lock from an entry producer.
function locked<T>(task: () => T | Promise<T>): Promise<T> {
  const result = writing.then(task);
  // The idle lock must not retain the previous archive's directory.
  writing = result.then(() => {}, () => {});
  return result;
}

async function writeArchive(entries: Entries, write: Write, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  signal?.throwIfAborted();
  const core = await editorCore();
  const encoder = new TextEncoder();
  const invalid = () => new Error('Không tạo được ZIP cho chương này.');
  const output = (length: number): Uint8Array<ArrayBuffer> => {
    if (!length) throw invalid();
    return wasmU8Copy(core, core.zip_output(), length);
  };
  const chunkSize = 4 * 1024 * 1024;
  core.zip_reset();
  try {
    for await (const { filename, image } of entries) {
      signal?.throwIfAborted();
      const name = encoder.encode(filename);
      if (!name.length || name.length > 0xffff || !image.size || name.length + image.size > 0xffffffff) throw invalid();
      // An older core expects name + body together. New cores hash the body in
      // bounded chunks and accept just the name at append time, even for nested CBZ.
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
      await write(output(core.zip_append(name.length)));
      signal?.throwIfAborted();
      await write(image);
      signal?.throwIfAborted();
    }
    return output(core.zip_finish());
  } finally {
    core.zip_reset();
  }
}

/** Each CBZ is itself produced under the ZIP lock. Pull it outside the lock, then let
 * Rust encode a one-member ZIP and join the ZIP32 central directories at the end. */
export async function streamNestedArchive(entries: AsyncIterable<ChapterArchiveEntry>, write: Write, signal: AbortSignal): Promise<void> {
  const tails: Uint8Array<ArrayBuffer>[] = [];
  for await (const entry of entries) {
    if (tails.length === 0xffff) throw new Error('Too many ZIP entries');
    tails.push(await locked(() => writeArchive([entry], write, signal)));
  }
  if (!tails.length) throw new Error('Empty ZIP');
  signal.throwIfAborted();
  const core = await editorCore();
  await write(await locked(() => {
    core.zip_reset();
    try {
      for (const tail of tails) {
        wasmU8(core, core.zip_input(tail.length), tail.length).set(tail);
        core.zip_tail();
      }
      const length = core.zip_rebase();
      if (!length) throw new Error('Unexpected ZIP directory');
      return wasmU8Copy(core, core.zip_output(), length);
    } finally {
      core.zip_reset();
    }
  }));
}
