import type { WasmBool, WasmPtr } from './wasm.js';

export const PdfReadStatus = {
  OK: 0,
  TOO_LARGE: 1,
  MAX_PAGES_ZERO: 2,
  NOT_PDF: 3,
  ENCRYPTED: 4,
  NO_IMAGES: 5,
  TOO_MANY_PAGES: 6,
  INFLATE_FAILED: 7,
} as const;

export const PdfPageStatus = {
  ERR_INFLATE: -1,
  SKIPPED: 0,
  JPEG: 1,
  RGBA: 2,
} as const;

export interface PdfWasmExports {
  pdf_reset(): void;
  pdf_input(length: number): WasmPtr;
  pdf_add_page(width: number, height: number): WasmBool;
  pdf_finish(): number;
  pdf_output(): WasmPtr;

  pdf_read_reset(): void;
  pdf_read_input(length: number): WasmPtr;
  pdf_read_open(maxPages: number): number;
  pdf_read_candidate_count(): number;
  pdf_read_page_order_known(): WasmBool;
  pdf_read_pad_width(): number;
  pdf_read_decode_candidate(index: number): number;
  pdf_read_unread_pages(): number;
  pdf_read_unread_page(index: number): number;
  pdf_read_unread_other_images(): number;
  pdf_read_width(): number;
  pdf_read_height(): number;
  pdf_read_output_len(): number;
  pdf_read_output_ptr(): WasmPtr;
}
