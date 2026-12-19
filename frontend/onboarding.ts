import { getAppMode, isStudioReading, setAppMode } from './app-mode.js';
import { onStudioProcessingChange } from './editor/form.js';
import { editorState } from './editor/state.js';
import { getWorkbenchSelection } from './editor/workbench.js';
import { getUiLanguage, onUiLanguageChange } from './i18n.js';
import { maybeById } from './types/dom.js';

const SEEN = 'lilyzono.guide.seen';
const PAGE = './assets/guide-page.webp';
const local = (vi: string, en: string): string => getUiLanguage() === 'en' ? en : vi;
const hasSeen = (): boolean => {
  try { return localStorage.getItem(SEEN) === '1'; }
  catch { return true; } // Do not repeatedly interrupt visitors who deny storage.
};

const shown = (el: Element | null | undefined): HTMLElement | undefined =>
  el instanceof HTMLElement && el.getClientRects().length ? el : undefined;
const pick = (...selectors: string[]): HTMLElement | undefined => {
  for (const selector of selectors) for (const el of document.querySelectorAll(selector)) if (shown(el)) return el as HTMLElement;
  return undefined;
};
/** A command that has no button on screen in this layout: its entry in the menu bar, or the menu holding it. */
function menuCommand(name: string): HTMLElement | undefined {
  for (const menu of document.querySelectorAll<HTMLDetailsElement>('#desk-menus details')) {
    const entry = [...menu.querySelectorAll('button')].find(button => button.textContent === name);
    if (entry) return menu.open ? shown(entry) : shown(menu.querySelector('summary'));
  }
  return undefined;
}

const OPEN_PAGE = '.canvas-results:not([hidden]) .qwen-page:not([hidden])';
const SAVE = '.canvas-export [data-format="lzp"]';
const fields = (): HTMLTextAreaElement[] => [...document.querySelectorAll<HTMLTextAreaElement>('#dock-edit-panel .dialogue-translation')];
const emptyField = (): HTMLTextAreaElement | undefined => fields().find(field => !field.value.trim());

/** The lines of the practice page, found by a character the scan reads in each. */
function suggestion(field: HTMLTextAreaElement): string {
  const all = [...document.querySelectorAll<HTMLTextAreaElement>('#dock-edit-panel .dialogue-source')];
  const source = all[fields().indexOf(field)]?.value ?? '';
  if (/[終電間]/.test(source)) return local('Chuyến cuối. Vẫn còn kịp.', 'Last train. Still in time.');
  if (source.includes('来')) return local('Đến rồi.', 'It’s here.');
  if (source.includes('行')) return local('Mình đi thôi.', 'Let’s go.');
  return local('Thử nhé!', 'Try it!');
}

interface Step {
  title(): string;
  text(): string;
  target(): HTMLElement | undefined;
  /** A command that runs on the page: the step ends when its processing ends without an error. */
  runs?: string;
  /** Checked while the step is open, for steps that end as soon as the app shows the result. */
  done?(): boolean;
  /** Does the step for the user. Without it the step can only be passed over. */
  help?(): void;
}

const press = (id: string) => (): void => maybeById(id)?.click();

const steps: Step[] = [
  {
    title: () => local('Quét thoại', 'Detect the dialogue'),
    text: () => local('Bấm Quét thoại. App tìm các bóng thoại trên trang và đọc chữ Nhật trong đó. Lần đầu lâu hơn những lần sau.',
      'Choose Detect dialogue. The app finds the balloons on the page and reads the Japanese in them. The first run takes longer.'),
    target: () => pick('#detect-submit-btn') ?? menuCommand(local('Quét thoại', 'Detect dialogue')),
    runs: 'detect-submit-btn',
    help: press('detect-submit-btn'),
  },
  {
    title: () => local('Xóa chữ gốc', 'Remove the original text'),
    text: () => local('Bấm Xóa chữ để bỏ chữ Nhật khỏi tranh.', 'Choose Clean text to take the Japanese off the artwork.'),
    target: () => pick('#clean-submit-btn'),
    runs: 'clean-submit-btn',
    help: press('clean-submit-btn'),
  },
  {
    title: () => local('Gõ bản dịch', 'Type the translation'),
    text: () => {
      const field = emptyField();
      if (!field) return local('Đã đủ lời thoại.', 'Every line is filled in.');
      if (!shown(field)) return local('Mở bảng Lời thoại để thấy chữ gốc và ô bản dịch của từng bóng.', 'Open Dialogue to see the original text and a translation box for each balloon.');
      return local(`Gõ “${suggestion(field)}” vào ô Bản dịch đang được khoanh, hoặc gõ câu của bạn.`,
        `Type “${suggestion(field)}” in the ringed Translation box, or your own line.`);
    },
    target: () => {
      const field = emptyField() ?? fields().at(-1);
      return shown(field) ?? pick('#dock-edit:not([aria-selected="true"])', '#canvas-open-dialogue');
    },
    // Wait for a pause, so that the last line is not cut short.
    done: () => fields().length > 0 && !emptyField() && Date.now() - typedAt > 1500,
    help: () => {
      for (const field of fields()) {
        if (field.value.trim()) continue;
        field.value = suggestion(field);
        for (const type of ['input', 'change']) field.dispatchEvent(new Event(type, { bubbles: true }));
      }
      typedAt = 0;
    },
  },
  {
    title: () => local('Dàn chữ', 'Letter the page'),
    text: () => local('Bấm Dàn chữ. App chọn cỡ chữ và ngắt dòng cho vừa từng bóng.', 'Choose Typeset. The app picks the size and breaks the lines to fit each balloon.'),
    target: () => pick('#submit-btn'),
    runs: 'submit-btn',
    help: press('submit-btn'),
  },
  {
    title: () => local('Dời khung chữ', 'Move a text box'),
    text: () => local('Bấm vào một câu trên tranh rồi kéo, chữ đi theo khung. Thanh bên dưới đổi phông, cỡ và màu.',
      'Select a line on the page and drag it: the text follows its box. The bar below changes the font, size and color.'),
    target: () => pick(...['.lettering-outline', '.lettering-guide.is-selected', '.lettering-guide'].map(box => `${OPEN_PAGE} ${box}`)),
    done: () => dragged,
  },
  {
    title: () => local('Lưu dự án', 'Save the project'),
    text: () => local('Lưu LZP giữ cả tranh và lời thoại để lần sau sửa tiếp. Đây chỉ là trang tập, bạn có thể bỏ qua bước này.',
      'An LZP project keeps the artwork and the dialogue for later editing. This is only a practice page, so you can skip this step.'),
    target: () => pick(SAVE) ?? menuCommand(local('Lưu dự án LZP', 'Save LZP project')),
    done: () => saved,
  },
  {
    title: () => local('Xem thành quả', 'See the result'),
    text: () => local('Bấm Đọc để xem trang không còn bảng công cụ. Bấm Chỉnh sửa hoặc Esc để quay lại.',
      'Choose Read to see the page without the tools. Choose Edit or press Esc to come back.'),
    target: () => pick('#mode-read-tab'),
    done: isStudioReading,
    help: press('mode-read-tab'),
  },
];

let typedAt = 0;
let dragged = false;
let saved = false;

function button(className: string, text: string, onClick: () => void): HTMLButtonElement {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = className;
  el.textContent = text;
  el.addEventListener('click', onClick);
  return el;
}

/** Practice on the real Studio: a card names one action, a ring marks its control, and doing it moves on. */
export function setupOnboarding(openFiles: (files: File[]) => void): void {
  const trigger = maybeById<HTMLButtonElement>('open-guide');
  if (!trigger) return;
  const card = document.createElement('section');
  card.id = 'quick-guide';
  card.hidden = true;
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-labelledby', 'guide-heading');
  const count = document.createElement('span');
  count.className = 'guide-count';
  const heading = document.createElement('h2');
  heading.id = 'guide-heading';
  heading.tabIndex = -1;
  const text = document.createElement('p');
  text.setAttribute('role', 'status');
  const actions = document.createElement('div');
  actions.className = 'guide-actions';
  const close = button('guide-close', '×', dismiss);
  card.append(count, close, heading, text, actions);
  const ring = document.createElement('div');
  ring.id = 'guide-ring';
  ring.hidden = true;
  document.body.append(ring, card);

  let stage: 'intro' | 'draft' | 'done' | number = 'intro';
  let page: File | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let ran = false;
  let note = '';
  let lastTarget: HTMLElement | undefined;

  const pageIndex = (): number => page ? editorState.files.indexOf(page) : -1;
  const thumbnail = (): HTMLButtonElement | undefined =>
    document.querySelectorAll<HTMLButtonElement>('#file-list .page-select')[pageIndex()];
  const offPage = (): boolean => {
    const selection = getWorkbenchSelection();
    return selection?.files[selection.index] !== page;
  };
  const draftWaiting = (): boolean => maybeById('draft-recovery-banner')?.hidden === false;

  function dismiss(): void {
    const inside = card.contains(document.activeElement);
    clearInterval(timer);
    timer = undefined;
    card.hidden = ring.hidden = true;
    if (inside) trigger!.focus({ preventScroll: true });
  }

  function go(next: typeof stage): void {
    stage = next;
    ran = dragged = saved = false;
    typedAt = Date.now();
    note = '';
    lastTarget = undefined;
    render();
    tick();
  }

  function open(): void {
    if (card.hidden) {
      card.hidden = false;
      timer = setInterval(tick, 120);
      go('intro');
      // Count the first display, even if the tab closes before an answer.
      try { localStorage.setItem(SEEN, '1'); } catch { /* Manual access still works. */ }
    }
    heading.focus({ preventScroll: true });
    // A deliberate guide link opens once; refreshing it should return to the app.
    if (location.hash === '#guide') history.replaceState(history.state, '', location.pathname + location.search);
  }

  /** The practice page joins the open pages. It never replaces them, nor an unopened draft. */
  async function start(): Promise<void> {
    if (getAppMode() !== 'edit' || isStudioReading()) setAppMode('edit', { track: true });
    if (editorState.processing) {
      note = local('App đang xử lý trang khác. Đợi xong rồi bấm lại.', 'The app is still working on another page. Try again when it finishes.');
      render();
      return;
    }
    if (draftWaiting()) { go('draft'); return; }
    if (pageIndex() < 0) {
      try {
        const response = await fetch(PAGE, { mode: 'same-origin', redirect: 'error' });
        if (!response.ok) throw new Error();
        page = new File([await response.blob()], local('trang-tap.webp', 'practice-page.webp'), { type: 'image/webp' });
      } catch {
        note = local('Không mở được trang tập. Hãy thử lại.', 'The practice page could not be opened. Please try again.');
        render();
        return;
      }
      if (card.hidden) return;
      openFiles([page]);
      // Studio says why in its status bar, for example when 50 pages are open.
      if (pageIndex() < 0) { dismiss(); return; }
    }
    thumbnail()?.click();
    // Only the practice page is processed, not the chapter it was added to.
    const allPages = maybeById('process-all-pages');
    if (allPages?.getAttribute('aria-pressed') === 'true') allPages.click();
    go(0);
  }

  function removePage(): void {
    const index = pageIndex();
    const row = thumbnail()?.parentElement;
    dismiss();
    setAppMode('edit');
    if (index < 0) return;
    // Removing every page also clears the saved draft, which would otherwise offer the practice page again.
    if (editorState.files.length === 1) maybeById('confirm-clear-pages')?.click();
    else {
      row?.querySelector<HTMLButtonElement>('.page-close')?.click();
      maybeById('confirm-close-page')?.click();
    }
  }

  function render(): void {
    close.setAttribute('aria-label', local('Đóng hướng dẫn', 'Close the guide'));
    const primary = (label: string, run: () => void) => button('btn btn-primary', label, run);
    const second = (label: string, run: () => void) => button('btn btn-ghost', label, run);
    const step = typeof stage === 'number' ? steps[stage] : undefined;
    count.textContent = step ? `${local('Bước', 'Step')} ${Number(stage) + 1}/${steps.length}` : local('Hướng dẫn', 'Quick guide');
    const keepFocus = actions.contains(document.activeElement);
    if (step) {
      heading.textContent = step.title();
      const next = () => Number(stage) + 1 < steps.length ? go(Number(stage) + 1) : go('done');
      actions.replaceChildren(step.help
        ? second(local('Làm giúp tôi', 'Do it for me'), () => { if (!editorState.processing) { if (offPage()) thumbnail()?.click(); step.help!(); } })
        : second(local('Bỏ qua bước này', 'Skip this step'), next));
    } else if (stage === 'draft') {
      heading.textContent = local('Bạn có bản nháp chưa mở', 'You have an unopened draft');
      text.textContent = local('Chọn Khôi phục để giữ nó, hoặc Bỏ. Sau đó phần thực hành sẽ bắt đầu.', 'Restore it to keep it, or discard it. Practice starts after that.');
      actions.replaceChildren();
    } else if (stage === 'done') {
      heading.textContent = local('Bạn vừa làm xong một trang', 'You finished a page');
      text.textContent = local('Muốn app tự dịch thay vì gõ tay, hãy lắp API Key rồi bấm Dịch và dàn chữ.',
        'To have the app translate instead of typing, add an API key, then choose Translate & Typeset.');
      actions.replaceChildren(primary(local('Lắp API Key', 'Add an API key'), () => {
        dismiss();
        setAppMode('edit');
        maybeById('dock-settings')?.click();
      }), second(local('Bỏ trang tập', 'Remove the practice page'), removePage));
    } else {
      heading.textContent = local('Thực hành ngay trong app', 'Practice in the app');
      text.textContent = note || local('Làm thử một trang truyện từ chữ Nhật đến bản dịch. App thêm một trang tập, các trang đang mở vẫn giữ nguyên.',
        'Take one page from Japanese to a finished translation. The app adds a practice page and leaves your open pages as they are.');
      actions.replaceChildren(primary(local('Bắt đầu', 'Start'), () => void start()), second(local('Để sau', 'Later'), dismiss));
    }
    if (keepFocus) heading.focus({ preventScroll: true });
  }

  function place(target: HTMLElement | undefined): void {
    const gap = 14;
    const { offsetWidth: w, offsetHeight: h } = card;
    const width = document.documentElement.clientWidth;
    const height = window.innerHeight;
    const r = target?.getBoundingClientRect();
    ring.hidden = !r;
    let left = width - w - gap;
    let top = height - h - gap;
    if (r) {
      Object.assign(ring.style, { left: `${r.left - 4}px`, top: `${r.top - 4}px`, width: `${r.width + 8}px`, height: `${r.height + 8}px` });
      const centered = r.left + r.width / 2 - w / 2;
      const beside = target!.closest('.inspector') && r.left - gap - w >= 0;
      if (!beside && r.bottom + gap + h <= height) [left, top] = [centered, r.bottom + gap];
      else if (r.left - gap - w >= 0) [left, top] = [r.left - gap - w, r.top];
      else if (r.right + gap + w <= width) [left, top] = [r.right + gap, r.top];
      else if (r.top - gap - h >= 0) [left, top] = [centered, r.top - gap - h];
    }
    card.style.left = `${Math.max(8, Math.min(left, width - w - 8))}px`;
    card.style.top = `${Math.max(8, Math.min(top, height - h - 8))}px`;
  }

  function tick(): void {
    if (card.hidden) return;
    if (stage === 'draft' && !draftWaiting() && !editorState.processing) { void start(); return; }
    const step = typeof stage === 'number' ? steps[stage] : undefined;
    // The practice page was closed: nothing is left to practice on.
    if (step && pageIndex() < 0) { dismiss(); return; }
    if (step?.done?.()) { go(Number(stage) + 1 < steps.length ? Number(stage) + 1 : 'done'); return; }
    const working = editorState.processing;
    if (step) {
      const message = working && step.runs ? local('Đang xử lý, đợi một chút…', 'Working, one moment…') : note || step.text();
      if (text.textContent !== message) text.textContent = message;
    }
    let target: HTMLElement | undefined;
    if (stage === 'draft') target = pick('#draft-recovery-banner');
    else if (step && !working) target = offPage() ? shown(thumbnail()) : step.target();
    if (target !== lastTarget) {
      lastTarget = target;
      target?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    }
    place(target);
  }

  onStudioProcessingChange(() => {
    const step = typeof stage === 'number' ? steps[stage] : undefined;
    if (card.hidden || !step?.runs || editorState.processing || !ran) return;
    ran = false;
    const failed = maybeById('status-banner')?.classList.contains('error');
    if (!failed && (stage !== 0 || fields().length)) { go(Number(stage) + 1); return; }
    note = local('Bước này chưa xong. Xem thông báo của app rồi thử lại.', 'This step did not finish. Check the app’s message and try again.');
  });
  document.addEventListener('click', event => {
    const control = event.target instanceof Element ? event.target.closest('button') : null;
    if (typeof stage !== 'number' || !control) return;
    if (control.id && control.id === steps[stage].runs) ran = true;
    if (control.matches(SAVE)) saved = true;
  }, true);
  document.addEventListener('input', event => {
    if (event.target instanceof Element && event.target.matches('.dialogue-translation')) typedAt = Date.now();
  }, true);
  // Number and place of the selected box. The step ends when a drag leaves the same box elsewhere.
  const selectedBox = (): { box: string; place: string } | undefined => {
    const outline = pick(`${OPEN_PAGE} .lettering-outline`);
    return outline && { box: outline.textContent ?? '', place: `${outline.style.left} ${outline.style.top}` };
  };
  let pressed: ReturnType<typeof selectedBox>;
  document.addEventListener('pointerdown', event => {
    pressed = event.target instanceof Element && event.target.closest('.lettering-frame') ? selectedBox() : undefined;
  }, true);
  document.addEventListener('pointerup', () => {
    const before = pressed;
    pressed = undefined;
    if (before) setTimeout(() => {
      const after = selectedBox();
      if (after?.box === before.box && after.place !== before.place) dragged = true;
    }, 50);
  }, true);

  trigger.addEventListener('click', open);
  card.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    dismiss();
  });
  onUiLanguageChange(() => { if (!card.hidden) { render(); tick(); } });
  window.addEventListener('hashchange', () => { if (location.hash === '#guide') open(); });
  // Never interrupt direct links to a series, Reader or Studio.
  if (location.hash === '#guide' || (!location.hash && getAppMode() === 'read' && !hasSeen())) open();
}
