export interface PageCrop { x: number; y: number; width: number; height: number }

// Trace the background on BOTH sides of the page. A viewer's header and
// footer interrupt both gutters, while arrows only affect a few samples.
// Never search inside the page: a two-page spread is one rectangle.
export function detectPageCrop(data: Uint8ClampedArray, w: number, h: number): PageCrop | null {
  if (w < 100 || h < 80 || data.length !== w * h * 4) return null;
  const ref = 4 * (Math.floor(h * .34) * w + Math.floor(w * .08));
  if (data[ref + 3] !== 255) return null;
  // Black ink can be just 13 levels darker than the tab background. Only
  // tighten the noise allowance when both dark gutters are nearly flat.
  const normal = 22;
  let tolerance = normal;
  const background = (x: number, y: number, limit = tolerance): boolean => {
    const i = 4 * (y * w + x);
    return data[i + 3] === 255 && Math.abs(data[i] - data[ref]) <= limit &&
      Math.abs(data[i + 1] - data[ref + 1]) <= limit && Math.abs(data[i + 2] - data[ref + 2]) <= limit;
  };
  const side = Math.floor(w * .06);
  function gutterMatches(y: number, limit: number): number {
    let matching = 0;
    for (let i = 0; i < 12; i++) {
      const x = side + Math.floor(w * i / 300);
      if (background(x, y, limit)) matching++;
      if (background(w - x - 1, y, limit)) matching++;
    }
    return matching;
  }
  if (Math.max(data[ref], data[ref + 1], data[ref + 2]) <= 32) {
    let flat = 0;
    for (let i = 5; i < 15; i++) flat += gutterMatches(Math.floor(h * i / 20), 4);
    if (flat >= 24 * 10 * .9) tolerance = 7;
  }
  function gutterRow(y: number): boolean {
    return gutterMatches(y, tolerance) >= 15;
  }
  function bar(bottom: boolean): number {
    for (let i = 0; i < h * .24; i++) {
      const y = bottom ? h - 1 - i : i, step = bottom ? -1 : 1;
      if (gutterRow(y) && gutterRow(y + step) && gutterRow(y + 2 * step)) return i;
    }
    return -1;
  }
  const top = bar(false), bottom = bar(true);
  if (top < 0 || bottom < 0 || top + bottom > h * .35) return null;
  const last = h - bottom;
  function edge(right: boolean): number {
    for (let offset = side; offset < w * .42; offset++) {
      const x = right ? w - 1 - offset : offset;
      let different = 0;
      for (let y = top; y < last; y++) if (!background(x, y)) different++;
      const fraction = different / (last - top);
      if (fraction < .15) continue;
      // Reject gradual transitions into artwork; only trim a distinct edge.
      if (fraction < .55) {
        let inside = 0;
        for (let y = top; y < last; y++) if (!background(x + (right ? -2 : 2), y)) inside++;
        if (inside < .65 * (last - top)) return 0;
      }
      return offset;
    }
    return 0;
  }
  const left = edge(false), right = edge(true);
  if (Math.min(left, right) < w * .1 || Math.abs(left - right) > w * .06) return null;
  const width = w - left - right, height = last - top;
  if (tolerance < normal) {
    // A faint rectangular shadow alone is not a page. Require some content
    // at the usual contrast, excluding the toolbar and scrollbar.
    let contrast = 0;
    for (let j = 0; j < 16; j++) {
      const y = top + Math.floor((j + .5) * height / 16);
      for (let i = 0; i < 16; i++) {
        if (!background(left + Math.floor((i + .5) * width / 16), y, normal)) contrast++;
      }
    }
    if (contrast < 16 * 16 * .05) return null;
  }
  return { x: left, y: top, width, height };
}

export function pageCrop(image: HTMLImageElement | ImageBitmap): PageCrop | null {
  const width = 'naturalWidth' in image ? image.naturalWidth : image.width;
  const height = 'naturalHeight' in image ? image.naturalHeight : image.height;
  if (!width || !height || width < height * .8) return null;
  const canvas = document.createElement('canvas');
  try {
    const w = canvas.width = Math.min(width, 1024), h = canvas.height = Math.min(height, 768);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(image, 0, 0, w, h);
    const box = detectPageCrop(ctx.getImageData(0, 0, w, h).data, w, h);
    if (!box) return null;
    // Round outwards so a subpixel edge never discards a stroke.
    const x = Math.floor(box.x * width / w), y = Math.floor(box.y * height / h);
    return { x, y, width: Math.ceil((box.x + box.width) * width / w) - x,
      height: Math.ceil((box.y + box.height) * height / h) - y };
  } catch {
    return null;
  } finally { canvas.width = canvas.height = 0; }
}
