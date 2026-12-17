export interface PdfJpegPage {
  jpeg: Uint8Array;
  width: number;
  height: number;
}

const ASCII = new TextEncoder();

function concatUint8Arrays(chunks: ReadonlyArray<Uint8Array>): Uint8Array {
  const total = chunks.reduce((sum, item) => sum + item.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const item of chunks) {
    out.set(item, offset);
    offset += item.byteLength;
  }
  return out;
}

/** Converts any raster image Blob into a JPEG byte buffer + natural dimensions for PDF embedding. */
export async function blobToJpegPage(blob: Blob, quality = 0.92): Promise<PdfJpegPage> {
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
      outBlob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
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

/** Builds a valid PDF 1.4 Blob containing one full-bleed DCTDecode JPEG image per page. */
export function buildPdfFromJpegs(pages: ReadonlyArray<PdfJpegPage>): Blob {
  if (!pages.length) {
    throw new Error('Chưa có trang nào để xuất PDF.');
  }

  const objects: Uint8Array[] = [];
  const pushTextObj = (body: string): number => {
    objects.push(ASCII.encode(`${objects.length + 1} 0 obj\n${body}\nendobj\n`));
    return objects.length;
  };
  const pushBinaryObj = (header: string, payload: Uint8Array, footer: string): number => {
    const headBytes = ASCII.encode(`${objects.length + 1} 0 obj\n${header}`);
    const tailBytes = ASCII.encode(`${footer}\nendobj\n`);
    objects.push(concatUint8Arrays([headBytes, payload, tailBytes]));
    return objects.length;
  };

  // Reserve 1 (Catalog) and 2 (Pages root)
  objects.push(new Uint8Array(0));
  objects.push(new Uint8Array(0));

  const pageObjIds: number[] = [];
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    const pxW = Math.max(1, Math.round(page.width));
    const pxH = Math.max(1, Math.round(page.height));
    const wPt = 595.28;
    const hPt = Math.max(72, Math.round(((wPt * pxH) / pxW) * 100) / 100);
    const imgName = `Im${i + 1}`;

    const imgId = pushBinaryObj(
      `<< /Type /XObject /Subtype /Image /Width ${pxW} /Height ${pxH} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpeg.byteLength} >>\nstream\n`,
      page.jpeg,
      '\nendstream',
    );
    const streamCmd = `q ${wPt.toFixed(2)} 0 0 ${hPt.toFixed(2)} 0 0 cm /${imgName} Do Q`;
    const contentId = pushTextObj(
      `<< /Length ${streamCmd.length} >>\nstream\n${streamCmd}\nendstream`,
    );
    const pageId = pushTextObj(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${wPt.toFixed(2)} ${hPt.toFixed(2)}] /Resources << /XObject << /${imgName} ${imgId} 0 R >> >> /Contents ${contentId} 0 R >>`,
    );
    pageObjIds.push(pageId);
  }

  objects[0] = ASCII.encode('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  objects[1] = ASCII.encode(
    `2 0 obj\n<< /Type /Pages /Count ${pageObjIds.length} /Kids [${pageObjIds.map(id => `${id} 0 R`).join(' ')}] >>\nendobj\n`,
  );

  const header = new Uint8Array([
    0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, // %PDF-1.4\n
    0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a,                   // %binary comment\n
  ]);

  const offsets: number[] = [];
  let cursor = header.byteLength;
  for (const obj of objects) {
    offsets.push(cursor);
    cursor += obj.byteLength;
  }

  const xrefStart = cursor;
  const xrefLines = [
    `xref\n0 ${objects.length + 1}\n`,
    '0000000000 65535 f \n',
    ...offsets.map(off => `${String(off).padStart(10, '0')} 00000 n \n`),
  ];
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;

  const bodyBytes = objects.map(item => new Uint8Array(item));
  return new Blob([header, ...bodyBytes, ASCII.encode(xrefLines.join('')), ASCII.encode(trailer)], {
    type: 'application/pdf',
  });
}
