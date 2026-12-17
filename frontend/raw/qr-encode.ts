export interface QrMatrix {
  size: number;
  modules: boolean[][];
}

// ISO/IEC 18004 Table 9 — EC Level L capacity & RS block counts for Versions 1..22.
const VERSION_L_SPECS: ReadonlyArray<{
  ecPerBlock: number;
  blocks: ReadonlyArray<readonly [number, number]>;
}> = [
  { ecPerBlock: 7, blocks: [[1, 19]] }, // v1
  { ecPerBlock: 10, blocks: [[1, 34]] }, // v2
  { ecPerBlock: 15, blocks: [[1, 55]] }, // v3
  { ecPerBlock: 20, blocks: [[1, 80]] }, // v4
  { ecPerBlock: 26, blocks: [[1, 108]] }, // v5
  { ecPerBlock: 18, blocks: [[2, 68]] }, // v6
  { ecPerBlock: 20, blocks: [[2, 78]] }, // v7
  { ecPerBlock: 24, blocks: [[2, 97]] }, // v8
  { ecPerBlock: 30, blocks: [[2, 116]] }, // v9
  { ecPerBlock: 18, blocks: [[2, 68], [2, 69]] }, // v10
  { ecPerBlock: 20, blocks: [[4, 81]] }, // v11
  { ecPerBlock: 24, blocks: [[2, 92], [2, 93]] }, // v12
  { ecPerBlock: 26, blocks: [[4, 107]] }, // v13
  { ecPerBlock: 30, blocks: [[3, 115], [1, 116]] }, // v14
  { ecPerBlock: 22, blocks: [[5, 87], [1, 88]] }, // v15
  { ecPerBlock: 24, blocks: [[5, 98], [1, 99]] }, // v16
  { ecPerBlock: 28, blocks: [[1, 107], [5, 108]] }, // v17
  { ecPerBlock: 30, blocks: [[5, 120], [1, 121]] }, // v18
  { ecPerBlock: 28, blocks: [[3, 113], [4, 114]] }, // v19
  { ecPerBlock: 28, blocks: [[3, 107], [5, 108]] }, // v20
  { ecPerBlock: 28, blocks: [[4, 116], [4, 117]] }, // v21
  { ecPerBlock: 28, blocks: [[2, 111], [7, 112]] }, // v22
];

const ALIGNMENT_COORDS: ReadonlyArray<readonly number[]> = [
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
  [6, 30, 54],
  [6, 32, 58],
  [6, 34, 62],
  [6, 26, 46, 66],
  [6, 26, 48, 70],
  [6, 26, 50, 74],
  [6, 30, 54, 78],
  [6, 30, 56, 82],
  [6, 30, 58, 86],
  [6, 34, 62, 90],
  [6, 28, 50, 72, 94],
  [6, 26, 50, 74, 98],
];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_EXP[i + 255] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
})();

function gfMul(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEc(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount);
  const buf = new Uint8Array(data.length + ecCount);
  buf.set(data);
  for (let i = 0; i < data.length; i++) {
    const factor = buf[i];
    if (factor === 0) continue;
    for (let j = 0; j < gen.length; j++) {
      buf[i + j] ^= gfMul(gen[j], factor);
    }
  }
  return buf.subarray(data.length);
}

function formatBits(mask: number): number {
  // Error correction level L = 01
  const data = (1 << 3) | mask;
  let rem = data << 10;
  for (let i = 4; i >= 0; i--) {
    if (rem & (1 << (i + 10))) rem ^= 0x537 << i;
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function versionBits(version: number): number {
  let rem = version << 12;
  for (let i = 5; i >= 0; i--) {
    if (rem & (1 << (i + 12))) rem ^= 0x1f25 << i;
  }
  return (version << 12) | rem;
}

function makeMatrix(size: number): { modules: boolean[][]; reserved: boolean[][] } {
  return {
    modules: Array.from({ length: size }, () => Array<boolean>(size).fill(false)),
    reserved: Array.from({ length: size }, () => Array<boolean>(size).fill(false)),
  };
}

function placeFinder(
  modules: boolean[][],
  reserved: boolean[][],
  row: number,
  col: number,
): void {
  const size = modules.length;
  for (let dy = -1; dy <= 7; dy++) {
    const r = row + dy;
    if (r < 0 || r >= size) continue;
    for (let dx = -1; dx <= 7; dx++) {
      const c = col + dx;
      if (c < 0 || c >= size) continue;
      const inBox = dy >= 0 && dy <= 6 && dx >= 0 && dx <= 6;
      const onBorder = dy === 0 || dy === 6 || dx === 0 || dx === 6;
      const inCenter = dy >= 2 && dy <= 4 && dx >= 2 && dx <= 4;
      modules[r][c] = inBox && (onBorder || inCenter);
      reserved[r][c] = true;
    }
  }
}

function placeAlignment(
  modules: boolean[][],
  reserved: boolean[][],
  rCenter: number,
  cCenter: number,
): void {
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      if (reserved[rCenter + dy][cCenter + dx]) return;
    }
  }
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      const dark = Math.max(Math.abs(dy), Math.abs(dx)) !== 1;
      modules[rCenter + dy][cCenter + dx] = dark;
      reserved[rCenter + dy][cCenter + dx] = true;
    }
  }
}

function maskBit(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
  }
}

function evaluatePenalty(modules: boolean[][]): number {
  const n = modules.length;
  let penalty = 0;

  // Rule 1: adjacent modules in row/column
  for (let i = 0; i < n; i++) {
    let runRow = 1;
    let runCol = 1;
    for (let j = 1; j < n; j++) {
      if (modules[i][j] === modules[i][j - 1]) {
        runRow++;
      } else {
        if (runRow >= 5) penalty += runRow - 2;
        runRow = 1;
      }
      if (modules[j][i] === modules[j - 1][i]) {
        runCol++;
      } else {
        if (runCol >= 5) penalty += runCol - 2;
        runCol = 1;
      }
    }
    if (runRow >= 5) penalty += runRow - 2;
    if (runCol >= 5) penalty += runCol - 2;
  }

  // Rule 2: 2x2 blocks
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = modules[r][c];
      if (modules[r][c + 1] === v && modules[r + 1][c] === v && modules[r + 1][c + 1] === v) {
        penalty += 3;
      }
    }
  }

  // Rule 4: dark ratio deviation
  let dark = 0;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) if (modules[r][c]) dark++;
  }
  const pct = (dark * 100) / (n * n);
  penalty += Math.floor(Math.abs(pct - 50) / 5) * 10;
  return penalty;
}

/** Encodes a UTF-8 string into a Version 1..22 Level-L QR code matrix, returning null if too large. */
export function encodeQrMatrix(text: string): QrMatrix | null {
  if (!text) return null;
  const bytes = new TextEncoder().encode(text);

  let version = 0;
  let totalDataBytes = 0;
  for (let v = 1; v <= VERSION_L_SPECS.length; v++) {
    const spec = VERSION_L_SPECS[v - 1];
    const capacity = spec.blocks.reduce((sum, [count, size]) => sum + count * size, 0);
    const headerBits = 4 + (v <= 9 ? 8 : 16);
    if (Math.ceil((headerBits + bytes.length * 8) / 8) <= capacity) {
      version = v;
      totalDataBytes = capacity;
      break;
    }
  }
  if (!version) return null;

  const bits: number[] = [];
  const pushBits = (val: number, len: number): void => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };
  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, version <= 9 ? 8 : 16);
  for (const b of bytes) pushBits(b, 8);
  const maxDataBits = totalDataBytes * 8;
  pushBits(0, Math.min(4, maxDataBits - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);
  const padBytes = [0xec, 0x11];
  for (let p = 0; bits.length < maxDataBits; p++) {
    pushBits(padBytes[p % 2], 8);
  }

  const data = new Uint8Array(totalDataBytes);
  for (let i = 0; i < totalDataBytes; i++) {
    let v = 0;
    for (let b = 0; b < 8; b++) v = (v << 1) | bits[i * 8 + b];
    data[i] = v;
  }

  const spec = VERSION_L_SPECS[version - 1];
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (const [count, len] of spec.blocks) {
    for (let i = 0; i < count; i++) {
      const slice = data.subarray(offset, offset + len);
      offset += len;
      dataBlocks.push(slice);
      ecBlocks.push(rsComputeEc(slice, spec.ecPerBlock));
    }
  }

  const interleaved: number[] = [];
  const maxDataLen = Math.max(...dataBlocks.map(b => b.length));
  for (let i = 0; i < maxDataLen; i++) {
    for (const block of dataBlocks) {
      if (i < block.length) interleaved.push(block[i]);
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const block of ecBlocks) {
      if (i < block.length) interleaved.push(block[i]);
    }
  }

  const streamBits: number[] = [];
  for (const byteVal of interleaved) {
    for (let i = 7; i >= 0; i--) streamBits.push((byteVal >> i) & 1);
  }

  const size = 17 + version * 4;
  const { modules: baseModules, reserved } = makeMatrix(size);
  placeFinder(baseModules, reserved, 0, 0);
  placeFinder(baseModules, reserved, 0, size - 7);
  placeFinder(baseModules, reserved, size - 7, 0);

  const coords = ALIGNMENT_COORDS[version - 1];
  for (const r of coords) {
    for (const c of coords) {
      placeAlignment(baseModules, reserved, r, c);
    }
  }

  for (let i = 8; i < size - 8; i++) {
    const dark = i % 2 === 0;
    if (!reserved[6][i]) {
      baseModules[6][i] = dark;
      reserved[6][i] = true;
    }
    if (!reserved[i][6]) {
      baseModules[i][6] = dark;
      reserved[i][6] = true;
    }
  }

  // Reserve format info + dark module
  baseModules[size - 8][8] = true;
  reserved[size - 8][8] = true;
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      reserved[8][i] = true;
      reserved[i][8] = true;
    }
  }
  for (let i = 0; i < 8; i++) reserved[8][size - 1 - i] = true;
  for (let i = 0; i < 7; i++) reserved[size - 1 - i][8] = true;

  if (version >= 7) {
    const vBits = versionBits(version);
    for (let i = 0; i < 18; i++) {
      const bit = Boolean((vBits >> i) & 1);
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      baseModules[a][b] = bit;
      baseModules[b][a] = bit;
      reserved[a][b] = true;
      reserved[b][a] = true;
    }
  }

  let bestMask = 0;
  let bestScore = Infinity;
  let bestMatrix: boolean[][] = baseModules;

  for (let mask = 0; mask < 8; mask++) {
    const grid = baseModules.map(row => row.slice());
    let bitIdx = 0;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right--;
      const upward = ((size - 1 - right) >> 1) % 2 === 0;
      for (let step = 0; step < size; step++) {
        const r = upward ? size - 1 - step : step;
        for (const c of [right, right - 1]) {
          if (reserved[r][c]) continue;
          const bit = bitIdx < streamBits.length ? Boolean(streamBits[bitIdx++]) : false;
          grid[r][c] = bit !== maskBit(mask, r, c);
        }
      }
    }

    const fmt = formatBits(mask);
    for (let i = 0; i < 15; i++) {
      const dark = Boolean((fmt >> i) & 1);
      if (i < 6) grid[8][i] = dark;
      else if (i < 8) grid[8][i + 1] = dark;
      else if (i === 8) grid[7][8] = dark;
      else grid[14 - i][8] = dark;

      if (i < 7) grid[size - 1 - i][8] = dark;
      else grid[8][size - 15 + i] = dark;
    }

    const score = evaluatePenalty(grid);
    if (score < bestScore) {
      bestScore = score;
      bestMask = mask;
      bestMatrix = grid;
    }
  }

  void bestMask;
  return { size, modules: bestMatrix };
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
