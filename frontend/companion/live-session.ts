import type { StudioTranslationSettings } from '../editor/process.js';
import type { DetectedLayoutEntry, DialogueEntry } from '../types/domain.js';
import type { LiveResult, PreviousFrame } from './live-strip.js';

type Stats = {
  readMs: number;
  translateMs: number;
  renderMs: number;
  input: number | null;
  output: number | null;
  reused: number;
};

export type LiveOptions = { session: number; mode: 'fast' | 'quality'; onStats: (stats: Stats) => void };
export type CompanionRequest = { context?: string[]; onUsage: (usage: { input: number; output: number }) => void };

const MAX_FRAMES = 6;
const MAX_BYTES = 64 * 1024 * 1024;
const MAX_LINES = 256;

type Line = { translation: string; context: string };
class Session {
  readonly controller = new AbortController();
  readonly frames = new Map<string, LiveResult>();
  readonly lines = new Map<string, Line>();
  previous?: PreviousFrame;
  queue = Promise.resolve();

  constructor(readonly key: string) {}

  remember(key: string, frame: ImageData, result: LiveResult): void {
    this.previous = { frame, result };
    this.frames.delete(key);
    this.frames.set(key, result);
    let bytes = 0;
    for (const cached of this.frames.values()) bytes += cached.pixels?.data.byteLength ?? 0;
    for (const [id, cached] of this.frames) {
      if (this.frames.size <= MAX_FRAMES && bytes <= MAX_BYTES) break;
      this.frames.delete(id);
      bytes -= cached.pixels?.data.byteLength ?? 0;
    }
  }
}

let current: Session | undefined;

export function resetLiveSession(): void {
  current?.controller.abort();
  current = undefined;
}

const keyOf = (entry: Pick<DetectedLayoutEntry, 'kind' | 'ja'>): string => `${entry.kind}:${entry.ja.trim()}`;

/** Stage new lines until the frame finishes. Never reuse a previous balloon's geometry. */
export class LiveJob {
  readonly stats: Stats = { readMs: 0, translateMs: 0, renderMs: 0, input: null, output: null, reused: 0 };
  readonly start = performance.now();
  private readonly pending = new Map<string, Line>();

  constructor(readonly session: Session, readonly mode: LiveOptions['mode'], readonly signal: AbortSignal) {}

  async translate(
    source: DetectedLayoutEntry[],
    request: (missing: DetectedLayoutEntry[], companion: CompanionRequest) => Promise<DialogueEntry[]>,
  ): Promise<DialogueEntry[]> {
    const missing = new Map<string, DetectedLayoutEntry>();
    const lines = this.session.lines;
    for (const entry of source) {
      const key = keyOf(entry);
      if (!lines.has(key) && !missing.has(key)) missing.set(key, entry);
    }
    this.stats.reused += source.length - missing.size;
    if (missing.size) {
      const context = Array.from(lines.values()).slice(-6).map(line => line.context);
      const translated = await request([...missing.values()], {
        ...(context.length ? { context } : {}),
        onUsage: ({ input, output }) => {
          this.stats.input = (this.stats.input ?? 0) + input;
          this.stats.output = (this.stats.output ?? 0) + output;
        },
      });
      this.signal.throwIfAborted();
      for (const { ja, translation, kind } of translated) {
        if (translation.trim() && translation.trim() !== ja.trim()) {
          this.pending.set(keyOf({ ja, kind }), { translation, context: `${ja} → ${translation}`.slice(0, 320) });
        }
      }
    }
    return source.map(entry => {
      const key = keyOf(entry);
      const line = lines.get(key) ?? this.pending.get(key);
      if (line) this.pending.set(key, line);
      return { ...entry, translation: line?.translation ?? '' };
    });
  }

  commit(): void {
    const lines = this.session.lines;
    for (const [key, line] of this.pending) {
      lines.delete(key);
      lines.set(key, line);
      if (lines.size > MAX_LINES) lines.delete(lines.keys().next().value!);
    }
  }
}

export function liveFrame(
  frame: ImageData, settings: StudioTranslationSettings, signal: AbortSignal, live: LiveOptions,
  process: (job: LiveJob) => Promise<LiveResult>,
): Promise<ImageData | null> {
  signal.throwIfAborted();
  const { translationModel, apiKeyConfig: api, sourceLang, target, readingOrder, cleanupStrategy, keepScreentone, sfxMode } = settings;
  const key = JSON.stringify([live.session, live.mode, translationModel, api?.provider, api?.model, api?.baseUrl,
    sourceLang, target, readingOrder, cleanupStrategy, keepScreentone, sfxMode]);
  if (current?.key !== key) {
    resetLiveSession();
    current = new Session(key);
  }
  const session = current;
  const active = AbortSignal.any([signal, session.controller.signal]);
  // One ordered stream per window: overlapping jobs see the preceding result before
  // issuing OCR or provider requests. A failed job must not poison the next frame.
  const work = session.queue.then(async () => {
    active.throwIfAborted();
    const job = new LiveJob(session, live.mode, active);
    const digest = await crypto.subtle.digest('SHA-256', frame.data);
    active.throwIfAborted();
    const id = `${frame.width}x${frame.height}:${new Uint8Array(digest).join('.')}`;
    const cached = session.frames.get(id);
    const result = cached ?? await process(job);
    active.throwIfAborted();
    if (cached) {
      job.stats.readMs = performance.now() - job.start;
      job.stats.reused = cached.bands.length;
    }
    job.commit();
    session.remember(id, frame, result);
    live.onStats(job.stats);
    return result.pixels;
  });
  session.queue = work.then(() => {}, () => {});
  return work;
}
