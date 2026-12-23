import { t, tf } from '../i18n.js';
import type { DiveStep } from '../agent/agent-commands.js';
import type { DiveOutcome } from './lily-dive-run.js';

/** One thing LilyDive does without asking the model. */
export type KnownStep = {
  /** As it is called now. The button that translates has the number of the open page in its name. */
  readonly name: string;
  /** For a list, the option to choose. */
  option?: string;
  /** The user has not named it, so it is only worth a word when it is done. */
  aside: boolean;
  /** It is like that now, so there is nothing to do. */
  already(): boolean;
  /** Shows something or changes a setting. Work on pages, and what waits for the user, is not light. */
  light: boolean;
  /** The control to press next for it, which may be the menu or tab it is in. */
  next(): { element: object; last: boolean } | undefined;
  /** Why Studio cannot do it as it is set now. A model may still find a way. */
  lacks?(): string | undefined;
};

const doneText = ({ name, option }: Pick<KnownStep, 'name' | 'option'>, already = false) => already
  ? option === undefined ? tf('dive.already', '“{name}” đã như vậy rồi.', { name }) : tf('dive.alreadyChosen', '“{name}” đang là “{option}” rồi.', { name, option })
  : option === undefined ? tf('dive.clicked', 'Đã bấm “{name}”.', { name }) : tf('dive.chosen', 'Đã chọn “{option}” trong “{name}”.', { name, option });

/**
 * Answers for the model as long as the request only names what is in Studio. The steps go the same
 * way as those of the model, with the same rules and questions.
 */
export class KnownRequest {
  readonly #done: string[] = [];
  /** The step pressed last, with the name its control had then. */
  #asked: Pick<KnownStep, 'name' | 'option'> | undefined;
  constructor(private steps: KnownStep[]) {}

  /** The user said more: after this, or instead of it. */
  add(steps: KnownStep[], instead: boolean) { this.steps = instead ? steps : [...this.steps, ...steps]; }

  /** The next steps, or nothing when it takes the model to go on. */
  ask(controls: ReadonlyMap<number, { element: object }>, last: DiveOutcome | undefined): DiveStep[] | undefined {
    if (this.#asked && this.steps.length && (last === 'done' || last === 'same')) {
      this.#done.push(doneText(this.#asked));
      this.steps = this.steps.slice(1);
    } else if (last === 'refused') {
      return this.#finish(t('dive.notAllowed', 'Không làm tiếp, vì bạn không cho phép.'));
    } else if (last === 'failed' || (last === 'same' && !this.#asked)) return undefined;
    this.#asked = undefined;
    while (this.steps[0]?.already()) {
      const [same, ...others] = this.steps;
      if (!same.aside) this.#done.push(doneText(same, true));
      this.steps = others;
    }
    const [step, ...rest] = this.steps;
    if (!step) return this.#finish();
    const next = step.next();
    const target = Array.from(controls).find(([, { element }]) => element === next?.element)?.[0];
    if (!next || target === undefined) return undefined;
    if (!next.last) return [{ action: 'click', target }];
    this.#asked = { name: step.name, option: step.option };
    const act: DiveStep = step.option === undefined ? { action: 'click', target } : { action: 'choose', target, text: step.option };
    return rest.length ? [act] : [act, ...this.#finish(doneText(step))];
  }

  /** What to say when there is no model to go on with, if Studio knows why it is needed. */
  stuck(): DiveStep[] | undefined {
    const why = this.steps[0]?.lacks?.();
    return why ? this.#finish(why) : undefined;
  }

  #finish(...more: string[]): DiveStep[] { return [{ action: 'finish', text: [...this.#done, ...more].join(' ') }]; }
}
