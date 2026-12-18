import { wasmU8 } from '../types/wasm.js';
import { requireReaderCore } from './reader-wasm.js';

export interface QrMatrix {
  size: number;
  modules: boolean[][];
}

let encoder: TextEncoder | undefined;

/** Encodes a UTF-8 string into a Version 1..22 Level-L QR code matrix, returning null if too large. */
export function encodeQrMatrix(text: string): QrMatrix | null {
  if (!text) return null;
  const bytes = (encoder ??= new TextEncoder()).encode(text);
  const core = requireReaderCore();
  wasmU8(core, core.reader_u8_input(bytes.length), bytes.length).set(bytes);
  const size = core.qr_encode();
  if (!size) return null;
  const flat = wasmU8(core, core.reader_u8_output(), size * size);
  const modules: boolean[][] = Array.from({ length: size }, (_, r) =>
    Array.from({ length: size }, (_, c) => flat[r * size + c] !== 0),
  );
  return { size, modules };
}

/** Renders a UTF-8 string as an inline crisp SVG QR Code element with quiet zone. */
export function renderQrSvg(text: string): SVGSVGElement | null {
  const qr = encodeQrMatrix(text);
  if (!qr || typeof document === 'undefined') return null;
  const ns = 'http://www.w3.org/2000/svg';
  const quiet = 4;
  const dim = qr.size + quiet * 2;
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${dim} ${dim}`);
  svg.setAttribute('width', '220');
  svg.setAttribute('height', '220');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'QR Code đồng bộ Lilyzono');

  const bg = document.createElementNS(ns, 'rect');
  bg.setAttribute('width', String(dim));
  bg.setAttribute('height', String(dim));
  bg.setAttribute('fill', '#ffffff');

  const parts: string[] = [];
  for (let r = 0; r < qr.size; r++) {
    for (let c = 0; c < qr.size; c++) {
      if (qr.modules[r][c]) {
        parts.push(`M${c + quiet},${r + quiet}h1v1h-1z`);
      }
    }
  }
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', parts.join(''));
  path.setAttribute('fill', '#0f172a');
  svg.append(bg, path);
  return svg;
}
