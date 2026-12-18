import { getUiLanguage } from '../i18n.js';
import { encodeRegion, encodeScan, scanMetrics, type ScanImage } from './chapter-scan-capture.js';
import { isEmptyScan, sameScan, scanOverlap, scanSharpness, SCAN_H, SCAN_W, type ScanMode } from './chapter-scan-matcher.js';
import { computeLumaGridFromRgba } from './live-tab-helpers.js';
import { scanBounds, type ScanRegion } from './scan-pro.js';
import { createVideoCrop } from './video-crop.js';
import { readerCore } from './reader-wasm.js';

const bi = (vi: string, en: string) => getUiLanguage() === 'en' ? en : vi;
const MAX_SECONDS = 600, MAX_SAMPLES = 1800;
const cancelled = () => new DOMException('Aborted', 'AbortError');

interface VideoOptions {
  mode: ScanMode;
  region?: ScanRegion;
  hd: boolean;
  slots: number;
  bytes: number;
  signal: AbortSignal;
  progress: (message: string) => void;
}

// Install handlers before assigning src/currentTime. Neither a stalled decoder
// nor a missing canvas callback should keep a cancelled import alive.
function waitFor<T>(video: HTMLVideoElement, signal: AbortSignal, event: 'loadedmetadata' | 'seeked' | null,
  start: (done: (value: T) => void, fail: () => void) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(fail, 15000);
    function clear() {
      clearTimeout(timer);
      signal.removeEventListener('abort', fail);
      video.removeEventListener('error', fail);
      if (event) video.removeEventListener(event, ready);
    }
    function fail() { clear(); reject(new Error('Video unavailable')); }
    function ready() { clear(); resolve(undefined as T); }
    if (signal.aborted || video.error) return fail();
    signal.addEventListener('abort', fail);
    video.addEventListener('error', fail);
    if (event) video.addEventListener(event, ready);
    try { start(value => { clear(); resolve(value); }, fail); } catch { fail(); }
  });
}

function validSize(video: HTMLVideoElement) {
  const { videoWidth: w, videoHeight: h } = video;
  return Math.min(w, h) >= 16 && Math.max(w, h) <= 8192 && w * h <= 16_000_000;
}

/** Decode only this local file. Never play the recording or retain audio. */
export async function extractScanVideo(file: File, options: VideoOptions): Promise<{
  images: ScanImage[]; warning: string; suggestedCrop?: ScanRegion;
}> {
  await readerCore();
  const { signal, progress, mode, region, hd, slots } = options;
  const crop = createVideoCrop();
  const images: ScanImage[] = [];
  let remaining = options.bytes;
  // Reserve a small, evictable preview cache. It must never reduce the number
  // of frames that fit in the original import budget.
  let cached = 0;
  const cacheLimit = Math.min(32 * 1024 * 1024, options.bytes / 3);
  const limit = bi('Đã đạt giới hạn ảnh hoặc dung lượng. Hãy tách video thành các phần nhỏ hơn.',
    'Image or storage limit reached. Split the recording into smaller parts.');
  const unsupported = bi('Không đọc được video. Hãy thử MP4 (H.264), MOV, M4V hoặc WebM mà trình duyệt hỗ trợ.',
    'Cannot read this recording. Try MP4 (H.264), MOV, M4V or WebM with a codec supported by your browser.');
  const size = bi('Chọn video có hình ảnh tối đa 16 MP, mỗi cạnh từ 16 đến 8192 px.',
    'Choose a video with picture frames up to 16 MP, 16–8192 px per side.');
  if (signal.aborted) throw cancelled();
  if (slots < 1 || remaining <= 0) return { images, warning: limit };
  if (!file.size || !(/^video\/(mp4|quicktime|webm|mov|x-m4v)$/i.test(file.type) || /\.(mp4|mov|webm|m4v)$/i.test(file.name))) {
    return { images, warning: unsupported };
  }
  if (file.size > 512 * 1024 * 1024) return { images, warning: bi('Chọn video tối đa 512 MB.', 'Choose a video up to 512 MB.') };

  const video = document.createElement('video');
  const sample = document.createElement('canvas'), frame = document.createElement('canvas');
  let url: string | undefined;
  try {
    progress(bi('Đang mở video trên thiết bị…', 'Opening recording on this device…'));
    video.muted = video.playsInline = true;
    video.preload = 'auto';
    url = URL.createObjectURL(file);
    await waitFor<void>(video, signal, 'loadedmetadata', () => { video.src = url!; });
    if (!validSize(video)) return { images, warning: video.videoWidth ? size : unsupported };
    const seek = (seconds: number) => waitFor<void>(video, signal, 'seeked', () => { video.currentTime = seconds; });
    // MediaRecorder WebM files may not publish a duration until a seek past EOF.
    if (!Number.isFinite(video.duration)) await seek(1e7);
    const duration = video.duration;
    if (!Number.isFinite(duration) || duration <= 0) return { images, warning: unsupported };
    if (duration > MAX_SECONDS) return { images, warning: bi('Chọn video tối đa 10 phút.', 'Choose a recording up to 10 minutes.') };

    sample.width = SCAN_W; sample.height = SCAN_H;
    const small = sample.getContext('2d', { alpha: false, willReadFrequently: true });
    const full = frame.getContext('2d', { alpha: false });
    if (!small || !full) return { images, warning: unsupported };
    small.imageSmoothingQuality = 'high';
    const luma = () => computeLumaGridFromRgba(small.getImageData(0, 0, SCAN_W, SCAN_H).data, SCAN_W, SCAN_H);
    let previous: Uint8Array | undefined;
    let pending: { grid: Uint8Array; stable: boolean; sharpness: number; overlap: number } | undefined;
    let fast = false;
    async function save(): Promise<boolean> {
      if (!pending) return true;
      if (images.length >= slots || remaining <= 0) return false;
      const blob = await waitFor<Blob>(video, signal, null, (done, fail) => encodeScan(frame, hd).then(done, fail));
      if (signal.aborted) throw cancelled();
      if (blob.size > remaining) return false;
      const detected = crop.add(frame, true);
      const image: ScanImage = { blob, width: frame.width, height: frame.height,
        ...scanMetrics(frame, undefined, region ? undefined : pending.grid) };
      remaining -= blob.size;
      // Keep original pixels for manual corrections. Encode the detected page
      // straight from the video, not from a re-decoded JPEG or the thumbnail.
      if (detected) {
        image.comic = { region: detected };
        if (!region && cached < Math.min(remaining, cacheLimit)) {
          try {
            const box = scanBounds(frame, detected);
            const page = await waitFor<Blob>(video, signal, null, (done, fail) => encodeRegion(frame, box, hd).then(done, fail));
            if (cached + page.size <= Math.min(remaining, cacheLimit)) {
              image.comic.blob = page;
              cached += page.size;
            }
          } catch { /* Fall back to the same exact rectangle on the original. */ }
          if (signal.aborted) throw cancelled();
        }
      }
      for (let j = images.length - 1; cached > remaining && j >= 0; j--) {
        const old = images[j].comic;
        if (!old?.blob) continue;
        cached -= old.blob.size;
        delete old.blob;
      }
      images.push(image);
      previous = pending.grid;
      pending = undefined;
      return true;
    }

    // Stability means two matching video samples, not elapsed decoder time.
    // Keep only the sharpest full-size candidate until the next change.
    const intervals = Math.min(MAX_SAMPLES - 1, Math.ceil(duration * 5));
    const inset = Math.min(.001, duration / 4);
    const end = duration - inset;
    for (let i = 0; i <= intervals; i++) {
      if (signal.aborted) throw cancelled();
      const percent = Math.floor(100 * i / intervals);
      progress(bi(`Đang tách ảnh ${percent}% · ${images.length} ảnh`, `Extracting frames ${percent}% · ${images.length} images`));
      // On iOS a zero-to-zero seek before the first decoded frame may never fire seeked.
      if (!i && video.readyState < 2) await seek(inset);
      else if (i || video.currentTime) await seek(end * i / intervals);
      if (signal.aborted) throw cancelled();
      if (video.readyState < 2) return { images, warning: unsupported };
      if (!validSize(video)) return { images, warning: size };
      const width = video.videoWidth, height = video.videoHeight;
      const box = scanBounds({ width, height }, region);
      small.drawImage(video, box.x, box.y, box.width, box.height, 0, 0, SCAN_W, SCAN_H);
      const grid = luma();
      if (isEmptyScan(grid)) continue;
      const repeat: boolean = !!pending && sameScan(pending.grid, grid);
      if (pending && !repeat) {
        // Keep the start of a continuous scroll and then approximately half-
        // screen steps. Smaller movements are superseded unless they end the clip.
        const next = mode === 'page' ? 0 : scanOverlap(pending.grid, grid);
        // Save an earlier checkpoint too if the next jump would leave too
        // little shared content for a reliable seam with the previous image.
        const keep = pending.overlap > 0
          ? pending.overlap <= SCAN_H * .58 || pending.overlap + next < SCAN_H * 1.2
          : pending.stable || next > 0;
        if (keep) {
          if (!await save()) return { images, warning: limit, suggestedCrop: crop.result() };
        } else {
          if (!pending.overlap && mode !== 'scroll') fast = true;
          pending = undefined;
        }
      }
      if (previous && sameScan(previous, grid)) continue;
      const overlap: number = pending?.overlap ?? (previous && mode !== 'page' ? scanOverlap(previous, grid) : 0);
      let sharpness = scanSharpness(grid);
      // Native-resolution ink can sharpen while the tiny matching grid stays identical.
      if (box.width >= SCAN_W && box.height >= SCAN_H) {
        const h = SCAN_H / 4;
        for (let j = 0; j < 4; j++) {
          const x = box.x + Math.round((box.width - SCAN_W) * (j % 2 ? .63 : .37));
          const y = box.y + Math.round((box.height - h) * (j < 2 ? .35 : .65));
          small.drawImage(video, x, y, SCAN_W, h, 0, j * h, SCAN_W, h);
        }
        sharpness += 10 * scanSharpness(luma());
      }
      if (pending) {
        pending.stable = true;
        if (sharpness <= pending.sharpness * 1.03) continue;
      }
      if (frame.width !== width) frame.width = width;
      if (frame.height !== height) frame.height = height;
      full.drawImage(video, 0, 0, width, height);
      pending = { grid, stable: repeat, sharpness, overlap };
    }
    if (!await save()) return { images, warning: limit, suggestedCrop: crop.result() };
    if (!images.length) return { images, warning: bi('Không tìm thấy trang rõ nét.', 'No readable pages found.') };
    return { images, suggestedCrop: crop.result(), warning: fast ? bi('Có chuyển cảnh nhanh. Kiểm tra xem có thiếu trang không.',
      'Fast changes detected. Check for missing pages.') : '' };
  } catch {
    if (signal.aborted) throw cancelled();
    return { images, warning: unsupported };
  } finally {
    sample.width = sample.height = frame.width = frame.height = 0;
    video.pause();
    video.removeAttribute('src');
    video.load();
    if (url) URL.revokeObjectURL(url);
  }
}
