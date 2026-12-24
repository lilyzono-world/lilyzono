/// <reference lib="webworker" />
import type { PictureReply, PictureRequest } from './picture-blob.js';

declare const self: DedicatedWorkerGlobalScope;

self.onmessage = async ({ data: { id, bitmap, type, quality } }: MessageEvent<PictureRequest>) => {
  let reply: PictureReply;
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    canvas.getContext('bitmaprenderer')!.transferFromImageBitmap(bitmap);
    reply = { id, blob: await canvas.convertToBlob({ type, quality }) };
  } catch (error) {
    reply = { id, error: error instanceof Error ? error.message : String(error) };
  }
  self.postMessage(reply);
};
