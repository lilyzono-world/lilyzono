import { engineHeard, engineListen, engineOpenListening } from '../translation/native-engine.js';

const LISTEN_RATE = 16_000;
/** The speech model takes 30 seconds at a time. */
const MAX_SECONDS = 29;
/** Quiet after which the user has finished, and how long to wait for the first word. */
const DONE_SECONDS = 1.2;
const PATIENCE_SECONDS = 8;
/** Without any sound from the microphone for this long, not even silence, it does not work. */
const DEAD_CHECKS = 12;
/** While waiting without end, only the last second is kept, for the start of the first word. */
const WAIT_SECONDS = 4;
const KEEP_SECONDS = 1;
const CHECK_MS = 250;

/** The result of `work`, or the signal's error as soon as it is aborted. */
function until<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    signal.addEventListener('abort', abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

/** The user's microphone, on until `close`. */
export class Microphone {
  #chunks: Float32Array[] = [];
  /** Chunks received so far. */
  received = 0;
  #closed = false;
  private constructor(private readonly stream: MediaStream, private readonly context: AudioContext) {}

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
  }
}

export interface Listening {
  signal: AbortSignal;
  /** Ends the recording now, with what was said so far. */
  enough?: AbortSignal;
  /** Wait for as long as nobody speaks. */
  patient?: boolean;
  /** The user has begun to speak, and has finished. */
  begun?: () => void;
  ended?: () => void;
}

/** What the user says next, or null when nothing was heard. Aborted, it turns the microphone off at once. */
export async function listen(microphone: Microphone, { signal, enough, patient, begun, ended }: Listening): Promise<string | null> {
  signal.throwIfAborted();
  const off = () => microphone.close();
  signal.addEventListener('abort', off);
  let opened: Promise<void> | undefined;
  let received = microphone.received;
  let dead = 0;
  try {
    for (;;) {
      await new Promise(resolve => { window.setTimeout(resolve, CHECK_MS); });
      signal.throwIfAborted();
      dead = microphone.received === received ? dead + 1 : 0;
      received = microphone.received;
      if (microphone.lost || dead >= DEAD_CHECKS) throw new Error('microphone');
      const stop = enough?.aborted;
      const samples = microphone.samples();
      const seconds = samples.length / LISTEN_RATE;
      const { speech, quiet } = await until(signal, engineHeard(samples));
      if (speech && !opened) {
        // The model loads while the user is still speaking.
        opened = engineOpenListening();
        opened.catch(() => undefined);
        begun?.();
      }
      if (opened) {
        if (!stop && quiet < DONE_SECONDS && seconds < MAX_SECONDS) continue;
        ended?.();
        // What is said from now on belongs to the next request.
        microphone.forget(samples.length);
        await until(signal, opened);
        return await until(signal, engineListen(samples));
      }
      if (stop || (!patient && seconds >= PATIENCE_SECONDS)) return null;
      if (seconds >= WAIT_SECONDS && patient) microphone.forget(samples.length - KEEP_SECONDS * LISTEN_RATE);
    }
  } catch (error) {
    // The model may still be loading; it is freed once it has.
    void opened?.then(() => engineListen(new Float32Array())).catch(() => undefined);
    throw error;
  } finally { signal.removeEventListener('abort', off); }
}
