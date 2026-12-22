import { onUiLanguageChange, t, tf } from '../i18n.js';
import { engineInstallSpeech, engineSpeech, type EngineSpeech } from '../translation/native-engine.js';
import { maybeById } from '../types/dom.js';
import { requestAgentCancel, requestAgentSteps, type AgentMessage, type AgentProvider } from './agent-commands.js';
import { brokenRequest, finishedRequest, namedControl, runDive, spokenCommand, type DiveAction, type DiveControl, type DiveScreen } from './lily-dive-run.js';
import { diveRule, type DiveRule } from './lily-dive-rules.js';
import { requestStopProcessing } from './process.js';
import { editorState } from './state.js';
import { listen, Microphone } from './voice.js';

const CONTROLS = 'button, a[href], input, select, textarea, summary, [role="button"], [role="tab"], [role="option"], [role="menuitem"]';
const MAX_CONTROLS = 220;
/** A little less than the app accepts. */
const MAX_SCREEN = 22_000;
const MOVE_MS = 180;
/** Between the edge of the window and the bar. */
const EDGE = 6;
/** Moved less than this, the flower is pressed and not dragged. */
const DRAG = 4;
/** Without a touch for this long, the user who took over has finished. */
const CALM_MS = 5000;
/** Requests the model still knows of when the next one comes. */
const EARLIER = 3;

type Control = DiveControl & { element: HTMLElement };

const AUTO_KEY = 'lilyzono.dive.auto';
/** Whether the user has turned Auto on. Kept until they turn it off. */
let auto = false;
try { auto = localStorage.getItem(AUTO_KEY) === 'on'; } catch { /* Off without storage. */ }

const tidy = (text: string | null | undefined, max = 80) => Array.from((text ?? '').replace(/[\p{Cc}\s]+/gu, ' ').trim()).slice(0, max).join('');

/** A menu item stands for the control it presses. */
function pressed(element: HTMLElement): Element | null {
  const selector = element.dataset.command;
  if (!selector) return element;
  return selector.startsWith('@') ? null : document.querySelector(selector);
}

/** The rule for what pressing the control really does. */
function ruleOf(element: HTMLElement, withAuto = auto): DiveRule {
  const real = pressed(element);
  const rule = (item: Element) => diveRule(item, editorState.translationMode, withAuto);
  return !real || rule(element) === 'never' ? 'never' : rule(real);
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

type Mode = 'work' | 'paused' | 'confirm' | 'listening' | 'idle';
const TAKES = ['pointerdown', 'wheel', 'keydown'];
const INPUT = [...TAKES, 'pointermove', 'pointerup', 'pointercancel'];

/** Where the user has dragged the bar to, its top centre. Kept while the app runs. */
let place: { x: number; y: number } | undefined;

/**
 * The flower, its pill and the pointer over the app while LilyDive is on. They stay usable over an
 * open dialog. With the microphone on, the row to type in is folded away.
 */
class DiveBar {
  readonly #labels: (() => void)[] = [];
  readonly #root = document.createElement('div');
  readonly #pointer = document.createElement('div');
  readonly #bar = document.createElement('div');
  readonly #orb = document.createElement('button');
  readonly #more = document.createElement('div');
  readonly #text = document.createElement('p');
  readonly #field = document.createElement('input');
  readonly #allow = this.#button('btn-primary', () => t('dive.allow', 'Cho phép'));
  readonly #refuse = this.#button('btn-secondary', () => t('dive.refuse', 'Không'));
  readonly #resume = this.#button('btn-primary', () => t('dive.resume', 'Để LilyDive làm tiếp'));
  readonly #talk = this.#button('btn-secondary', () => this.#talkLabel());
  readonly #pause = this.#button('btn-secondary', () => t('dive.pause', 'Tạm dừng'));
  readonly #auto = this.#button('btn-secondary', () => t('dive.auto', 'Auto'));
  /** Tells that Auto is on, also while the row is folded away. */
  readonly #sign = document.createElement('b');
  readonly #stop = this.#button('btn-ghost', () => t('studio.stop', 'Dừng'));
  readonly #offLanguage: () => void;
  /** The bar keeps its place over the canvas, and inside the window, as either changes its size. */
  readonly #sizes = new ResizeObserver(() => this.#put());
  /** Everything outside an open dialog is out of reach, so the bar moves into it and back out. */
  readonly #dialogs = new MutationObserver(() => { if (this.#root.parentElement !== barHost()) this.#render(); });
  #message = () => '';
  #mode: Mode = 'work';
  #taken = false;
  /** Paused until the user says so, rather than until they stop touching the app. */
  #held = false;
  #pressed = false;
  #calm: number | undefined;
  /** Whether the user wants the row; without a choice of theirs it is there while the microphone is off. */
  #unfolded: boolean | undefined;
  #dragged = false;
  /** The user was typing on the bar when it had to move. */
  #typing = false;
  /** Aborted when the user turns the microphone off or the bar closes. */
  #microphone: AbortController | undefined;
  /** The microphone is open, and hears the user. */
  #hears = false;
  /** The user is speaking, or their words are being recognized. */
  #voice: 'speaking' | 'busy' | undefined;
  /** The optional speech model; nothing in an app without it, or while the engine starts. */
  #speech: EngineSpeech | undefined;
  #speechTimer: number | undefined;
  /** The microphone goes on by itself when LilyDive opens, or once its model is downloaded. */
  #wanted = true;
  #notice: (() => string) | undefined;
  readonly #said: string[] = [];
  #closed = false;
  #answer: ((allowed: boolean | 'spoke') => void) | undefined;
  /** Auto would do the step in question without asking. */
  #autoAllows = () => false;
  #waiting: (() => void)[] = [];
  /** There while LilyDive waits for a request. */
  #next: ((request?: string) => void) | undefined;

  /** `stop` breaks off what LilyDive is doing. */
  constructor(private readonly stop: () => void) {
    this.#root.className = 'lily-dive';
    this.#root.popover = 'manual';
    this.#pointer.className = 'lily-dive-pointer';
    this.#pointer.hidden = true;
    this.#bar.className = 'lily-dive-bar';
    this.#bar.setAttribute('role', 'region');
    this.#bar.ariaLabel = this.#orb.ariaLabel = 'LilyDive';
    const flower = document.createElement('span');
    flower.className = 'lily-dive-petals';
    flower.append(...Array.from({ length: 6 }, () => document.createElement('i')));
    const lily = document.createElement('img');
    lily.src = '/assets/icon.png';
    lily.alt = '';
    lily.draggable = false;
    this.#orb.type = 'button';
    this.#orb.className = 'lily-dive-orb';
    this.#orb.append(flower, lily);
    this.#labels.push(() => { this.#orb.title = t('dive.orb', 'Bấm để mở hoặc gấp ô nhắn, kéo để dời chỗ'); });
    this.#text.setAttribute('role', 'status');
    this.#stop.className = 'lily-dive-stop';
    this.#labels.push(() => { this.#stop.title = this.#stop.textContent; });
    const pill = document.createElement('div');
    pill.className = 'lily-dive-pill';
    this.#sign.className = 'lily-dive-auto';
    this.#labels.push(() => {
      this.#sign.textContent = this.#auto.textContent;
      this.#auto.title = t('dive.autoInfo', 'Bật thì LilyDive tự dịch qua mạng, xuất tệp và sửa trang mà không hỏi. Bỏ trang, xóa hay ghi đè dữ liệu đã lưu, tải gói lớn và chọn tệp vẫn hỏi.');
    });
    pill.append(this.#sign, this.#text, this.#stop);
    this.#more.className = 'lily-dive-more';
    this.#more.append(this.#allow, this.#refuse, this.#resume, this.#field, this.#talk, this.#pause, this.#auto);
    this.#bar.append(this.#orb, pill, this.#more);
    this.#root.append(this.#pointer, this.#bar);
    // An open menu closes at a press outside it, and the step just allowed may be in that menu.
    // Nor are the keys pressed here for Studio.
    for (const type of ['pointerdown', 'click', 'keydown']) this.#root.addEventListener(type, event => event.stopPropagation());
    this.#field.type = 'text';
    this.#field.maxLength = 2000;
    this.#labels.push(() => { this.#field.placeholder = this.#field.ariaLabel = t('dive.field', 'Nhắn LilyDive…'); });
    this.#field.addEventListener('focus', () => { this.#typing = true; });
    this.#field.addEventListener('blur', () => { if (this.#root.parentElement === barHost()) this.#typing = false; });
    this.#field.addEventListener('keydown', event => {
      if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      const text = this.#field.value.trim();
      this.#field.value = '';
      if (text) this.#hear(text, 'work');
    });
    // Only the user's own click counts, never one made by a script or by LilyDive.
    this.#allow.addEventListener('click', event => { if (event.isTrusted) this.#decide(true); });
    this.#refuse.addEventListener('click', event => { if (event.isTrusted) this.#decide(false); });
    this.#resume.addEventListener('click', event => { if (event.isTrusted) this.#release(); });
    this.#pause.addEventListener('click', () => this.#take(true));
    this.#auto.addEventListener('click', event => {
      if (!event.isTrusted) return;
      auto = !auto;
      try { localStorage.setItem(AUTO_KEY, auto ? 'on' : 'off'); } catch { /* It then holds until the app closes. */ }
      // Turned on at a question, it answers that one, too.
      if (auto && this.#mode === 'confirm' && this.#autoAllows()) this.#decide(true);
      else this.#render();
    });
    this.#talk.addEventListener('click', event => {
      if (!event.isTrusted) return;
      if (this.#microphone) this.#microphone.abort();
      else if (this.#speech?.state === 'ready') void this.#listen();
      else void this.#install();
    });
    this.#stop.addEventListener('click', () => this.#quit());
    this.#orb.addEventListener('pointerdown', event => this.#drag(event));
    this.#orb.addEventListener('click', event => {
      if (this.#dragged && event.detail) return;
      this.#unfold(Boolean(this.#field.hidden) || this.#field.value !== '');
    });
    // Typing goes to the field even when the microphone has just folded it away.
    this.#bar.tabIndex = -1;
    this.#bar.addEventListener('keydown', event => {
      if ((event.target === this.#bar || event.target === this.#orb) && event.key.length === 1 && event.key !== ' ' && !event.ctrlKey && !event.altKey && !event.metaKey) this.#unfold(true);
    });
    for (const type of INPUT) window.addEventListener(type, this.#input, { capture: true, passive: true });
    this.#offLanguage = onUiLanguageChange(() => this.#render());
    this.#render();
    this.#field.focus();
    void this.#followSpeech();
    this.#sizes.observe(this.#bar);
    const canvas = document.querySelector('.canvas-board');
    if (canvas) this.#sizes.observe(canvas);
    window.addEventListener('resize', this.#put);
    this.#dialogs.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] });
  }

  #button(kind: string, label: () => string): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `btn ${kind} btn-sm`;
    this.#labels.push(() => { button.textContent = label(); });
    return button;
  }

  /** The row to type in is there. It never goes away with words in it. */
  get #open(): boolean { return this.#field.value !== '' || (this.#unfolded ?? !this.#microphone); }

  #unfold(open: boolean) {
    this.#unfolded = open;
    this.#render();
    if (this.#open) this.#field.focus();
  }

  #drag(event: PointerEvent) {
    if (event.button) return;
    const { left, top, width } = this.#bar.getBoundingClientRect();
    this.#dragged = false;
    const move = ({ clientX, clientY }: PointerEvent) => {
      const x = clientX - event.clientX, y = clientY - event.clientY;
      if (!this.#dragged && Math.hypot(x, y) < DRAG) return;
      this.#dragged = true;
      place = { x: Math.max(0, Math.min(left + width / 2 + x, innerWidth)), y: Math.max(0, Math.min(top + y, innerHeight)) };
      this.#put();
    };
    this.#orb.setPointerCapture(event.pointerId);
    this.#orb.addEventListener('pointermove', move);
    this.#orb.addEventListener('lostpointercapture', () => this.#orb.removeEventListener('pointermove', move), { once: true });
  }

  /** Where the user dragged it, else at the top over the canvas, beside the button that turns LilyDive off. */
  readonly #put = () => {
    const { offsetWidth: width, offsetHeight: height } = this.#bar;
    let { x, y } = place ?? { x: innerWidth / 2, y: EDGE };
    if (!place) {
      const canvas = document.querySelector('.canvas-board')?.getBoundingClientRect();
      if (canvas?.width) x = canvas.left + canvas.width / 2;
      const button = maybeById('lily-dive-toggle')?.getBoundingClientRect();
      const reach = this.#orb.offsetWidth / 2 + EDGE;
      if (button?.width && x + reach > button.left && x - reach < button.right) x = button.left - reach;
    }
    const inside = (at: number, size: number, room: number) => Math.round(Math.max(EDGE, Math.min(at, room - size - EDGE)));
    this.#bar.style.left = `${inside(x - width / 2, width, innerWidth)}px`;
    this.#bar.style.top = `${inside(y, height, innerHeight)}px`;
  };

  readonly #input = (event: Event) => {
    if (!event.isTrusted) return;
    if (event instanceof KeyboardEvent && event.key === 'Escape' && !event.isComposing) {
      // Between requests an open dialog closes first.
      if (!this.#next || !openDialog()) this.#quit();
      return;
    }
    if (event instanceof PointerEvent) this.#pressed = event.buttons > 0;
    if (this.#mode === 'paused') this.#wait();
    else if (this.#mode === 'work' && TAKES.includes(event.type) && !event.composedPath().includes(this.#root)) this.#take(false);
  };

  #take(held: boolean) {
    this.#taken = true;
    this.#held = held;
    this.#mode = 'paused';
    this.#wait();
    this.#render();
  }

  /** Goes on once the user has left the app alone. Letting go of a button counts as a touch, too. */
  #wait() {
    window.clearTimeout(this.#calm);
    if (!this.#held) this.#calm = window.setTimeout(() => { if (this.#mode === 'paused' && !this.#pressed) this.#release(); }, CALM_MS);
  }

  /** Breaks off the request, or closes LilyDive when there is none. */
  #quit() {
    if (this.#next) { this.leave(); return; }
    this.#said.length = 0;
    this.stop();
  }

  leave() { this.#request(); }

  #request(request?: string) {
    this.#next?.(request);
    this.#next = undefined;
  }

  #talkLabel(): string {
    if (this.#microphone) return t('voice.off', 'Tắt micro');
    const { state, bytes = 0, done = 0 } = this.#speech ?? {};
    return !state || state === 'ready' ? t('voice.on', 'Bật micro')
      : state === 'downloading' ? tf('voice.downloading', 'Đang tải phần nghe… {percent}%', { percent: Math.floor(done / bytes * 100) })
        : tf('voice.download', 'Tải phần nghe ({size} MB)', { size: Math.round(bytes / 1e6) });
  }

  /** Follows the download of the speech model, and turns the microphone on when it may. */
  async #followSpeech() {
    window.clearTimeout(this.#speechTimer);
    const before = this.#speech?.state;
    const speech = await engineSpeech().catch(() => undefined);
    if (this.#closed) return;
    this.#speech = speech ?? this.#speech;
    const state = this.#speech?.state;
    if (before === 'downloading' && state === 'failed') this.#downloadFailed();
    if (state === 'ready' && this.#wanted && !this.#microphone) void this.#listen();
    if (!state || state === 'downloading') this.#speechTimer = window.setTimeout(() => void this.#followSpeech(), 1000);
    this.#render();
  }

  async #install() {
    this.#notice = undefined;
    this.#wanted = true;
    try { this.#speech = await engineInstallSpeech(); } catch { this.#downloadFailed(); }
    void this.#followSpeech();
  }

  #downloadFailed() {
    this.#notice = () => t('voice.downloadFailed', 'Không tải được phần nghe. Kiểm tra mạng và dung lượng đĩa rồi thử lại.');
  }

  /** Listens until the microphone is turned off. The work goes on until the user speaks. */
  async #listen() {
    const off = new AbortController();
    this.#microphone = off;
    this.#wanted = false;
    this.#notice = undefined;
    this.#render();
    let microphone: Microphone | undefined;
    try {
      microphone = await Microphone.open(off.signal);
      this.#hears = true;
      this.#render();
      for (;;) {
        let before = this.#mode;
        let words = '';
        const text = await listen(microphone, {
          signal: off.signal,
          begun: () => {
            before = this.#mode;
            this.#voice = 'speaking';
            this.#notice = () => t('voice.listening', 'Đang nghe…');
            // A question stays on screen while the user speaks about it.
            if (before !== 'confirm') { this.#taken = true; this.#mode = 'listening'; }
            this.#render();
          },
          heard: text => { words = text; this.#notice = () => quoted(text); this.#render(); },
          // Only where it means something: a “no” between two requests may be the start of one.
          urgent: text => {
            const command = spokenCommand(text);
            return command === 'stop' || (command === 'pause' && !this.#next) || (command === 'refuse' && this.#mode === 'confirm');
          },
          ended: () => {
            this.#voice = 'busy';
            if (!words) this.#notice = () => t('voice.recognizing', 'Đang nhận ra lời nói…');
            this.#render();
          },
        });
        this.#voice = this.#notice = undefined;
        this.#hear(text, before);
      }
    } catch (error) {
      this.#notice = undefined;
      if (!off.signal.aborted) {
        const lost = error instanceof Error && error.message === 'microphone';
        this.#notice = () => lost ? t('voice.noMicrophone', 'Không dùng được micro. Kiểm tra quyền dùng micro trong Windows.')
          : t('voice.failed', 'Không nhận ra được lời nói. Micro đã tắt.');
        // The graphics card may have failed, which takes another model.
        void this.#followSpeech();
      }
    } finally {
      microphone?.close();
      // Typing is what is left, so the row comes back.
      if (this.#microphone === off) { this.#microphone = this.#unfolded = this.#voice = undefined; this.#hears = false; }
      // Turned off in the middle of a sentence: the user has the app until they let it go on.
      if (this.#mode === 'listening') { this.#mode = this.#next ? 'idle' : 'paused'; this.#held = true; }
      if (!this.#closed) this.#render();
    }
  }

  #hear(text: string | null, before: Mode) {
    const command = text === null ? undefined : spokenCommand(text);
    // The sentence is over, so what waits next must not take it for one still being said.
    if (command === 'stop') { this.#mode = 'work'; this.#quit(); return; }
    if (this.#next) {
      const request = text !== null && !command;
      this.#taken = false;
      this.#mode = request ? 'work' : 'idle';
      this.#render();
      if (request) this.#request(text);
      return;
    }
    // The question may have been answered with the mouse meanwhile.
    if (this.#mode === 'confirm') {
      if (command === 'refuse') this.#decide(false);
      else if (command === 'allow') { this.#notice = () => t('voice.mustClick', 'Việc này cần bạn tự bấm Cho phép.'); this.#render(); }
      else if (text !== null && !command) { this.#said.push(text); this.#decide('spoke'); }
      else this.#render();
      return;
    }
    if (command === 'pause') { this.#take(true); return; }
    // Paused, the user may be talking to someone else, which is not for the model.
    if (before === 'paused' && command !== 'resume') {
      if (text !== null) this.#notice = () => t('voice.waiting', 'Nói “làm tiếp” rồi mới ra yêu cầu mới.');
      this.#take(this.#held);
      return;
    }
    if (text !== null && command !== 'resume') { this.#said.push(text); this.#taken = true; }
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
    this.#answer?.(allowed);
    this.#answer = undefined;
  }

  #render() {
    for (const label of this.#labels) label();
    const message = this.#mode === 'paused'
      ? this.#held ? t('dive.held', 'Đã tạm dừng. LilyDive chờ bạn cho làm tiếp.')
        : t('dive.paused', 'Bạn đang điều khiển. Ngừng tay 5 giây thì LilyDive làm tiếp.')
      : this.#mode === 'listening' ? '' : this.#message();
    this.#text.textContent = [message, this.#notice?.()].filter(Boolean).join(' · ');
    this.#root.dataset.mode = this.#mode;
    this.#allow.hidden = this.#refuse.hidden = this.#mode !== 'confirm';
    this.#resume.hidden = this.#mode !== 'paused';
    const open = this.#open;
    this.#orb.ariaExpanded = String(open);
    // The keys pressed next are still not for Studio.
    if (!open && [this.#field, this.#talk, this.#auto].some(item => item === document.activeElement)) this.#bar.focus();
    this.#pause.hidden = this.#mode === 'paused' ? this.#held : this.#mode !== 'work' || !open;
    this.#field.hidden = !open;
    this.#talk.hidden = !open || !this.#speech;
    this.#talk.disabled = this.#speech?.state === 'downloading';
    this.#auto.hidden = !open && !(this.#mode === 'confirm' && !auto && this.#autoAllows());
    this.#auto.ariaPressed = String(auto);
    this.#sign.hidden = !auto;
    this.#more.hidden = Array.from(this.#more.children).every(item => (item as HTMLElement).hidden);
    this.#root.classList.toggle('lily-dive-hears', this.#hears);
    this.#root.dataset.motion = this.#voice ?? (this.#mode === 'work' ? 'busy' : 'still');
    const host = barHost();
    const moved = this.#root.parentElement !== host;
    if (moved) host.append(this.#root);
    if (!this.#root.matches(':popover-open')) this.#root.showPopover();
    if (moved && this.#typing) this.#field.focus();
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

  ask(message: () => string, autoAllows: () => boolean): Promise<boolean | 'spoke'> {
    // The user may have taken over just before; the question then waits for them all the same.
    this.#release();
    this.#mode = 'confirm';
    this.#autoAllows = autoAllows;
    this.say(message);
    return new Promise(resolve => { this.#answer = resolve; });
  }

  /** Shows the answer to the last request and waits for the next; none when the user closes LilyDive. */
  async next(answer?: () => string): Promise<string | undefined> {
    window.clearTimeout(this.#calm);
    this.#waiting = [];
    this.#answer = undefined;
    this.#pointer.hidden = true;
    this.#taken = false;
    const said = this.said();
    // The user may be in the middle of a sentence, which is then the request.
    if (this.#mode !== 'listening') { this.#mode = said ? 'work' : 'idle'; this.#notice = undefined; }
    this.say(() => [answer?.(), this.#hears ? t('voice.listening', 'Đang nghe…') : answer ? '' : t('dive.ask', 'Bạn muốn làm gì?')].filter(Boolean).join(' · '));
    return said ?? new Promise(resolve => { this.#next = resolve; });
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
    window.clearTimeout(this.#calm);
    window.clearTimeout(this.#speechTimer);
    for (const type of INPUT) window.removeEventListener(type, this.#input, { capture: true });
    window.removeEventListener('resize', this.#put);
    this.#sizes.disconnect();
    this.#dialogs.disconnect();
    this.#offLanguage();
    this.#root.remove();
  }
}

const quoted = (words: string) => `“${tidy(words, 100)}”`;

const labelOf = (step: DiveAction, name: string) => {
  const text = 'text' in step ? tidy(step.text, 60) : '';
  return step.action === 'click' ? tf('dive.click', 'Bấm “{name}”', { name })
    : step.action === 'choose' ? tf('dive.choose', 'Chọn “{text}” trong “{name}”', { text, name })
      : tf('dive.write', 'Điền “{text}” vào “{name}”', { text, name });
};

const FIRST_MS = 60;
const QUIET_MS = 100;
/** Nothing has happened yet, and something may still come. */
const PATIENT_MS = 350;

/** Resolves once Studio has finished its work and the page has stopped changing. */
async function settle(signal: AbortSignal, first = FIRST_MS): Promise<void> {
  const pause = (ms: number) => new Promise(resolve => { window.setTimeout(resolve, ms); });
  await pause(first);
  let changed = true;
  const observer = new MutationObserver(records => {
    changed ||= records.some(({ target }) => !(target instanceof Element && target.closest('.lily-dive, #dock-agent-panel')));
  });
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  try {
    for (let windows = 0; windows < 20 && (changed || editorState.processing); ) {
      signal.throwIfAborted();
      changed = editorState.processing;
      if (!changed) windows++;
      await pause(QUIET_MS);
    }
  } finally { observer.disconnect(); }
  signal.throwIfAborted();
}

/** Follows Studio's message line. The result is the error it has told of since, if any. */
function watchErrors(): () => string | undefined {
  const banner = maybeById('status-banner');
  let told = false;
  const observer = new MutationObserver(() => { told = true; });
  if (banner) observer.observe(banner, { attributes: true, childList: true, characterData: true, subtree: true });
  return () => {
    observer.disconnect();
    return told && banner && !banner.hidden && banner.classList.contains('error') ? tidy(banner.textContent, 300) : undefined;
  };
}

/** What LilyDive tells the Agent panel: every request and answer, and in return what an error means. */
export interface DiveListener {
  tell(message: AgentMessage): void;
  explain(error: unknown): string;
}

/**
 * Opens LilyDive, which does what the user types or says, one request after the other, until they
 * close it or `closed` is aborted. Fails only when the model needs a sign-in or is gone.
 */
export async function lilyDive(provider: AgentProvider, model: string, closed: AbortSignal, { tell, explain }: DiveListener): Promise<void> {
  let running: AbortController | undefined;
  let cancelled: Promise<unknown> | undefined;
  const bar = new DiveBar(() => running?.abort());
  closed.addEventListener('abort', () => { running?.abort(); bar.leave(); }, { once: true });
  const earlier: string[] = [];

  const work = async (goal: string, signal: AbortSignal) => {
    let words = goal;
    const thinking = () => `${quoted(words)} · ${t('dive.thinking', 'Đang xem màn hình và chọn bước tiếp theo…')}`;
    const act = async (control: Control, step: DiveAction) => {
      signal.throwIfAborted();
      bar.say(() => labelOf(step, control.name));
      await bar.point(control.element);
      // The pointer takes a moment, in which the user may have taken over.
      if (await bar.ready()) return 'not done, the user took over';
      signal.throwIfAborted();
      if (control.stale()) return 'the control has changed';
      return fill(control.element, step);
    };
    bar.say(editorState.processing ? () => `${quoted(words)} · ${t('dive.busy', 'Đang chờ Studio làm xong việc đang chạy…')}` : thinking);
    // The user may have started something in Studio, which is not for LilyDive to stop.
    if (editorState.processing) await settle(signal);
    signal.throwIfAborted();
    signal.addEventListener('abort', () => { if (editorState.processing) requestStopProcessing(); }, { once: true });
    // What only names a button needs no model, unless the user has done or said more since.
    if (!await bar.ready()) {
      signal.throwIfAborted();
      const allPages = maybeById('process-all-pages')?.getAttribute('aria-pressed') === 'true';
      const control = namedControl(goal, readDiveScreen().controls.values(), !allPages);
      if (control) {
        const error = watchErrors();
        const problem = await act(control, { action: 'click', target: 0 });
        if (!problem) await settle(signal);
        const told = error();
        if (!problem) return told ?? tf('dive.clicked', 'Đã bấm “{name}”.', { name: control.name });
      }
    }
    // The app takes one request at a time.
    await cancelled;
    signal.throwIfAborted();
    return runDive<Control>({
      look: readDiveScreen,
      ready: () => bar.ready(),
      said() { const said = bar.said(); words = said ?? words; return said; },
      ask: (screen, steps) => { bar.say(thinking); return requestAgentSteps(provider, model, goal, screen, steps, signal); },
      allow: async (control, step) => {
        await bar.point(control.element);
        signal.throwIfAborted();
        return bar.ask(() => tf('dive.confirm', 'Cho phép việc này? {step}', { step: labelOf(step, control.name) }),
          () => ruleOf(control.element, true) === 'free');
      },
      act,
      settle: patient => settle(signal, patient ? PATIENT_MS : FIRST_MS),
    }, earlier.slice(-EARLIER));
  };

  let last: (() => string) | undefined;
  try {
    while (!closed.aborted) {
      const goal = await bar.next(last);
      if (!goal) return;
      tell({ role: 'user', text: goal });
      const { signal } = running = new AbortController();
      const stopped = new Promise<never>((_, reject) => { signal.addEventListener('abort', () => reject(signal.reason), { once: true }); });
      let answer: string;
      try {
        answer = await Promise.race([stopped, work(goal, signal)]);
        earlier.push(finishedRequest(goal, answer));
      } catch (error) {
        if (signal.aborted) cancelled = requestAgentCancel().catch(() => undefined);
        else if (error instanceof Error && ['login', 'missing'].includes(error.message)) throw error;
        answer = signal.aborted ? t('dive.stopped', 'Đã dừng.') : explain(error);
        earlier.push(brokenRequest(goal));
      }
      running = undefined;
      tell({ role: 'assistant', text: answer });
      // The chat has all of it.
      const short = tidy(answer, 110);
      last = () => short === tidy(answer, 111) ? short : `${short}…`;
    }
  } finally {
    bar.close();
    await cancelled;
  }
}
