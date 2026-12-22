import type { DiveStep } from './agent-commands.js';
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
  allow(control: C, step: DiveAction): Promise<boolean>;
  /** Does the step. Returns why it did not work, or nothing. */
  act(control: C, step: DiveAction): Promise<string | undefined>;
  settle(): Promise<void>;
}

export const DIVE_STEPS = 40;
/** The same step on the same screen: a third time will not change anything either. */
const DIVE_REPEATS = 3;

const clip = (text: string, max: number) => Array.from(text.replace(/\s+/gu, ' ').trim()).slice(0, max).join('');

/** Looks, asks for one step, does it and looks again, until the model says it is finished. */
export async function runDive<C extends DiveControl>(host: DiveHost<C>): Promise<string> {
  const steps: string[] = [];
  const seen = new Map<string, number>();
  let invalid = 0;
  for (let count = 0; count < DIVE_STEPS; count++) {
    await host.ready();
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
    if (await host.ready()) { steps.push('The user took over for a while. Look at the screen again.'); continue; }
    if (step.action === 'finish') return step.text;
    const same = `${JSON.stringify(step)}\n${screen.text}`;
    const times = (seen.get(same) ?? 0) + 1;
    seen.set(same, times);
    if (times >= DIVE_REPEATS) throw new Error('stuck');
    if (step.action === 'wait') { await host.settle(); steps.push('wait'); continue; }
    const control = screen.controls.get(step.target);
    if (!control || control.rule === 'never') { steps.push(`${step.action} ${step.target}: there is no such control on the screen`); continue; }
    const done = clip(`${step.action} "${clip(control.name, 80)}"${'text' in step ? ` with "${clip(step.text, 120)}"` : ''}`, 230);
    if (control.rule === 'confirm' && !await host.allow(control, step)) { steps.push(`${done}: the user refused this`); continue; }
    if (control.stale()) { steps.push(`${done}: not done, the control has changed`); continue; }
    const problem = await host.act(control, step);
    await host.settle();
    steps.push(problem ? `${done}: ${clip(problem, 60)}` : host.look().text === screen.text ? `${done}: nothing on the screen changed` : `${done}: done`);
  }
  throw new Error('steps');
}
