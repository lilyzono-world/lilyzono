import { t } from '../i18n.js';
import { wasmU8 } from '../types/wasm.js';
import { computeLumaGridFromRgba, encodeLiveTabImage } from './live-tab-helpers.js';
import { readerCore, requireReaderCore } from './reader-wasm.js';
import { WindowFrames } from './window-frames.js';
import { translateWindowFrame, windowTranslator, type WindowTranslator } from './window-translation.js';

const frames = new WindowFrames();

function changed(before: Uint8Array, next: Uint8Array): boolean {
  const core = requireReaderCore();
  const len = before.length;
  wasmU8(core, core.reader_u8_input(len), len).set(before);
  wasmU8(core, core.reader_u8_input_b(len), len).set(next);
  return core.live_frame_diff(len) > 0.004;
}

/** `select`: the whole window is shown and the area can be dragged.
 * `auto`: every stable frame of the area is translated. `once`: one frame was sent. */
type Mode = 'select' | 'auto' | 'once';

export function openWindowReader(): void {
  const dialog = document.querySelector<HTMLDialogElement>('#window-reader')!;
  if (dialog.open) return;
  const button = (name: string) => dialog.querySelector<HTMLButtonElement>(`#window-${name}`)!;
  const choose = button('choose');
  const auto = button('auto');
  const once = button('once');
  const pause = button('pause');
  const actions = dialog.querySelector<HTMLElement>('.window-actions')!;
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
  let mode: Mode = 'select';
  let translator: WindowTranslator | undefined;
  let width = 0, height = 0;
  let region: DOMRect | undefined;
  let anchor: DOMPoint | undefined;

  function clearResult(): void {
    if (url) URL.revokeObjectURL(url);
    url = undefined;
    result.removeAttribute('src');
    result.hidden = true;
    preview.hidden = false;
  }

  function cancelWork(): void {
    window.clearInterval(timer);
    timer = undefined;
    frames.reset();
    baseline = undefined;
    grid.clearRect(0, 0, sample.width, sample.height);
    clearResult();
  }

  function syncActions(): void {
    const ready = Boolean(region && region.width >= 32 && region.height >= 32);
    auto.disabled = !ready || mode === 'auto';
    auto.setAttribute('aria-pressed', String(mode === 'auto'));
    once.disabled = !ready;
    pause.disabled = mode === 'select';
    preview.classList.toggle('selecting', mode === 'select');
  }

  function release(status = ''): void {
    session++;
    cancelWork();
    stream?.getTracks().forEach(track => track.stop());
    stream = undefined;
    video.srcObject = null;
    video.onresize = null;
    mode = 'select';
    translator = undefined;
    preview.width = preview.height = 0;
    anchor = region = undefined;
    stage.hidden = actions.hidden = true;
    help.hidden = choose.hidden = choose.disabled = false;
    message.textContent = status;
    syncActions();
  }

  /** The whole window with the chosen area lit. */
  function drawWindow(): void {
    ctx.drawImage(video, 0, 0);
    if (!region) return;
    ctx.fillStyle = 'rgba(0, 0, 0, .58)';
    ctx.fillRect(0, 0, width, height);
    if (!region.width || !region.height) return;
    const { x, y, width: w, height: h } = region;
    ctx.drawImage(video, x, y, w, h, x, y, w, h);
    ctx.strokeStyle = '#70d9ff';
    ctx.lineWidth = Math.max(2, width / 400);
    ctx.strokeRect(x, y, w, h);
  }

  function showWindow(status: string, resized = false): void {
    cancelWork();
    mode = 'select';
    anchor = undefined;
    if (resized || width !== video.videoWidth || height !== video.videoHeight) region = undefined;
    width = preview.width = video.videoWidth;
    height = preview.height = video.videoHeight;
    drawWindow();
    help.hidden = choose.hidden = true;
    stage.hidden = actions.hidden = false;
    message.textContent = status;
    syncActions();
  }

  function point(event: PointerEvent): DOMPoint {
    const rect = preview.getBoundingClientRect();
    return new DOMPoint(
      Math.round(Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) * width),
      Math.round(Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)) * height),
    );
  }
  preview.onpointerdown = event => {
    if (!event.isPrimary || event.button !== 0 || mode !== 'select' || !stream) return;
    preview.setPointerCapture(event.pointerId);
    anchor = point(event);
    region = undefined;
    syncActions();
  };
  function drag(event: PointerEvent): void {
    if (!anchor || !event.isPrimary) return;
    const { x, y } = point(event);
    region = new DOMRect(Math.min(x, anchor.x), Math.min(y, anchor.y), Math.abs(x - anchor.x), Math.abs(y - anchor.y));
    drawWindow();
  }
  preview.onpointermove = drag;
  preview.onpointerup = event => {
    if (!anchor || !event.isPrimary) return;
    drag(event);
    anchor = undefined;
    syncActions();
  };
  preview.onpointercancel = () => {
    anchor = region = undefined;
    syncActions();
  };

  function failed(error: unknown): void {
    showWindow(error instanceof Error && error.message
      ? error.message
      : t('window.error', 'Không xử lý được vùng này. Kiểm tra model trên máy rồi thử lại.'));
  }

  async function translate(signal: AbortSignal): Promise<void> {
    try {
      message.textContent = t('window.ocr', 'Đang đọc chữ…');
      const image = await encodeLiveTabImage(preview);
      signal.throwIfAborted();
      const output = await translateWindowFrame(image, translator!, signal, () => {
        if (!signal.aborted) message.textContent = t('window.translating', 'Đang dịch…');
      });
      if (signal.aborted) return;
      if (!output) {
        message.textContent = t('window.empty', 'Không thấy lời thoại đầy đủ trong vùng chọn.');
        return;
      }
      url = URL.createObjectURL(output);
      result.src = url;
      result.hidden = false;
      preview.hidden = true;
      message.textContent = mode === 'auto'
        ? t('window.done', 'Đã dịch. Cuộn ở cửa sổ nguồn để đọc tiếp.')
        : t('window.doneOnce', 'Đã dịch. Sang trang mới thì bấm Dịch trang này lần nữa.');
    } catch (error) {
      if (!signal.aborted) failed(error);
    } finally {
      frames.finish(signal);
    }
  }

  /** Copies the area of the current frame to the preview and returns its luma grid. */
  function capture(): Uint8Array {
    const { x, y, width: w, height: h } = region!;
    ctx.drawImage(video, x, y, w, h, 0, 0, w, h);
    grid.drawImage(video, x, y, w, h, 0, 0, sample.width, sample.height);
    const pixels = grid.getImageData(0, 0, sample.width, sample.height);
    return computeLumaGridFromRgba(pixels.data, pixels.width, pixels.height);
  }

  /** False when the shared surface or its size no longer matches the chosen area. */
  function usable(): boolean {
    if (stream?.getVideoTracks()[0]?.getSettings().displaySurface !== 'window') {
      release(t('window.invalid', 'Chỉ chọn một cửa sổ ứng dụng, không chọn tab hoặc toàn màn hình.'));
      return false;
    }
    if (video.videoWidth !== width || video.videoHeight !== height) {
      showWindow(t('window.size', 'Cửa sổ đã đổi kích thước. Hãy khoanh lại vùng truyện.'), true);
      return false;
    }
    return true;
  }

  function tick(): void {
    if (mode !== 'auto' || !region || video.readyState < 2 || !usable()) return;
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

  /** Reads the translator from Settings and crops the preview to the area. */
  function begin(next: Mode): boolean {
    if (!region || !stream || !usable()) return false;
    try {
      translator = windowTranslator();
    } catch (error) {
      message.textContent = error instanceof Error ? error.message : String(error);
      return false;
    }
    cancelWork();
    mode = next;
    preview.width = region.width;
    preview.height = region.height;
    syncActions();
    return true;
  }

  auto.onclick = () => {
    if (!begin('auto')) return;
    timer = window.setInterval(tick, 125);
    tick();
  };
  once.onclick = () => {
    // During auto translation this sends the current frame at once and keeps watching.
    if (mode === 'auto') {
      if (!usable()) return;
      clearResult();
      baseline = capture();
      void translate(frames.force(performance.now()));
      return;
    }
    if (!begin('once')) return;
    baseline = capture();
    void translate(frames.force(performance.now()));
  };
  pause.onclick = () => showWindow(t('window.paused', 'Đã tạm dừng. Kéo trên ảnh để đổi vùng, hoặc bấm dịch lại.'));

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
      video.srcObject = media;
      await Promise.all([video.play(), readerCore()]);
      if (session !== token) return;
      showWindow(t('window.drag', 'Kéo chuột trên truyện để chọn vùng cần dịch.'));
      video.onresize = () => {
        if (session === token && mode === 'select' && (width !== video.videoWidth || height !== video.videoHeight)) {
          showWindow(t('window.size', 'Cửa sổ đã đổi kích thước. Hãy khoanh lại vùng truyện.'), true);
        }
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
