import type { WasmPtr } from './wasm.js';

export interface ReaderCoreExports {
  readonly memory: WebAssembly.Memory;
  prepare_json(len: number): WasmPtr;
  json_pointer(): WasmPtr;
  reader_json(operation: number): number;
}

export const ReaderJsonOp = {} as const;

export type ReaderJsonOpCode = keyof ReaderJsonContract;

export interface ReaderJsonContract {}
