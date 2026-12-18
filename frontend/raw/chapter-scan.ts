import { getUiLanguage, onUiLanguageChange, t } from '../i18n.js';
import { maybeById } from '../types/dom.js';
import { RAW_MAX_PAGES } from './images.js';
import { syncDocumentPipStyles } from './live-tab-helpers.js';
import { sameScan, type ScanMode } from './chapter-scan-matcher.js';
import { assembleScans, encodeScan, readScanReplacement, scanFile, scanMetrics, watchScanTrack, type ScanImage } from './chapter-scan-capture.js';
import { setupScanControls, showCrop } from './scan-pro-controls.js';
import type { ScanRegion } from './scan-pro.js';
import { extractScanVideo } from './scan-video.js';
import { loadScreenshots, readScreenshotClipboard, takeSharedScreenshots } from './scan-screenshots.js';
import { loadedReaderCore, readerCoreReady } from './reader-wasm.js';

type Phase = 'idle' | 'importing' | 'asking' | 'live' | 'paused' | 'saving' | 'review' | 'joining';
type Page = ScanImage & { url: string; comicUrl?: string; original?: Page; skippedBefore?: boolean };
const HD_KEY = 'lilyzono.scan.hd';
const MIB = 1024 * 1024;
const bi = (vi: string, en: string) => getUiLanguage() === 'en' ? en : vi;

export function setupChapterScan(deps: {
  busy: () => boolean;
  source: () => string;
  provider: () => string;
  open: (files: File[], translate: boolean, source: string, title: string) => Promise<void>;
}) {
  const el = maybeById<HTMLDialogElement>('chapter-scan');
  if (!el?.showModal || !el.querySelector('#scan-share')) return;
  const dialog = el;
  void readerCoreReady();
  const find = <T extends HTMLElement = HTMLElement>(id: string) => dialog.querySelector<T>(`#scan-${id}`)!;
  const button = (id: string) => find<HTMLButtonElement>(id);
  const mode = find<HTMLSelectElement>('mode'), lang = find<HTMLSelectElement>('lang');
  const name = find<HTMLInputElement>('name');
  const total = find<HTMLInputElement>('total');
  const hd = find<HTMLInputElement>('hd');
  const rights = find<HTMLInputElement>('rights'), importShared = button('import-shared');
  let sharedTicket: string | undefined;
  const list = find('pages'), preview = find<HTMLImageElement>('preview-img');
  const status = find('status'), notice = find('notice');
  const layout = button('layout'), settings = button('settings'), options = find('options');
  let gridView = false, settingsOpen = false, initialCapture = true;
  const share = button('share'), finish = button('finish'), pause = button('pause'), pip = button('pip');
  const read = button('read'), join = button('join'), translate = button('translate'), close = button('close');
  const pipApi = (window as Window & { documentPictureInPicture?: {
    requestWindow: (size: { width: number; height: number }) => Promise<Window>;
  } }).documentPictureInPicture;
  const pages: Page[] = [];
  const screenshots = find<HTMLInputElement>('images');
  const videoInput = find<HTMLInputElement>('video');
  let videoOpen = false;
  let importing: AbortController | undefined;
  const pick = button('pick-images'), paste = button('paste'), insert = button('more-images');
  const fileField = find<HTMLInputElement>('replace-file');
  fileField.hidden = true;
  let replacing = false, candidate: Page | undefined, fileRequest = 0, skippedBefore = false;
  let phase: Phase = 'idle', session = 0, selected = -1, duplicates = 0, missed = 0;
  let stream: MediaStream | undefined, watcher: ReturnType<typeof watchScanTrack> | undefined;
  let mini: Window | undefined;
  let alert = '', lastGrid: Uint8Array | undefined;
  let queue = Promise.resolve(), pending: Uint8Array[] = [];
  const scanMode = () => mode.value as ScanMode;
  const supported = () => typeof navigator.mediaDevices?.getDisplayMedia === 'function';
  const active = () => phase === 'live' || phase === 'paused';
  const sizeMB = () => hd.checked ? 192 : 96;
  const weight = (page?: Page) => page ? page.blob.size + (page.comic?.blob?.size || 0) : 0;
  const bytes = () => pages.reduce((sum, p) => sum + weight(p) + weight(p.original), 0);
  const canReplace = (size: number) => bytes() + size - (pages[selected]?.original ? pages[selected].blob.size : 0) <= sizeMB() * MIB;
  const tools = setupScanControls(dialog, find, pages, {
    selected: () => selected, select: (i, stayAtCrop) => { select(i); tools.selection(); if (!stayAtCrop) showSelected(); },
    updateCrop,
    beforeRegion: () => { watcher?.flush(); lastGrid = undefined; }, refresh: () => render(phase),
  });
  const full = () => pages.length >= RAW_MAX_PAGES || bytes() >= sizeMB() * MIB;
  const limitNotice = () => bi(`Đã đạt giới hạn ${RAW_MAX_PAGES} ảnh hoặc ${sizeMB()} MB. Hãy mở phần này trước.`,
    `${RAW_MAX_PAGES} images or ${sizeMB()} MB reached. Open this part first.`);

  function updateStatus(): void {
    const expected = Math.min(RAW_MAX_PAGES, Math.max(0, Math.floor(Number(total.value) || 0)));
    const amount = expected ? `${pages.length}/${expected}` : `${pages.length}`;
    const count = `${amount} ${bi('ảnh', 'images')}`;
    find('count').textContent = count;
    const page = candidate ?? pages[selected];
    const pixels = page ? ` · ${page.width} × ${page.height} px` : '';
    const format = page?.blob.type === 'image/webp' ? 'WebP' : page?.blob.type === 'image/jpeg' ? 'JPEG' : hd.checked ? 'HD · PNG' : page ? 'PNG' : 'JPEG';
    find('stats').textContent = `${format}${pixels} · ${bi('Bỏ trùng', 'Duplicates skipped')}: ${duplicates} · ${(bytes() / MIB).toFixed(1)} MB`;
    let warning = alert;
    if (!warning && missed) warning = bi('Có chuyển cảnh nhanh. Kiểm tra thứ tự và quét bổ sung sau ảnh trước chỗ thiếu.', 'Fast changes detected. Check order and insert missing frames after the preceding image.');
    if (phase === 'review' && !alert) {
      if (expected && pages.length !== expected) warning = bi(`Đã quét ${pages.length} ảnh, dự kiến ${expected}. Kiểm tra ảnh trùng hoặc quét bổ sung sau ảnh đã chọn.`, `${pages.length} images captured, ${expected} expected. Check duplicates or insert missing scans after the selected image.`);
    }
    const hint: Record<Phase, string> = {
      importing: bi('Đang nhận ảnh…', 'Receiving images…'),
      idle: '', asking: bi('Chọn thẻ trình duyệt có truyện…', 'Choose the browser tab containing your comic…'),
      live: scanMode() === 'scroll' ? bi('Cuộn từ trên xuống, mỗi lần khoảng nửa màn hình. Đợi ảnh tải rõ rồi cuộn tiếp.', 'Scroll down about half a screen at a time. Wait for the images to load before continuing.')
        : watcher?.fallback ? bi('Hãy lật chậm. Trình duyệt có thể giảm tốc độ khi Lilyzono ở nền.', 'Turn slowly. This browser may throttle background capture.')
        : bi('Quay lại tab nguồn để lật trang. Bấm Xong khi đã đến cuối chương.', 'Turn pages in the shared tab. Finish at the end of the chapter.'),
      paused: bi('Không thu thêm ảnh. Tab vẫn đang được chia sẻ.', 'Capture paused. The tab is still shared.'),
      saving: bi('Đang lưu các ảnh cuối…', 'Finishing the last images…'),
      review: tools.isVideo() ? bi('Chạm hai bên ảnh để lật trang. Chọn ảnh bên dưới để xem hoặc sắp xếp lại.', 'Tap either side to turn pages. Select an image below to preview or reorder it.')
        : bi('Cuộn để xem bản gốc. Chọn ảnh để sắp xếp, bỏ hoặc quét thêm ngay sau ảnh đó.', 'Scroll through the originals. Select an image to reorder, remove or insert more after it.'),
      joining: bi('Đang chuẩn bị chương…', 'Preparing chapter…'),
    };
    if (replacing) hint.live = bi(`Kiểm tra ảnh thay cho ảnh ${selected + 1}. Tạm dừng để giữ khung hình.`, `Preview replacement for image ${selected + 1}. Pause to hold this frame.`);
    status.dataset.warn = String(Boolean(warning));
    status.textContent = warning || hint[phase];
    const label: Record<Phase, string> = {
      importing: bi('Đang đọc ảnh', 'Importing'),
      idle: bi('Sẵn sàng', 'Ready'), asking: bi('Chờ chia sẻ', 'Waiting'), live: bi('● Đang quét', '● Scanning'),
      paused: bi('Tạm dừng', 'Paused'), saving: bi('Đang lưu', 'Saving'), review: bi('Kiểm tra', 'Review'), joining: bi('Đang ghép', 'Preparing'),
    };
    find('state').textContent = label[phase];
    if (mini && !mini.closed) {
      const doc = mini.document;
      doc.querySelector('strong')!.textContent = `${label[phase]} · ${count}`;
      const msg = doc.querySelector('p')!;
      msg.textContent = warning || (phase === 'paused' ? hint.paused : bi('Lật trang khi ảnh đã tải rõ.', 'Wait for clear images before turning.'));
      msg.dataset.warn = status.dataset.warn;
      doc.querySelector('button')!.textContent = pause.textContent;
    }
  }

  function select(index: number): void {
    fileRequest++;
    fileField.onchange = null;
    selected = Math.min(pages.length - 1, Math.max(0, index));
    button('restore').hidden = !pages[selected]?.original;
    const page = pages[selected];
    find('picked').textContent = page ? `${bi('Ảnh', 'Image')} ${selected + 1}/${pages.length}` : '';
    Array.from(list.children).forEach((item, i) => item.setAttribute('aria-pressed', String(i === selected)));
    button('left').disabled = selected <= 0;
    button('right').disabled = selected >= pages.length - 1;
    updateStatus();
  }

  function updateCrop(): void {
    const region = tools.region(), video = tools.isVideo();
    const cropOnly = pages.length < 2 || scanMode() === 'page';
    const count = video ? pages.filter(page => tools.regionFor(page)).length : 0;
    read.textContent = video ? bi('Đọc truyện', 'Read comic') : t('scan.read', 'Đọc bản gốc');
    join.hidden = phase !== 'review' || (cropOnly && (video || !region));
    join.textContent = region && cropOnly ? bi('Cắt & đọc', 'Crop & read') : t('scan.join', 'Ghép & đọc');
    find('before-processing').textContent = video
      ? bi(`Đã tách ${count}/${pages.length} trang · ${pages.length - count} toàn khung`,
        `${count}/${pages.length} pages cropped · ${pages.length - count} full frames`)
      : t('scan.before', 'Ảnh gốc · Chưa xử lý');
    if (!video || phase !== 'review') return;
    Array.from(list.children).forEach((item, i) => {
      const clip = item.firstElementChild as HTMLElement | null;
      const img = clip?.firstElementChild as HTMLImageElement | null;
      if (clip && img) showCrop(clip, img, pages[i], tools.regionFor(pages[i]));
    });
  }
  function rebuild(): void {
    list.replaceChildren(...pages.map((page, i) => {
      const item = document.createElement('button');
      item.type = 'button';
      item.setAttribute('aria-label', `${bi('Ảnh', 'Image')} ${i + 1}`);
      item.dataset.gaButton = 'scan_pick';
      const img = document.createElement('img');
      // The browser displays the captured blob as-is. Reserve its aspect ratio
      // so distant pages can load lazily without shifting the reading position.
      img.width = page.width; img.height = page.height;
      img.alt = ''; img.loading = 'lazy'; img.decoding = 'async';
      if (!tools.isVideo()) img.src = page.url;
      const number = document.createElement('span'); number.textContent = String(i + 1);
      if (tools.isVideo()) {
        const clip = document.createElement('div');
        clip.className = 'scan-crop-thumb';
        clip.append(img);
        item.append(clip, number);
      } else item.append(img, number);
      item.onclick = () => {
        select(i);
        tools.selection();
        if (tools.isVideo() && !find('result').hidden) find('content').scrollTop = 0;
        else if (gridView) toggleLayout();
      };
      return item;
    }));
    select(selected);
  }

  function updateLayout(): void {
    list.dataset.layout = gridView ? 'grid' : 'scroll';
    layout.setAttribute('aria-pressed', String(gridView));
    layout.textContent = gridView ? t('scan.strip', 'Xem cuộn') : t('scan.grid', 'Xem lưới');
    settings.setAttribute('aria-expanded', String(settingsOpen));
    options.hidden = phase === 'review' && !settingsOpen;
  }
  function showSelected(): void {
    list.children[selected]?.scrollIntoView?.({ block: 'center' });
  }
  function toggleLayout(): void {
    if (phase !== 'review') return;
    gridView = !gridView;
    updateLayout();
    showSelected();
  }

  function updateSourceControls(): void {
    const idle = phase === 'idle', review = phase === 'review';
    rights.disabled = find('rights-field').hidden = !dialog.open || (!idle && !review);
    const blocked = rights.disabled || !rights.checked;
    const noCapture = blocked || !supported();
    const noImport = blocked || full();
    share.disabled = !idle || noCapture;
    button('add').disabled = !review || noCapture || noImport;
    button('rescan').disabled = !review || noCapture;
    button('replace').disabled = !review || blocked;
    pick.disabled = button('pick-video').disabled = !idle || noImport;
    insert.disabled = !review || noImport;
    paste.disabled = noImport;
    importShared.hidden = rights.disabled || !sharedTicket;
    importShared.disabled = noImport || !sharedTicket;
  }
  function clearRights(): void {
    rights.checked = false;
    updateSourceControls();
  }
  // One confirmation per source, consumed synchronously before any permission
  // prompt or decoding. A cancelled tab picker must not authorize a retry.
  function consumeRights(): boolean {
    if (!dialog.open || (phase !== 'idle' && phase !== 'review')) return false;
    if (!rights.checked) { rights.focus(); return false; }
    clearRights();
    return true;
  }
  rights.onchange = updateSourceControls;
  for (const input of [screenshots, videoInput, fileField]) {
    input.addEventListener('cancel', event => { event.stopPropagation(); clearRights(); });
  }

  function render(next: Phase): void {
    phase = next;
    if (phase === 'review' || phase === 'idle') replacing = false;
    dialog.dataset.phase = phase;
    const review = phase === 'review';
    const blocked = phase === 'joining' || phase === 'saving';
    const canShare = supported();
    const mobile = !canShare || window.matchMedia?.('(max-width: 760px), (pointer: coarse)').matches;
    dialog.dataset.capture = canShare ? 'tab' : 'images';
    find('title').textContent = review ? t('scan.review', 'Chương vừa quét')
      : mobile ? t('scan.mobile', 'Dịch tab') : t('scan.title', 'Quét chương');
    dialog.dataset.source = videoOpen ? 'video' : 'tab';
    find('sources').hidden = phase !== 'idle';
    find('video-panel').hidden = !videoOpen;
    button('video-toggle').setAttribute('aria-expanded', String(videoOpen));
    button('cancel-import').hidden = phase !== 'importing';
    find('follow-tip').hidden = !review || tools.isVideo();
    find('instructions').hidden = !canShare || phase === 'importing' || (phase === 'idle' && videoOpen);
    find('phone').hidden = !mobile || phase !== 'idle' || videoOpen;
    find('hd-field').hidden = !canShare && !videoOpen;
    pick.hidden = phase !== 'idle';
    paste.hidden = (phase !== 'idle' && !review) || typeof navigator.clipboard?.read !== 'function';
    updateSourceControls();
    button('add').hidden = button('rescan').hidden = !canShare;
    find('name-field').hidden = !review;
    list.hidden = layout.hidden = settings.hidden = find('before-processing').hidden = !review;
    updateLayout();
    close.disabled = blocked;
    mode.disabled = !review && phase !== 'idle';
    hd.disabled = phase !== 'idle';
    lang.disabled = blocked || phase === 'importing';
    total.disabled = blocked || phase === 'importing' || mode.value === 'scroll';
    share.hidden = phase !== 'idle' || !canShare;
    pause.hidden = !active();
    finish.hidden = !active() || replacing;
    button('cancel-rescan').hidden = button('use-rescan').hidden = !active() || !replacing;
    button('use-rescan').disabled = !candidate;
    pause.textContent = phase === 'paused' ? bi('Tiếp tục', 'Resume') : bi('Tạm dừng', 'Pause');
    pip.hidden = !active() || !pipApi || replacing;
    pip.textContent = mini ? bi('Đóng cửa sổ nổi', 'Close mini window') : t('scan.pin', 'Ghim cửa sổ nổi');
    read.hidden = translate.hidden = find('edit').hidden = !review;
    if (review) rebuild();
    else list.replaceChildren();
    updateCrop();
    if (phase === 'idle') {
      preview.hidden = true;
      preview.removeAttribute('src');
      find('placeholder').hidden = false;
    }
    tools.render();
    const provider = deps.provider();
    const privacy = provider === 'api' ? bi('API riêng có thể nhận chữ và ảnh theo cài đặt.', 'Your configured API may receive text and images.')
      : provider === 'free' ? bi('Khi dịch, văn bản được gửi đến Google Dịch.', 'Translation sends text to Google Translate.')
      : bi('Dùng bộ dịch đã chọn trong trình đọc.', 'Uses the translator selected in Reader.');
    notice.textContent = review ? `${bi('Trình đọc có thể lưu chương trên máy.', 'Reader may cache this chapter locally.')} ${privacy}`
      : !canShare ? bi('Trình duyệt này không cho chia sẻ tab trực tiếp. Ảnh chỉ được dịch khi bạn yêu cầu.', 'Live tab sharing is unavailable in this browser. Images are translated only on request.')
      : t('scan.privacy', 'Chỉ chia sẻ tab bạn có quyền xử lý. Ảnh được giữ tạm trên máy đến khi mở trong trình đọc. Không thu âm thanh.');
    updateStatus();
  }

  function stopCapture(keep: boolean): void {
    watcher?.stop(keep);
    watcher = undefined;
    stream?.getTracks().forEach(track => track.stop());
    stream = undefined;
    mini?.close();
    mini = undefined;
  }
  function release(page?: Page) {
    if (!page) return;
    URL.revokeObjectURL(page.url);
    if (page.comicUrl) URL.revokeObjectURL(page.comicUrl);
    if (page.original) release(page.original);
  }
  function replaceSelected(page: Page) {
    const old = pages[selected];
    page.original = old.original ?? old;
    if (old.original) URL.revokeObjectURL(old.url);
    pages[selected] = page;
    alert = '';
  }
  function reset(): void {
    session++; fileRequest++;
    sharedTicket = undefined;
    clearRights();
    importing?.abort(); importing = undefined;
    videoOpen = false;
    videoInput.value = '';
    stopCapture(false);
    tools.reset();
    replacing = skippedBefore = false;
    release(candidate); candidate = undefined;
    fileField.onchange = null;
    fileField.value = '';
    screenshots.value = '';
    screenshots.onchange = null;
    for (const page of pages) release(page);
    pages.length = 0;
    name.value = '';
    pending = [];
    queue = Promise.resolve();
    lastGrid = undefined;
    duplicates = missed = 0;
    selected = -1;
    settingsOpen = gridView = false;
    alert = '';
    list.replaceChildren();
    preview.removeAttribute('src');
  }
  async function finishScan(useReplacement = false): Promise<void> {
    if (!active()) return;
    const id = session;
    render('saving');
    // Confirm only the candidate actually displayed, never a later queued frame.
    stopCapture(!replacing);
    await queue;
    if (id !== session) return;
    if (replacing) {
      if (useReplacement && candidate) replaceSelected(candidate);
      else release(candidate);
      candidate = undefined;
    }
    if (!pages.length && !alert) alert = bi('Chưa thấy ảnh rõ. Hãy chọn lại tab và đợi ảnh tải.', 'No clear image yet. Share again and wait for it to load.');
    if (initialCapture && pages.length) selected = 0;
    render(pages.length ? 'review' : 'idle');
    if (initialCapture) {
      find('content').scrollTop = 0;
      if (pages.length) layout.focus({ preventScroll: true });
    }
    else showSelected();
  }

  function accept(grid: Uint8Array, canvas: HTMLCanvasElement): void {
    if (lastGrid && sameScan(lastGrid, grid)) return;
    const region = tools.region();
    let metrics: ReturnType<typeof scanMetrics>;
    try { metrics = scanMetrics(canvas, region, region ? undefined : grid); }
    catch { markSkipped(); return; }
    if (!replacing && (pages.some(p => sameScan(p.grid, metrics.grid)) || pending.some(p => sameScan(p, metrics.grid)))) {
      lastGrid = grid;
      duplicates++;
      updateStatus();
      return;
    }
    // Bound simultaneous RGBA snapshots as well as compressed chapter size.
    const maxPending = Math.max(1, Math.min(4, Math.floor(96 * MIB / (canvas.width * canvas.height * 4))));
    if (pending.length >= maxPending) { markSkipped(); return; }
    if (!replacing && (pages.length + pending.length >= RAW_MAX_PAGES || full())) {
      alert = limitNotice();
      void finishScan();
      return;
    }
    const id = session;
    const { width, height } = canvas;
    lastGrid = grid;
    const skipped = skippedBefore;
    skippedBefore = false;
    pending.push(metrics.grid);
    // Start encoding now (toBlob snapshots synchronously); commit in capture
    // order even when the GPU finishes compressing a later page first.
    const encoded = encodeScan(canvas, hd.checked).catch(() => null);
    queue = queue.then(async () => {
      const blob = await encoded;
      if (id !== session) return;
      pending.shift();
      if (replacing && !active()) return;
      if (!blob) { markSkipped(); return; }
      if (replacing ? !canReplace(blob.size) : bytes() + blob.size > sizeMB() * MIB) {
        alert = limitNotice(); void finishScan(); return;
      }
      const page = { ...metrics, width, height, blob, url: URL.createObjectURL(blob), skippedBefore: !replacing && skipped };
      if (replacing) {
        release(candidate); candidate = page;
        button('use-rescan').disabled = false;
      } else pages.splice(++selected, 0, page);
      preview.src = page.url;
      preview.hidden = false;
      find('placeholder').hidden = true;
      tools.preview(page);
      updateStatus();
      if (!replacing && full()) { alert = limitNotice(); void finishScan(); }
    });
  }

  function markSkipped() {
    if (replacing) return;
    missed++; skippedBefore = true; updateStatus();
  }
  async function start(replace = false): Promise<void> {
    if (!supported() || !consumeRights()) return;
    if (deps.busy()) {
      alert = bi('Hãy đợi tác vụ hiện tại hoàn tất.', 'Wait for the current task to finish.');
      updateStatus(); return;
    }
    const id = ++session;
    replacing = replace && !!pages[selected];
    skippedBefore = false;
    initialCapture = !pages.length;
    settingsOpen = false;
    alert = '';
    lastGrid = undefined;
    render('asking');
    const error = () => {
      if (session !== id || !active()) return;
      alert = bi('Không đọc được hình ảnh. Thử chia sẻ lại tab.', 'Could not read the image. Share the tab again.');
      void finishScan();
    };
    try {
      const ready = readerCoreReady();
      const options = {
        audio: false, selfBrowserSurface: 'exclude', monitorTypeSurfaces: 'exclude', surfaceSwitching: 'exclude',
        video: {
          displaySurface: 'browser', frameRate: { ideal: 30, max: 60 },
          // Preferences only: accept smaller native tabs without upscaling or a second permission prompt.
          ...(hd.checked ? { width: { ideal: 3840 }, height: { ideal: 2160 }, resizeMode: { ideal: 'none' } } : {}),
        },
      };
      const media = await navigator.mediaDevices.getDisplayMedia(options);
      const loaded = await ready;
      if (session !== id || !loaded) { media.getTracks().forEach(track => track.stop()); }
      if (session !== id) return;
      if (!loaded) throw new Error('Reader core unavailable');
      stream = media;
      const track = media.getVideoTracks()[0];
      const surface = track?.getSettings().displaySurface;
      if (!track || track.readyState === 'ended' || (surface && surface !== 'browser')) {
        alert = bi('Chọn một thẻ trình duyệt, không chọn toàn màn hình hay cửa sổ.', 'Share a browser tab, not a window or screen.');
        stopCapture(false); render(pages.length ? 'review' : 'idle'); return;
      }
      const ended = () => { if (session === id) void finishScan(); };
      track.addEventListener('ended', ended, { once: true });
      if (hd.checked) {
        try { track.contentHint = 'detail'; } catch { /* optional browser hint */ }
      }
      watcher = watchScanTrack(track, replacing ? 'page' : scanMode(), {
        hd: hd.checked, region: tools.region, previous: () => lastGrid, accept, skipped: markSkipped, onError: error, onEnd: ended,
      });
      render('live');
    } catch (err) {
      if (session !== id) return;
      stopCapture(false);
      alert = err instanceof DOMException && err.name === 'NotAllowedError'
        ? bi('Chưa chia sẻ tab. Chọn lại khi bạn sẵn sàng.', 'No tab shared. Try again when ready.')
        : bi('Không thể chia sẻ tab. Hãy chọn ảnh chụp màn hình thay thế.', 'Cannot share this tab. Choose screenshots instead.');
      render(pages.length ? 'review' : 'idle');
    }
  }

  async function toggleMini(): Promise<void> {
    if (mini) { mini.close(); mini = undefined; render(phase); return; }
    if (!pipApi || !active()) return;
    const id = session;
    try {
      const win = await pipApi.requestWindow({ width: 350, height: 172 });
      if (id !== session || !active()) { win.close(); return; }
      const doc = win.document;
      syncDocumentPipStyles(document, doc);
      doc.body.classList.add('scan-mini');
      doc.title = 'Lilyzono · Smart Scan';
      const actions = doc.createElement('div');
      actions.className = 'scan-mini-actions';
      const hold = doc.createElement('button'), done = doc.createElement('button');
      hold.className = 'btn btn-secondary'; done.className = 'btn btn-primary';
      hold.dataset.gaButton = 'scan_mini_pause'; done.dataset.gaButton = 'scan_mini_done';
      hold.onclick = () => pause.click(); done.onclick = () => finish.click();
      done.textContent = t('scan.done', 'Xong · Xem chương');
      actions.append(hold, done);
      doc.body.append(doc.createElement('strong'), doc.createElement('p'), actions);
      mini = win;
      win.addEventListener('pagehide', () => {
        if (mini === win) { mini = undefined; pip.textContent = t('scan.pin', 'Ghim cửa sổ nổi'); }
      }, { once: true });
      render(phase);
    } catch {
      if (id !== session || !active()) return;
      alert = bi('Không mở được cửa sổ nổi. Vẫn đang quét trong tab Lilyzono.', 'Mini window unavailable. Scanning continues in Lilyzono.');
      updateStatus();
    }
  }

  const saveImage = button('result-save');
  saveImage.onclick = async () => {
    const index = selected, page = pages[index], id = session;
    if (!page || !tools.isVideo() || phase !== 'review' || saveImage.disabled) return;
    const box = tools.regionFor(page);
    saveImage.disabled = true;
    try {
      const [file] = await assembleScans([page], 'page', () => {}, false, tools.edits());
      if (session !== id || pages[selected] !== page || phase !== 'review' || tools.regionFor(page) !== box) return;
      const link = document.createElement('a');
      const url = URL.createObjectURL(file);
      link.href = url;
      link.download = `Lilyzono-${scanFile(file, index).name}`;
      try { link.click(); } finally { setTimeout(() => URL.revokeObjectURL(url), 30000); }
    } catch {
      if (session === id) { alert = bi('Không lưu được ảnh. Hãy thử lại.', 'Could not save the image. Try again.'); updateStatus(); }
    } finally { saveImage.disabled = false; }
  };
  async function openChapter(action: 'original' | 'pages' | 'join' | 'translate'): Promise<void> {
    if (!pages.length || phase !== 'review') return;
    if (deps.busy()) { alert = bi('Đợi tác vụ khác hoàn tất.', 'Wait for the current job to finish.'); updateStatus(); return; }
    const id = session;
    alert = '';
    if (action !== 'original') render('joining');
    try {
      // Reading a recording opens individual comic pages, without stitching or translating.
      const files = action !== 'original'
        ? await assembleScans(pages, action === 'pages' ? 'page' : scanMode(), n => {
            if (id === session) status.textContent = `${bi('Đang chuẩn bị', 'Preparing')} ${n}/${pages.length}…`;
          }, !tools.isVideo() && find<HTMLInputElement>('crop').checked, tools.edits())
        : pages.map((page, index) => scanFile(page.blob, index));
      if (id !== session) return;
      if (deps.busy()) throw new Error('Busy');
      const source = lang.value;
      const title = name.value.trim();
      dialog.close();
      reset();
      await deps.open(files, action === 'translate', source, title);
    } catch {
      if (session !== id) return;
      alert = bi('Chưa ghép được chương. Thử chọn Lật từng trang để giữ nguyên từng ảnh.', 'Cannot assemble chapter. Try Page turns to keep each image intact.');
      render('review');
    }
  }
  function move(offset: number): void {
    const next = selected + offset;
    if (phase !== 'review' || !pages[next]) return;
    [pages[selected], pages[next]] = [pages[next], pages[selected]];
    selected = next;
    render('review');
    showSelected();
  }
  function dismiss(): void {
    if (close.disabled) return;
    if ((pages.length || pending.length || active()) && !window.confirm(bi('Dừng và bỏ các ảnh chưa mở?', 'Stop and discard the unopened scan?'))) return;
    reset();
    dialog.close();
  }
  function show(): void {
    if (dialog.open) return;
    if (!loadedReaderCore()) {
      void readerCoreReady().then(ok => {
        if (dialog.open) return;
        if (ok) {
          show();
          return;
        }
        alert = bi('Không tải được lõi xử lý. Hãy tải lại trang.', 'Could not load the processing core. Reload the page.');
        lang.value = deps.source() || 'ja';
        total.value = '';
        mode.value = 'auto';
        hd.checked = true;
        find<HTMLInputElement>('crop').checked = find<HTMLInputElement>('crop').defaultChecked;
        try { hd.checked = globalThis.localStorage?.getItem(HD_KEY) !== 'false'; } catch {}
        rights.checked = false;
        dialog.showModal();
        render('idle');
        rights.focus({ preventScroll: true });
      });
      return;
    }
    alert = '';
    if (deps.busy()) {
      alert = bi('Hãy đợi tác vụ hiện tại hoàn tất rồi quét.', 'Wait for the current task to finish before scanning.');
    }
    lang.value = deps.source() || 'ja';
    total.value = '';
    mode.value = 'auto';
    hd.checked = true;
    find<HTMLInputElement>('crop').checked = find<HTMLInputElement>('crop').defaultChecked;
    try { hd.checked = globalThis.localStorage?.getItem(HD_KEY) !== 'false'; } catch {}
    rights.checked = false;
    dialog.showModal();
    render('idle');
    rights.focus({ preventScroll: true });
  }

  interface ImportOptions {
    signal: AbortSignal; slots: number; bytes: number; region: ReturnType<typeof tools.region>;
    progress: (message: string) => void;
  }
  type ImportResult = { images: ScanImage[]; warning: string; suggestedCrop?: ScanRegion };
  async function importFrames(load: (options: ImportOptions) => Promise<ImportResult>, empty: string, fromVideo = false): Promise<void> {
    if (full() || !consumeRights()) return;
    if (deps.busy()) { alert = bi('Hãy đợi tác vụ hiện tại hoàn tất.', 'Wait for the current task to finish.'); updateStatus(); return; }
    const id = ++session;
    const controller = importing = new AbortController();
    const valid = () => !controller.signal.aborted && id === session && dialog.open && phase === 'importing';
    const first = !pages.length;
    const at = selected + 1;
    alert = '';
    render('importing');
    find('content').scrollTop = 0;
    try {
      const { images, warning } = await load({ signal: controller.signal, slots: RAW_MAX_PAGES - pages.length,
        bytes: sizeMB() * MIB - bytes(), region: tools.region(), progress: message => { if (valid()) status.textContent = message; } });
      if (!valid()) return;
      alert = warning || (images.length ? '' : empty);
      if (images.length) {
        if (first) dialog.dispatchEvent?.(new Event('lilyzono:new-screenshots'));
        if (first && fromVideo) {
          tools.beginVideo();
          gridView = true;
        }
        videoOpen = false;
        for (const [offset, image] of images.entries()) {
          const comicUrl = image.comic?.blob ? URL.createObjectURL(image.comic.blob) : undefined;
          pages.splice(at + offset, 0, { ...image, comicUrl, url: URL.createObjectURL(image.blob) });
        }
        selected = at;
      }
    } catch { if (valid()) alert = empty; }
    if (!valid()) return;
    importing = undefined;
    render(pages.length ? 'review' : 'idle');
    if (alert && !(first && tools.isVideo())) status.scrollIntoView?.({ block: 'nearest' });
    else find('content').scrollTop = 0;
    if (pages.length && !first) showSelected();
  }
  button('cancel-import').onclick = () => {
    if (phase !== 'importing') return;
    importing?.abort(); importing = undefined;
    alert = '';
    render(pages.length ? 'review' : 'idle');
  };
  button('video-toggle').onclick = () => {
    if (phase !== 'idle') return;
    videoOpen = !videoOpen;
    alert = '';
    render('idle');
  };
  button('pick-video').onclick = () => {
    if (phase !== 'idle' || !videoOpen || !rights.checked) return;
    videoInput.value = '';
    videoInput.click();
  };
  videoInput.onchange = () => {
    const file = videoInput.files?.[0];
    videoInput.value = '';
    if (!file || phase !== 'idle' || !dialog.open || !videoOpen) return;
    void importFrames(opts => extractScanVideo(file, { ...opts, mode: scanMode(), hd: hd.checked }),
      bi('Không đọc được video. Hãy thử MP4 (H.264).', 'Cannot read video. Try an H.264 MP4.'), true);
  };
  function receiveImages(load: () => Promise<File[]>, empty: string): Promise<void> {
    return importFrames(async opts => loadScreenshots(await load(), opts.slots, opts.bytes, opts.region,
      () => !opts.signal.aborted, opts.progress), empty);
  }
  function pickImages(): void {
    if (!rights.checked) return;
    const request = ++fileRequest;
    screenshots.value = '';
    screenshots.onchange = () => {
      const files = Array.from(screenshots.files ?? []);
      screenshots.value = '';
      screenshots.onchange = null;
      if (request === fileRequest && files.length) void receiveImages(async () => files, bi('Không đọc được ảnh.', 'Cannot read these images.'));
    };
    screenshots.click();
  }
  pick.onclick = insert.onclick = pickImages;
  paste.onclick = () => void receiveImages(readScreenshotClipboard, bi('Không dán được ảnh. Hãy chọn ảnh chụp từ máy.', 'Could not paste an image. Choose a screenshot instead.'));
  dialog.addEventListener('paste', event => {
    if (event.target !== rights && (event.target as Element)?.closest?.('input, textarea, [contenteditable]')) return;
    const files = Array.from(event.clipboardData?.files ?? []).filter(file => file.type.startsWith('image/'));
    if (!files.length) return;
    event.preventDefault();
    void receiveImages(async () => files, bi('Không đọc được ảnh đã dán.', 'Cannot read the pasted image.'));
  });
  function route(): void {
    const ticket = window.location.hash.match(/^#scan-share=([0-9a-f]{32}|invalid)$/)?.[1];
    if (!ticket && window.location.hash !== '#scan') return;
    if (ticket) history.replaceState(history.state, '', location.pathname + location.search + '#scan');
    show();
    // Strip the one-use ticket immediately, but do not request the images from
    // the service worker until the user confirms and chooses to import them.
    if (ticket) { sharedTicket = ticket; clearRights(); }
  }
  importShared.onclick = () => {
    const ticket = sharedTicket;
    if (!ticket) return;
    void receiveImages(() => {
      sharedTicket = undefined;
      return takeSharedScreenshots(ticket);
    }, bi('Ảnh chia sẻ không hợp lệ hoặc đã hết hạn. Hãy chọn ảnh chụp từ máy.', 'Shared images are invalid or expired. Choose screenshots from this device.'));
  };
  share.onclick = button('add').onclick = () => { void start(); };
  button('rescan').onclick = () => { if (phase === 'review') void start(true); };
  button('cancel-rescan').onclick = () => { if (replacing) void finishScan(); };
  button('use-rescan').onclick = () => { if (replacing && candidate) void finishScan(true); };
  button('restore').onclick = () => {
    const current = pages[selected];
    if (phase !== 'review' || !current?.original) return;
    URL.revokeObjectURL(current.url);
    pages[selected] = current.original;
    alert = ''; render('review'); showSelected();
  };
  button('replace').onclick = () => {
    if (phase !== 'review' || !pages[selected] || !rights.checked) return;
    const page = pages[selected], id = session, request = ++fileRequest;
    const valid = () => session === id && request === fileRequest && phase === 'review' && page === pages[selected];
    fileField.value = '';
    fileField.onchange = async () => {
      const file = fileField.files?.[0];
      fileField.onchange = null;
      fileField.value = '';
      if (!file || !valid() || !consumeRights()) return;
      if (!canReplace(file.size)) { alert = limitNotice(); updateStatus(); return; }
      try {
        const image = await readScanReplacement(file, tools.region());
        if (!valid()) return;
        replaceSelected({ ...image, url: URL.createObjectURL(image.blob) });
        render('review'); showSelected();
      } catch {
        if (!valid()) return;
        alert = bi('Không đọc được ảnh. Chọn PNG hoặc JPEG tối đa 32 megapixel.', 'Cannot read image. Choose a PNG or JPEG up to 32 megapixels.');
        updateStatus();
      }
    };
    fileField.click?.();
  };
  finish.onclick = () => { void finishScan(); };
  pause.onclick = () => {
    if (!active()) return;
    const value = phase === 'live';
    watcher?.pause(value);
    if (active()) render(value ? 'paused' : 'live');
  };
  pip.onclick = () => { void toggleMini(); };
  layout.onclick = toggleLayout;
  settings.onclick = () => { settingsOpen = !settingsOpen; updateLayout(); };
  read.onclick = () => { void openChapter(tools.isVideo() ? 'pages' : 'original'); };
  join.onclick = () => { void openChapter('join'); };
  translate.onclick = () => { void openChapter('translate'); };
  button('left').onclick = () => move(-1);
  button('right').onclick = () => move(1);
  button('delete').onclick = () => {
    if (phase !== 'review' || !pages[selected]) return;
    release(pages.splice(selected, 1)[0]);
    alert = '';
    if (!pages.length) reset();
    render(pages.length ? 'review' : 'idle');
    if (pages.length) showSelected();
  };
  total.oninput = updateStatus;
  hd.onchange = () => {
    try { globalThis.localStorage?.setItem(HD_KEY, String(hd.checked)); } catch {}
    updateStatus();
  };
  mode.onchange = () => { if (mode.value === 'scroll') total.value = ''; render(phase); };
  close.onclick = dismiss;
  dialog.addEventListener('cancel', event => { event.preventDefault(); dismiss(); });
  window.addEventListener('pagehide', () => { if (dialog.open) { reset(); dialog.close(); } });
  dialog.addEventListener('close', () => {
    if (!dialog.open && location.hash === '#scan') history.replaceState(history.state, '', location.pathname + location.search);
  });
  window.addEventListener('hashchange', route);
  onUiLanguageChange(() => { if (dialog.open) render(phase); });
  route();
}
