import { pictureBlob } from '../core/picture-blob.js';
import { wasmClampedCopy, wasmU8, wasmU8Copy } from '../types/wasm.js';
import { PdfPageStatus, PdfReadStatus } from '../types/wasm-pdf.js';
import { editorCore } from '../core/wasm.js';
import { tf } from '../i18n.js';

const MAX_PDF_BYTES = 250 * 1024 * 1024;

export function isPdfFile(file: Pick<File, 'name' | 'type'>): boolean {
  return /\.pdf$/i.test(file.name) || file.type.toLowerCase() === 'application/pdf';
}

async function encodeRgbaToPng(rgba: Uint8ClampedArray<ArrayBuffer>, width: number, height: number): Promise<Blob> {
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Không khởi tạo được canvas giải mã PDF.');
    ctx.putImageData(new ImageData(rgba, width, height), 0, 0);
    return pictureBlob(canvas);
  }
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Không khởi tạo được canvas giải mã PDF.');
    ctx.putImageData(new ImageData(rgba, width, height), 0, 0);
    return new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error('Không mã hóa được trang PNG từ PDF.'))), 'image/png');
    });
  }
  throw new Error('Môi trường không hỗ trợ giải mã ảnh raster từ PDF.');
}

// The core keeps one open PDF, and encoding a page as PNG yields between pages.
let lastImport: Promise<unknown> = Promise.resolve();

/** What an import left out or could not tell. `otherImages` are pictures whose page is not known. */
export interface UnreadPdfPages {
  /** Page numbers in the PDF, from 1. */
  pages: number[];
  otherImages: number;
  /** The pages come in the order in which the file holds their pictures. */
  orderUnknown: boolean;
}

export function unreadPagesMessage(name: string, { pages, otherImages, orderUnknown }: UnreadPdfPages): string {
  const messages: string[] = [];
  if (pages.length) {
    messages.push(tf('dyn.pdf.unreadPages', 'Một số trang của {name} bị bỏ qua hoặc thiếu ảnh vì Studio không đọc được: {pages}.', { name, pages: pages.join(', ') }));
  }
  if (otherImages) {
    messages.push(tf('dyn.pdf.unreadImages', 'Có {count} ảnh trong {name} không đọc được và không được thêm.', { name, count: otherImages }));
  }
  if (orderUnknown) {
    messages.push(tf('dyn.pdf.orderUnknown', 'Không đọc được danh sách trang của {name}, nên các trang có thể sai thứ tự.', { name }));
  }
  return messages.join(' ');
}

/**
 * Extract comic page images from an unencrypted PDF. Imports run one after another.
 * `onUnread` is called when some pages, or their order, could not be read.
 */
export function readPdfImageArchive(
  file: File, maxPages: number, onUnread?: (unread: UnreadPdfPages) => void,
): Promise<File[]> {
  const pages = lastImport.then(() => extractPages(file, maxPages, onUnread));
  lastImport = pages.catch(() => {});
  return pages;
}

async function extractPages(
  file: File, maxPages: number, onUnread?: (unread: UnreadPdfPages) => void,
): Promise<File[]> {
  if (file.size > MAX_PDF_BYTES) {
    throw new Error('Tệp PDF vượt giới hạn 250 MB.');
  }
  if (maxPages <= 0) {
    throw new Error('Bộ ảnh đã đạt giới hạn tối đa.');
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const core = await editorCore();
  core.pdf_read_reset();
  try {
    const ptr = core.pdf_read_input(bytes.byteLength);
    if (bytes.byteLength > 0) {
      wasmU8(core, ptr, bytes.byteLength).set(bytes);
    }

    const status = core.pdf_read_open(maxPages);
    if (status === PdfReadStatus.TOO_LARGE) {
      throw new Error('Tệp PDF vượt giới hạn 250 MB.');
    }
    if (status === PdfReadStatus.MAX_PAGES_ZERO) {
      throw new Error('Bộ ảnh đã đạt giới hạn tối đa.');
    }
    if (status === PdfReadStatus.NOT_PDF) {
      throw new Error(`Tệp "${file.name}" không phải PDF hợp lệ.`);
    }
    if (status === PdfReadStatus.ENCRYPTED) {
      throw new Error('Không thể mở PDF có mật khẩu/mã hóa. Hãy gỡ mật khẩu trước rồi thử lại.');
    }
    if (status === PdfReadStatus.TOO_MANY_PAGES) {
      const count = core.pdf_read_candidate_count();
      throw new Error(`PDF "${file.name}" có ${count} trang, vượt quá giới hạn còn lại (${maxPages} trang).`);
    }
    if (status === PdfReadStatus.INFLATE_FAILED) {
      throw new Error('Không giải nén được dữ liệu ảnh FlateDecode trong PDF.');
    }
    if (status !== PdfReadStatus.OK) {
      throw new Error('PDF này không chứa ảnh trang truyện trích xuất được (chỉ hỗ trợ PDF truyện dạng ảnh không mã hóa).');
    }

    const candidateCount = core.pdf_read_candidate_count();
    const padWidth = core.pdf_read_pad_width();
    const files: File[] = [];
    for (let i = 0; i < candidateCount; i++) {
      const pageStatus = core.pdf_read_decode_candidate(i);
      if (pageStatus === PdfPageStatus.ERR_INFLATE) {
        throw new Error('Không giải nén được dữ liệu ảnh FlateDecode trong PDF.');
      }
      if (pageStatus === PdfPageStatus.SKIPPED) {
        continue;
      }
      const pageTag = `page-${String(files.length + 1).padStart(padWidth, '0')}`;
      const len = core.pdf_read_output_len();
      const outPtr = core.pdf_read_output_ptr();
      if (pageStatus === PdfPageStatus.JPEG) {
        const jpeg = wasmU8Copy(core, outPtr, len);
        files.push(new File([jpeg], `${pageTag}.jpg`, { type: 'image/jpeg' }));
      } else if (pageStatus === PdfPageStatus.RGBA) {
        const width = core.pdf_read_width();
        const height = core.pdf_read_height();
        const rgba = wasmClampedCopy(core, outPtr, len);
        const pngBlob = await encodeRgbaToPng(rgba, width, height);
        files.push(new File([pngBlob], `${pageTag}.png`, { type: 'image/png' }));
      }
    }

    if (!files.length) {
      throw new Error('PDF này không chứa ảnh trang truyện trích xuất được (chỉ hỗ trợ PDF truyện dạng ảnh không mã hóa).');
    }
    const unread: UnreadPdfPages = {
      pages: Array.from({ length: core.pdf_read_unread_pages() }, (_, i) => core.pdf_read_unread_page(i)),
      otherImages: core.pdf_read_unread_other_images(),
      orderUnknown: !core.pdf_read_page_order_known(),
    };
    if (unread.pages.length || unread.otherImages || unread.orderUnknown) onUnread?.(unread);
    return files;
  } finally {
    core.pdf_read_reset();
  }
}
