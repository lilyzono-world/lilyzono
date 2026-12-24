export interface PictureRequest { id: number; bitmap: ImageBitmap; type: string; quality?: number }
export interface PictureReply { id: number; blob?: Blob; error?: string }

const version = typeof __HASH_PICTURE_WORKER__ === 'string' ? __HASH_PICTURE_WORKER__ : 'dev';
let worker: Worker | undefined;
let broken = false;
let lastId = 0;
const waiting = new Map<number, (reply: PictureReply | undefined) => void>();

function pictureWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(`/assets/picture-worker.js?v=${version}`, { type: 'module' });
  worker.onmessage = ({ data }: MessageEvent<PictureReply>) => {
    waiting.get(data.id)?.(data);
    waiting.delete(data.id);
  };
  worker.onerror = () => {
    broken = true;
    worker?.terminate();
    worker = undefined;
    for (const done of waiting.values()) done(undefined);
    waiting.clear();
  };
  return worker;
}

async function encodeHere(canvas: HTMLCanvasElement | OffscreenCanvas, type: string, quality?: number): Promise<Blob> {
  const blob = 'convertToBlob' in canvas
    ? await canvas.convertToBlob({ type, quality })
    : await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, type, quality));
  if (!blob) throw new Error('Không tạo được tệp ảnh.');
  return blob;
}

/**
 * The canvas as it is now, as a PNG or another picture file.
 *
 * On the page's own thread Chromium leaves this work for a moment when the page is idle, and starts it
 * after a second at the latest. While the window is covered or minimized every picture takes that second,
 * and a page of a chapter needs several. A worker starts at once and gives the same bytes.
 */
export async function pictureBlob(canvas: HTMLCanvasElement | OffscreenCanvas, type = 'image/png', quality?: number): Promise<Blob> {
  if (broken || typeof document === 'undefined' || typeof ImageBitmap === 'undefined') return encodeHere(canvas, type, quality);
  const bitmap = await createImageBitmap(canvas);
  const id = ++lastId;
  const reply = await new Promise<PictureReply | undefined>(resolve => {
    waiting.set(id, resolve);
    try {
      pictureWorker().postMessage({ id, bitmap, type, quality } satisfies PictureRequest, [bitmap]);
    } catch {
      waiting.delete(id);
      resolve(undefined);
    }
  });
  return reply?.blob ?? encodeHere(canvas, type, quality);
}
