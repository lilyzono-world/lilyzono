import { editorCore } from '../local-typeset/wasm.js';
import { wasmU8, wasmU8Copy } from '../types/wasm.js';
import { CHAPTER_IMAGE_TYPES, RAW_MAX_PAGES } from './images.js';

export interface ChapterArchiveEntry {
  filename: string;
  image: Blob;
}

export async function readChapterArchive(archive: Blob): Promise<ChapterArchiveEntry[]> {
  // The catalogue API writes ordered, uncompressed images to a seekable ZIP without a comment.
  const invalid = (): Error => new Error('Không đọc được bộ ảnh của chap này. Vui lòng tải lại.');
  const footer = new DataView(await archive.slice(-22).arrayBuffer());
  if (footer.byteLength !== 22 || footer.getUint32(0, true) !== 0x06054b50) throw invalid();
  const count = footer.getUint16(10, true);
  const directory = footer.getUint32(16, true);
  if (!count || count > RAW_MAX_PAGES || directory + footer.getUint32(12, true) !== archive.size - 22) {
    throw invalid();
  }

  const pages: ChapterArchiveEntry[] = [];
  let offset = 0;
  for (let number = 1; number <= count; number += 1) {
    const header = new DataView(await archive.slice(offset, offset + 30).arrayBuffer());
    if (
      header.byteLength !== 30 ||
      header.getUint32(0, true) !== 0x04034b50 ||
      header.getUint16(6, true) !== 0 ||
      header.getUint16(8, true) !== 0
    ) {
      throw invalid();
    }
    const size = header.getUint32(18, true);
    const nameEnd = offset + 30 + header.getUint16(26, true);
    const dataStart = nameEnd + header.getUint16(28, true);
    if (!size || dataStart + size > directory) throw invalid();
    const filename = await archive.slice(offset + 30, nameEnd).text();
    const [name, extension] = filename.split('.');
    if (
      name !== String(number).padStart(3, '0') ||
      filename !== `${name}.${extension}` ||
      !Object.hasOwn(CHAPTER_IMAGE_TYPES, extension)
    ) {
      throw invalid();
    }
    const image = archive.slice(
      dataStart,
      dataStart + size,
      CHAPTER_IMAGE_TYPES[extension as keyof typeof CHAPTER_IMAGE_TYPES],
    );
    pages.push({ filename, image });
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
 * Rust encode a one-member ZIP. Only the ZIP32 directory offsets/counts need rebasing. */
export async function streamNestedArchive(entries: AsyncIterable<ChapterArchiveEntry>, write: Write, signal: AbortSignal): Promise<void> {
  const records: Uint8Array<ArrayBuffer>[] = [];
  let footer: Uint8Array<ArrayBuffer> | undefined;
  let offset = 0;
  let directorySize = 0;
  for await (const entry of entries) {
    if (records.length === 0xffff) throw new Error('Too many ZIP entries');
    const tail = await lockedArchive([entry], write, signal);
    const record = tail.subarray(0, -22);
    footer = tail.subarray(-22);
    const end = new DataView(footer.buffer, footer.byteOffset, footer.length);
    const directory = new DataView(record.buffer, record.byteOffset, record.length);
    if (directory.getUint32(0, true) !== 0x02014b50 || end.getUint32(0, true) !== 0x06054b50) {
      throw new Error('Unexpected ZIP directory');
    }
    directory.setUint32(42, offset, true); // relative offset of this member's local header
    offset += end.getUint32(16, true);
    directorySize += record.length;
    if (offset + directorySize + 22 > 0xffffffff) throw new Error('ZIP32 limit');
    records.push(record);
  }
  if (!footer) throw new Error('Empty ZIP');
  const end = new DataView(footer.buffer, footer.byteOffset, footer.length);
  end.setUint16(8, records.length, true);
  end.setUint16(10, records.length, true);
  end.setUint32(12, directorySize, true);
  end.setUint32(16, offset, true);
  signal.throwIfAborted();
  await write(new Blob([...records, footer]));
}
