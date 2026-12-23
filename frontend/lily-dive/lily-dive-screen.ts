import { tf } from '../i18n.js';
import { pageJson, requireEditorCore } from '../core/wasm.js';
import { maybeById } from '../types/dom.js';
import { RequestJsonOp, type RequestControl, type SpokenCommand } from '../types/wasm-request.js';
import type { KnownStep } from './lily-dive-known.js';
import type { DiveControl, DiveScreen } from './lily-dive-run.js';
import { diveRule, type DiveRule } from './lily-dive-rules.js';
import { isStudioReading } from '../app-mode.js';
import { chosenTarget } from '../editor/process.js';
import { editorState } from '../editor/state.js';

const CONTROLS = 'button, a[href], input, select, textarea, summary, [role="button"], [role="tab"], [role="option"], [role="menuitem"]';
const MAX_CONTROLS = 220;
/** A little less than the app accepts. */
const MAX_SCREEN = 22_000;

export type Control = DiveControl & { element: HTMLElement };

const AUTO_KEY = 'lilyzono.dive.auto';
let auto = false;
try { auto = localStorage.getItem(AUTO_KEY) === 'on'; } catch { /* Off without storage. */ }

/** Whether the user has turned Auto on. Kept until they turn it off. */
export const autoOn = () => auto;
export function setAuto(on: boolean): void {
  auto = on;
  try { localStorage.setItem(AUTO_KEY, on ? 'on' : 'off'); } catch { /* It then holds until the app closes. */ }
}

export const tidy = (text: string | null | undefined, max = 80) => Array.from((text ?? '').replace(/[\p{Cc}\s]+/gu, ' ').trim()).slice(0, max).join('');

/** A menu item stands for the control it presses. */
function pressed(element: HTMLElement): HTMLElement | null {
  const selector = element.dataset.command;
  if (!selector) return element;
  return selector.startsWith('@') ? null : document.querySelector<HTMLElement>(selector);
}

/** The rule for what pressing the control really does. */
export function ruleOf(element: HTMLElement, withAuto = auto): DiveRule {
  const real = pressed(element);
  const chatGpt = editorState.translationMode === 'api' && maybeById<HTMLSelectElement>('api-provider')?.value === 'chatgpt';
  const rule = (item: Element) => diveRule(item, chatGpt ? 'chatgpt' : editorState.translationMode, withAuto);
  return !real || rule(element) === 'never' ? 'never' : rule(real);
}

/**
 * The words of the label of a field, without the options and values of the field inside it. After
 * any change of the page the browser looks through all of it again for the first `labels`, which
 * took 155 ms in Studio.
 */
function labelText(field: HTMLElement): string {
  const label = field.closest('label') ?? (field.id && document.querySelector(`label[for="${CSS.escape(field.id)}"]`));
  if (!label) return '';
  const copy = label.cloneNode(true) as Element;
  for (const control of copy.querySelectorAll('input, select, textarea, button')) control.remove();
  return copy.textContent;
}

function nameOf(element: HTMLElement): string {
  const field = element.matches('input, select, textarea');
  // An innerText takes a layout, which counts with hundreds of controls.
  const text = () => element.childElementCount ? element.innerText : element.textContent;
  return tidy(element.getAttribute('aria-label')) || tidy(field ? labelText(element) : text())
    || tidy(element.title) || tidy(element.getAttribute('placeholder')) || element.id;
}

function describe(element: HTMLElement): { kind: string; state: string } {
  if (element instanceof HTMLSelectElement) {
    const options = Array.from(element.options).filter(option => !option.disabled).slice(0, 40).map(option => tidy(option.textContent, 50));
    return { kind: 'list', state: `= "${tidy(element.selectedOptions[0]?.textContent, 50)}"; options: ${options.join(' | ')}` };
  }
  if (element instanceof HTMLTextAreaElement) return { kind: 'text', state: `= "${tidy(element.value, 200)}"` };
  if (element instanceof HTMLInputElement) {
    if (element.type === 'checkbox' || element.type === 'radio') return { kind: element.type, state: element.checked ? 'on' : 'off' };
    if (element.type === 'range' || element.type === 'number') return { kind: element.type, state: `= ${element.value} (${element.min || '-'} to ${element.max || '-'})` };
    return { kind: element.type, state: `= "${tidy(element.value, 200)}"` };
  }
  const on = element.getAttribute('aria-pressed') ?? element.getAttribute('aria-selected') ?? element.getAttribute('aria-checked') ?? element.getAttribute('aria-expanded')
    ?? (element.getAttribute('aria-current') ? 'true' : null);
  return { kind: element.getAttribute('role') ?? (element.tagName === 'SUMMARY' ? 'menu' : 'button'), state: on === null ? '' : on === 'false' ? 'off' : 'on' };
}

function usable(element: HTMLElement): boolean {
  // The list of languages lies transparent over its label, which is what the user sees.
  const seen = (element.matches('select') && element.closest('label')) || element;
  return element.isConnected && !element.matches(':disabled') && !element.closest('[inert]') && element.getClientRects().length > 0
    && element.checkVisibility({ checkVisibilityCSS: true }) && seen.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
}

export const openDialog = () => Array.from(document.querySelectorAll<HTMLDialogElement>('dialog:modal')).at(-1);

export const barHost = () => openDialog() ?? document.body;

export function readDiveScreen(): DiveScreen<Control> {
  const controls = new Map<number, Control>();
  const dialog = openDialog();
  const status = maybeById('status-banner');
  const lines = [
    `App: ${dialog ? 'a dialog is open' : 'main window'}; pages open: ${editorState.files.length}; page shown: ${tidy(maybeById('desk-document-title')?.textContent, 120) || 'none'}`,
    ...(dialog ? [`Dialog says: ${tidy(Array.from(dialog.children, child => child.matches('.lily-dive') ? '' : (child as HTMLElement).innerText).join(' '), 400)}`] : []),
    ...(status && !status.hidden ? [`Message: ${tidy(status.textContent, 300)}`] : []),
  ];
  let length = lines.join('\n').length;
  for (const element of (dialog ?? document).querySelectorAll<HTMLElement>(CONTROLS)) {
    if (controls.size >= MAX_CONTROLS) break;
    const seen = { off: ruleOf(element, false), on: ruleOf(element, true) };
    if (seen.off === 'never' || !usable(element)) continue;
    const name = nameOf(element);
    if (!name) continue;
    const { kind, state } = describe(element);
    const id = controls.size + 1;
    const line = `${id} ${kind} "${name}"${state && ` ${state}`}`;
    if (length + line.length + 1 > MAX_SCREEN) break;
    length += line.length + 1;
    lines.push(line);
    controls.set(id, {
      element, kind, name, on: state === 'on',
      rule() { const now = ruleOf(element); return now === 'free' ? seen[auto ? 'on' : 'off'] : now; },
      // A dialog puts the rest of the page out of reach.
      stale: () => !usable(element) || nameOf(element) !== name || openDialog()?.contains(element) === false,
    });
  }
  return { text: lines.join('\n'), controls };
}

/** What Read hides, as in the rule of studio-desk.css. Edit brings it back. */
const NOT_IN_READ = '.header-actions, .project-tools, .page-dock, .inspector, .canvas-toolbar, .canvas-display-bar, .canvas-toolrail, .canvas-compare-bar, .canvas-footer, .text-style-bar';

/**
 * The control itself, or what has to be pressed first to bring it up: the outermost menu or tab it
 * is in, or Edit while Studio is in Read. `hidden` keeps what is hidden by itself, for the many controls in the same places.
 */
function wayTo(element: HTMLElement, hidden = new Map<HTMLElement, boolean>()): HTMLElement | undefined {
  if (usable(element)) return element;
  const isHidden = (at: HTMLElement) => {
    let is = hidden.get(at);
    if (is === undefined) hidden.set(at, is = getComputedStyle(at).display === 'none');
    return is;
  };
  let next = element;
  for (let at: HTMLElement | null = element; at && at !== document.body; at = at.parentElement) {
    const menu: HTMLElement | null = at.closest<HTMLElement>('details:not([open])');
    const title: HTMLElement | null | undefined = menu?.querySelector('summary');
    if (menu && title && !title.contains(at)) {
      next = title;
      at = menu;
    } else if (isHidden(at)) {
      // The tools of the project belong to a tab without being in its panel.
      const opener = at.dataset.tab ? maybeById(at.dataset.tab)
        : at.id && document.querySelector<HTMLElement>(`[aria-controls="${at.id}"]`);
      const edit = isStudioReading() && !at.hidden && at.matches(NOT_IN_READ) ? maybeById('mode-edit-tab') : null;
      if (!opener && !edit) return undefined;
      next = opener || edit!;
    }
  }
  return usable(next) ? next : undefined;
}

/** The name of what a control does, in no language. A menu item has that of the control it presses. */
function keyOf(real: HTMLElement): string | undefined {
  const { viewMode, format, deskAction, scope, translator, pageTool, layerKey } = real.dataset;
  if (viewMode) return `view:${viewMode}`;
  if (layerKey === 'original' || layerKey === 'clean' || layerKey === 'mask') return `view:${layerKey}`;
  // This one also goes back from the comparison, and comes first.
  if (real.id === 'desk-compare-btn') return 'view:split';
  if (pageTool) return `tool:${pageTool}`;
  if (real.id === 'desk-add-pages') return 'add-pages';
  if (format) return `export:${format}`;
  if (deskAction) return deskAction;
  if (scope) return `scope:${scope}`;
  if (real.dataset.chatGpt !== undefined) return 'translator:chatgpt';
  if (translator) return `translator:${translator}`;
  if (real.matches('#free-target, #api-target, #local-target, #file-target')) return 'target';
  if (/-(?:next|prev)-page$/u.test(real.id)) return real.id.includes('next') ? 'page:next' : 'page:previous';
  if (real.matches('.page-select')) return `page:${Array.from(document.querySelectorAll('.page-select')).indexOf(real) + 1}`;
  return real.id || undefined;
}

const WORK = '#detect-submit-btn, #clean-submit-btn, #translate-submit-btn, #submit-btn, #studio-batch-start';

/** Whether what the control does is on now; nothing for what is only pressed. */
function isOn(real: HTMLElement): boolean | undefined {
  if (real.tagName === 'SUMMARY') return (real.parentElement as HTMLDetailsElement).open;
  const { state } = describe(real);
  return state ? state === 'on' : undefined;
}

const optionsOf = (list: HTMLSelectElement) => Array.from(list.options).filter(option => !option.disabled);

type NamedControl = RequestControl & { element: HTMLElement; light: boolean };

/**
 * Inside a closed menu nothing has an innerText. A translator has notes after its name, which the
 * button of the list shows as well while that translator is chosen.
 */
const calledName = (element: HTMLElement) => element.dataset.translator ? tidy(element.querySelector('span')?.textContent)
  : element.id === 'model-picker-toggle' ? tidy(element.title) : nameOf(element) || tidy(element.textContent);

/** Every control of Studio that a request can name, also in closed menus and tabs. Those on screen come first. */
function namedControls(): NamedControl[] {
  const keys = new Map<HTMLElement, string>();
  const hidden = new Map<HTMLElement, boolean>();
  const shown: NamedControl[] = [], others: NamedControl[] = [];
  for (const element of (openDialog() ?? document).querySelectorAll<HTMLElement>(CONTROLS)) {
    const real = pressed(element);
    if (!real || ruleOf(element) === 'never' || element.matches(':disabled') || real.matches(':disabled')) continue;
    if (element instanceof HTMLTextAreaElement || (element instanceof HTMLInputElement && !['checkbox', 'radio'].includes(element.type))) continue;
    const name = calledName(element);
    if (!name) continue;
    let key = keys.get(real);
    if (!key) keys.set(real, key = keyOf(real) ?? `other:${keys.size}`);
    const way = wayTo(element, hidden);
    const control = { key, name, element, near: Boolean(way), light: ruleOf(element, false) === 'free' && !real.matches(WORK) };
    const controls = way === element ? shown : others;
    if (element instanceof HTMLSelectElement) {
      const options = optionsOf(element);
      controls.push({ ...control, options: options.map(option => tidy(option.textContent, 50)), chosen: options.indexOf(element.selectedOptions[0]) });
      continue;
    }
    controls.push({ ...control, on: isOn(real) });
  }
  return [...shown, ...others];
}

/** What `request` comes to when all it does is name controls, or nothing. The words are read in Rust. */
export function knownSteps(request: string): KnownStep[] | undefined {
  const controls = namedControls();
  const { acts } = pageJson(requireEditorCore(), RequestJsonOp.UNDERSTAND_REQUEST, { text: request, controls: controls.map(({ element: _, light: __, ...control }) => control) });
  return acts?.map(({ control: index, option, on, aside }) => {
    const { element, key, name, options, light } = controls[index];
    // An earlier step may have brought the same control up in another place.
    const wanted = option === null ? undefined : options?.[option];
    const place = () => wayTo(element) ? element
      : namedControls().find(control => control.key === key && control.near && (wanted === undefined || control.options?.includes(wanted)))?.element;
    return {
      // A page button also tells the size and state of the page.
      get name() { return tidy(element.matches('.page-select') ? element.querySelector('strong')?.textContent : '') || calledName(element) || name; },
      light, aside, option: wanted,
      already() {
        const here = place(), at = here ?? element;
        // Without a list the translator writes one language only.
        if (key === 'target' && !here) return optionsOf(element as HTMLSelectElement)[option ?? -1]?.value === chosenTarget(editorState.translationMode);
        if (at instanceof HTMLSelectElement) return optionsOf(at).indexOf(at.selectedOptions[0]) === option;
        // An open tab the user cannot see still has to be brought up.
        if (at.role === 'tab' && !usable(at)) return false;
        return on !== null && isOn(pressed(at) ?? at) === on;
      },
      next() {
        const at = place();
        const next = at && wayTo(at);
        return next && { element: next, last: next === at };
      },
      lacks: () => key === 'target' && !place() ? tf('dive.noLanguage', '{translator} không dịch sang “{language}”. Hãy thử “đổi sang Google Dịch” trước.',
        { translator: tidy(maybeById('model-picker-name')?.textContent), language: wanted ?? '' }) : undefined,
    };
  });
}

/** The command that `text` is, if it is nothing else. */
export const spokenCommand = (text: string): SpokenCommand | undefined =>
  pageJson(requireEditorCore(), RequestJsonOp.SPOKEN_COMMAND, { text }).command ?? undefined;
