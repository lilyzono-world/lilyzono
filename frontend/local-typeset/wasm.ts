import {
  type EditorCoreExports,
  type PageJsonContract,
  type PageJsonOpCode,
  wasmU8,
} from '../types/wasm.js';

let loading: Promise<EditorCoreExports> | undefined;
let exports: EditorCoreExports | undefined;
let measureText: ((text: string, size: number, region: number) => number) | undefined;
let decoder: TextDecoder | undefined;

export function setEditorCore(core: EditorCoreExports): void {
  exports = core;
  loading = Promise.resolve(core);
}

export function loadedEditorCore(): EditorCoreExports | undefined {
  return exports;
}

export function requireEditorCore(): EditorCoreExports {
  if (!exports) throw new Error('Lõi WASM chưa được khởi tạo.');
  return exports;
}

export async function editorCore(): Promise<EditorCoreExports> {
  if (exports) return exports;
  const canvas = {
    measure(ptr: number, len: number, size: number, region: number): number {
      if (!exports || !measureText) return 0;
      const text = (decoder ??= new TextDecoder()).decode(wasmU8(exports, ptr, len));
      return measureText(text, size, region);
    },
  };
  const wasmVersion = typeof __HASH_KOHARU_WASM__ === 'string' ? __HASH_KOHARU_WASM__ : 'dev';
  loading ??= WebAssembly.instantiateStreaming(fetch(`/assets/koharu-page.wasm?v=${wasmVersion}`), { canvas })
    .then(value => {
      exports = value.instance.exports as unknown as EditorCoreExports;
      return exports;
    })
    .catch(error => {
      loading = undefined;
      throw error;
    });
  return loading;
}

export function pageJson<Op extends PageJsonOpCode>(
  core: EditorCoreExports,
  operation: Op,
  payload: PageJsonContract[Op]['req'],
  measure?: (text: string, size: number, region: number) => number,
): PageJsonContract[Op]['res'] {
  const data = new TextEncoder().encode(JSON.stringify(payload));
  const ptr = core.prepare_json(data.length);
  wasmU8(core, ptr, data.length).set(data);
  measureText = measure;
  try {
    const length = core.page_json(operation);
    if (!length) {
      throw new Error(
        operation === 2
          ? 'Khung dàn chữ không hợp lệ.'
          : 'Bạn có thể thử lại. Dữ liệu OCR hoặc bản dịch chưa hợp lệ.',
      );
    }
    return JSON.parse(
      (decoder ??= new TextDecoder()).decode(wasmU8(core, core.json_pointer(), length)),
    ) as PageJsonContract[Op]['res'];
  } finally {
    measureText = undefined;
  }
}
