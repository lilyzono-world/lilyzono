import { USER_SAYS, type DiveStep } from './agent-commands.js';
import type { DiveRule } from './lily-dive-rules.js';

/** A control as the model sees it. `stale` tells whether it is still the same one. */
export type DiveControl = { kind: string; name: string; rule: DiveRule; stale(): boolean };
export type DiveScreen<C extends DiveControl> = { text: string; controls: ReadonlyMap<number, C> };
export type DiveAction = Extract<DiveStep, { target: number }>;

export interface DiveHost<C extends DiveControl> {
  look(): DiveScreen<C>;
  ask(screen: string, steps: readonly string[]): Promise<DiveStep>;
  /** Waits while the user has the app. True if they took it since the last call. */
  ready(): Promise<boolean>;
  /** What the user said to LilyDive since the last call. */
  said(): string | undefined;
  /** 'spoke': the user said something instead of answering, which `said` then tells. */
  allow(control: C, step: DiveAction): Promise<boolean | 'spoke'>;
  /** Does the step. Returns why it did not work, or nothing. */
  act(control: C, step: DiveAction): Promise<string | undefined>;
  settle(): Promise<void>;
}

export const DIVE_STEPS = 40;

/**
 * Words that act at once, without asking the model, when they are all the user said. DeskDive does
 * the same for "stop". No word allows a step: anyone in the room, or a video, could say it.
 */
const SPOKEN = {
  stop: ['dừng', 'dừng lại', 'dừng ngay', 'thôi', 'hủy', 'huỷ', 'stop', 'cancel'],
  pause: ['tạm dừng', 'đợi đã', 'đợi chút', 'chờ chút', 'khoan', 'khoan đã', 'pause', 'wait', 'hold on'],
  resume: ['tiếp tục', 'tiếp đi', 'làm tiếp', 'làm tiếp đi', 'continue', 'go on', 'resume'],
  refuse: ['không', 'không được', 'đừng', 'no', 'don\'t'],
  allow: ['có', 'được', 'đồng ý', 'cho phép', 'ok', 'okay', 'yes', 'allow'],
} as const;
export type SpokenCommand = keyof typeof SPOKEN;

export function spokenCommand(text: string): SpokenCommand | undefined {
  const words = text.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}' ]/gu, ' ').replace(/ +/gu, ' ').trim();
  return (Object.keys(SPOKEN) as SpokenCommand[]).find(command => (SPOKEN[command] as readonly string[]).includes(words));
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

/** Looks, asks for one step, does it and looks again, until the model says it is finished. */
export async function runDive<C extends DiveControl>(host: DiveHost<C>, earlier: readonly string[] = []): Promise<string> {
  const steps = [...earlier];
  const seen = new Map<string, number>();
  let invalid = 0;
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
  for (let count = 0; count < DIVE_STEPS; count++) {
    await ready();
    const screen = host.look();
    let step: DiveStep;
    try { step = await host.ask(screen.text, steps); }
    catch (error) {
      // A small model may miss the format once. Twice in a row, it cannot do this.
      if (!(error instanceof Error) || error.message !== 'invalid' || ++invalid > 1) throw error;
      continue;
    }
    invalid = 0;
    // The user changed something while the model was thinking, so its step is about an old screen.
    if (await ready()) { steps.push('The user took over for a while. Look at the screen again.'); continue; }
    if (step.action === 'finish') return step.text;
    const same = `${JSON.stringify(step)}\n${screen.text}`;
    const times = (seen.get(same) ?? 0) + 1;
    seen.set(same, times);
    if (times >= DIVE_REPEATS) throw new Error('stuck');
    if (step.action === 'wait') { await host.settle(); steps.push('wait'); continue; }
    const control = screen.controls.get(step.target);
    if (!control || control.rule === 'never') { steps.push(`${step.action} ${step.target}: there is no such control on the screen`); continue; }
    const done = clip(`${step.action} "${clip(control.name, 80)}"${'text' in step ? ` with "${clip(step.text, 120)}"` : ''}`, 230);
    const allowed = control.rule !== 'confirm' || await host.allow(control, step);
    if (allowed !== true) { steps.push(`${done}: ${allowed ? 'not done, the user spoke instead of answering' : 'the user refused this'}`); continue; }
    if (control.stale()) { steps.push(`${done}: not done, the control has changed`); continue; }
    const problem = await host.act(control, step);
    await host.settle();
    steps.push(problem ? `${done}: ${clip(problem, 60)}` : host.look().text === screen.text ? `${done}: nothing on the screen changed` : `${done}: done`);
  }
  throw new Error('steps');
}
