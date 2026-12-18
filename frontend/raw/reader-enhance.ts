import { getUiLanguage, onUiLanguageChange } from '../i18n.js';
import { checkRecoverySource, fitsRecovery, recoverStrip, recoveryStrips, type RecoverySettings } from './reader-enhance-pixels.js';
import { readerCoreReady } from './reader-wasm.js';

interface ReaderEnhanceOptions {
  current: () => { image: Blob; filename: string } | undefined;
  busy: () => boolean;
  openCopy: (file: File) => Promise<void>;
}

const text = (vi: string, en: string) => getUiLanguage() === 'en' ? en : vi;

function element<K extends keyof HTMLElementTagNameMap>(tag: K, label?: string, className?: string) {
  const node = document.createElement(tag);
  if (label) node.textContent = label;
  if (className) node.className = className;
  return node;
}

function button(id: string, caption: string, primary = false) {
  const btn = element('button', caption, `btn btn-sm ${primary ? 'btn-primary' : 'btn-ghost'}`);
  btn.type = 'button';
  btn.setAttribute('data-ga-button', id);
  return btn;
}

function toggle(label: string, checked = true) {
  const input = element('input'), field = element('label');
  input.type = 'checkbox';
  input.checked = checked;
  field.append(input, element('span', label));
  return { input, field };
}

async function renderPng(
  image: HTMLImageElement, settings: RecoverySettings, progress: (percent: number) => boolean,
): Promise<Blob | undefined> {
  const { naturalWidth: width, naturalHeight: height } = image;
  const { scale } = settings;
  if (!fitsRecovery(width, height, scale)) throw new RangeError();
  const output = element('canvas'), tile = element('canvas');
  try {
    output.width = width * scale;
    output.height = height * scale;
    tile.width = width;
    const dst = output.getContext('2d'), src = tile.getContext('2d', { willReadFrequently: true });
    if (!dst || !src) throw new Error('Canvas unavailable');
    for (const strip of recoveryStrips(width, height, scale)) {
      // Give cancel, keyboard input and the page-change guard a turn between tiles.
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      if (!progress(Math.floor(100 * (strip.start + strip.skip) / height))) return;
      tile.height = strip.height;
      src.drawImage(image, 0, strip.start, width, strip.height, 0, 0, width, strip.height);
      const source = src.getImageData(0, 0, width, strip.height);
      const result = dst.createImageData(width * scale, strip.height * scale);
      result.data.set(recoverStrip(source.data, width, strip.height, settings));
      dst.putImageData(result, 0, strip.start * scale, 0, strip.skip * scale, result.width, strip.rows * scale);
    }
    if (!progress(100)) return;
    return await new Promise<Blob>((resolve, reject) => output.toBlob(blob => {
      if (blob?.size && blob.type === 'image/png') resolve(blob);
      else reject(new Error('PNG encoding failed'));
    }, 'image/png'));
  } finally {
    tile.width = tile.height = output.width = output.height = 0;
  }
}

async function openRecovery(opts: ReaderEnhanceOptions): Promise<void> {
  if (!await readerCoreReady() || document.getElementById('reader-enhance-dialog')) return;
  const page = opts.current();
  const dialog = element('dialog');
  if (!dialog.showModal || !document.body?.append) return;
  dialog.id = 'reader-enhance-dialog';
  const head = element('header');
  const title = element('h2', text('Phục hồi trang', 'Restore page'));
  title.id = 'reader-enhance-title';
  dialog.setAttribute('aria-labelledby', title.id);
  const close = button('enhance_close', text('Đóng', 'Close'));
  head.append(title, close);
  const status = element('p', '', 'enhance-status');
  status.setAttribute('role', 'status');
  const message = (content: string, error = false) => {
    status.textContent = content;
    status.classList.toggle('is-error', error);
  };
  dialog.append(head, status);
  dialog.addEventListener('keydown', e => e.stopPropagation());
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  (document.fullscreenElement ?? document.body).append(dialog);
  dialog.showModal();
  if (!page || opts.busy()) {
    message(page ? text('Hãy chờ tác vụ hiện tại kết thúc.', 'Wait for the current task to finish.')
      : text('Hãy mở một trang ảnh trước.', 'Open an image page first.'), true);
    return;
  }

  const filename = element('p', page.filename, 'enhance-filename');
  const controls = element('div', '', 'enhance-controls');
  const modeField = element('label', text('Chế độ', 'Mode'));
  const mode = element('select');
  for (const [value, label] of [
    ['1', text('1× · Làm sạch CPU (không AI)', '1× · CPU cleanup (no AI)')],
    ['2', text('2× · Phóng to AI', '2× · AI upscale')],
    ['4', text('4× · Phóng to AI', '4× · AI upscale')],
  ]) {
    const option = element('option', label);
    option.value = value;
    mode.append(option);
  }
  mode.value = '1';
  modeField.append(mode);
  const denoise = toggle(text('Khử nhiễu JPEG', 'Reduce JPEG noise'));
  const sharpen = toggle(text('Làm nét đường vẽ', 'Sharpen lines'));
  const tones = toggle(text('Giữ chấm trame', 'Protect screentones'));
  controls.append(modeField, denoise.field, sharpen.field, tones.field);
  const explanation = element('p', '', 'enhance-note');
  const preview = element('div', '', 'enhance-preview');
  preview.tabIndex = 0;
  preview.setAttribute('role', 'region');
  preview.setAttribute('aria-label', text('Xem trang trước và sau', 'Before and after page preview'));
  const stage = element('div', '', 'enhance-stage');
  const before = element('img'), after = element('img');
  before.alt = text('Trang gốc', 'Original page');
  after.alt = text('Bản phục hồi', 'Restored copy');
  after.hidden = true;
  stage.append(before, after);
  preview.append(stage);
  preview.hidden = true;
  const compare = element('div', '', 'enhance-compare');
  const slider = element('input');
  slider.type = 'range'; slider.min = '0'; slider.max = '100'; slider.value = '50';
  slider.setAttribute('aria-label', text('Tỷ lệ ảnh gốc ở bên trái', 'Original image share on the left'));
  const zoom = toggle(text('Cỡ thật', 'Actual size'), false);
  const split = () => {
    stage.style.setProperty('--split', `${slider.value}%`);
    slider.setAttribute('aria-valuetext', text(`${slider.value}% ảnh gốc`, `${slider.value}% original`));
  };
  slider.addEventListener('input', split);
  zoom.input.addEventListener('change', () => stage.classList.toggle('is-actual', zoom.input.checked));
  compare.append(element('span', text('Trước', 'Before')), slider, element('span', text('Sau', 'After')), zoom.field);
  compare.hidden = true;
  const actions = element('div', '', 'enhance-actions');
  const run = button('enhance_run', text('Phục hồi', 'Restore'), true);
  const save = button('enhance_png', text('Tải PNG', 'Download PNG'));
  const copy = button('enhance_copy', text('Mở bản sao', 'Open copy'));
  actions.append(run, save, copy);
  dialog.append(filename, controls, explanation, preview, compare, actions);

  let originalUrl = '', restoredUrl = '', result: File | undefined;
  let ready = false, working = false;
  const settings = (): RecoverySettings => ({
    scale: mode.value === '4' ? 4 : mode.value === '2' ? 2 : 1,
    denoise: denoise.input.checked, sharpen: sharpen.input.checked, tones: tones.input.checked,
  });
  const fields = [mode, denoise.input, sharpen.input, tones.input];
  const allowed = () => {
    const s = settings();
    return fitsRecovery(before.naturalWidth, before.naturalHeight, s.scale) && (s.scale > 1 || s.denoise || s.sharpen);
  };
  function sync() {
    for (const field of fields) field.disabled = !ready || working;
    run.disabled = !ready || working || !allowed();
    save.disabled = copy.disabled = !result || working;
    close.textContent = working ? text('Hủy', 'Cancel') : text('Đóng', 'Close');
    preview.setAttribute('aria-busy', String(working));
  }
  function discard() {
    result = undefined;
    compare.hidden = after.hidden = true;
    after.removeAttribute('src');
    stage.classList.remove('has-copy', 'is-actual');
    zoom.input.checked = false;
    if (restoredUrl) URL.revokeObjectURL(restoredUrl);
    restoredUrl = '';
  }
  dialog.addEventListener('close', () => {
    discard();
    before.removeAttribute('src');
    if (originalUrl) URL.revokeObjectURL(originalUrl);
  }, { once: true });
  function current() {
    if (!dialog.open) return false;
    const active = opts.current();
    if (active?.image === page?.image && active?.filename === page?.filename && !opts.busy()) return true;
    ready = false;
    discard();
    sync();
    message(text('Trang đã đổi hoặc đang bận. Hãy mở lại.', 'Page changed or busy. Reopen to try again.'), true);
    return false;
  }
  const tooLarge = text('Quá giới hạn: ảnh gốc 32 MiB, đầu ra 16.777.216 điểm ảnh, mỗi cạnh tối đa 16.384 px.',
    'Limit exceeded: 32 MiB source, 16,777,216 output pixels, 16,384 px per side.');
  function configure() {
    if (working) return;
    discard();
    const { scale } = settings();
    const { naturalWidth: w, naturalHeight: h } = before;
    explanation.textContent = scale === 1
      ? text('Chỉ xử lý trên thiết bị. Không dùng mô hình, không sửa ảnh gốc.', 'On-device only. No model. The original stays intact.')
      : text('Mạng nhỏ tích hợp, học từ nét vẽ mô phỏng. 4× chạy 2× hai lần. Có thể sai chi tiết. Không tải mô hình hoặc gửi ảnh.',
        'Small built-in network trained on synthetic strokes. 4× runs 2× twice. Details may be inaccurate. No model download or image upload.');
    if (ready) {
      if (!fitsRecovery(w, h, scale)) message(tooLarge, true);
      else if (!allowed()) message(text('Chọn khử nhiễu hoặc làm nét.', 'Choose noise reduction or sharpening.'), true);
      else message(`${w} × ${h} → ${w * scale} × ${h * scale} px`);
    }
    sync();
  }
  for (const field of fields) field.addEventListener('change', configure);
  run.addEventListener('click', async () => {
    if (working || !ready || !allowed() || !current()) return;
    discard();
    working = true;
    sync();
    const config = settings();
    const progress = (percent: number) => {
      if (!current()) return false;
      message(percent === 100 ? text('Đang tạo PNG…', 'Encoding PNG…') : text(`Đang phục hồi… ${percent}%`, `Restoring… ${percent}%`));
      return true;
    };
    try {
      const png = await renderPng(before, config, progress);
      if (!png || !current()) return;
      restoredUrl = URL.createObjectURL(png);
      after.src = restoredUrl;
      await after.decode();
      if (!current()) return;
      const base = page.filename.split(/[/\\]/).pop()?.replace(/\.[^.]+$/, '').slice(0, 140) || 'page';
      result = new File([png], `${base}-restored-${config.scale}x.png`, { type: 'image/png' });
      stage.style.setProperty('--actual-width', `${after.naturalWidth}px`);
      stage.classList.add('has-copy');
      slider.value = '50'; split();
      compare.hidden = after.hidden = false;
      message(text('Đã phục hồi', 'Restored') + ` · ${after.naturalWidth} × ${after.naturalHeight} px`);
    } catch {
      if (current()) {
        discard();
        message(text('Không thể phục hồi. Hãy thử cỡ nhỏ hơn.', 'Could not restore. Try a smaller size.'), true);
      }
    } finally {
      working = false;
      if (dialog.open) sync();
    }
  });
  save.addEventListener('click', () => {
    if (!result || working || !current()) return;
    const link = element('a');
    link.href = restoredUrl;
    link.download = result.name;
    link.click();
  });
  copy.addEventListener('click', async () => {
    if (!result || working || !current()) return;
    working = true;
    sync();
    close.textContent = text('Đóng', 'Close');
    message(text('Đang mở bản sao…', 'Opening copy…'));
    try {
      await opts.openCopy(result);
      if (dialog.open) dialog.close();
    } catch {
      working = false;
      if (current()) {
        message(text('Không thể mở bản sao.', 'Could not open the copy.'), true);
        sync();
      }
    }
  });
  configure();
  message(text('Đang đọc ảnh…', 'Reading image…'));
  try {
    await checkRecoverySource(page.image);
    if (!current()) return;
    originalUrl = URL.createObjectURL(page.image);
    before.src = originalUrl;
    await before.decode();
    if (!current()) return;
    if (!fitsRecovery(before.naturalWidth, before.naturalHeight, 1)) throw new RangeError();
    ready = true;
    preview.hidden = false;
    configure();
  } catch (error) {
    if (current()) message(error instanceof RangeError ? tooLarge : text('Không đọc được định dạng ảnh này.', 'Cannot read this image format.'), true);
  }
}

/** Mount once. No file access, image processing or network calls during setup. */
export function setupReaderEnhance(opts: ReaderEnhanceOptions): void {
  if (typeof document === 'undefined' || !document.getElementById || !document.createElement) return;
  const host = document.getElementById('chapter-reader-extras') ?? document.getElementById('chapter-reader-controls');
  if (!host?.append || document.getElementById('reader-enhance-open')) return;
  const trigger = button('enhance_open', '');
  trigger.id = 'reader-enhance-open';
  trigger.setAttribute('aria-haspopup', 'dialog');
  const localise = () => { trigger.textContent = text('Phục hồi ảnh', 'Restore image'); };
  localise();
  onUiLanguageChange(localise);
  trigger.addEventListener('click', () => {
    if (!document.getElementById('reader-enhance-dialog')) return openRecovery(opts);
  });
  host.append(trigger);
}
