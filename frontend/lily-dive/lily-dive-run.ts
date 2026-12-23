import { USER_SAYS, type DiveStep } from '../agent/agent-commands.js';
import type { DiveRule } from './lily-dive-rules.js';

/**
 * A control as the model sees it. `stale` tells whether it is still the same one, and `rule` what
 * holds for it now: an earlier step may have made it stricter, never looser.
 */
export type DiveControl = { kind: string; name: string; on?: boolean; rule(): DiveRule; stale(): boolean };
export type DiveScreen<C extends DiveControl> = { text: string; controls: ReadonlyMap<number, C> };
export type DiveAction = Extract<DiveStep, { target: number }>;

/** How the last step went: 'same' when it changed nothing on the screen, 'taken' when the user came between. */
export type DiveOutcome = 'done' | 'same' | 'refused' | 'failed' | 'taken';

export interface DiveHost<C extends DiveControl> {
  look(): DiveScreen<C>;
  /** The next steps. `last` tells how the last one went, except in the first call. */
  ask(screen: string, steps: readonly string[], last?: DiveOutcome): Promise<DiveStep[]>;
  /** Waits while the user has the app. True if they took it since the last call. */
  ready(): Promise<boolean>;
  /** What the user said to LilyDive since the last call. */
  said(): string | undefined;
  /** 'spoke': the user said something instead of answering, which `said` then tells. */
  allow(control: C, step: DiveAction): Promise<boolean | 'spoke'>;
  /** Does the step. Returns why it did not work, or nothing. */
  act(control: C, step: DiveAction): Promise<string | undefined>;
  /**
   * Waits until Studio has done what the step asked for; longer for what may only be loading. True
   * if Studio had work to do, which counts as done even when the page reads the same after it.
   */
  settle(patient?: boolean): Promise<boolean>;
}

export const DIVE_STEPS = 40;

/** What `act` returns when the user came in between. */
export const TAKEN_OVER = 'not done, the user took over';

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

/** Looks, asks for the next steps, does them and looks again, until it is told that the request is finished. */
export async function runDive<C extends DiveControl>(host: DiveHost<C>, earlier: readonly string[] = []): Promise<string> {
  const steps = [...earlier];
  const seen = new Map<string, number>();
  /** Every step so far on its screen. A new one is progress, after which an old one may be right again, such as opening the same menu. */
  const known = new Set<string>();
  let invalid = 0;
  let count = 0;
  let last: DiveOutcome | undefined;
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
    last = 'failed';
    if (!control || control.rule() === 'never') { steps.push(`${step.action} ${step.target}: there is no such control on the screen`); return; }
    const done = clip(`${step.action} "${clip(control.name, 80)}"${'text' in step ? ` with "${clip(step.text, 120)}"` : ''}`, 230);
    const changed = () => control.stale() || control.rule() === 'never';
    if (changed()) { steps.push(`${done}: not done, the control has changed`); return; }
    const allowed = control.rule() !== 'confirm' || await host.allow(control, step);
    if (allowed !== true) last = allowed ? 'taken' : 'refused';
    if (allowed !== true) { steps.push(`${done}: ${allowed ? 'not done, the user spoke instead of answering' : 'the user refused this'}`); return; }
    if (changed()) { steps.push(`${done}: not done, the control has changed`); return; }
    const problem = await host.act(control, step);
    let worked = await host.settle();
    let after = host.look().text;
    // What the step opens may still be loading.
    if (!problem && after === before && !worked) { worked = await host.settle(true); after = host.look().text; }
    steps.push(`${done}: ${problem ? clip(problem, 60) : after !== before ? 'done'
      : worked ? 'done, Studio worked and the screen reads the same as before' : 'nothing on the screen changed'}`);
    last = problem ? problem === TAKEN_OVER ? 'taken' : 'failed' : after === before && !worked ? 'same' : 'done';
    return last === 'done' ? after : undefined;
  };
  while (count < DIVE_STEPS) {
    await ready();
    const screen = host.look();
    let answer: DiveStep[];
    try { answer = await host.ask(screen.text, steps, last); }
    catch (error) {
      // A small model may miss the format once. Twice in a row, it cannot do this.
      if (!(error instanceof Error) || error.message !== 'invalid' || ++invalid > 1) throw error;
      count++;
      continue;
    }
    invalid = 0;
    last = undefined;
    let now: string | undefined = screen.text;
    for (const step of answer) {
      if (count++ >= DIVE_STEPS) throw new Error('steps');
      // The user changed something meanwhile, so the step is about an old screen.
      if (await ready()) {
        steps.push('The user took over for a while. Look at the screen again.');
        // A step of this answer that was done before is told instead.
        last ??= 'taken';
        break;
      }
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
