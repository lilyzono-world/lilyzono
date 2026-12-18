import { getUiLanguage } from '../i18n.js';
import { nextPageSide, type PageSide } from './page-turn.js';
import type { ScanMode } from './chapter-scan-matcher.js';
import { loadedReaderCore } from './reader-wasm.js';
import { dragRegion, fullRegion, profileName, readProfiles, reviewScans, scanBounds, validRegion, writeProfiles,
  type ReviewFrame, type ScanRegion } from './scan-pro.js';

const bi = (vi: string, en: string) => getUiLanguage() === 'en' ? en : vi;
type Frame = ReviewFrame & { url: string; comicUrl?: string };
type Find = <T extends HTMLElement = HTMLElement>(id: string) => T;

// Use the same rounded source pixels for the large result, thumbnails and output.
// Reuse the original blob; no extra chapter-sized canvas or lossy re-encode.
export function showCrop(clip: HTMLElement, img: HTMLImageElement, page: Frame, region?: ScanRegion) {
  const box = scanBounds(page, region);
  clip.style.aspectRatio = `${box.width} / ${box.height}`;
  const ready = region && region === page.comic?.region && page.comicUrl;
  const url = ready || page.url;
  if (img.src !== url) img.src = url;
  img.style.width = ready ? '100%' : `${100 * page.width / box.width}%`;
  img.style.left = ready ? '0' : `${-100 * box.x / box.width}%`;
  img.style.top = ready ? '0' : `${-100 * box.y / box.height}%`;
  return box;
}

export function setupScanControls(dialog: HTMLDialogElement, find: Find, pages: Frame[], hooks: {
  selected: () => number; select: (i: number, stayAtCrop?: boolean) => void; refresh: () => void; beforeRegion: () => void;
  updateCrop: () => void;
}) {
  const input = (id: string) => find<HTMLInputElement>(id);
  const button = (id: string) => find<HTMLButtonElement>(id);
  const viewport = find('viewport'), box = find('region-box'), preview = find<HTMLImageElement>('preview-img');
  const mode = find<HTMLSelectElement>('mode'), lang = find<HTMLSelectElement>('lang');
  const crop = input('crop'), hd = input('hd'), slider = input('overlap'), seam = find('seam-view');
  const profile = input('profile'), profileStatus = find('profile-status');
  const inReview = () => dialog.dataset.phase === 'review';
  const idle = () => dialog.dataset.phase === 'idle';
  const active = () => ['live', 'paused'].includes(dialog.dataset.phase || '');
  const edges = ['left', 'top', 'right', 'bottom'] as const;
  let region: ScanRegion | undefined;
  let editor: 'region' | 'seam' | undefined;
  let video: { individual: boolean; next: PageSide } | undefined;
  const regionFor = (page = pages[hooks.selected()]) => video?.individual ? page?.comic?.region : region;
  const result = find('result'), resultImg = find<HTMLImageElement>('result-img');
  let start: { id: number; x: number; y: number; resize?: (x: number, y: number) => ScanRegion } | undefined;
  const videoEditor = () => !!video && inReview() && editor === 'region';
  let drag: { id: number; y: number; rows: number; scale: number } | undefined;
  let checks: ReturnType<typeof reviewScans> = [];
  const manual = new Map<Frame, { next: Frame; rows: number }>();
  const pair = () => Math.max(0, hooks.selected() - 1);
  const rowsAt = (i: number) => {
    const edit = manual.get(pages[i]);
    return edit && edit.next === pages[i + 1] ? edit.rows : undefined;
  };
  const hasSeams = () => mode.value !== 'page' && manual.size > 0;
  const syncCrop = () => { crop.disabled = !!region || hasSeams(); };

  function drawRegion(value = regionFor(), page = pages[hooks.selected()]) {
    const rect = value || fullRegion();
    box.hidden = !value && !videoEditor();
    if (box.style) box.style.inset = `${rect.top / 10}% ${(1000 - rect.right) / 10}% ${(1000 - rect.bottom) / 10}% ${rect.left / 10}%`;
    for (const key of edges) input(`box-${key}`).value = String(rect[key] / 10);
    const size = page && scanBounds(page, value);
    find('region-size').textContent = size ? `${size.width} × ${size.height} px` : '';
  }
  function setRegion(rect?: ScanRegion, individual = false) {
    if (rect && !validRegion(rect)) { drawRegion(); return; }
    const next = rect && (rect.left || rect.top || rect.right !== 1000 || rect.bottom !== 1000) ? rect : undefined;
    if (inReview() && !!video?.individual === individual && edges.every(key => next?.[key] === region?.[key])) { drawRegion(); return; }
    hooks.beforeRegion();
    if (video) video.individual = individual;
    region = next;
    manual.clear();
    if (video && inReview()) {
      // Adjust one preview, not the DOM and object URLs of an entire chapter on every drag.
      checks = reviewScans(pages, mode.value as ScanMode, region, video?.individual);
      badges();
      selection();
      hooks.updateCrop();
    } else hooks.refresh();
  }
  const point = (event: PointerEvent) => {
    const r = viewport.getBoundingClientRect();
    return { id: event.pointerId, x: (event.clientX - r.left) / r.width, y: (event.clientY - r.top) / r.height };
  };
  // Hit test in CSS pixels, then move the nearest edges by the finger's delta.
  // Starting just inside a handle must not snap that edge under the fingertip.
  function edgeDrag(x: number, y: number) {
    const r = viewport.getBoundingClientRect(), initial = regionFor() || fullRegion();
    const dx = x * 1000, dy = y * 1000;
    const left = Math.abs(dx - initial.left), right = Math.abs(dx - initial.right);
    const top = Math.abs(dy - initial.top), bottom = Math.abs(dy - initial.bottom);
    const reach = 22; // Half of a 44px touch target on each side of the outline.
    const nearX = Math.min(left, right) / 1000 * r.width <= reach;
    const nearY = Math.min(top, bottom) / 1000 * r.height <= reach;
    if (!nearX && !nearY) return;
    return (px: number, py: number): ScanRegion => {
      const box = { ...initial };
      const mx = Math.round((px - x) * 1000), my = Math.round((py - y) * 1000);
      if (nearX && left < right) box.left = Math.max(0, Math.min(box.right - 20, box.left + mx));
      else if (nearX) box.right = Math.min(1000, Math.max(box.left + 20, box.right + mx));
      if (nearY && top < bottom) box.top = Math.max(0, Math.min(box.bottom - 20, box.top + my));
      else if (nearY) box.bottom = Math.min(1000, Math.max(box.top + 20, box.bottom + my));
      return box;
    };
  }
  viewport.onpointerdown = event => {
    if (!loadedReaderCore() || event.button !== 0 || preview.hidden || find('region-panel').hidden || start) return;
    start = point(event);
    if (!Number.isFinite(start.x) || !Number.isFinite(start.y)) { start = undefined; return; }
    if (videoEditor()) start.resize = edgeDrag(start.x, start.y);
    viewport.setPointerCapture?.(event.pointerId);
  };
  viewport.onpointermove = event => {
    if (!start || start.id !== event.pointerId) return;
    const p = point(event);
    drawRegion(start.resize?.(p.x, p.y) ?? dragRegion(start.x, start.y, p.x, p.y));
  };
  viewport.onpointerup = event => {
    if (!start || start.id !== event.pointerId) return;
    const p = point(event), rect = start.resize?.(p.x, p.y) ?? dragRegion(start.x, start.y, p.x, p.y);
    start = undefined;
    if (rect) setRegion(rect); else drawRegion();
  };
  viewport.onlostpointercapture = viewport.onpointercancel = () => { start = undefined; drawRegion(); };
  for (const edge of edges) input(`box-${edge}`).onchange = () => {
    if (!loadedReaderCore()) return;
    const field = input(`box-${edge}`);
    const n = field.value === '' ? NaN : Math.round(Number(field.value) * 10);
    setRegion({ ...(regionFor() || fullRegion()), [edge]: n });
  };
  button('region-reset').onclick = () => {
    if (!loadedReaderCore()) return;
    setRegion();
  };
  button('region-auto').onclick = () => { if (videoEditor()) setRegion(undefined, true); };
  for (const [id, delta] of [['crop-prev', -1], ['crop-next', 1]] as const) {
    button(id).onclick = () => {
      const index = hooks.selected() + delta;
      if (videoEditor() && pages[index]) hooks.select(index, true);
    };
  }
  button('region-done').onclick = () => {
    if (!inReview()) return;
    editor = undefined;
    selection();
    find('content').scrollTop = 0;
  };

  function showResult(current: Frame | undefined) {
    result.hidden = !video || !current || !inReview() || !!editor;
    if (result.hidden || !current || !video) {
      resultImg.removeAttribute('src');
      return;
    }
    const index = hooks.selected();
    const clip = find('result-clip');
    const box = regionFor(current);
    const { width, height } = showCrop(clip, resultImg, current, box);
    clip.style.setProperty?.('--frame-ratio', String(width / height));
    find('result-index').textContent = `${index + 1}/${pages.length}`;
    const label = box ? bi('Ảnh truyện', 'Comic page') : bi('Toàn khung', 'Full frame');
    find('result-size').textContent = `${label} · ${width} × ${height} px`;
    for (const side of ['left', 'right'] as const) {
      const next = side === video.next;
      const control = button(`result-${side}`);
      control.disabled = !pages[index + (next ? 1 : -1)];
      control.setAttribute('aria-label', next ? bi('Ảnh sau', 'Next image') : bi('Ảnh trước', 'Previous image'));
    }
  }
  function turnResult(side: PageSide) {
    if (!video || !inReview() || result.hidden) return;
    const index = hooks.selected() + (side === video.next ? 1 : -1);
    if (pages[index]) hooks.select(index, true);
  }
  button('result-left').onclick = () => turnResult('left');
  button('result-right').onclick = () => turnResult('right');
  button('result-edit').onclick = () => button('region').click();
  dialog.addEventListener('keydown', event => {
    if (!video || result.hidden || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey ||
        (event.target as Element)?.closest?.('input, select, textarea, [contenteditable]')) return;
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    turnResult(event.key === 'ArrowRight' ? 'right' : 'left');
    find('content').scrollTop = 0;
  });

  function warning(i: number): string {
    const check = checks[i];
    if (!check) return '';
    const parts = [];
    if (check.incomplete) parts.push(bi('Vùng trống dài, ảnh có thể chưa tải xong. Đợi rồi quét lại.', 'Long blank area; the image may still be loading. Wait and rescan.'));
    if (check.blur) parts.push(bi('Có thể mờ hoặc thiếu chi tiết. Thử phóng to tab nguồn rồi quét lại.', 'Possibly blurry or low detail. Zoom the source tab and rescan.'));
    if (check.duplicate >= 0) parts.push(bi(`Có thể trùng ảnh ${check.duplicate + 1}. So sánh trước khi bỏ.`, `May duplicate image ${check.duplicate + 1}. Compare before removing.`));
    if (check.skipped || (check.gap && rowsAt(i - 1) === undefined)) {
      parts.push(check.mismatch ? bi('Kích thước khác. Quét lại cùng mức thu phóng.', 'Size changed. Rescan at the same zoom.')
        : bi('Có thể thiếu ảnh trước đây. Kiểm tra mối ghép hoặc chọn ảnh trước để quét bổ sung.', 'Possible missing frame before this one. Check the seam or select the previous image to insert a scan.'));
    }
    return parts.join(' ');
  }
  function showWarning() {
    const issue = find('issue');
    issue.textContent = warning(hooks.selected());
    issue.hidden = !issue.textContent;
  }
  function badges() {
    let count = 0;
    Array.from(find('pages').children).forEach((item, i) => {
      const message = warning(i);
      if (message) count++;
      item.setAttribute('data-warn', String(!!message));
      item.setAttribute('aria-label', `${bi('Ảnh', 'Image')} ${i + 1} ${message}`.trim());
      item.children[1].textContent = `${i + 1}${message ? ' ⚠' : ''}`;
    });
    button('next-warning').hidden = !count;
    button('next-warning').textContent = bi(`Cần xem (${count}) →`, `Check (${count}) →`);
    showWarning();
  }
  button('next-warning').onclick = () => {
    if (!inReview()) return;
    for (let step = 1; step <= pages.length; step++) {
      const i = (hooks.selected() + step) % pages.length;
      if (warning(i)) { editor = undefined; hooks.select(i); break; }
    }
  };

  function drawSeam() {
    const i = pair(), above = pages[i], below = pages[i + 1];
    const a = scanBounds(above, regionFor(above)), b = scanBounds(below, regionFor(below));
    const override = rowsAt(i);
    slider.max = String(Math.min(a.height, b.height) - 1);
    slider.value = String(override ?? checks[i + 1].overlap);
    const rows = Number(slider.value);
    find('pair').textContent = `${bi('Ảnh', 'Images')} ${i + 1} → ${i + 2}`;
    find('overlap-value').textContent = `${rows} px · ${override === undefined ? bi('ước tính', 'estimate') : bi('thủ công', 'manual')}`;
    // Clip raw <img> elements to the same midpoint split used by assembleScans.
    // Percent translations stay correct as the dialog resizes, without canvas copies.
    for (const [index, page] of [above, below].entries()) {
      const bounds = index ? b : a;
      const img = find<HTMLImageElement>(index ? 'below' : 'above');
      if (img.src !== page.url) img.src = page.url;
      if (!img.style || !img.parentElement) continue;
      const cut = index ? -(bounds.y + Math.ceil(rows / 2)) : page.height - bounds.y - bounds.height + Math.floor(rows / 2);
      img.parentElement.style.aspectRatio = `${bounds.width} / ${Math.ceil(bounds.height / 2)}`;
      img.parentElement.style.maxHeight = '18dvh';
      img.style.width = `${100 * page.width / bounds.width}%`;
      img.style.left = `${-100 * bounds.x / bounds.width}%`;
      img.style[index ? 'top' : 'bottom'] = '0';
      img.style.transform = `translateY(${100 * cut / page.height}%)`;
    }
  }
  function editRows(value?: number) {
    if (!inReview() || editor !== 'seam') return;
    const i = pair(), before = rowsAt(i);
    if (value === undefined) manual.delete(pages[i]);
    else manual.set(pages[i], { next: pages[i + 1], rows: Math.max(0, Math.min(Number(slider.max), Math.round(value))) });
    if (before === undefined || value === undefined) { badges(); syncCrop(); labelSeam(); }
    drawSeam();
  }
  slider.oninput = () => editRows(Number(slider.value));
  button('seam-zero').onclick = () => editRows(0);
  button('seam-reset').onclick = () => editRows();
  seam.onpointerdown = event => {
    if (event.button !== 0 || editor !== 'seam' || drag) return;
    const width = seam.getBoundingClientRect().width;
    if (!width) return;
    drag = { id: event.pointerId, y: event.clientY, rows: Number(slider.value), scale: scanBounds(pages[pair()], regionFor(pages[pair()])).width / width };
    seam.setPointerCapture?.(event.pointerId);
  };
  seam.onpointermove = event => {
    if (drag?.id === event.pointerId) editRows(drag.rows + (drag.y - event.clientY) * drag.scale);
  };
  seam.onpointerup = seam.onpointercancel = seam.onlostpointercapture = () => { drag = undefined; };

  function labelSeam() {
    const i = pair();
    button('seam').textContent = `${bi('Mối ghép', 'Seam')} ${i + 1}–${i + 2}${rowsAt(i) !== undefined ? ' ✓' : ''}`;
  }
  function selection() {
    drag = start = undefined;
    const i = pair(), current = pages[hooks.selected()];
    const available = inReview() && mode.value !== 'page' && !!pages[i + 1];
    const canJoin = available && scanBounds(pages[i], regionFor(pages[i])).width === scanBounds(pages[i + 1], regionFor(pages[i + 1])).width;
    if (!inReview() || (editor === 'seam' && !canJoin)) editor = undefined;
    button('seam').hidden = !available;
    button('seam').disabled = !canJoin;
    labelSeam();
    if (available && !canJoin) button('seam').textContent += bi(' · khác chiều rộng', ' · different widths');
    button('seam').setAttribute('aria-expanded', String(editor === 'seam'));
    button('region').setAttribute('aria-expanded', String(editor === 'region'));
    showResult(current);
    const editing = videoEditor();
    dialog.dataset.videoCrop = editing ? 'editing' : video && inReview() ? 'review' : '';
    find('crop-head').hidden = !editing;
    button('crop-prev').disabled = hooks.selected() <= 0;
    button('crop-next').disabled = hooks.selected() >= pages.length - 1;
    find('crop-index').textContent = editing ? `${hooks.selected() + 1}/${pages.length}` : '';
    find('crop-field').hidden = !!video;
    find('region-tip').hidden = editing;
    find('video-crop-tip').hidden = !editing;
    if (editing) {
      find('video-crop-tip').textContent = (video?.individual ? bi('Tự căn từng trang. ', 'Auto-fit each page. ') : '') +
        bi('Kéo để đặt khung chung cho cả chương. Chọn Toàn khung để lấy lại ảnh gốc.',
          'Drag to set one crop for the chapter. Choose Full frame to restore the originals.') +
        (manual.size ? bi(' Đổi khung sẽ đặt lại mối ghép.', ' Changing the crop resets manual seams.') : '');
    }
    button('region-auto').hidden = !editing || !pages.some(page => page.comic);
    button('region-done').hidden = !inReview() || editor !== 'region';
    button('region').textContent = bi('Cắt ảnh', 'Crop images') + (regionFor() ? ' ✓' : '');
    find('preview').hidden = inReview() && editor !== 'region';
    find('region-panel').hidden = !(active() || editor === 'region' || (idle() && region));
    find('seam-panel').hidden = editor !== 'seam';
    if (editor === 'seam') drawSeam();
    else { find('above').removeAttribute('src'); find('below').removeAttribute('src'); }
    if (inReview()) {
      preview.hidden = editor !== 'region';
      if (preview.hidden) preview.removeAttribute('src');
      else if (preview.src !== current.url) preview.src = current.url;
      find('placeholder').hidden = true;
      showWarning();
    }
    drawRegion();
    syncCrop();
  }
  for (const name of ['region', 'seam'] as const) button(name).onclick = () => {
    if (!inReview()) return;
    editor = editor === name ? undefined : name;
    selection();
    if (editor) {
      if (videoEditor()) find('content').scrollTop = 0;
      else {
        find(editor === 'region' ? 'preview' : 'seam-panel').scrollIntoView?.({ block: 'center' });
        if (!window.matchMedia?.('(pointer: coarse)').matches) {
          (editor === 'region' ? input('box-left') : slider).focus({ preventScroll: true });
        }
      }
    }
  };

  function listProfiles() {
    find('profile-list').replaceChildren(...readProfiles().map(p => {
      const option = document.createElement('option'); option.value = p.name; return option;
    }));
  }
  profile.oninput = () => { profileStatus.textContent = ''; };
  for (const action of ['load', 'save', 'delete']) button(`profile-${action}`).onclick = () => {
    if (!idle() && !inReview() && !active()) return;
    if (!loadedReaderCore()) {
      profileStatus.textContent = bi('Lõi xử lý chưa sẵn sàng.', 'The processing core is not ready.');
      return;
    }
    const name = profileName(profile.value);
    if (!name) { profileStatus.textContent = bi('Nhập tên hoặc tên miền, không dán URL.', 'Enter a name or hostname, not a URL.'); return; }
    const all = readProfiles(), saved = all.find(p => p.name.toLowerCase() === name.toLowerCase());
    if (!saved && action !== 'save') { profileStatus.textContent = bi('Không tìm thấy hồ sơ.', 'No matching profile.'); return; }
    if (action === 'load') {
      if (!idle() || !saved) return;
      mode.value = saved.mode; lang.value = saved.lang; hd.checked = saved.hd; crop.checked = saved.crop;
      if (mode.value === 'scroll') input('total').value = '';
      setRegion(saved.region);
      profileStatus.textContent = bi('Đã áp dụng.', 'Profile applied.');
      return;
    }
    const next = all.filter(p => p !== saved);
    if (action === 'save') next.push({ name, mode: mode.value as ScanMode, lang: lang.value, hd: hd.checked, crop: crop.checked !== false, region: regionFor() });
    if (!writeProfiles(next)) { profileStatus.textContent = bi('Không thể lưu. Kiểm tra bộ nhớ hoặc giới hạn 32 hồ sơ.', 'Cannot save. Check local storage or the 32-profile limit.'); return; }
    listProfiles();
    profileStatus.textContent = action === 'save' ? bi('Đã lưu trên máy.', 'Saved locally.') : bi('Đã xóa hồ sơ.', 'Profile deleted.');
  };
  button('zoom').onclick = () => {
    if (!idle()) return;
    hd.checked = true; mode.value = 'scroll'; input('total').value = '';
    hooks.refresh();
  };

  function render() {
    start = drag = undefined;
    for (const el of dialog.querySelectorAll?.<HTMLElement>('[data-scan-en]') || []) {
      el.dataset.scanVi ??= el.textContent || '';
      el.textContent = bi(el.dataset.scanVi, el.dataset.scanEn || '');
    }
    find('zoom-row').hidden = !idle() && !(active() && mode.value === 'scroll');
    button('zoom').hidden = !idle();
    button('profile-load').disabled = !idle();
    find('profiles').hidden = !idle() && !active() && !inReview();
    if (idle() && loadedReaderCore()) listProfiles();
    find('issue').hidden = true;
    if (inReview()) {
      for (const [page, edit] of manual) {
        const i = pages.indexOf(page);
        if (i < 0 || pages[i + 1] !== edit.next) manual.delete(page);
      }
      checks = reviewScans(pages, mode.value as ScanMode, region, video?.individual);
      badges();
    }
    selection();
  }
  function reset() {
    start = drag = region = editor = video = undefined;
    result.hidden = true;
    resultImg.removeAttribute('src');
    find<HTMLDetailsElement>('region-details').open = true;
    manual.clear(); checks = [];
    profile.value = ''; profileStatus.textContent = '';
    find<HTMLDetailsElement>('profiles').open = false;
    find('above').removeAttribute('src'); find('below').removeAttribute('src');
  }
  function beginVideo() {
    // Profiles and manual adjustments apply one box; automatic detection follows each source frame.
    video = { individual: !region && crop.checked, next: nextPageSide() };
    editor = undefined;
    find<HTMLDetailsElement>('region-details').open = false;
  }
  return { render, reset, selection, region: () => region, regionFor, beginVideo, isVideo: () => !!video,
    preview: (page: Frame) => { if (!start) drawRegion(region, page); },
    edits: () => ({ region, individual: video?.individual, overlaps: pages.map((_, i) => rowsAt(i)) }) };
}
