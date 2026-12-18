import { getUiLanguage, onUiLanguageChange } from '../i18n.js';
import type { RawBox } from '../types/domain.js';
import {
  bubbleImageRect, bubblePoint, bubbleRectBetween, bubbleTapRegion, bubbleTapWindow, cropBubbleImage, isBubbleCrop,
  type BubblePoint,
} from './bubble-geometry.js';
import { createBubbleOcr } from './bubble-ocr.js';
import { readerLayer, regionEdit } from './reader-tools.js';
import {
  BubbleConfigurationError, MAX_BUBBLE_TEXT, bubbleProviderLabel, readBubbleSettings, translateBubbleText,
  type BubbleSettings,
} from './bubble-provider.js';
import { loadedReaderCore, readerCoreReady } from './reader-wasm.js';

const labels = {
  title: ['Dịch bóng thoại', 'Bubble translate'],
  close: ['Đóng', 'Close'],
  region: ['Dịch vùng', 'Translate region'],
  model: ['Model cho vùng này', 'Model for this region'],
  current: ['Đang dùng', 'Current'],
  resend: ['Dịch lại', 'Retranslate'],
  apply: ['Áp dụng vào lời thoại', 'Apply to dialogue'],
  stale: ['Vùng thoại đã đổi. Chọn lại để tránh ghi đè.', 'Dialogue changed. Select it again to avoid overwriting an edit.'],
  reviewOnly: ['Không xác định được một vùng thoại duy nhất. Bản dịch chỉ hiện ở đây.', 'No single dialogue matched. The translation is shown here only.'],
  again: ['Chọn vùng khác', 'Select another region'],
  send: ['Dịch đoạn này', 'Translate this text'],
  original: ['Chữ gốc (OCR)', 'Original (OCR)'],
  translation: ['Bản dịch', 'Translation'],
  select: ['Chạm vào bóng thoại hoặc kéo khung trên trang. OCR đọc ảnh gốc trên thiết bị; có thể cần tải model lần đầu.', 'Tap a bubble or drag a box on the page. OCR reads the original on your device; it may download a model on first use.'],
  originalOnly: ['Chỉ dùng được với ảnh gốc đã mở từ máy. Hãy chuyển sang Bản gốc hoặc mở tệp truyện.', 'Only original images opened from your device are supported. Switch to Original or open a local comic file.'],
  loading: ['Ảnh chưa tải xong. Hãy thử lại khi thấy trang.', 'The image is still loading. Try again once the page appears.'],
  detect: ['Đang tìm vùng chữ quanh điểm chạm…', 'Finding text near your tap…'],
  ocr: ['Đang đọc vùng chữ trên thiết bị…', 'Reading the selected area on your device…'],
  translating: ['Đang dịch đoạn đã duyệt…', 'Translating the approved text…'],
  result: ['Đã dịch đoạn đã chọn.', 'The selected text is translated.'],
  noHit: ['Không tìm thấy bóng thoại ở điểm này. Hãy kéo khung sát quanh chữ để thử lại.', 'No bubble found at that point. Drag a tight box around the text to try again.'],
  invalidCrop: ['Hãy chọn vùng nhỏ hơn trang, vừa đủ bao quanh chữ.', 'Select a small area just around the text, not the whole page.'],
  noText: ['Không đọc được chữ. Hãy chọn lại vùng hoặc kiểm tra ngôn ngữ nguồn.', 'No text recognized. Try another crop or check the source language setting.'],
  tooLong: ['Đoạn OCR quá dài. Hãy chọn một vùng nhỏ hơn.', 'The OCR text is too long. Select a smaller region.'],
  unavailable: ['Hãy chọn bộ dịch Google, API Key hoặc model cục bộ trong tủ truyện. Không thể dịch nhanh với bản dịch có sẵn.', 'Choose Google Translate, an API provider, or an on-device model in the library. Quick translation is unavailable in supplied-translation mode.'],
  ocrFailed: ['Không thể đọc vùng chữ trên thiết bị. Hãy thử khung nhỏ hơn hoặc thử lại khi model tải xong.', 'On-device OCR could not read this region. Try a smaller crop or retry when the model is available.'],
  config: ['Chưa có cấu hình API hợp lệ. Kiểm tra API Key và model trong cài đặt.', 'The API configuration is incomplete. Check the key and model in Settings.'],
  translationFailed: ['Không dịch được đoạn này. Kiểm tra bộ dịch rồi bấm Dịch đoạn này nếu muốn thử lại.', 'The provider could not translate this text. Check the provider, then choose Translate this text if you want to retry.'],
  changed: ['Cài đặt dịch đã đổi. Hãy chọn lại vùng chữ.', 'Translation settings changed. Select the text again.'],
} as const;

type Label = keyof typeof labels;
type Stage = 'select' | 'detect' | 'ocr' | 'review' | 'translating' | 'result';
interface OriginalPage { image: HTMLImageElement; display: HTMLImageElement; view: HTMLElement; figure: HTMLElement; src: string }
interface Drag { page: OriginalPage; id: number; client: BubblePoint; start: BubblePoint; box: RawBox }
interface Selection { page: OriginalPage; box: RawBox; settings: BubbleSettings; text?: string; apply?: (text: string) => boolean }

const settingIds = new Set([
  'raw-translation-provider', 'raw-target', 'api-target', 'local-target', 'free-target', 'raw-source-lang', 'source-lang',
  'raw-local-model', 'local-model', 'raw-jvr-model', 'jvr-model', 'reading-order', 'api-provider', 'api-key', 'api-model', 'api-model-custom', 'api-base-url',
  'reader-api-provider', 'reader-api-model', 'chapter-reader-provider', 'chapter-reader-api-model',
]);
const pageNavIds = ['chapter-reader-prev', 'chapter-reader-next', 'chapter-reader-jump', 'chapter-reader-range'];
const chapterNavIds = ['chapter-reader-back', 'chapter-reader-prev-chap', 'chapter-reader-next-chap', 'chapter-end-prev', 'chapter-end-next'];

export function setupBubbleTranslation(): void {
  if (typeof document === 'undefined') return;
  const get = (id: string): HTMLElement | null => document.getElementById?.(id) ?? null;
  const reader = get('chapter-reader');
  const list = get('chapter-reader-pages');
  const sheet = get('chapter-reader-controls');
  const readerView = get('reader-view');
  if (!reader?.append || !list?.querySelector || !sheet?.append || get('reader-bubble-toggle')) return;
  void readerCoreReady();
  const section: HTMLElement = reader;
  const pages: HTMLElement = list;
  const win = document.defaultView;

  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, id?: string, cls?: string): HTMLElementTagNameMap[K] => {
    const el = document.createElement(tag);
    if (id) el.id = id;
    if (cls) el.className = cls;
    return el;
  };
  const button = (id: string, track: string, style: string): HTMLButtonElement => {
    const el = make('button', id, `btn ${style} btn-sm`);
    el.type = 'button';
    el.dataset.gaButton = track;
    return el;
  };
  const toggle = button('reader-bubble-toggle', 'reader_bubble_toggle', 'btn-ghost');
  toggle.setAttribute('aria-controls', 'reader-bubble-overlay');
  sheet.append(toggle);
  const panel = make('aside', 'reader-bubble-overlay', 'reader-bubble-overlay');
  const header = make('div', undefined, 'reader-bubble-heading');
  const title = make('h3', 'reader-bubble-title');
  title.tabIndex = -1;
  const closeBtn = button('reader-bubble-close', 'reader_bubble_close', 'btn-ghost');
  header.append(title, closeBtn);
  panel.setAttribute('aria-labelledby', title.id);
  const status = make('p', 'reader-bubble-status');
  status.setAttribute('role', 'status');
  const original = make('div', undefined, 'reader-bubble-text');
  const originalLabel = make('strong');
  const originalText = make('p', 'reader-bubble-original');
  originalText.dir = 'auto';
  original.append(originalLabel, originalText);
  const translation = make('div', undefined, 'reader-bubble-text');
  const translationLabel = make('strong');
  const translationText = make('p', 'reader-bubble-translation');
  translationText.dir = 'auto';
  translation.append(translationLabel, translationText);
  const modelLabel = make('label', undefined, 'reader-region-model');
  const label = make('span');
  const model = make('select', 'reader-bubble-model');
  model.dataset.gaButton = 'reader_region_model';
  const currentModel = make('option');
  currentModel.value = '';
  model.append(currentModel);
  for (const [value, name] of [['free', 'Google Translate'], ['api', 'API Key'], ['index-translate-9b', 'Index-Translate 9B'],
    ['hy-mt3-vi', 'Hy-MT3 · JA → VI'], ['hy-mt3', 'Hy-MT3 · JA → EN'], ['jvr-9-quality', 'JVR 9 Quality · JA → VI (~6,7 GB)'], ['jvr-lite', 'JVR 7 Lite · JA → VI (~4,2 GB)'], ['jvr', 'JVR 7 · JA → VI (~15,8 GB)']]) {
    const option = make('option');
    option.value = value;
    option.textContent = name;
    model.append(option);
  }
  modelLabel.append(label, model);
  const settingsForRegion = (): BubbleSettings => readBubbleSettings(model.value);
  const actions = make('div', undefined, 'reader-bubble-actions');
  const sendBtn = button('reader-bubble-send', 'reader_bubble_send', 'btn-primary');
  sendBtn.setAttribute('aria-describedby', status.id);
  const againBtn = button('reader-bubble-again', 'reader_bubble_again', 'btn-secondary');
  const applyBtn = button('chapter-reader-region-apply', 'reader_region_apply', 'btn-primary');
  actions.append(applyBtn, sendBtn, againBtn);
  panel.append(header, status, original, modelLabel, translation, actions);
  const marker = make('div', 'reader-bubble-selection', 'reader-bubble-selection');
  marker.setAttribute('aria-hidden', 'true');
  marker.hidden = true;
  section.append(marker, panel);

  const ocr = createBubbleOcr();
  let active = false;
  let stage: Stage = 'select';
  let message: Label | undefined;
  let drag: Drag | undefined;
  let selection: Selection | undefined;
  let pending: AbortController | undefined;
  let blockClick = false;
  let blockTouch = false;
  const hidden = (): boolean => Boolean(section.hidden || readerView?.hidden);
  const selecting = (): boolean => active && !hidden() && stage === 'select' && message !== 'unavailable';

  function copy(key: Label): string {
    return labels[key][getUiLanguage() === 'en' ? 1 : 0];
  }

  function reviewNotice(settings: BubbleSettings): string {
    const en = getUiLanguage() === 'en';
    const provider = bubbleProviderLabel(settings, en);
    const target = settings.target === 'en' ? (en ? 'English' : 'tiếng Anh') : (en ? 'Vietnamese' : 'tiếng Việt');
    if (settings.kind === 'local') return en
      ? `${provider} translates this text into ${target} on your device. The model may need to download on first use.`
      : `${provider} dịch đoạn này sang ${target} ngay trên thiết bị. Có thể cần tải model lần đầu.`;
    return en
      ? `Send only the text below to ${provider} to translate into ${target}. No image or chapter history is sent.${settings.kind === 'api' ? ' Your provider may charge for this request.' : ''}`
      : `Chỉ gửi đoạn chữ bên dưới đến ${provider} để dịch sang ${target}. Không gửi ảnh hay lịch sử chương.${settings.kind === 'api' ? ' Nhà cung cấp có thể tính phí cho yêu cầu này.' : ''}`;
  }

  function render(): void {
    toggle.textContent = get('chapter-reader-provider') ? copy('region') : copy('title');
    title.textContent = copy('title');
    toggle.setAttribute('aria-pressed', String(active));
    panel.hidden = !active;
    panel.dataset.state = stage;
    if (selecting()) section.setAttribute('data-bubble-selecting', '');
    else section.removeAttribute('data-bubble-selecting');
    closeBtn.textContent = copy('close');
    sendBtn.textContent = copy(stage === 'result' ? 'resend' : 'send');
    applyBtn.textContent = copy('apply');
    applyBtn.hidden = stage !== 'result' || !selection?.apply;
    label.textContent = copy('model');
    modelLabel.hidden = stage !== 'review' && stage !== 'result' && stage !== 'translating';
    model.disabled = stage === 'translating';
    if (!modelLabel.hidden) currentModel.textContent = `${copy('current')} · ${bubbleProviderLabel(readBubbleSettings(), getUiLanguage() === 'en')}`;
    againBtn.textContent = copy('again');
    originalLabel.textContent = copy('original');
    translationLabel.textContent = copy('translation');
    original.hidden = !originalText.textContent;
    translation.hidden = !translationText.textContent;
    sendBtn.hidden = stage !== 'review' && stage !== 'result';
    againBtn.hidden = stage === 'select';
    actions.hidden = sendBtn.hidden && againBtn.hidden;
    status.textContent = (stage === 'review' || stage === 'result') && selection
      ? [message ? copy(message) : '', reviewNotice(selection.settings)].filter(Boolean).join(' ')
      : message ? copy(message) : '';
    status.hidden = !status.textContent;
  }

  function releaseDrag(): void {
    const id = drag?.id;
    drag = undefined;
    if (id !== undefined && pages.hasPointerCapture?.(id)) pages.releasePointerCapture(id);
  }

  function discard(): void {
    const job = pending;
    pending = undefined;
    job?.abort();
    releaseDrag();
    selection = undefined;
    originalText.textContent = translationText.textContent = '';
    marker.hidden = true;
  }

  function selectHint(): Label {
    if (!pages.querySelector('.chapter-page:not([hidden]) .chapter-page-view > img[src^="blob:"]:not([hidden]), .chapter-page:not([hidden]) .local-typeset:not([hidden]) [data-reader-lettering]')) return 'originalOnly';
    return readBubbleSettings().kind === 'unavailable' ? 'unavailable' : 'select';
  }

  function arm(hint?: Label): void {
    discard();
    stage = 'select';
    message = hint ?? selectHint();
    render();
  }

  function close(): void {
    if (!active) return;
    active = false;
    discard();
    ocr.close();
    stage = 'select';
    message = undefined;
    render();
  }

  function originalAt(target: EventTarget | null): OriginalPage | undefined {
    const display = target as HTMLImageElement | null;
    if (display?.tagName !== 'IMG') return;
    const image = readerLayer(display)?.original ?? display;
    const view = image.parentElement;
    if (display !== image && (!image.hidden || !view?.contains?.(display) || display.closest?.('[hidden]'))) return;
    const figure = view?.parentElement;
    const src = image.getAttribute('src');
    if (!src?.startsWith('blob:') || !view?.classList.contains('chapter-page-view') ||
      !figure?.classList.contains('chapter-page') || figure.parentElement !== pages || display.hidden || view.hidden || figure.hidden) return;
    return { image, display, view, figure, src };
  }

  function isOriginal({ image, display, view, figure, src }: OriginalPage): boolean {
    const now = originalAt(display);
    return !hidden() && now?.view === view && now.figure === figure && now.src === src &&
      (!image.currentSrc || image.currentSrc === src) && image.complete && Boolean(image.naturalWidth && image.naturalHeight);
  }

  // Selection is normalized to the image; position and clip it again on viewport or zoom changes.
  function placeMarker(page: OriginalPage, box: RawBox): boolean {
    const rect = bubbleImageRect(page.display);
    if (!rect) return false;
    const view = page.view.getBoundingClientRect();
    const left = Math.max(rect.left + box.left * rect.width, view.left, 0);
    const top = Math.max(rect.top + box.top * rect.height, view.top, 0);
    const right = Math.min(rect.left + box.right * rect.width, view.right, win?.innerWidth || Infinity);
    const bottom = Math.min(rect.top + box.bottom * rect.height, view.bottom, win?.innerHeight || Infinity);
    marker.hidden = right <= left || bottom <= top;
    if (!marker.hidden) {
      marker.style.left = `${left}px`;
      marker.style.top = `${top}px`;
      marker.style.width = `${right - left}px`;
      marker.style.height = `${bottom - top}px`;
    }
    return !marker.hidden;
  }

  function syncPage(): void {
    if (!active) return;
    if (hidden()) return close();
    const region = drag ?? selection;
    if (region) {
      if (!isOriginal(region.page) || (!placeMarker(region.page, region.box) && !drag)) close();
    } else if (stage === 'select' && (message === 'select' || message === 'originalOnly')) {
      const next = selectHint();
      if (next !== message) {
        message = next;
        render();
      }
    }
  }

  function current(job: AbortController, picked: Selection): boolean {
    if (pending !== job || !active || job.signal.aborted) return false;
    syncPage();
    return pending === job && selection === picked;
  }

  async function read(drawn: Drag, point: BubblePoint | undefined, imageRect: NonNullable<ReturnType<typeof bubbleImageRect>>): Promise<void> {
    if (!isOriginal(drawn.page)) return arm();
    const settings = settingsForRegion();
    if (settings.kind === 'unavailable') return arm('unavailable');
    const box = point ? bubbleTapWindow(point, imageRect) : drawn.box;
    const { image } = drawn.page;
    if (!isBubbleCrop(box, image.naturalWidth, image.naturalHeight)) return arm('invalidCrop');
    const picked: Selection = { page: drawn.page, box, settings };
    selection = picked;
    const job = pending = new AbortController();
    const { signal } = job;
    stage = message = point ? 'detect' : 'ocr';
    render();
    if (!current(job, picked)) return;
    try {
      if (point) {
        const neighborhood = await cropBubbleImage(image, box, signal);
        if (!current(job, picked)) return;
        const layout = await ocr.detect(neighborhood, settings.order, signal);
        if (!current(job, picked)) return;
        const region = bubbleTapRegion(box, point, layout);
        if (!region || !isBubbleCrop(region, image.naturalWidth, image.naturalHeight)) return arm('noHit');
        picked.box = region;
        stage = message = 'ocr';
        render();
        if (!current(job, picked)) return;
      }
      picked.apply = regionEdit(picked.page.display, picked.box);
      const crop = await cropBubbleImage(image, picked.box, signal);
      if (!current(job, picked)) return;
      const text = await ocr.recognize(crop, settings.sourceLang, signal);
      if (!current(job, picked)) return;
      if (!text) return arm('noText');
      if (text.length > MAX_BUBBLE_TEXT) return arm('tooLong');
      picked.text = text;
      originalText.textContent = text;
      stage = 'review';
      message = undefined;
      render();
    } catch {
      if (current(job, picked)) arm(point && stage === 'detect' ? 'noHit' : 'ocrFailed');
    } finally {
      if (pending === job) pending = undefined;
    }
  }

  async function send(): Promise<void> {
    const picked = selection;
    const text = picked?.text;
    if (!active || (stage !== 'review' && stage !== 'result') || !picked || !text || pending) return;
    if (JSON.stringify(settingsForRegion()) !== JSON.stringify(picked.settings)) return arm('changed');
    translationText.textContent = '';
    const job = pending = new AbortController();
    if (!current(job, picked)) return;
    stage = message = 'translating';
    const wasFocused = document.activeElement === sendBtn;
    render();
    if (wasFocused) title.focus?.({ preventScroll: true });
    try {
      const textTranslation = await translateBubbleText(text, picked.settings, job.signal);
      if (!current(job, picked)) return;
      translationText.textContent = textTranslation;
      translationText.lang = picked.settings.target;
      stage = 'result';
      message = picked.page.image !== picked.page.display && !picked.apply ? 'reviewOnly' : 'result';
      render();
    } catch (error) {
      if (!current(job, picked)) return;
      stage = 'review';
      message = error instanceof BubbleConfigurationError ? 'config' : 'translationFailed';
      render();
    } finally {
      if (pending === job) pending = undefined;
    }
  }

  toggle.addEventListener('click', () => {
    if (active) return close();
    if (hidden()) return;
    active = true;
    model.value = '';
    arm();
    if (section.classList.contains('is-controls-open')) get('chapter-reader-controls-close')?.click();
    title.focus?.({ preventScroll: true });
  });
  closeBtn.addEventListener('click', () => close());
  sendBtn.addEventListener('click', () => { void send(); });
  model.addEventListener('change', () => {
    if (!selection || pending || (stage !== 'review' && stage !== 'result')) return;
    selection.settings = settingsForRegion();
    translationText.textContent = '';
    stage = 'review';
    message = undefined;
    render();
  });
  applyBtn.addEventListener('click', () => {
    syncPage();
    if (!active || stage !== 'result' || !selection?.apply) return;
    if (selection.apply(translationText.textContent || '')) close();
    else arm('stale');
  });
  againBtn.addEventListener('click', () => {
    arm();
    title.focus?.({ preventScroll: true });
  });

  function consume(event: Event): void {
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  pages.addEventListener('pointerdown', event => {
    if (drag) {
      if (drag.id !== event.pointerId) arm();
      consume(event);
      return;
    }
    blockClick = false;
    if (event.pointerType === 'touch' && event.isPrimary) blockTouch = false;
    if (!selecting() || event.button !== 0 || !event.isPrimary) return;
    const page = originalAt(event.target);
    if (!page) {
      if ((event.target as Element | null)?.tagName === 'IMG') arm('originalOnly');
      return;
    }
    if (!isOriginal(page)) return arm('loading');
    if (!loadedReaderCore()) {
      void readerCoreReady();
      return arm('loading');
    }
    const rect = bubbleImageRect(page.display);
    const start = rect && bubblePoint(rect, event.clientX, event.clientY);
    if (!start) return;
    consume(event);
    blockClick = true;
    blockTouch = event.pointerType === 'touch';
    drag = { page, id: event.pointerId, client: { x: event.clientX, y: event.clientY }, start, box: bubbleRectBetween(start, start) };
    pages.setPointerCapture?.(event.pointerId);
  }, true);
  pages.addEventListener('pointermove', event => {
    if (!drag || drag.id !== event.pointerId) return;
    consume(event);
    if (!isOriginal(drag.page)) return arm();
    const rect = bubbleImageRect(drag.page.display);
    const end = rect && bubblePoint(rect, event.clientX, event.clientY, true);
    if (!end) return arm();
    drag.box = bubbleRectBetween(drag.start, end);
    placeMarker(drag.page, drag.box);
  }, true);
  pages.addEventListener('pointerup', event => {
    if (!drag || drag.id !== event.pointerId) return;
    consume(event);
    const drawn = drag;
    releaseDrag();
    const rect = isOriginal(drawn.page) && bubbleImageRect(drawn.page.display);
    if (!rect) return arm();
    const end = bubblePoint(rect, event.clientX, event.clientY, true)!;
    drawn.box = bubbleRectBetween(drawn.start, end);
    const distance = Math.hypot(event.clientX - drawn.client.x, event.clientY - drawn.client.y);
    void read(drawn, distance < (event.pointerType === 'touch' ? 10 : 5) ? drawn.start : undefined, rect);
  }, true);
  const abortDrag = (event: PointerEvent): void => {
    if (drag?.id === event.pointerId) arm();
  };
  pages.addEventListener('pointercancel', abortDrag, true);
  pages.addEventListener('lostpointercapture', abortDrag, true);
  pages.addEventListener('click', event => {
    if (!blockClick || event.detail === 0) return;
    blockClick = false;
    consume(event);
  }, true);
  for (const type of ['dragstart', 'contextmenu'] as const) {
    pages.addEventListener(type, event => { if (drag) consume(event); }, true);
  }
  // Reader swipes, long-press peeks and double-tap zoom use legacy touch events.
  // Suppress only the touch sequence claimed by this tool, including its touchend.
  for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel'] as const) {
    pages.addEventListener(type, event => {
      if (!blockTouch && type === 'touchstart' && selecting() && event.touches.length === 1) {
        const page = originalAt(event.target);
        const rect = page && isOriginal(page) && bubbleImageRect(page.display);
        const { clientX, clientY } = event.touches[0];
        blockTouch = Boolean(rect && bubblePoint(rect, clientX, clientY));
      }
      if (!blockTouch) return;
      event.stopImmediatePropagation();
      if (!event.touches.length && (type === 'touchend' || type === 'touchcancel')) blockTouch = false;
    }, { capture: true, passive: true });
  }

  for (const id of chapterNavIds) get(id)?.addEventListener('click', close);
  for (const id of pageNavIds) {
    get(id)?.addEventListener(id.endsWith('-jump') ? 'change' : id.endsWith('-range') ? 'input' : 'click', close);
  }
  for (const eventType of ['input', 'change'] as const) {
    document.addEventListener?.(eventType, event => {
      if (!active || !settingIds.has((event.target as HTMLElement | null)?.id ?? '')) return;
      if (selection) arm('changed');
      else if (!drag) arm();
    }, true);
  }
  document.addEventListener?.('keydown', event => {
    if (!active || hidden() || event.defaultPrevented || event.key !== 'Escape' || section.classList.contains('is-controls-open') ||
      get('shortcuts-dialog')?.hasAttribute('open') || get('layer-dialog')?.hasAttribute('open')) return;
    consume(event);
    close();
  }, true);
  win?.addEventListener?.('scroll', syncPage, { capture: true, passive: true });
  win?.addEventListener?.('resize', syncPage);
  win?.addEventListener?.('blur', () => { if (drag) arm(); });
  win?.addEventListener?.('pagehide', close);
  pages.addEventListener('load', syncPage, true);
  if (typeof MutationObserver === 'function') {
    const observer = new MutationObserver(records => {
      if (active && records.some(record => record.type === 'childList' && record.target === pages)) close();
      else syncPage();
    });
    observer.observe(pages, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'src', 'data-layout', 'style'] });
    observer.observe(section, { attributes: true, attributeFilter: ['hidden'] });
    if (readerView) observer.observe(readerView, { attributes: true, attributeFilter: ['hidden'] });
  }
  onUiLanguageChange(render);
  render();
}
