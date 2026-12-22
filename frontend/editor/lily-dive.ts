import { onUiLanguageChange, t, tf } from '../i18n.js';
import { maybeById } from '../types/dom.js';
import { requestAgentStep, type AgentProvider } from './agent-commands.js';
import { runDive, spokenCommand, type DiveAction, type DiveControl, type DiveScreen } from './lily-dive-run.js';
import { diveRule } from './lily-dive-rules.js';
import { requestStopProcessing } from './process.js';
import { editorState } from './state.js';
import { listen, Microphone, readAloud, stopReading } from './voice.js';

const CONTROLS = 'button, a[href], input, select, textarea, summary, [role="button"], [role="tab"], [role="option"], [role="menuitem"]';
const MAX_CONTROLS = 220;
/** A little less than the app accepts. */
const MAX_SCREEN = 22_000;
const MOVE_MS = 380;

type Control = DiveControl & { element: HTMLElement };

const tidy = (text: string | null | undefined, max = 80) => Array.from((text ?? '').replace(/[\p{Cc}\s]+/gu, ' ').trim()).slice(0, max).join('');

/** A menu item stands for the control it presses. */
function pressed(element: HTMLElement): Element | null {
  const selector = element.dataset.command;
  if (!selector) return element;
  return selector.startsWith('@') ? null : document.querySelector(selector);
}

/** The words of a label, without the options and values of the control inside it. */
function labelText(label: HTMLLabelElement): string {
  const copy = label.cloneNode(true) as HTMLLabelElement;
  for (const control of copy.querySelectorAll('input, select, textarea, button')) control.remove();
  return copy.textContent;
}

function nameOf(element: HTMLElement): string {
  const labels = 'labels' in element ? Array.from((element as HTMLInputElement).labels ?? [], labelText).join(' ') : '';
  const field = element.matches('input, select, textarea');
  return tidy(element.getAttribute('aria-label')) || tidy(labels) || (field ? '' : tidy(element.innerText))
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
  return element.isConnected && !element.matches(':disabled') && !element.closest('[inert]') && element.getClientRects().length > 0
    && element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
}

const openDialog = () => Array.from(document.querySelectorAll<HTMLDialogElement>('dialog:modal')).at(-1);

const barHost = () => openDialog() ?? document.body;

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
    const real = pressed(element);
    const rule = real ? diveRule(real, editorState.translationMode) : 'never';
    if (rule === 'never' || diveRule(element, editorState.translationMode) === 'never' || !usable(element)) continue;
    const name = nameOf(element);
    if (!name) continue;
    const { kind, state } = describe(element);
    const id = controls.size + 1;
    const line = `${id} ${kind} "${name}"${state && ` ${state}`}`;
    if (length + line.length + 1 > MAX_SCREEN) break;
    length += line.length + 1;
    lines.push(line);
    controls.set(id, { element, kind, name, rule, stale: () => !usable(element) || nameOf(element) !== name });
  }
  return { text: lines.join('\n'), controls };
}

/** Puts a value in like a user would, or says why the control did not take it. */
function fill(element: HTMLElement, step: DiveAction): string | undefined {
  if (step.action === 'click') { element.click(); return; }
  if (step.action === 'choose') {
    if (!(element instanceof HTMLSelectElement)) return 'this is not a list';
    const wanted = tidy(step.text, 50);
    const option = Array.from(element.options).find(item => !item.disabled && tidy(item.textContent, 50) === wanted);
    if (!option) return 'the list has no such option';
    element.value = option.value;
  } else {
    if (!(element instanceof HTMLTextAreaElement || (element instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'submit'].includes(element.type)))) return 'this is not a text field';
    if (element.readOnly) return 'this field cannot be changed';
    const old = element.value;
    element.value = step.text;
    if (element instanceof HTMLInputElement && (element.value !== step.text || !element.checkValidity())) {
      element.value = old;
      return 'the field does not take this value';
    }
  }
  element.dispatchEvent(new Event('input', { bubbles: true }));
  element.dispatchEvent(new Event('change', { bubbles: true }));
}

type Mode = 'work' | 'paused' | 'confirm' | 'listening';
/** Whether the user can speak to LilyDive, whether its questions are read aloud, and the microphone if it is on. */
export type DiveVoice = { listens: boolean; reads: boolean; microphone?: Microphone };

/** The bar and pointer over the app while LilyDive works. They stay usable over an open dialog. */
class DiveBar {
  readonly #labels: (() => void)[] = [];
  readonly #root = document.createElement('div');
  readonly #pointer = document.createElement('div');
  readonly #text = document.createElement('p');
  readonly #allow = this.#button('btn-primary', () => t('dive.allow', 'Cho phép'));
  readonly #refuse = this.#button('btn-secondary', () => t('dive.refuse', 'Không'));
  readonly #resume = this.#button('btn-primary', () => t('dive.resume', 'Để LilyDive làm tiếp'));
  readonly #talk = this.#button('btn-secondary', () => this.#microphone ? t('voice.off', 'Tắt micro') : t('voice.on', 'Bật micro'));
  readonly #pause = this.#button('btn-secondary', () => t('dive.pause', 'Tạm dừng'));
  readonly #stop = this.#button('btn-ghost', () => t('studio.stop', 'Dừng'));
  readonly #offLanguage: () => void;
  /** Everything outside an open dialog is out of reach, so the bar moves into it and back out. */
  readonly #dialogs = new MutationObserver(() => { if (this.#root.parentElement !== barHost()) this.#render(); });
  #message = () => '';
  #mode: Mode = 'work';
  #taken = false;
  /** Aborted when the user turns the microphone off or the bar closes. */
  #microphone: AbortController | undefined;
  #notice: (() => string) | undefined;
  readonly #said: string[] = [];
  #closed = false;
  #answer: ((allowed: boolean | 'spoke') => void) | undefined;
  #waiting: (() => void)[] = [];

  constructor(private readonly stop: () => void, private readonly voice: DiveVoice) {
    this.#root.className = 'lily-dive';
    this.#root.popover = 'manual';
    this.#pointer.className = 'lily-dive-pointer';
    this.#pointer.hidden = true;
    const bar = document.createElement('div');
    bar.className = 'lily-dive-bar';
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', 'LilyDive');
    const name = document.createElement('strong');
    name.textContent = 'LilyDive';
    this.#text.setAttribute('role', 'status');
    bar.append(name, this.#text, this.#allow, this.#refuse, this.#resume, this.#talk, this.#pause, this.#stop);
    this.#root.append(this.#pointer, bar);
    // An open menu closes at a press outside it, and the step just allowed may be in that menu.
    for (const type of ['pointerdown', 'click']) this.#root.addEventListener(type, event => event.stopPropagation());
    // Only the user's own click counts, never one made by a script or by LilyDive.
    this.#allow.addEventListener('click', event => { if (event.isTrusted) this.#decide(true); });
    this.#refuse.addEventListener('click', event => { if (event.isTrusted) this.#decide(false); });
    this.#resume.addEventListener('click', event => { if (event.isTrusted) this.#release(); });
    this.#pause.addEventListener('click', () => this.#take());
    this.#talk.addEventListener('click', event => {
      if (!event.isTrusted) return;
      if (this.#microphone) this.#microphone.abort(); else void this.#listen();
    });
    this.#stop.addEventListener('click', () => this.stop());
    for (const type of ['pointerdown', 'wheel', 'keydown'] as const) window.addEventListener(type, this.#input, { capture: true, passive: true });
    this.#offLanguage = onUiLanguageChange(() => this.#render());
    this.#render();
    if (voice.microphone) void this.#listen(voice.microphone);
    this.#dialogs.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] });
  }

  #button(kind: string, label: () => string): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `btn ${kind} btn-sm`;
    this.#labels.push(() => { button.textContent = label(); });
    return button;
  }

  readonly #input = (event: Event) => {
    if (!event.isTrusted) return;
    if (event instanceof KeyboardEvent && event.key === 'Escape') { this.stop(); return; }
    if (event.composedPath().includes(this.#root)) return;
    if (this.#mode === 'work') this.#take();
  };

  #take() { this.#taken = true; this.#mode = 'paused'; this.#render(); }

  /** Listens until the microphone is turned off. The work goes on until the user speaks. */
  async #listen(opened?: Microphone) {
    const off = new AbortController();
    this.#microphone = off;
    this.#notice = undefined;
    this.#render();
    let microphone = opened;
    try {
      microphone ??= await Microphone.open(off.signal);
      for (;;) {
        let before = this.#mode;
        const text = await listen(microphone, {
          signal: off.signal, patient: true,
          begun: () => {
            before = this.#mode;
            this.#notice = () => t('voice.listening', 'Đang nghe…');
            // A question stays on screen while the user speaks about it.
            if (before !== 'confirm') { this.#taken = true; this.#mode = 'listening'; }
            this.#render();
          },
          ended: () => { this.#notice = () => t('voice.recognizing', 'Đang nhận ra lời nói…'); this.#render(); },
        });
        this.#notice = undefined;
        this.#hear(text, before);
      }
    } catch (error) {
      this.#notice = undefined;
      if (!off.signal.aborted) {
        const lost = error instanceof Error && error.message === 'microphone';
        this.#notice = () => lost ? t('voice.noMicrophone', 'Không dùng được micro. Kiểm tra quyền dùng micro trong Windows.')
          : t('voice.failed', 'Không nhận ra được lời nói. Micro đã tắt.');
      }
    } finally {
      microphone?.close();
      if (this.#microphone === off) this.#microphone = undefined;
      // Turned off in the middle of a sentence: the user has the app until they let it go on.
      if (this.#mode === 'listening') this.#mode = 'paused';
      if (!this.#closed) this.#render();
    }
  }

  #hear(text: string | null, before: Mode) {
    const command = text === null ? undefined : spokenCommand(text);
    if (command === 'stop') { this.stop(); return; }
    // The question may have been answered with the mouse meanwhile.
    if (this.#mode === 'confirm') {
      if (command === 'refuse') this.#decide(false);
      else if (command === 'allow') { this.#notice = () => t('voice.mustClick', 'Việc này cần bạn tự bấm Cho phép.'); this.#render(); }
      else if (text !== null && !command) { this.#said.push(text); this.#decide('spoke'); }
      else this.#render();
      return;
    }
    if (command === 'pause') { this.#take(); return; }
    // Paused, the user may be talking to someone else, which is not for the model.
    if (before === 'paused' && command !== 'resume') {
      if (text !== null) this.#notice = () => t('voice.waiting', 'Nói “làm tiếp” rồi mới ra yêu cầu mới.');
      this.#take();
      return;
    }
    if (text !== null && command !== 'resume') this.#said.push(text);
    this.#release();
  }

  #release() {
    this.#mode = 'work';
    this.#notice = undefined;
    this.#render();
    for (const go of this.#waiting.splice(0)) go();
  }

  #decide(allowed: boolean | 'spoke') {
    this.#mode = 'work';
    this.#notice = undefined;
    this.#render();
    stopReading();
    this.#answer?.(allowed);
    this.#answer = undefined;
  }

  #render() {
    for (const label of this.#labels) label();
    const message = this.#mode === 'paused' ? t('dive.paused', 'Bạn đang điều khiển. LilyDive đang chờ.')
      : this.#mode === 'listening' ? '' : this.#message();
    this.#text.textContent = [message, this.#notice?.()].filter(Boolean).join(' · ');
    this.#root.dataset.mode = this.#mode;
    this.#allow.hidden = this.#refuse.hidden = this.#mode !== 'confirm';
    this.#resume.hidden = this.#mode !== 'paused';
    this.#pause.hidden = this.#mode !== 'work';
    this.#talk.hidden = !this.voice.listens;
    this.#root.classList.toggle('lily-dive-hears', Boolean(this.#microphone));
    const host = barHost();
    if (this.#root.parentElement !== host) host.append(this.#root);
    if (!this.#root.matches(':popover-open')) this.#root.showPopover();
  }

  say(message: () => string) { this.#message = message; this.#render(); }

  async ready(): Promise<boolean> {
    if (this.#mode === 'paused' || this.#mode === 'listening') await new Promise<void>(resolve => { this.#waiting.push(resolve); });
    const taken = this.#taken;
    this.#taken = false;
    return taken;
  }

  /** What the user said since the last call. */
  said(): string | undefined { return this.#said.splice(0).join(' ') || undefined; }

  ask(message: () => string): Promise<boolean | 'spoke'> {
    const speaking = this.#mode === 'listening';
    // The user may have taken over just before; the question then waits for them all the same.
    this.#release();
    this.#mode = 'confirm';
    this.say(message);
    if (this.voice.reads && !speaking) void readAloud(message()).catch(error => { console.warn('LilyDive voice:', error); });
    return new Promise(resolve => { this.#answer = resolve; });
  }

  async point(element: HTMLElement): Promise<void> {
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    element.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const { left, top, width, height } = element.getBoundingClientRect();
    this.#pointer.hidden = false;
    this.#pointer.style.transform = `translate(${Math.round(left + Math.min(width / 2, 60))}px, ${Math.round(top + height / 2)}px)`;
    if (!calm) await new Promise(resolve => { window.setTimeout(resolve, MOVE_MS); });
  }

  close() {
    this.#closed = true;
    this.#microphone?.abort();
    stopReading();
    for (const type of ['pointerdown', 'wheel', 'keydown'] as const) window.removeEventListener(type, this.#input, { capture: true });
    this.#dialogs.disconnect();
    this.#offLanguage();
    this.#root.remove();
  }
}

const labelOf = (step: DiveAction, name: string) => {
  const text = 'text' in step ? tidy(step.text, 60) : '';
  return step.action === 'click' ? tf('dive.click', 'Bấm “{name}”', { name })
    : step.action === 'choose' ? tf('dive.choose', 'Chọn “{text}” trong “{name}”', { text, name })
      : tf('dive.write', 'Điền “{text}” vào “{name}”', { text, name });
};

/** Resolves once Studio has finished its work and the page has stopped changing. */
async function settle(signal: AbortSignal): Promise<void> {
  const pause = (ms: number) => new Promise(resolve => { window.setTimeout(resolve, ms); });
  await pause(250);
  while (editorState.processing) { signal.throwIfAborted(); await pause(200); }
  let changed = true;
  const observer = new MutationObserver(records => {
    changed ||= records.some(({ target }) => !(target instanceof Element && target.closest('.lily-dive, #dock-agent-panel')));
  });
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  try {
    for (let i = 0; i < 10 && changed; i++) { changed = false; await pause(200); }
  } finally { observer.disconnect(); }
  signal.throwIfAborted();
}

/** Lets the model work in Studio until it is done, and returns what it tells the user. */
export async function lilyDive(provider: AgentProvider, model: string, goal: string, controller: AbortController,
  voice: DiveVoice): Promise<string> {
  const { signal } = controller;
  const bar = new DiveBar(() => controller.abort(), voice);
  const stopped = new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => {
      if (editorState.processing) requestStopProcessing();
      reject(signal.reason instanceof Error ? signal.reason : new Error('cancelled'));
    }, { once: true });
  });
  stopped.catch(() => undefined);
  const thinking = () => t('dive.thinking', 'Đang xem màn hình và chọn bước tiếp theo…');
  try {
    return await Promise.race([stopped, runDive<Control>({
      look: readDiveScreen,
      ready: () => bar.ready(),
      said: () => bar.said(),
      ask: (screen, steps) => { bar.say(thinking); return requestAgentStep(provider, model, goal, screen, steps, signal); },
      allow: async (control, step) => {
        await bar.point(control.element);
        return bar.ask(() => tf('dive.confirm', 'Cho phép việc này? {step}', { step: labelOf(step, control.name) }));
      },
      act: async (control, step) => {
        signal.throwIfAborted();
        bar.say(() => labelOf(step, control.name));
        await bar.point(control.element);
        // The pointer takes a moment, in which the user may have taken over.
        if (await bar.ready()) return 'not done, the user took over';
        signal.throwIfAborted();
        if (control.stale()) return 'the control has changed';
        return fill(control.element, step);
      },
      settle: () => settle(signal),
    })]);
  } finally { bar.close(); }
}
