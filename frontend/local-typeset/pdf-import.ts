const MAX_PDF_BYTES = 250 * 1024 * 1024;
const MAX_IMAGE_DIM = 16_384;
const MAX_IMAGE_PIXELS = 64_000_000;

interface PdfObject {
  id: number;
  dict: string;
  streamStart: number;
  streamEnd: number;
}

export function isPdfFile(file: Pick<File, 'name' | 'type'>): boolean {
  return /\.pdf$/i.test(file.name) || file.type.toLowerCase() === 'application/pdf';
}

/** Find the closing `>>` matching an opening `<<` at `start`, skipping string literals. */
function findDictEnd(text: string, start: number, limit: number): number {
  let depth = 0;
  let inParens = 0;
  for (let i = start; i < limit; i++) {
    const ch = text.charCodeAt(i);
    if (inParens > 0) {
      if (ch === 0x5c) {
        i++; // escaped char
      } else if (ch === 0x28) {
        inParens++;
      } else if (ch === 0x29) {
        inParens--;
      }
      continue;
    }
    if (ch === 0x28) {
      inParens = 1;
      continue;
    }
    if (ch === 0x3c && text.charCodeAt(i + 1) === 0x3c) {
      depth++;
      i++;
      continue;
    }
    if (ch === 0x3e && text.charCodeAt(i + 1) === 0x3e) {
      depth--;
      i++;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

function skipWs(text: string, pos: number, limit: number): number {
  while (pos < limit) {
    const c = text.charCodeAt(pos);
    if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d || c === 0x0c) pos++;
    else break;
  }
  return pos;
}

function extractSubDict(dict: string, key: string): string | null {
  const keyRe = new RegExp(`\\/${key}\\b`);
  const match = keyRe.exec(dict);
  if (!match) return null;
  const after = skipWs(dict, match.index + match[0].length, dict.length);
  if (dict.startsWith('<<', after)) {
    const end = findDictEnd(dict, after, dict.length);
    return end > after ? dict.slice(after, end) : null;
  }
  return null;
}

function extractRef(dict: string, key: string): number | null {
  const match = new RegExp(`\\/${key}\\s+(\\d+)\\s+\\d+\\s+R\\b`).exec(dict);
  return match ? Number(match[1]) : null;
}

function extractDirectInt(dict: string, key: string): number | null {
  const match = new RegExp(`\\/${key}\\s+(\\d+)(?!\\s+\\d+\\s+R\\b)`).exec(dict);
  return match ? Number(match[1]) : null;
}

function parsePdfObjects(text: string): { objects: Map<number, PdfObject>; order: number[]; encrypted: boolean } {
  const objects = new Map<number, PdfObject>();
  const order: number[] = [];
  let encrypted = false;
  const objHeaderRe = /(?:^|[\r\n\s])(\d+)\s+(\d+)\s+obj(?:\s|<<|\[|\/)/g;
  let cursor = 0;

  while (cursor < text.length) {
    objHeaderRe.lastIndex = cursor;
    const match = objHeaderRe.exec(text);
    if (!match) break;

    const id = Number(match[1]);
    const bodyStart = match.index + match[0].length - (match[0].endsWith('<<') ? 2 : match[0].endsWith('[') || match[0].endsWith('/') ? 1 : 0);
    const dictStart = skipWs(text, bodyStart, text.length);
    let dict = '';
    let afterDict = dictStart;
    if (text.startsWith('<<', dictStart)) {
      const dictEnd = findDictEnd(text, dictStart, text.length);
      if (dictEnd > dictStart) {
        dict = text.slice(dictStart, dictEnd);
        afterDict = dictEnd;
      }
    }
    if (dict && /\/Encrypt\b/.test(dict)) encrypted = true;

    let streamStart = -1;
    let streamEnd = -1;
    const nextToken = skipWs(text, afterDict, text.length);
    if (dict && text.startsWith('stream', nextToken)) {
      let sStart = nextToken + 6;
      if (text.charCodeAt(sStart) === 0x0d && text.charCodeAt(sStart + 1) === 0x0a) sStart += 2;
      else if (text.charCodeAt(sStart) === 0x0a || text.charCodeAt(sStart) === 0x0d) sStart += 1;

      const directLen = extractDirectInt(dict, 'Length');
      let sEnd = -1;
      if (directLen !== null && directLen >= 0 && sStart + directLen <= text.length) {
        const probe = text.slice(sStart + directLen, Math.min(text.length, sStart + directLen + 32));
        if (/^\s*endstream\b/.test(probe)) {
          sEnd = sStart + directLen;
        }
      }
      if (sEnd < 0) {
        const endIdx = text.indexOf('endstream', sStart);
        if (endIdx >= sStart) {
          sEnd = endIdx;
          if (sEnd > sStart && text.charCodeAt(sEnd - 1) === 0x0a) sEnd--;
          if (sEnd > sStart && text.charCodeAt(sEnd - 1) === 0x0d) sEnd--;
        }
      }
      if (sEnd >= sStart) {
        streamStart = sStart;
        streamEnd = sEnd;
        const endStreamPos = text.indexOf('endstream', sEnd);
        cursor = endStreamPos >= 0 ? endStreamPos + 9 : sEnd;
      } else {
        cursor = afterDict + 1;
      }
    } else {
      const endObjPos = text.indexOf('endobj', afterDict);
      cursor = endObjPos >= 0 ? endObjPos + 6 : afterDict + 1;
    }

    if (!objects.has(id)) order.push(id);
    objects.set(id, { id, dict, streamStart, streamEnd });
  }

  const trailerIdx = text.lastIndexOf('trailer');
  if (trailerIdx >= 0 && /\/Encrypt\b/.test(text.slice(trailerIdx))) {
    encrypted = true;
  }

  return { objects, order, encrypted };
}

function collectPageIds(objects: Map<number, PdfObject>): number[] {
  let rootPagesId: number | null = null;
  for (const obj of objects.values()) {
    if (/\/Type\s*\/Catalog\b/.test(obj.dict)) {
      rootPagesId = extractRef(obj.dict, 'Pages');
      if (rootPagesId !== null) break;
    }
  }
  if (rootPagesId === null) {
    for (const obj of objects.values()) {
      if (/\/Type\s*\/Pages\b/.test(obj.dict) && !/\/Parent\b/.test(obj.dict)) {
        rootPagesId = obj.id;
        break;
      }
    }
  }
  if (rootPagesId === null) return [];

  const pageIds: number[] = [];
  const visited = new Set<number>();
  const walk = (id: number): void => {
    if (visited.has(id)) return;
    visited.add(id);
    const obj = objects.get(id);
    if (!obj) return;
    const kidsMatch = /\/Kids\s*\[([^\]]*)\]/.exec(obj.dict);
    if (kidsMatch) {
      for (const ref of kidsMatch[1].matchAll(/(\d+)\s+\d+\s+R\b/g)) {
        walk(Number(ref[1]));
      }
      return;
    }
    if (/\/Type\s*\/Page\b/.test(obj.dict)) {
      pageIds.push(id);
    }
  };
  walk(rootPagesId);
  return pageIds;
}

function resolveXObjectDict(dict: string, objects: Map<number, PdfObject>): string | null {
  let resources = extractSubDict(dict, 'Resources');
  if (!resources) {
    const resId = extractRef(dict, 'Resources');
    if (resId !== null) resources = objects.get(resId)?.dict ?? null;
  }
  if (!resources) return null;
  let xobj = extractSubDict(resources, 'XObject');
  if (!xobj) {
    const xobjId = extractRef(resources, 'XObject');
    if (xobjId !== null) xobj = objects.get(xobjId)?.dict ?? null;
  }
  return xobj;
}

function collectOrderedImageIds(objects: Map<number, PdfObject>, order: number[]): number[] {
  const isImage = (id: number): boolean => {
    const obj = objects.get(id);
    return Boolean(obj && obj.streamStart >= 0 && /\/Subtype\s*\/Image\b/.test(obj.dict));
  };

  const pageIds = collectPageIds(objects);
  const ordered: number[] = [];
  const seen = new Set<number>();

  const collectFromXObj = (xobjDict: string, depth: number): void => {
    for (const match of xobjDict.matchAll(/(\d+)\s+\d+\s+R\b/g)) {
      const refId = Number(match[1]);
      if (isImage(refId)) {
        if (!seen.has(refId)) {
          seen.add(refId);
          ordered.push(refId);
        }
      } else if (depth < 1) {
        const subObj = objects.get(refId);
        if (subObj && /\/Subtype\s*\/Form\b/.test(subObj.dict)) {
          const subXObj = resolveXObjectDict(subObj.dict, objects);
          if (subXObj) collectFromXObj(subXObj, depth + 1);
        }
      }
    }
  };

  for (const pageId of pageIds) {
    const pageObj = objects.get(pageId);
    if (!pageObj) continue;
    const xobjDict = resolveXObjectDict(pageObj.dict, objects);
    if (xobjDict) collectFromXObj(xobjDict, 0);
  }

  if (ordered.length > 0) return ordered;

  for (const id of order) {
    if (isImage(id) && !seen.has(id)) {
      seen.add(id);
      ordered.push(id);
    }
  }
  return ordered;
}

function parseFilters(dict: string): string[] {
  const arrMatch = /\/Filter\s*\[([^\]]*)\]/.exec(dict);
  if (arrMatch) {
    return Array.from(arrMatch[1].matchAll(/\/([A-Za-z0-9]+)/g), m => m[1]);
  }
  const singleMatch = /\/Filter\s*\/([A-Za-z0-9]+)/.exec(dict);
  return singleMatch ? [singleMatch[1]] : [];
}

async function inflateBytes(compressed: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  if (typeof DecompressionStream !== 'function') {
    throw new Error('Trình duyệt không hỗ trợ giải nén stream PDF (DecompressionStream).');
  }
  for (const format of ['deflate', 'deflate-raw'] as const) {
    try {
      const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream(format));
      const buf = await new Response(stream).arrayBuffer();
      return new Uint8Array(buf);
    } catch {
      // Try raw deflate fallback if zlib header is omitted.
    }
  }
  throw new Error('Không giải nén được dữ liệu ảnh FlateDecode trong PDF.');
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function unfilterRaster(
  raw: Uint8Array,
  width: number,
  height: number,
  channels: number,
  predictor: number,
): Uint8Array {
  const rowBytes = width * channels;
  if (predictor >= 10 && predictor <= 15) {
    const stride = rowBytes + 1;
    if (raw.byteLength < stride * height) return raw;
    const out = new Uint8Array(rowBytes * height);
    for (let y = 0; y < height; y++) {
      const filterType = raw[y * stride];
      const srcRow = y * stride + 1;
      const dstRow = y * rowBytes;
      const prevRow = (y - 1) * rowBytes;
      for (let x = 0; x < rowBytes; x++) {
        const val = raw[srcRow + x];
        const left = x >= channels ? out[dstRow + x - channels] : 0;
        const up = y > 0 ? out[prevRow + x] : 0;
        const upLeft = y > 0 && x >= channels ? out[prevRow + x - channels] : 0;
        let recon = val;
        if (filterType === 1) recon = (val + left) & 0xff;
        else if (filterType === 2) recon = (val + up) & 0xff;
        else if (filterType === 3) recon = (val + ((left + up) >> 1)) & 0xff;
        else if (filterType === 4) recon = (val + paethPredictor(left, up, upLeft)) & 0xff;
        out[dstRow + x] = recon;
      }
    }
    return out;
  }
  if (predictor === 2) {
    const out = new Uint8Array(rowBytes * height);
    for (let y = 0; y < height; y++) {
      const base = y * rowBytes;
      for (let x = 0; x < rowBytes; x++) {
        const left = x >= channels ? out[base + x - channels] : 0;
        out[base + x] = (raw[base + x] + left) & 0xff;
      }
    }
    return out;
  }
  return raw;
}

async function encodeRgbaToPng(rgba: Uint8ClampedArray<ArrayBuffer>, width: number, height: number): Promise<Blob> {
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Không khởi tạo được canvas giải mã PDF.');
    ctx.putImageData(new ImageData(rgba, width, height), 0, 0);
    return canvas.convertToBlob({ type: 'image/png' });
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

function resolveColorChannels(dict: string, objects: Map<number, PdfObject>): number | null {
  let cs = dict;
  const csRef = extractRef(dict, 'ColorSpace');
  if (csRef !== null) cs = objects.get(csRef)?.dict || '';
  if (/\/DeviceRGB\b/.test(cs)) return 3;
  if (/\/DeviceGray\b/.test(cs)) return 1;
  if (/\/DeviceCMYK\b/.test(cs)) return 4;
  return null;
}

function trimJpegStream(data: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> | null {
  let start = -1;
  for (let i = 0; i < Math.min(data.byteLength - 1, 64); i++) {
    if (data[i] === 0xff && data[i + 1] === 0xd8) {
      start = i;
      break;
    }
  }
  if (start < 0) return null;
  let end = data.byteLength;
  for (let i = data.byteLength - 2; i >= Math.max(start + 2, data.byteLength - 64); i--) {
    if (data[i] === 0xff && data[i + 1] === 0xd9) {
      end = i + 2;
      break;
    }
  }
  return data.slice(start, end);
}

/** Extract comic page images (JPEG / Flate raster) from an unencrypted PDF directly in the browser. */
export async function readPdfImageArchive(file: File, maxPages = 50): Promise<File[]> {
  if (file.size > MAX_PDF_BYTES) {
    throw new Error('Tệp PDF vượt giới hạn 250 MB.');
  }
  if (maxPages <= 0) {
    throw new Error('Bộ ảnh đã đạt giới hạn tối đa.');
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const text = new TextDecoder('latin1').decode(bytes);
  if (!text.slice(0, 1024).includes('%PDF-')) {
    throw new Error(`Tệp "${file.name}" không phải PDF hợp lệ.`);
  }

  const { objects, order, encrypted } = parsePdfObjects(text);
  if (encrypted) {
    throw new Error('Không thể mở PDF có mật khẩu/mã hóa. Hãy gỡ mật khẩu trước rồi thử lại.');
  }

  const smaskIds = new Set<number>();
  for (const obj of objects.values()) {
    const smask = extractRef(obj.dict, 'SMask');
    if (smask !== null) smaskIds.add(smask);
  }

  const rawCandidates = collectOrderedImageIds(objects, order)
    .filter(id => {
      if (smaskIds.has(id)) return false;
      const obj = objects.get(id);
      if (!obj || obj.streamStart < 0 || obj.streamEnd <= obj.streamStart) return false;
      if (/\/ImageMask\s+true\b/.test(obj.dict)) return false;
      return true;
    })
    .map(id => {
      const obj = objects.get(id)!;
      return {
        obj,
        width: extractDirectInt(obj.dict, 'Width') ?? 0,
        height: extractDirectInt(obj.dict, 'Height') ?? 0,
      };
    });

  const hasFullPage = rawCandidates.some(item => Math.max(item.width, item.height) >= 200);
  const candidates = hasFullPage
    ? rawCandidates.filter(item => !(item.width > 0 && item.height > 0 && item.width < 120 && item.height < 120))
    : rawCandidates;

  if (!candidates.length) {
    throw new Error('PDF này không chứa ảnh trang truyện trích xuất được (chỉ hỗ trợ PDF truyện dạng ảnh không mã hóa).');
  }
  if (candidates.length > maxPages) {
    throw new Error(`PDF "${file.name}" có ${candidates.length} trang, vượt quá giới hạn còn lại (${maxPages} trang).`);
  }

  const padWidth = Math.max(3, String(candidates.length).length);
  const files: File[] = [];
  for (const { obj, width, height } of candidates) {
    const filters = parseFilters(obj.dict);
    const streamSlice = bytes.slice(obj.streamStart, obj.streamEnd);
    const pageTag = `page-${String(files.length + 1).padStart(padWidth, '0')}`;

    const isJpeg =
      (filters.length === 1 && filters[0] === 'DCTDecode') ||
      (filters.length === 2 && filters[0] === 'FlateDecode' && filters[1] === 'DCTDecode');
    if (isJpeg) {
      const rawJpeg = filters[0] === 'FlateDecode' ? await inflateBytes(streamSlice) : streamSlice;
      const jpeg = trimJpegStream(rawJpeg);
      if (jpeg) {
        files.push(new File([jpeg], `${pageTag}.jpg`, { type: 'image/jpeg' }));
      }
      continue;
    }

    const isFlate = filters.length === 1 && filters[0] === 'FlateDecode';
    if (isFlate && width >= 1 && height >= 1 && width <= MAX_IMAGE_DIM && height <= MAX_IMAGE_DIM && width * height <= MAX_IMAGE_PIXELS) {
      const bpc = extractDirectInt(obj.dict, 'BitsPerComponent') ?? 8;
      const channels = resolveColorChannels(obj.dict, objects);
      if (bpc !== 8 || !channels) continue;
      const decoded = await inflateBytes(streamSlice);
      const parms = extractSubDict(obj.dict, 'DecodeParms') ?? '';
      const predictor = extractDirectInt(parms, 'Predictor') ?? 1;
      const pixels = unfilterRaster(decoded, width, height, channels, predictor);
      const expected = width * height * channels;
      if (pixels.byteLength < expected) continue;

      const rgba = new Uint8ClampedArray(width * height * 4);
      if (channels === 3) {
        for (let i = 0, j = 0; i < expected; i += 3, j += 4) {
          rgba[j] = pixels[i];
          rgba[j + 1] = pixels[i + 1];
          rgba[j + 2] = pixels[i + 2];
          rgba[j + 3] = 255;
        }
      } else if (channels === 1) {
        for (let i = 0, j = 0; i < expected; i++, j += 4) {
          const v = pixels[i];
          rgba[j] = v;
          rgba[j + 1] = v;
          rgba[j + 2] = v;
          rgba[j + 3] = 255;
        }
      } else if (channels === 4) {
        for (let i = 0, j = 0; i < expected; i += 4, j += 4) {
          const c = pixels[i];
          const m = pixels[i + 1];
          const y = pixels[i + 2];
          const k = pixels[i + 3];
          rgba[j] = Math.round(((255 - c) * (255 - k)) / 255);
          rgba[j + 1] = Math.round(((255 - m) * (255 - k)) / 255);
          rgba[j + 2] = Math.round(((255 - y) * (255 - k)) / 255);
          rgba[j + 3] = 255;
        }
      }
      const pngBlob = await encodeRgbaToPng(rgba, width, height);
      files.push(new File([pngBlob], `${pageTag}.png`, { type: 'image/png' }));
    }
  }

  if (!files.length) {
    throw new Error('PDF này không chứa ảnh trang truyện trích xuất được (chỉ hỗ trợ PDF truyện dạng ảnh không mã hóa).');
  }
  return files;
}
