import { getUiLanguage } from '../i18n.js';
import { encodeRegion, encodeScan, scanMetrics, type ScanImage } from './chapter-scan-capture.js';
import { SCAN_H, SCAN_W, type ScanMode } from './chapter-scan-matcher.js';
import { computeLumaGridFromRgba } from './live-tab-helpers.js';
import { scanBounds, type ScanRegion } from './scan-pro.js';
import { createVideoCrop } from './video-crop.js';
import { readerCore } from './reader-wasm.js';
import { wasmF64, wasmI32, wasmU8 } from '../types/wasm.js';
import { encodeScanText, scanModeCode } from '../types/wasm-scan.js';

const bi = (vi: string, en: string) => getUiLanguage() === 'en' ? en : vi;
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

/** Decode only this local file. Never play the recording or retain audio. */
export async function extractScanVideo(file: File, options: VideoOptions): Promise<{
  images: ScanImage[]; warning: string; suggestedCrop?: ScanRegion;
}> {
  const core = await readerCore();
  const { signal, progress, mode, region, hd, slots } = options;
  const modeCode = scanModeCode(mode);
  const crop = createVideoCrop();
  const images: ScanImage[] = [];
  let remaining = options.bytes;
  // Reserve a small, evictable preview cache. It must never reduce the number
  // of frames that fit in the original import budget.
  let cached = 0;
  const limit = bi('Đã đạt giới hạn ảnh hoặc dung lượng. Hãy tách video thành các phần nhỏ hơn.',
    'Image or storage limit reached. Split the recording into smaller parts.');
  const unsupported = bi('Không đọc được video. Hãy thử MP4 (H.264), MOV, M4V hoặc WebM mà trình duyệt hỗ trợ.',
    'Cannot read this recording. Try MP4 (H.264), MOV, M4V or WebM with a codec supported by your browser.');
  const size = bi('Chọn video có hình ảnh tối đa 16 MP, mỗi cạnh từ 16 đến 8192 px.',
    'Choose a video with picture frames up to 16 MP, 16–8192 px per side.');
  if (signal.aborted) throw cancelled();
  const typeBytes = encodeScanText(file.type);
  const nameBytes = encodeScanText(file.name);
  wasmU8(core, core.reader_u8_input(typeBytes.length), typeBytes.length).set(typeBytes);
  wasmU8(core, core.reader_u8_input_b(nameBytes.length), nameBytes.length).set(nameBytes);
  const check = core.scan_video_validate_import(slots, remaining, file.size);
  if (check === 1) return { images, warning: limit };
  if (check === 2) return { images, warning: unsupported };
  if (check === 3) return { images, warning: bi('Chọn video tối đa 512 MB.', 'Choose a video up to 512 MB.') };
  const cacheLimit = wasmF64(core, core.reader_f64_output(), 1)[0];
  const validSize = (v: HTMLVideoElement) => core.scan_video_valid_size(v.videoWidth, v.videoHeight) !== 0;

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
    const scheduleStatus = core.scan_video_plan_schedule(video.duration);
    if (scheduleStatus === 1) return { images, warning: unsupported };
    if (scheduleStatus === 2) return { images, warning: bi('Chọn video tối đa 10 phút.', 'Choose a recording up to 10 minutes.') };
    const intervals = wasmI32(core, core.reader_i32_output(), 1)[0];
    const scheduleFloats = wasmF64(core, core.reader_f64_output(), 2);
    const inset = scheduleFloats[0], end = scheduleFloats[1];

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
        if (core.scan_video_can_cache_preview(region ? 1 : 0, cached, remaining, cacheLimit)) {
          try {
            const box = scanBounds(frame, detected);
            const page = await waitFor<Blob>(video, signal, null, (done, fail) => encodeRegion(frame, box, hd).then(done, fail));
            if (core.scan_video_should_keep_preview(cached, page.size, remaining, cacheLimit)) {
              image.comic.blob = page;
              cached += page.size;
            }
          } catch { /* Fall back to the same exact rectangle on the original. */ }
          if (signal.aborted) throw cancelled();
        }
      }
      if (images.length) {
        const sizes = wasmF64(core, core.reader_f64_input(images.length), images.length);
        for (let j = 0; j < images.length; j++) {
          sizes[j] = images[j].comic?.blob ? images[j].comic!.blob!.size : -1;
        }
        const evictedCount = core.scan_video_evict_preview_cache(cached, remaining, images.length);
        cached = wasmF64(core, core.reader_f64_output(), 1)[0];
        if (evictedCount) {
          const evicted = wasmI32(core, core.reader_i32_output(), evictedCount);
          for (let k = 0; k < evictedCount; k++) delete images[evicted[k]].comic!.blob;
        }
      }
      images.push(image);
      previous = pending.grid;
      pending = undefined;
      return true;
    }

    // Stability means two matching video samples, not elapsed decoder time.
    // Keep only the sharpest full-size candidate until the next change.
    for (let i = 0; i <= intervals; i++) {
      if (signal.aborted) throw cancelled();
      if (core.scan_video_sample_step(i, intervals, inset, end, video.readyState, video.currentTime) < 0) {
        throw new Error('Invalid video sample schedule');
      }
      const stepInts = wasmI32(core, core.reader_i32_output(), 2);
      const percent = stepInts[0], shouldSeek = stepInts[1] !== 0;
      const seekAt = wasmF64(core, core.reader_f64_output(), 1)[0];
      progress(bi(`Đang tách ảnh ${percent}% · ${images.length} ảnh`, `Extracting frames ${percent}% · ${images.length} images`));
      // On iOS a zero-to-zero seek before the first decoded frame may never fire seeked.
      if (shouldSeek) await seek(seekAt);
      if (signal.aborted) throw cancelled();
      if (video.readyState < 2) return { images, warning: unsupported };
      if (!validSize(video)) return { images, warning: size };
      const width = video.videoWidth, height = video.videoHeight;
      const box = scanBounds({ width, height }, region);
      small.drawImage(video, box.x, box.y, box.width, box.height, 0, 0, SCAN_W, SCAN_H);
      const grid = luma();
      wasmU8(core, core.reader_u8_input(grid.length), grid.length).set(grid);
      if (pending) wasmU8(core, core.reader_u8_input_b(pending.grid.length), pending.grid.length).set(pending.grid);
      const transition = core.scan_video_frame_transition(
        pending ? 1 : 0, pending?.stable ? 1 : 0, pending?.overlap ?? 0, modeCode,
      );
      if (transition < 0) throw new Error(`Invalid scan mode: ${String(mode)}`);
      if (transition === 0) continue;
      const repeat = transition === 2;
      if (transition === 3) {
        if (!await save()) return { images, warning: limit, suggestedCrop: crop.result() };
      } else if (transition === 4 || transition === 5) {
        if (transition === 5) fast = true;
        pending = undefined;
      }
      wasmU8(core, core.reader_u8_input(grid.length), grid.length).set(grid);
      if (previous) wasmU8(core, core.reader_u8_input_b(previous.length), previous.length).set(previous);
      const candidate = core.scan_video_frame_candidate(
        previous ? 1 : 0, pending ? 1 : 0, pending?.overlap ?? 0, modeCode,
      );
      if (candidate < 0) throw new Error(`Invalid scan mode: ${String(mode)}`);
      if (!candidate) continue;
      const overlap = wasmI32(core, core.reader_i32_output(), 1)[0];
      const baseSharpness = wasmF64(core, core.reader_f64_output(), 1)[0];
      let hasPatches = 0;
      // Native-resolution ink can sharpen while the tiny matching grid stays identical.
      if (core.scan_patch_origins(box.x, box.y, box.width, box.height, SCAN_H)) {
        const origins = wasmF64(core, core.reader_f64_output(), 8).slice();
        const h = SCAN_H / 4;
        for (let j = 0; j < 4; j++) {
          small.drawImage(video, origins[j * 2], origins[j * 2 + 1], SCAN_W, h, 0, j * h, SCAN_W, h);
        }
        const patches = luma();
        wasmU8(core, core.reader_u8_input(patches.length), patches.length).set(patches);
        hasPatches = 1;
      }
      const replace = core.scan_video_frame_accept(
        baseSharpness, hasPatches, pending ? 1 : 0, pending?.sharpness ?? 0,
      ) !== 0;
      const sharpness = wasmF64(core, core.reader_f64_output(), 1)[0];
      if (pending) {
        pending.stable = true;
        if (!replace) continue;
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
