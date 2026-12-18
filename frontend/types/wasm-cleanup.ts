import type { WasmPtr } from './wasm.js';

export interface CleanupCoreExports {
  cleanup_prepare_rgba(pixels: number): WasmPtr;
  cleanup_prepare_alt_rgba(pixels: number): WasmPtr;
  cleanup_prepare_mask(pixels: number): WasmPtr;
  cleanup_restore_parallel_lines(
    width: number,
    height: number,
    box_left: number,
    box_top: number,
    box_right: number,
    box_bottom: number,
  ): WasmPtr;
  cleanup_flat_live_balloon_color(pixels: number): number;
  cleanup_white_dialogue_ink_mask(
    width: number,
    height: number,
    left: number,
    top: number,
    right: number,
    bottom: number,
  ): WasmPtr;
}

export const CleanupJsonOp = {} as const;

export type CleanupJsonOpCode = (typeof CleanupJsonOp)[keyof typeof CleanupJsonOp];

export interface CleanupJsonContract {}
