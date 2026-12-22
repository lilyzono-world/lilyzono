import { engineDraft, engineHeard, engineListen, engineOpenListening } from '../translation/native-engine.js';

const LISTEN_RATE = 16_000;
/** The speech model takes 30 seconds at a time. */
const MAX_SECONDS = 29;
/**
 * Quiet after which the user has finished, and after which the words are recognized already in case
 * they have. DeskDive ends a request at 0.6 seconds as well. In 184 seconds of read-out sentences
 * 25 pauses were longer than this, and 40 longer than 0.4 seconds.
 */
const DONE_SECONDS = 0.6;
const EARLY_SECONDS = 0.1;
/** While the user speaks, the engine gets the recording so far each time this much was added. */
const DRAFT_SECONDS = 1;
/** Without any sound from the microphone for this long, not even silence, it does not work. */
const DEAD_CHECKS = 60;
/** Until someone speaks, only the last second is kept, for the start of the first word. */
const WAIT_SECONDS = 4;
const KEEP_SECONDS = 1;
const CHECK_MS = 50;

/** The result of `work`, or the signal's error as soon as it is aborted. */
function until<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    signal.addEventListener('abort', abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

/** The user's microphone, on until `close`. The speech model is loaded for as long. */
export class Microphone {
  #chunks: Float32Array[] = [];
  /** Chunks received so far. */
  received = 0;
  /** Resolves once the speech model is loaded. */
  readonly model = engineOpenListening();
  #closed = false;
  private constructor(private readonly stream: MediaStream, private readonly context: AudioContext) {
    this.model.catch(() => undefined);
  }

  static async open(signal: AbortSignal): Promise<Microphone> {
    const asked = navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    let stream: MediaStream;
    try {
      stream = await until(signal, asked);
    } catch {
      // The user may still allow it after they have stopped waiting.
      asked.then(late => { for (const track of late.getTracks()) track.stop(); }, () => undefined);
      signal.throwIfAborted();
      throw new Error('microphone');
    }
    let context: AudioContext | undefined;
    try {
      signal.throwIfAborted();
      context = new AudioContext({ sampleRate: LISTEN_RATE });
      const version = typeof __HASH_MICROPHONE__ === 'string' ? __HASH_MICROPHONE__ : 'dev';
      await context.audioWorklet.addModule(`/assets/microphone.js?v=${version}`);
      signal.throwIfAborted();
      const microphone = new Microphone(stream, context);
      const node = new AudioWorkletNode(context, 'microphone', { numberOfOutputs: 0 });
      node.port.onmessage = ({ data }: MessageEvent<Float32Array>) => { microphone.#chunks.push(data); microphone.received++; };
      context.createMediaStreamSource(stream).connect(node);
      return microphone;
    } catch (error) {
      for (const track of stream.getTracks()) track.stop();
      await context?.close();
      throw error;
    }
  }

  /** Everything heard and not forgotten yet. */
  samples(): Float32Array {
    const samples = new Float32Array(this.#chunks.reduce((total, chunk) => total + chunk.length, 0));
    let at = 0;
    for (const chunk of this.#chunks) { samples.set(chunk, at); at += chunk.length; }
    this.#chunks = [samples];
    return samples;
  }

  /** Forgets the first `count` samples. */
  forget(count = Infinity): void { this.#chunks = [this.samples().slice(count)]; }

  /** The microphone was unplugged or its permission taken away. */
  get lost(): boolean { return this.stream.getTracks().some(track => track.readyState === 'ended'); }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const track of this.stream.getTracks()) track.stop();
    void this.context.close();
    // It may still be loading; it is freed once it has.
    void this.model.then(() => engineListen(new Float32Array())).catch(() => undefined);
  }
}

export interface Listening {
  signal: AbortSignal;
  /** The user has begun to speak, and has finished. */
  begun?: () => void;
  ended?: () => void;
  /** Words recognized in a pause, after which the user may still go on. */
  heard?: (text: string) => void;
  /** The seconds of quiet after which these words are a whole request, when the usual ones are too many. */
  enough?: (text: string) => number | undefined;
}

/** The recognition of the first `length` samples, begun before it is certain that the user has finished. */
type Recognition = { length: number; text: Promise<string | null>; words?: string | null };

/** What the user says next, however long that takes, or null when no words were heard. Aborted, it turns the microphone off at once. */
export async function listen(microphone: Microphone, { signal, begun, ended, heard, enough }: Listening): Promise<string | null> {
  signal.throwIfAborted();
  const off = () => microphone.close();
  signal.addEventListener('abort', off);
  let spoken = false;
  let early: Recognition | undefined;
  let drafting = false;
  let drafted = 0;
  let received = microphone.received;
  let dead = 0;
  try {
    for (;;) {
      await new Promise(resolve => { window.setTimeout(resolve, CHECK_MS); });
      signal.throwIfAborted();
      dead = microphone.received === received ? dead + 1 : 0;
      received = microphone.received;
      if (microphone.lost || dead >= DEAD_CHECKS) throw new Error('microphone');
      const samples = microphone.samples();
      const seconds = samples.length / LISTEN_RATE;
      const { speech, quiet } = await until(signal, engineHeard(samples));
      if (speech && !spoken) {
        spoken = true;
        drafted = seconds;
        begun?.();
      }
      if (!spoken) {
        if (seconds >= WAIT_SECONDS) microphone.forget(samples.length - KEEP_SECONDS * LISTEN_RATE);
        continue;
      }
      // The user went on speaking after those samples.
      if (early && quiet < (samples.length - early.length) / LISTEN_RATE) early = undefined;
      const done = quiet >= DONE_SECONDS || seconds >= MAX_SECONDS;
      // The engine drops the work on a recording as soon as it gets a newer one.
      if (!early && (done || quiet >= EARLY_SECONDS)) {
        drafted = seconds;
        const text = microphone.model.then(() => engineListen(samples));
        const recognition: Recognition = { length: samples.length, text };
        early = recognition;
        text.then(words => {
          recognition.words = words;
          if (words && early === recognition && !signal.aborted) heard?.(words);
        }, () => undefined);
      } else if (!early && !drafting && seconds - drafted >= DRAFT_SECONDS) {
        drafting = true;
        drafted = seconds;
        // An error comes again with the whole recording.
        microphone.model.then(() => engineDraft(samples)).catch(() => undefined).finally(() => { drafting = false; });
      }
      if (!early || !(done || (early.words && quiet >= (enough?.(early.words) ?? DONE_SECONDS)))) continue;
      ended?.();
      // What is said from now on belongs to the next request.
      microphone.forget(samples.length);
      return await until(signal, early.text);
    }
  } finally { signal.removeEventListener('abort', off); }
}
