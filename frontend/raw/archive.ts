import { editorCore } from '../local-typeset/wasm.js';
import { wasmF64, wasmI32, wasmU8, wasmU8Copy } from '../types/wasm.js';
import { ReaderJsonOp } from '../types/wasm-reader.js';
import { readerCore, readerJson } from './reader-wasm.js';

export interface ChapterArchiveEntry {
  filename: string;
  image: Blob;
}

export async function readChapterArchive(archive: Blob): Promise<ChapterArchiveEntry[]> {
  // The catalogue API writes ordered, uncompressed images to a seekable ZIP without a comment.
  const core = await readerCore();
  const invalid = (): Error => new Error('Không đọc được bộ ảnh của chap này. Vui lòng tải lại.');
  const footer = new Uint8Array(await archive.slice(-22).arrayBuffer());
  wasmU8(core, core.reader_u8_input(footer.length), footer.length).set(footer);
  if (!core.archive_parse_footer(archive.size)) throw invalid();
  const [count, directory] = wasmF64(core, core.reader_f64_output(), 2);

  const pages: ChapterArchiveEntry[] = [];
  let offset = 0;
  for (let number = 1; number <= count; number += 1) {
    const header = new Uint8Array(await archive.slice(offset, offset + 30).arrayBuffer());
    wasmU8(core, core.reader_u8_input(header.length), header.length).set(header);
    if (!core.archive_parse_header(offset, directory)) throw invalid();
    const [size, nameEnd, dataStart] = wasmF64(core, core.reader_f64_output(), 3);
    const filename = await archive.slice(offset + 30, nameEnd).text();
    const mime = readerJson(core, ReaderJsonOp.ARCHIVE_VALIDATE_FILENAME, { number, filename });
    if (!mime) throw invalid();
    pages.push({ filename, image: archive.slice(dataStart, dataStart + size, mime) });
    offset = dataStart + size;
  }
  if (offset !== directory) throw invalid();
  return pages;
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
  const directory = await lockedArchive(entries, write, signal);
  signal?.throwIfAborted();
  await write(directory);
}

// Rust has one ZIP state. Never recursively acquire this lock from an entry producer.
function lockedArchive(entries: Entries, write: Write, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  const result = writing.then(() => writeArchive(entries, write, signal));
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
 * Rust encode a one-member ZIP while reader-core rebases the ZIP32 central directory. */
export async function streamNestedArchive(entries: AsyncIterable<ChapterArchiveEntry>, write: Write, signal: AbortSignal): Promise<void> {
  // Load it before writing anything: without it the finished file could not be closed.
  const core = await readerCore();
  const tails: Uint8Array<ArrayBuffer>[] = [];
  let totalBytes = 0;
  for await (const entry of entries) {
    if (tails.length === 0xffff) throw new Error('Too many ZIP entries');
    const tail = await lockedArchive([entry], write, signal);
    tails.push(tail);
    totalBytes += tail.length;
  }
  if (!tails.length) throw new Error('Empty ZIP');
  signal.throwIfAborted();
  // Reserve both buffers first: growing the memory detaches earlier views.
  const bytesAt = core.reader_u8_input(totalBytes), lensAt = core.reader_i32_input(tails.length);
  const concat = wasmU8(core, bytesAt, totalBytes);
  const lens = wasmI32(core, lensAt, tails.length);
  let cursor = 0;
  for (let i = 0; i < tails.length; i++) {
    concat.set(tails[i], cursor);
    cursor += tails[i].length;
    lens[i] = tails[i].length;
  }
  const outLen = core.archive_rebase_tails(tails.length);
  if (!outLen) throw new Error('Unexpected ZIP directory');
  await write(new Blob([wasmU8Copy(core, core.reader_u8_output(), outLen)]));
}
