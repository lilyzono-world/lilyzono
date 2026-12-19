import { getAppMode, isStudioReading, setAppMode } from './app-mode.js';
import { lesson, local, topics, type Topic } from './guide-lessons.js';
import { onUiLanguageChange, t } from './i18n.js';
import { maybeById } from './types/dom.js';

const SEEN = 'lilyzono.guide.seen';
const ORIGINAL = 'まだ間に合う！';
const sampleText = () => local('Vẫn còn kịp!', 'Still in time!');
const sampleTitle = () => local('Chuyến tàu cuối', 'The Last Train');
const hasSeen = () => {
  try { return localStorage.getItem(SEEN) === '1'; }
  catch { return true; } // Do not repeatedly interrupt visitors who deny storage.
};

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  el.className = className;
  el.append(...children);
  return el;
}
const box = (name: string, ...children: (Node | string)[]) => element('div', name, ...children);
const label = (text: string, name = '') => element('span', name, text);
function button(name: string, onClick: () => void, ...children: (Node | string)[]): HTMLButtonElement {
  const el = element('button', name, ...children);
  el.type = 'button';
  el.addEventListener('click', onClick);
  return el;
}
function illustration(className: string): HTMLImageElement {
  const img = element('img', className);
  img.alt = '';
  img.src = './assets/guide-train.svg';
  return img;
}
const paths = {
  read: 'M12 6Q7 2 2 5v15q5-3 10 0 5-3 10 0V5q-5-3-10 1v14M6 9h2m-2 4h2m8-4h2m-2 4h2',
  studio: 'm4 16 12-12a2.8 2.8 0 0 1 4 4L8 20l-5 1zM13 7l4 4m-5 10h9',
  find: 'M3 4h4v16H3zM10 4v16M3 9h4m6-4 4-1 4 15-4 1z',
  skip: 'm4 5 8 7-8 7zm9 0 8 7-8 7z',
  next: 'm9 5 7 7-7 7',
  close: 'm6 6 12 12M18 6 6 18',
};
function icon(kind: keyof typeof paths): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', paths[kind]);
  svg.append(path);
  return svg;
}

/** Keep the practice area isolated. Only the explicit final CTA can focus a real tool. */
function launch(topic: Topic): void {
  const studio = topic === 'studio';
  if (studio ? getAppMode() !== 'edit' || isStudioReading() : getAppMode() === 'edit') setAppMode(studio ? 'edit' : 'read', { track: true });
  if (!studio) maybeById(topic === 'read' ? 'home-tab-local' : 'home-tab-library')?.click();
  const id = studio ? 'welcome-sample-btn' : topic === 'read' ? 'reader-open-files' : 'official-library-filter';
  const control = maybeById(id);
  if (!control?.getClientRects().length) return;
  control.scrollIntoView({ block: 'center', behavior: 'instant' });
  control.focus({ preventScroll: true });
  control.classList.add('guide-spotlight');
  const clear = () => control.classList.remove('guide-spotlight');
  control.addEventListener('blur', clear, { once: true });
  control.addEventListener('click', clear, { once: true });
}

export function setupOnboarding(): void {
  const trigger = maybeById<HTMLButtonElement>('open-guide');
  if (!trigger) return;
  const dialog = element('dialog', '');
  if (typeof dialog.showModal !== 'function') { trigger.hidden = true; return; }
  dialog.id = 'quick-guide';
  dialog.setAttribute('aria-labelledby', 'guide-heading');
  const title = element('strong', 'guide-title');
  const skip = button('guide-skip', dismiss);
  skip.id = 'guide-skip';
  skip.autofocus = true;
  const scroll = box('guide-scroll');
  const footer = element('footer', 'guide-row');
  dialog.append(element('header', 'guide-row', title, skip), scroll, footer);
  document.body.append(dialog);

  let topic: Topic | undefined;
  let step = 0;
  let text = '';
  let showOriginal = false;
  const completed = new Set<Topic>();
  function dismiss(): void {
    dialog.close();
    scroll.replaceChildren();
    footer.replaceChildren();
    text = '';
  }
  function menu(): void {
    topic = undefined;
    text = '';
    render();
  }
  function start(id: Topic): void {
    topic = id;
    text = sampleText();
    step = 0;
    showOriginal = false;
    render();
  }
  function next(): void {
    step++;
    render();
  }
  function heading(text: string): HTMLElement {
    const h = element('h2', '', text);
    h.id = 'guide-heading';
    h.tabIndex = -1;
    return h;
  }
  function welcome(): void {
    const hero = box('guide-hero', illustration('guide-panorama'), box('guide-welcome',
      heading(local('Chào bạn đến với Lilyzono!', 'Welcome to Lilyzono!')),
      element('p', '', local('Thử ngay với một trang truyện mẫu. Không cần chuẩn bị tệp.', 'Try a sample comic. No files needed.'))));
    const list = box('guide-choices', element('h3', '', local('Bạn muốn làm gì?', 'What would you like to do?')));
    for (const id of topics) {
      const item = lesson(id);
      const checked = completed.has(id);
      const choice = button('guide-choice', () => start(id), box('guide-icon', icon(id)),
        box('guide-copy', element('strong', '', item.name), label(item.description)),
        label(checked ? local('✓ Đã thử', '✓ Done') : `${item.steps.length} ${local('bước', 'steps')}`, checked ? 'guide-done' : 'guide-count'), icon('next'));
      choice.dataset.topic = id;
      list.append(choice);
    }
    scroll.replaceChildren(hero, list);
    footer.replaceChildren(label(local('Mở lại bất cứ lúc nào bằng nút Hướng dẫn hoặc Trợ giúp → Hướng dẫn trong Studio.',
      'Reopen anytime with Quick guide or Help → Quick guide in Studio.')));
  }

  function practice(id: Topic, done: boolean, tip: HTMLElement, advance: HTMLButtonElement): HTMLElement {
    const target = (name: string) => button('guide-target', next, name);
    const help = (name: string, hint: string) => button('guide-alt', () => { tip.textContent = hint; }, name);
    const actions = (...items: HTMLElement[]) => box('guide-actions', ...items);
    const panel = box('guide-sample');
    const body = box('guide-body');
    const studio = id === 'studio';
    const read = id === 'read';
    const edit = t('nav.edit', 'Chỉnh sửa');
    panel.append(box('guide-minihead', element('strong', '', local('Truyện mẫu', 'Practice')),
      label(t('nav.read', 'Đọc'), !studio || step === 0 ? 'guide-selected' : ''),
      studio && step === 0 ? target(edit) : label(edit, studio ? 'guide-selected' : '')));
    if (step === 0 || (read && step <= 2) || id === 'find') {
      const selected = id === 'find' && step > 0 ? 1 : 0;
      const highlight = step === 0 && !studio ? (read ? 0 : 1) : -1;
      const tabs = [t('home.tabLocal', 'Mở từ máy'), t('home.tabLibrary', 'Tủ truyện')];
      panel.append(box('guide-tabs', ...tabs.map((name, i) => i === highlight ? target(name) : label(name, i === selected ? 'guide-selected' : ''))));
    }
    panel.append(body);
    const book = (info: string, select = false) => {
      const parts = [illustration('guide-cover'), box('guide-copy', element('strong', '', sampleTitle()), label(info))];
      return select ? button('guide-book guide-target', next, ...parts, icon('next')) : box('guide-book', ...parts);
    };
    const bubble = label('', 'guide-bubble');
    const setBubble = (value: string) => {
      bubble.textContent = value;
      bubble.lang = value === ORIGINAL ? 'ja' : document.documentElement.lang;
      bubble.classList.toggle('long', value.length > 17);
    };
    const page = box('guide-art', illustration('guide-panorama'), bubble);
    if (step === 0) {
      body.append(box('guide-banner', illustration('guide-panorama'), element('strong', '', sampleTitle())));
    } else if (read) {
      if (step === 1) body.append(box('guide-drop', icon('read'), element('strong', '', local('Thả CBZ / ZIP hoặc thư mục', 'Drop a CBZ, ZIP or folder')),
        actions(target(t('local.openFiles', 'Chọn tệp')), help(t('local.openFolder', 'Chọn thư mục'),
          local('Chọn thư mục dùng cho ảnh rời. Để thử CBZ mẫu, bấm Chọn tệp.', 'Folder is for loose images. Choose Files for the sample CBZ.')))));
      else if (step === 2) body.append(book(local('Chương 1 · Nhật → Việt', 'Chapter 1 · Japanese → English')),
        actions(help(t('local.translateBtn', 'Dịch & đọc'), local('Để chỉ dịch một trang, hãy chọn Đọc gốc trước.', 'For a single page, start with Original.')), target(t('local.readOrigBtn', 'Đọc gốc'))));
      else if (!done) {
        setBubble(ORIGINAL);
        body.append(actions(label(local('Chương 1 · 1/1', 'Chapter 1 · 1/1')), target(local('Dịch trang 1', 'Translate page 1'))), page);
      } else {
        setBubble(showOriginal ? ORIGINAL : text);
        const caption = () => showOriginal ? t('dyn.reader.versionTranslated', 'Xem bản dịch') : t('dyn.reader.versionOriginal', 'Xem bản gốc');
        const compare = button('guide-alt', () => {
          showOriginal = !showOriginal;
          setBubble(showOriginal ? ORIGINAL : text);
          compare.textContent = caption();
        }, caption());
        compare.id = 'guide-compare';
        body.append(page, compare);
      }
    } else if (studio) {
      setBubble(text);
      if (step === 1) body.append(box('guide-drop', icon('studio'), element('strong', '', local('Thả ảnh hoặc gói truyện', 'Drop images or a comic archive')),
        actions(target(t('studio.openSample', 'Mở trang mẫu')))));
      else if (step === 2) body.append(actions(label(local('Lớp', 'Layers')), target(t('studio.tabDialogue', 'Lời thoại'))), page);
      else if (step === 3) {
        const field = element('input', '');
        field.id = 'guide-dialogue';
        field.maxLength = 24;
        field.value = text;
        field.autocomplete = 'off';
        const update = () => {
          text = field.value;
          setBubble(text);
          advance.disabled = !text.trim();
          count.textContent = `${text.length}/24`;
        };
        const count = label('');
        field.addEventListener('input', update);
        const reset = button('guide-link', () => { field.value = sampleText(); update(); field.focus(); }, local('Đặt lại', 'Reset'));
        update();
        body.append(page, box('guide-editor', element('label', '', local('Bản dịch', 'Translation'), field), actions(count, reset)));
      } else if (done) body.append(page, label(`${sampleTitle()}.lzp · ${local('Minh họa', 'Example')}`));
      else body.append(page, actions(help('PNG ZIP', local('Ảnh phẳng để chia sẻ. Chọn Lưu LZP để chỉnh tiếp.', 'Rendered pages for sharing. Choose Save LZP to keep editing.')),
        help('PSD ZIP', local('Các lớp cho Photoshop. Chọn Lưu LZP để mở lại trong Studio.', 'Layers for Photoshop. Choose Save LZP to reopen in Studio.')), target(t('studio.saveLzp', 'Lưu LZP'))));
    } else if (step === 1) body.append(book(local('Chương 1 · Đang đọc', 'Chapter 1 · Reading')), target(local('☆ Yêu thích', '☆ Favorite')));
    else if (step === 2) body.append(actions(target(local('Yêu thích', 'Favorites'))), book(local('★ Đã lưu', '★ Saved')));
    else body.append(book(local('★ Chương 1', '★ Chapter 1')), ...(done ? [] : [target(t('home.continueBtn', 'Đọc tiếp'))]));
    if (!done) panel.append(tip);
    return panel;
  }

  function render(): void {
    title.textContent = local('Hướng dẫn nhanh', 'Quick guide');
    const done = topic !== undefined && step === lesson(topic).steps.length;
    skip.replaceChildren(done ? local('Đóng', 'Close') : local('Bỏ qua', 'Skip'), icon(done ? 'close' : 'skip'));
    if (!topic) welcome();
    else {
      const id = topic;
      const current = lesson(id);
      const [name, description, note] = done ? current.result : current.steps[step];
      const position = done ? local('✓ Xong', '✓ Done') : `${local('Bước', 'Step')} ${step + 1}/${current.steps.length}`;
      const progress = box('guide-progress', ...current.steps.map((_, n) => label('', n <= step ? 'active' : '')));
      const tip = element('p', 'guide-tip', note ?? '');
      tip.setAttribute('role', 'status');
      const advance = button('guide-primary', next, local('Tiếp theo', 'Next'), icon('next'));
      scroll.replaceChildren(box('guide-lesson', box('guide-row', button('guide-link', menu, '‹ ' + current.name), label(position)),
        progress, heading(name), element('p', '', description), practice(id, done, tip, advance)));
      if (done) {
        completed.add(id);
        footer.replaceChildren(button('guide-link', menu, local('Hướng dẫn khác', 'More guides')),
          button('guide-primary', () => { dismiss(); launch(id); }, current.launch, icon('next')));
      } else {
        footer.replaceChildren(button('guide-link', () => { if (!step) menu(); else { step--; render(); } }, local('← Quay lại', '← Back')), advance);
      }
    }
    scroll.scrollTop = 0;
    if (dialog.open) dialog.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true });
  }
  function open(): void {
    if (!dialog.open) {
      if (document.querySelector('dialog[open]')) return;
      menu();
      dialog.showModal();
      // Count the first successful display, even if the tab closes before Skip.
      try { localStorage.setItem(SEEN, '1'); } catch { /* Manual access still works. */ }
    }
    // A deliberate guide link opens once; refreshing it should return to the app.
    if (location.hash === '#guide') history.replaceState(history.state, '', location.pathname + location.search);
  }
  trigger.addEventListener('click', open);
  dialog.addEventListener('cancel', event => { event.preventDefault(); dismiss(); });
  dialog.addEventListener('keydown', event => {
    event.stopPropagation();
    if (!event.ctrlKey && !event.metaKey && !event.altKey && event.key.toLowerCase() === 'o') {
      dialog.querySelector<HTMLButtonElement>('#guide-compare')?.click();
    }
  });
  dialog.addEventListener('paste', event => event.stopPropagation());
  for (const type of ['dragover', 'drop']) dialog.addEventListener(type, event => {
    event.stopPropagation();
    event.preventDefault();
  });
  onUiLanguageChange(() => { if (dialog.open) render(); });
  window.addEventListener('hashchange', () => {
    if (location.hash === '#guide') open();
    else if (dialog.open) dismiss();
  });
  // Never interrupt direct links to a series, Reader or Studio.
  if (location.hash === '#guide' || (!location.hash && getAppMode() === 'read' && !hasSeen())) open();
}
