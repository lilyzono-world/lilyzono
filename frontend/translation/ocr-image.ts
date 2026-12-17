import { requireOffscreen2d } from '../types/dom.js';

export function whiteCanvas(
  canvas: OffscreenCanvas,
  width: number,
  height: number,
): OffscreenCanvasRenderingContext2D {
  canvas.width = width;
  canvas.height = height;
  const context = requireOffscreen2d(canvas, { willReadFrequently: true });
  context.fillStyle = '#fff';
  context.fillRect(0, 0, width, height);
  return context;
}

const MAX_PAGE_SIDE = 3000;

export async function pageCanvas(blob: Blob): Promise<OffscreenCanvas> {
  if (typeof OffscreenCanvas !== 'function' || typeof createImageBitmap !== 'function') {
    throw new Error('Trình duyệt chưa hỗ trợ đọc ảnh trên thiết bị. Hãy cập nhật trình duyệt rồi thử lại.');
  }
  const bitmap = await createImageBitmap(blob).catch(() => {
    throw new Error('Không đọc được ảnh này. Hãy thử ảnh PNG, JPG hoặc WEBP.');
  });
  const image = new OffscreenCanvas(1, 1);
  try {
    const scale = Math.min(1, MAX_PAGE_SIDE / Math.max(bitmap.width, bitmap.height));
    const context = whiteCanvas(
      image,
      Math.max(1, Math.round(bitmap.width * scale)),
      Math.max(1, Math.round(bitmap.height * scale)),
    );
    context.drawImage(bitmap, 0, 0, image.width, image.height);
  } finally {
    bitmap.close();
  }
  return image;
}
