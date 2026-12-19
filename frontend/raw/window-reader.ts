import { t } from '../i18n.js';
import { wasmU8 } from '../types/wasm.js';
import { computeLumaGridFromRgba, encodeLiveTabImage } from './live-tab-helpers.js';
import { readerCore, requireReaderCore } from './reader-wasm.js';
import { WindowFrames } from './window-frames.js';
import { translateWindowFrame } from './window-translation.js';

const frames = new WindowFrames();

function changed(before: Uint8Array, next: Uint8Array): boolean {
  const core = requireReaderCore();
  const len = before.length;
  wasmU8(core, core.reader_u8_input(len), len).set(before);
  wasmU8(core, core.reader_u8_input_b(len), len).set(next);
  return core.live_frame_diff(len) > 0.004;
}

export function openWindowReader(): void {
  const dialog = document.querySelector<HTMLDialogElement>('#window-reader')!;
  if (dialog.open) return;
  const button = (name: string) => dialog.querySelector<HTMLButtonElement>(`#window-${name}`)!;
  const choose = button('choose');
  const start = button('start');
  const pause = button('pause');
  const crop = button('crop');
  const original = button('original');
  const stop = button('stop');
  const stage = dialog.querySelector<HTMLElement>('.window-stage')!;
  const help = dialog.querySelector<HTMLElement>('#window-help')!;
  const message = dialog.querySelector<HTMLElement>('#window-message')!;
  const preview = dialog.querySelector<HTMLCanvasElement>('canvas')!;
  const result = dialog.querySelector<HTMLImageElement>('img')!;
  const ctx = preview.getContext('2d')!;
  const video = document.createElement('video');
  video.muted = true;
  const sample = document.createElement('canvas');
  sample.width = 96;
  sample.height = 96;
  const grid = sample.getContext('2d', { willReadFrequently: true })!;
  let stream: MediaStream | undefined;
  let session = 0;
  let timer: number | undefined;
  let baseline: Uint8Array | undefined;
  let url: string | undefined;
  let paused = false;
  let width = 0, height = 0;
  let region: DOMRect | undefined;
  let anchor: DOMPoint | undefined;

  function clearResult(): void {
    if (url) URL.revokeObjectURL(url);
    url = undefined;
    result.removeAttribute('src');
    original.hidden = result.hidden = true;
    preview.hidden = false;
  }

  function cancelWork(): void {
    window.clearInterval(timer);
    frames.reset();
    baseline = undefined;
    grid.clearRect(0, 0, sample.width, sample.height);
    clearResult();
  }

  function release(status = ''): void {
    session++;
    cancelWork();
    stream?.getTracks().forEach(track => track.stop());
    stream = undefined;
    video.srcObject = null;
    video.onresize = null;
    paused = false;
    preview.width = preview.height = 0;
    anchor = region = undefined;
    stage.hidden = start.hidden = pause.hidden = crop.hidden = stop.hidden = true;
    help.hidden = choose.hidden = choose.disabled = false;
    message.textContent = status;
  }

  function selectRegion(resized = false): void {
    cancelWork();
    anchor = region = undefined;
    width = preview.width = video.videoWidth;
    height = preview.height = video.videoHeight;
    ctx.drawImage(video, 0, 0);
    preview.classList.add('selecting');
    start.disabled = true;
    paused = false;
    pause.hidden = crop.hidden = help.hidden = choose.hidden = true;
    stop.hidden = stage.hidden = start.hidden = false;
    message.textContent = resized ? t('window.size', 'Cửa sổ đã đổi kích thước. Hãy khoanh lại vùng truyện.')
      : t('window.drag', 'Kéo chuột trên truyện để chọn vùng cần dịch.');
  }

  function point(event: PointerEvent): DOMPoint {
    const rect = preview.getBoundingClientRect();
    return new DOMPoint(
      Math.round(Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) * width),
      Math.round(Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)) * height),
    );
  }
  preview.onpointerdown = event => {
    if (!event.isPrimary || event.button !== 0 || start.hidden) return;
    preview.setPointerCapture(event.pointerId);
    anchor = point(event);
    start.disabled = true;
  };
  function drag(event: PointerEvent): void {
    if (!anchor || !event.isPrimary) return;
    const { x, y } = point(event);
    const box = new DOMRect(Math.min(x, anchor.x), Math.min(y, anchor.y), Math.abs(x - anchor.x), Math.abs(y - anchor.y));
    ctx.drawImage(video, 0, 0);
    ctx.fillStyle = 'rgba(0, 0, 0, .58)';
    ctx.fillRect(0, 0, width, height);
    if (box.width && box.height) {
      ctx.drawImage(video, box.x, box.y, box.width, box.height, box.x, box.y, box.width, box.height);
      ctx.strokeStyle = '#70d9ff';
      ctx.lineWidth = Math.max(2, width / 400);
      ctx.strokeRect(box.x, box.y, box.width, box.height);
    }
    region = box;
  }
  preview.onpointermove = drag;
  preview.onpointerup = event => {
    if (!anchor || !event.isPrimary) return;
    drag(event);
    anchor = undefined;
    start.disabled = !region || region.width < 32 || region.height < 32;
  };
  preview.onpointercancel = () => { anchor = undefined; start.disabled = true; };

  async function translate(signal: AbortSignal): Promise<void> {
    try {
      message.textContent = t('window.ocr', 'Đang đọc chữ Nhật…');
      const image = await encodeLiveTabImage(preview);
      signal.throwIfAborted();
      const output = await translateWindowFrame(image, signal, () => {
        if (!signal.aborted) message.textContent = t('window.translating', 'Đang dịch…');
      });
      if (signal.aborted) return;
      if (!output) {
        message.textContent = t('window.empty', 'Không thấy lời thoại tiếng Nhật đầy đủ trong vùng chọn.');
        return;
      }
      url = URL.createObjectURL(output);
      result.src = url;
      result.hidden = original.hidden = false;
      preview.hidden = true;
      original.textContent = t('window.original', 'Xem bản gốc');
      message.textContent = t('window.done', 'Đã dịch. Cuộn ở cửa sổ nguồn để đọc tiếp.');
    } catch {
      if (!signal.aborted) {
        pauseReading();
        message.textContent = t('window.error', 'Không xử lý được vùng này. Kiểm tra model trên máy rồi thử lại.');
      }
    } finally {
      frames.finish(signal);
    }
  }

  function tick(): void {
    if (paused || !region || video.readyState < 2) return;
    if (stream?.getVideoTracks()[0]?.getSettings().displaySurface !== 'window') {
      release(t('window.invalid', 'Chỉ chọn một cửa sổ ứng dụng, không chọn tab hoặc toàn màn hình.'));
      return;
    }
    if (video.videoWidth !== width || video.videoHeight !== height) return selectRegion(true);
    const { x, y, width: w, height: h } = region;
    grid.drawImage(video, x, y, w, h, 0, 0, sample.width, sample.height);
    const pixels = grid.getImageData(0, 0, sample.width, sample.height);
    const next = computeLumaGridFromRgba(pixels.data, pixels.width, pixels.height);
    const moved = !baseline || changed(baseline, next);
    if (moved) {
      clearResult();
      baseline = next;
      ctx.drawImage(video, x, y, w, h, 0, 0, w, h);
      message.textContent = t('window.stable', 'Đang chờ hình ổn định…');
    }
    const signal = frames.sample(moved, performance.now());
    if (signal) void translate(signal);
  }

  function pauseReading(): void {
    paused = true;
    cancelWork();
    video.pause();
    pause.textContent = t('window.resume', 'Tiếp tục');
    message.textContent = t('window.paused', 'Đã tạm dừng. Cửa sổ vẫn được chia sẻ nhưng không xử lý khung mới.');
  }
  function play(): void {
    const token = session;
    void video.play().catch(() => { if (session === token) release(t('window.ended', 'Đã dừng chia sẻ.')); });
  }
  function run(): void {
    if (!region || !stream) return;
    if (width !== video.videoWidth || height !== video.videoHeight) { play(); selectRegion(true); return; }
    paused = false;
    play();
    start.hidden = true;
    pause.hidden = crop.hidden = false;
    pause.textContent = t('window.pause', 'Tạm dừng');
    preview.classList.remove('selecting');
    preview.width = region.width;
    preview.height = region.height;
    timer = window.setInterval(tick, 125);
    tick();
  }
  start.onclick = run;
  pause.onclick = () => paused ? run() : pauseReading();
  original.onclick = () => {
    preview.hidden = !preview.hidden;
    result.hidden = !preview.hidden;
    original.textContent = result.hidden ? t('window.result', 'Xem bản dịch') : t('window.original', 'Xem bản gốc');
  };
  crop.onclick = () => { play(); selectRegion(); };
  stop.onclick = () => release(t('window.ended', 'Đã dừng chia sẻ.'));
  choose.onclick = async () => {
    const token = ++session;
    choose.disabled = true;
    message.textContent = t('window.pick', 'Đang chờ chọn cửa sổ…');
    try {
      const options = {
        audio: false, monitorTypeSurfaces: 'exclude', selfBrowserSurface: 'exclude', surfaceSwitching: 'exclude',
        video: { displaySurface: 'window', frameRate: { max: 10 } },
      };
      const media = await navigator.mediaDevices.getDisplayMedia(options);
      if (!dialog.open || token !== session) {
        media.getTracks().forEach(track => track.stop());
        return;
      }
      stream = media;
      const [track] = media.getVideoTracks();
      // displaySurface in the picker is just a preference, not a constraint.
      if (track?.getSettings().displaySurface !== 'window') {
        release(t('window.invalid', 'Chỉ chọn một cửa sổ ứng dụng, không chọn tab hoặc toàn màn hình.'));
        return;
      }
      track.onmute = () => { if (session === token) release(t('window.ended', 'Đã dừng chia sẻ.')); };
      track.onended = () => { if (session === token) release(t('window.ended', 'Đã dừng chia sẻ.')); };
      stop.hidden = false;
      video.srcObject = media;
      await Promise.all([video.play(), readerCore()]);
      if (session !== token) return;
      selectRegion();
      video.onresize = () => {
        if (!paused && session === token && (width !== video.videoWidth || height !== video.videoHeight)) selectRegion(true);
      };
    } catch {
      if (session === token) release(t('window.failed', 'Không thể chia sẻ cửa sổ. Kiểm tra quyền chụp và thử lại.'));
    }
  };
  const leave = () => release();
  window.addEventListener('pagehide', leave);
  dialog.onclose = () => {
    window.removeEventListener('pagehide', leave);
    release();
  };
  dialog.oncancel = leave;
  button('close').onclick = () => { release(); dialog.close(); };
  release();
  if (!navigator.mediaDevices?.getDisplayMedia) {
    choose.disabled = true;
    message.textContent = t('window.unsupported', 'WebView2 hiện tại không hỗ trợ chia sẻ cửa sổ.');
  }
  dialog.showModal();
}
