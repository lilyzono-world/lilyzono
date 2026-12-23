export const RequestJsonOp = {
  SPOKEN_COMMAND: 78,
  UNDERSTAND_REQUEST: 79,
} as const;

/** A word that acts at once when it is all the user said to LilyDive. */
export type SpokenCommand = 'stop' | 'pause' | 'resume' | 'refuse' | 'allow' | 'mute' | 'close' | 'companion' | 'agent';

/** Something in Studio that LilyDive can press or choose from; see crates/pipeline/src/request.rs. */
export interface RequestControl {
  key: string;
  name: string;
  on?: boolean;
  options?: string[];
  chosen?: number;
  near: boolean;
}

/**
 * Presses `controls[control]` or chooses its option. `on`: what a switch is to be, where pressing it
 * again would undo it. `aside`: the user has not named this step, the work after it needs it.
 */
export interface RequestAct {
  control: number;
  option: number | null;
  on: boolean | null;
  aside: boolean;
}

export interface RequestJsonContract {
  78: {
    req: { text: string };
    res: { command: SpokenCommand | null };
  };
  79: {
    req: { text: string; controls: RequestControl[] };
    res: { acts: RequestAct[] | null };
  };
}
