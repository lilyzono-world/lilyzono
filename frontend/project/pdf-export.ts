import { pictureBlob } from '../core/picture-blob.js';
import { wasmU8, wasmU8Copy } from '../types/wasm.js';
import { editorCore, requireEditorCore } from '../core/wasm.js';

export interface PdfJpegPage {
  jpeg: Uint8Array;
  width: number;
  height: number;
}

/** Converts any raster image Blob into a JPEG byte buffer + natural dimensions for PDF embedding. */
export async function blobToJpegPage(blob: Blob, quality = 0.92): Promise<PdfJpegPage> {
  // Ensure the WASM core is ready before callers pass the collected pages to sync buildPdfFromJpegs.
  await editorCore();
  const bitmap = await createImageBitmap(blob);
  try {
    const width = Math.max(1, bitmap.width);
    const height = Math.max(1, bitmap.height);

    let outBlob: Blob | null = null;
    if (typeof OffscreenCanvas !== 'undefined') {
      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Không khởi tạo được bộ chuyển ảnh PDF.');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(bitmap, 0, 0, width, height);
      outBlob = await pictureBlob(canvas, 'image/jpeg', quality);
    } else if (typeof document !== 'undefined') {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Không khởi tạo được canvas xuất PDF.');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(bitmap, 0, 0, width, height);
      outBlob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          res => (res ? resolve(res) : reject(new Error('Không mã hóa được trang sang JPEG.'))),
          'image/jpeg',
          quality,
        );
      });
    } else {
      throw new Error('Trình duyệt không hỗ trợ xuất PDF trên thiết bị này.');
    }

    return {
      jpeg: new Uint8Array(await outBlob.arrayBuffer()),
      width,
      height,
    };
  } finally {
    bitmap.close();
  }
}

/** Builds a valid PDF 1.4 Blob containing one full-bleed DCTDecode JPEG image per page via Rust/WASM. */
export function buildPdfFromJpegs(pages: ReadonlyArray<PdfJpegPage>): Blob {
  if (!pages.length) {
    throw new Error('Chưa có trang nào để xuất PDF.');
  }
  const core = requireEditorCore();
  core.pdf_reset();
  try {
    for (const page of pages) {
      const ptr = core.pdf_input(page.jpeg.byteLength);
      if (page.jpeg.byteLength > 0) {
        wasmU8(core, ptr, page.jpeg.byteLength).set(page.jpeg);
      }
      if (!core.pdf_add_page(page.width, page.height)) {
        throw new Error('Không thêm được trang vào PDF.');
      }
    }
    const len = core.pdf_finish();
    if (!len) {
      throw new Error('Chưa có trang nào để xuất PDF.');
    }
    const bytes = wasmU8Copy(core, core.pdf_output(), len);
    return new Blob([bytes], { type: 'application/pdf' });
  } finally {
    core.pdf_reset();
  }
}
