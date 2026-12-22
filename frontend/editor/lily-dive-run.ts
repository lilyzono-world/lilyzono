import { USER_SAYS, type DiveStep } from './agent-commands.js';
import type { DiveRule } from './lily-dive-rules.js';

/**
 * A control as the model sees it. `stale` tells whether it is still the same one, and `rule` what
 * holds for it now: an earlier step may have made it stricter, never looser.
 */
export type DiveControl = { kind: string; name: string; on?: boolean; rule(): DiveRule; stale(): boolean };
export type DiveScreen<C extends DiveControl> = { text: string; controls: ReadonlyMap<number, C> };
export type DiveAction = Extract<DiveStep, { target: number }>;

export interface DiveHost<C extends DiveControl> {
  look(): DiveScreen<C>;
  ask(screen: string, steps: readonly string[]): Promise<DiveStep[]>;
  /** Waits while the user has the app. True if they took it since the last call. */
  ready(): Promise<boolean>;
  /** What the user said to LilyDive since the last call. */
  said(): string | undefined;
  /** 'spoke': the user said something instead of answering, which `said` then tells. */
  allow(control: C, step: DiveAction): Promise<boolean | 'spoke'>;
  /** Does the step. Returns why it did not work, or nothing. */
  act(control: C, step: DiveAction): Promise<string | undefined>;
  /** Waits until Studio has done what the step asked for; longer for what may only be loading. */
  settle(patient?: boolean): Promise<void>;
}

export const DIVE_STEPS = 40;

/**
 * Words that act at once, without asking the model, when they are all the user said. DeskDive does
 * the same for "stop". No word allows a step: anyone in the room, or a video, could say it.
 */
const SPOKEN = {
  stop: ['dừng', 'dừng lại', 'dừng ngay', 'thôi', 'hủy', 'stop', 'cancel'],
  pause: ['tạm dừng', 'đợi đã', 'đợi chút', 'chờ chút', 'khoan', 'khoan đã', 'pause', 'wait', 'hold on'],
  resume: ['tiếp tục', 'tiếp đi', 'làm tiếp', 'làm tiếp đi', 'continue', 'go on', 'resume'],
  refuse: ['không', 'không được', 'đừng', 'no', 'don\'t'],
  allow: ['có', 'được', 'đồng ý', 'cho phép', 'ok', 'okay', 'yes', 'allow'],
} as const;
export type SpokenCommand = keyof typeof SPOKEN;

/** The words alone, in one spelling: also of "xoá" and "xóa". */
const plain = (text: string) => text.toLowerCase().normalize('NFD').replace(/([ou])([aey])([\u0300\u0301\u0303\u0309\u0323])/gu, '$1$3$2')
  .normalize('NFC').replace(/[^\p{L}\p{N}' ]/gu, ' ').replace(/ +/gu, ' ').trim();

export function spokenCommand(text: string): SpokenCommand | undefined {
  const words = plain(text);
  return (Object.keys(SPOKEN) as SpokenCommand[]).find(command => (SPOKEN[command] as readonly string[]).includes(words));
}

/** Words before and after the name of a button that change nothing about the request. */
const BEFORE = ['mở', 'bấm', 'nhấn', 'ấn', 'chọn', 'vào', 'chuyển sang', 'sang', 'hãy', 'giúp tôi', 'cho tôi', 'nút', 'tab',
  'open', 'click', 'click on', 'press', 'go to', 'switch to', 'show', 'please', 'the'];
const AFTER = ['đi', 'nhé', 'nha', 'giúp tôi', 'cho tôi', 'please', 'button', 'tab'];
/** Only true to the request while Studio works on the page shown. */
const THIS_PAGE = ['trang này', 'trên trang này', 'this page', 'on this page'];

/**
 * The one button or tab that the request names, with nothing else in it. Pressing it needs no
 * model. Whatever is not certain is for the model: two such names, a button that is already on and
 * would go off, and everything that needs the user's own click.
 */
export function namedControl<C extends DiveControl>(request: string, controls: Iterable<C>, onlyThisPage: boolean): C | undefined {
  const names = new Set<string>();
  const after = onlyThisPage ? [...AFTER, ...THIS_PAGE] : AFTER;
  const strip = (words: string) => {
    if (names.has(words)) return;
    names.add(words);
    for (const word of BEFORE) if (words.startsWith(`${word} `)) strip(words.slice(word.length + 1));
    for (const word of after) if (words.endsWith(` ${word}`)) strip(words.slice(0, -word.length - 1));
  };
  // The name of a control has 80 characters at most.
  if (request.length > 200) return undefined;
  strip(plain(request));
  const [control, ...others] = Array.from(controls).filter(({ name }) => plain(name) && names.has(plain(name)));
  const press = control?.kind === 'tab' || (control?.kind === 'button' && !control.on);
  return press && !others.length && control.rule() === 'free' ? control : undefined;
}

/** The same step on the same screen: a third time will not change anything either. */
const DIVE_REPEATS = 3;

const clip = (text: string, max: number) => Array.from(text.replace(/\s+/gu, ' ').trim()).slice(0, max).join('');

/** The app takes 300 characters a step. */
const SAID_LENGTH = 270;

/** What the model is told of a request it finished before the present one. */
export const finishedRequest = (goal: string, reply: string) =>
  `Earlier request, finished: "${clip(goal, 110)}". You told the user: "${clip(reply, 110)}"`;

/** The same for a request that was stopped or failed. */
export const brokenRequest = (goal: string) => `Earlier request, broken off before it was finished: "${clip(goal, 200)}"`;

/** Looks, asks for the next steps, does them and looks again, until the model says it is finished. */
export async function runDive<C extends DiveControl>(host: DiveHost<C>, earlier: readonly string[] = []): Promise<string> {
  const steps = [...earlier];
  const seen = new Map<string, number>();
  /** Every step so far on its screen. A new one is progress, after which an old one may be right again, such as opening the same menu. */
  const known = new Set<string>();
  let invalid = 0;
  let count = 0;
  const ready = async () => {
    const taken = await host.ready();
    const said = host.said();
    if (!said) return taken;
    const letters = Array.from(clip(said, 2000));
    for (let at = 0; at < letters.length; at += SAID_LENGTH) steps.push(USER_SAYS + letters.slice(at, at + SAID_LENGTH).join(''));
    // The same step may be right again after that.
    seen.clear();
    return true;
  };
  /** Does one step. Returns the screen after it, or nothing if the steps chosen with it no longer fit. */
  const take = async (step: DiveAction, control: C | undefined, before: string): Promise<string | undefined> => {
    if (!control || control.rule() === 'never') { steps.push(`${step.action} ${step.target}: there is no such control on the screen`); return; }
    const done = clip(`${step.action} "${clip(control.name, 80)}"${'text' in step ? ` with "${clip(step.text, 120)}"` : ''}`, 230);
    const changed = () => control.stale() || control.rule() === 'never';
    if (changed()) { steps.push(`${done}: not done, the control has changed`); return; }
    const allowed = control.rule() !== 'confirm' || await host.allow(control, step);
    if (allowed !== true) { steps.push(`${done}: ${allowed ? 'not done, the user spoke instead of answering' : 'the user refused this'}`); return; }
    if (changed()) { steps.push(`${done}: not done, the control has changed`); return; }
    const problem = await host.act(control, step);
    await host.settle();
    let after = host.look().text;
    // What the step opens may still be loading.
    if (!problem && after === before) { await host.settle(true); after = host.look().text; }
    steps.push(problem ? `${done}: ${clip(problem, 60)}` : after === before ? `${done}: nothing on the screen changed` : `${done}: done`);
    return problem || after === before ? undefined : after;
  };
  while (count < DIVE_STEPS) {
    await ready();
    const screen = host.look();
    let answer: DiveStep[];
    try { answer = await host.ask(screen.text, steps); }
    catch (error) {
      // A small model may miss the format once. Twice in a row, it cannot do this.
      if (!(error instanceof Error) || error.message !== 'invalid' || ++invalid > 1) throw error;
      count++;
      continue;
    }
    invalid = 0;
    let now: string | undefined = screen.text;
    for (const step of answer) {
      if (count++ >= DIVE_STEPS) throw new Error('steps');
      // The user changed something meanwhile, so the step is about an old screen.
      if (await ready()) { steps.push('The user took over for a while. Look at the screen again.'); break; }
      // The steps before it in this answer have all been done.
      if (step.action === 'finish') return step.text;
      const control = 'target' in step ? screen.controls.get(step.target) : undefined;
      const same = `${JSON.stringify(step)}\n${control?.name}\n${now}`;
      if (!known.has(same)) seen.clear();
      known.add(same);
      const times = (seen.get(same) ?? 0) + 1;
      seen.set(same, times);
      if (times >= DIVE_REPEATS) throw new Error('stuck');
      if (step.action === 'wait') { await host.settle(true); steps.push('wait'); break; }
      now = await take(step, control, now);
      if (now === undefined) break;
    }
  }
  throw new Error('steps');
}
