import { wasmU8 } from '../types/wasm.js';
import {
  type ReaderCoreExports,
  type ReaderJsonContract,
  type ReaderJsonOpCode,
} from '../types/wasm-reader.js';

let loading: Promise<ReaderCoreExports> | undefined;
let exports: ReaderCoreExports | undefined;
let decoder: TextDecoder | undefined;
let encoder: TextEncoder | undefined;

export function setReaderCore(core: ReaderCoreExports): void {
  exports = core;
  loading = Promise.resolve(core);
}

export function loadedReaderCore(): ReaderCoreExports | undefined {
  return exports;
}

export function requireReaderCore(): ReaderCoreExports {
  if (!exports) throw new Error('Lõi WASM trình đọc chưa được khởi tạo.');
  return exports;
}

export async function readerCore(): Promise<ReaderCoreExports> {
  if (exports) return exports;
  const wasmVersion = typeof __HASH_READER_WASM__ === 'string' ? __HASH_READER_WASM__ : 'dev';
  loading ??= WebAssembly.instantiateStreaming(fetch(`/assets/reader-core.wasm?v=${wasmVersion}`), {})
    .then(value => {
      exports = value.instance.exports as unknown as ReaderCoreExports;
      return exports;
    })
    .catch(error => {
      loading = undefined;
      throw error;
    });
  return loading;
}

/** For screens that can wait or go without it. False when the core could not be fetched. */
export async function readerCoreReady(): Promise<boolean> {
  try {
    await readerCore();
    return true;
  } catch {
    return false;
  }
}

export function readerJson<Op extends ReaderJsonOpCode>(
  core: ReaderCoreExports,
  operation: Op,
  payload: ReaderJsonContract[Op]['req'],
): ReaderJsonContract[Op]['res'] {
  const data = (encoder ??= new TextEncoder()).encode(JSON.stringify(payload));
  const ptr = core.prepare_json(data.length);
  wasmU8(core, ptr, data.length).set(data);
  const length = core.reader_json(operation);
  if (!length) {
    throw new Error('Dữ liệu đầu vào của trình đọc chưa hợp lệ.');
  }
  return JSON.parse(
    (decoder ??= new TextDecoder()).decode(wasmU8(core, core.json_pointer(), length)),
  ) as ReaderJsonContract[Op]['res'];
}
