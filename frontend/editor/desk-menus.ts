import { getUiLanguage, onUiLanguageChange } from '../i18n.js';
import { maybeById } from '../types/dom.js';
import { studioResumeLabel } from './form.js';
import { getWorkbenchSelection } from './workbench.js';

type Command = [vi: string, en: string, selector: string];
const selectedPage = () => document.querySelector<HTMLElement>('.canvas-results:not([hidden]) .qwen-page:not([hidden])');
const commands: [string, string, Command[]][] = [
  ['Tệp', 'File', [
    ['Thêm trang', 'Add pages', '#add-pages'], ['Mở LZP', 'Open LZP', '#open-project'], ['Mở PSD', 'Open PSD', '#open-layer-file'],
    ['Thêm font', 'Add fonts', '#add-fonts'],
    ['Lưu dự án LZP', 'Save LZP project', '.canvas-export .workspace-actions:not([hidden]):not(.inactive-export) [data-format="lzp"]'],
    ['Xuất PNG ZIP', 'Export PNG ZIP', '.canvas-export .workspace-actions:not([hidden]):not(.inactive-export) [data-format="png"]'],
    ['Xuất PSD ZIP', 'Export PSD ZIP', '.canvas-export .workspace-actions:not([hidden]):not(.inactive-export) [data-format="psd"]'],
    ['Xuất PDF', 'Export PDF', '.canvas-export .workspace-actions:not([hidden]):not(.inactive-export) [data-format="pdf"]'],
    ['Tải văn bản', 'Download text', '#local-download-text:not([hidden]):not(.inactive-export)'],
    ['Bỏ tất cả trang…', 'Remove all pages…', '#file-selection:not([hidden]) #clear-files'],
  ]],
  ['Chỉnh sửa', 'Edit', [
    ['Áp dụng cho tất cả trang', 'Apply to all pages', '#process-all-pages'], ['Quét thoại', 'Detect dialogue', '#detect-submit-btn'],
    ['Xóa chữ', 'Clean text', '#clean-submit-btn'], ['Dàn chữ', 'Typeset', '#submit-btn'],
    ['Lời thoại', 'Dialogue', '#dock-edit:not([hidden])'], ['Công cụ của trang', 'Page commands', '@page'],
  ]],
  ['Hiển thị', 'View', [
    ['Thành phẩm', 'Rendered', '#canvas-view-modes [data-view-mode="rendered"]'], ['Bản sạch', 'Clean', '#canvas-view-modes [data-view-mode="clean"]'],
    ['Bản gốc', 'Original', '#canvas-view-modes [data-view-mode="original"]'], ['So sánh', 'Compare', '#canvas-view-modes [data-view-mode="split"]'],
    ['Lớp Mask', 'Mask', '#canvas-view-modes [data-view-mode="mask"]'], ['Khung thoại', 'Speech boxes', '#canvas-toggle-boxes'],
    ['Toàn màn hình', 'Fullscreen', '#canvas-fullscreen'], ['Ẩn / hiện dải trang', 'Toggle page strip', '#toggle-page-dock'],
    ['Đổi nền sáng / tối', 'Toggle light / dark', '#theme-toggle'],
  ]],
  ['Trợ giúp', 'Help', [['Hướng dẫn', 'Quick guide', '#open-guide'], ['Phím tắt', 'Keyboard shortcuts', '#open-shortcuts'], ['Đổi ngôn ngữ', 'Switch language', '#ui-lang-toggle'],
    ['Discord', 'Discord', '#join-discord'],
    ['Giấy phép', 'Licenses', '@licenses']]],
];

export function setupDeskMenus(): void {
  const root = maybeById('desk-menus');
  const title = maybeById('desk-document-title');
  const run = maybeById<HTMLButtonElement>('translate-submit-btn');
  const canvas = document.querySelector('.canvas-workspace');
  if (!root || !run || !canvas) return;
  let open: HTMLDetailsElement | undefined;
  const media = matchMedia('(min-width: 761px)');
  const local = (vi: string, en: string) => getUiLanguage() === 'en' ? en : vi;
  function close(restoreFocus = false): void {
    if (!open) return;
    const last = open;
    open = undefined;
    last.open = false;
    if (restoreFocus) last.querySelector('summary')?.focus();
  }
  function target(selector: string): HTMLElement | null {
    return document.querySelector<HTMLElement>(selector);
  }
  const actionItems = new Map<string, { button: HTMLButtonElement; initial: string }>();
  function render(): void {
    close();
    actionItems.clear();
    root!.replaceChildren(...commands.map(([vi, en, items]) => {
      const details = document.createElement('details');
      const summary = document.createElement('summary');
      summary.textContent = local(vi, en);
      const pop = document.createElement('div');
      pop.className = 'desk-menu-commands';
      const buttons = items.map(([v, e, selector]) => {
        const b = document.createElement('button'); b.type = 'button'; b.textContent = local(v, e);
        if (selector.endsWith('submit-btn')) actionItems.set(selector, { button: b, initial: b.textContent });
        b.onclick = () => {
          if (selector === '@licenses') {
            close(true);
            window.open('software-licenses.html', '_blank', 'noopener');
            return;
          }
          if (selector === '@page') {
            close();
            canvas!.classList.toggle('desk-show-page-actions');
            if (canvas!.classList.contains('desk-show-page-actions')) selectedPage()?.querySelector<HTMLElement>('.file-selection-head button')?.focus();
            return;
          }
          const el = target(selector);
          close(true);
          el?.click();
        };
        pop.append(b);
        return { b, selector };
      });
      summary.addEventListener('click', event => {
        event.preventDefault();
        if (open === details) { close(); return; }
        close();
        for (const { b, selector } of buttons) {
          if (selector === '@licenses') continue;
          const el = selector === '@page' ? null : target(selector);
          b.disabled = selector === '@page' ? !selectedPage() : !el || el.hasAttribute('disabled') || el.hasAttribute('hidden');
          if (el?.hasAttribute('aria-pressed')) b.setAttribute('aria-pressed', el.getAttribute('aria-pressed')!);
        }
        details.open = true;
        open = details;
      });
      details.append(summary, pop);
      return details;
    }));
  }
  function sync(): void {
    const selection = getWorkbenchSelection();
    const file = selection?.files[selection.index];
    const page = selection ? String(selection.index + 1).padStart(2, '0') : '';
    const desktopEdit = media.matches;
    if (title) {
      const docName = file?.name.replace(/\.[^.]+$/, '').replace(/\s*[—–-]\s*(?:Trang|Page)\s+\d+$/i, '');
      title.textContent = file ? `${docName}   /   ${local('Trang', 'Page')} ${page}` : 'Studio';
    }
    const all = target('#process-all-pages')?.getAttribute('aria-pressed') === 'true';
    const label = studioResumeLabel('#translate-submit-btn') ?? (!desktopEdit || !file ? local('Dịch & dàn chữ', 'Translate & Typeset')
      : all ? local('Dịch tất cả', 'Translate all') : `${local('Dịch trang', 'Translate page')} ${page}`);
    for (const [selector, { button, initial }] of actionItems) {
      const text = studioResumeLabel(selector) ?? initial;
      if (button.textContent !== text) button.textContent = text;
    }
    if (run!.textContent !== label) run!.textContent = label;
  }
  root.addEventListener('keydown', event => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) || !open) return;
    const buttons = Array.from(open.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
    if (!buttons.length) return;
    event.preventDefault();
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
      : current === -1 ? (event.key === 'ArrowDown' ? 0 : buttons.length - 1)
        : (current + (event.key === 'ArrowDown' ? 1 : buttons.length - 1)) % buttons.length;
    buttons[next].focus();
  });
  document.addEventListener('pointerdown', event => {
    if (!root.contains(event.target as Node)) close();
    if (!selectedPage()?.querySelector('.file-selection-head')?.contains(event.target as Node)) canvas.classList.remove('desk-show-page-actions');
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    close(true);
    canvas.classList.remove('desk-show-page-actions');
  });
  maybeById('desk-add-pages')?.addEventListener('click', () => maybeById('add-pages')?.click());
  const observer = new MutationObserver(sync);
  const watch = [run, target('#canvas-page-label'), target('#process-all-pages')];
  for (const el of watch) if (el) observer.observe(el, { attributes: true, subtree: true, childList: true, attributeFilter: ['aria-selected', 'aria-pressed'] });
  media.addEventListener('change', sync);
  onUiLanguageChange(() => { render(); sync(); });
  render(); sync();
}
