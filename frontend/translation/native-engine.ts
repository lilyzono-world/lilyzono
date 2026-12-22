/**
 * Client for the inference engine built into Lilyzono Desktop
 * (desktop/src/engine.rs, crates/engine). The app serves it at
 * ENGINE_ORIGIN to its own Studio window only; browsers never see it, and
 * Studio does not try to reach it outside the app.
 *
 * The engine and Studio's WASM core share their processing (crates/pipeline),
 * so a page cleaned by the engine matches one cleaned in the browser.
 */
export const ENGINE_ORIGIN = 'https://lilyzono-engine.localhost';

const FLAG = /[?&]engine=1(?:&|$)/;

export interface EngineStatus {
  engine: string;
  state: { phase: 'idle' | 'loading' | 'downloading' | 'ready' | 'failed'; error?: string; file?: string; received?: number; total?: number };
  highres: string | null;
  lama: string | null;
  /** The optional CUDA pack for NVIDIA cards; null in builds without it. */
  cuda?: EngineCuda | null;
  /** The optional OpenVINO pack for machines without a usable GPU. */
  openvino?: EnginePack | null;
  /** Runs the whole HighRes layout (/highres/layout); absent before app 0.9. */
  layout?: boolean;
  /** Has the /speech routes; absent in app 0.9.9 and earlier. */
  speech?: boolean;
  /** Runs JVR models with llama.cpp (/jvr); absent in app 0.9.9 and earlier. */
  jvr?: boolean;
}

/** A JVR model of the engine: `done` of `bytes` while it downloads. */
export interface EngineJvr {
  state: 'absent' | 'downloading' | 'ready' | 'failed';
  bytes: number;
  done?: number;
  error?: string;
}

/** An optional speech model: `done` of `bytes` while it downloads. */
/** The optional download that turns speech into text. */
export interface EngineSpeech {
  state: 'absent' | 'downloading' | 'ready' | 'failed';
  bytes: number;
  done?: number;
  error?: string;
}

/**
 * absent: not downloaded. downloading: done/total bytes. restart: downloaded,
 * used after the app restarts. active: in use. failed: download or CUDA
 * failed (error); the app keeps using DirectML.
 */
export interface EnginePack {
  state: 'absent' | 'downloading' | 'restart' | 'active' | 'failed';
  bytes: number;
  done?: number;
  total?: number;
  error?: string;
}

interface EngineCuda extends EnginePack {
  driver: boolean;
}

/** True in the app's Studio page, and in workers started from it with ?engine=1. */
export function engineRequested(): boolean {
  if (FLAG.test(globalThis.location?.search || '')) return true;
  return typeof document !== 'undefined' && document.documentElement?.dataset?.shell === 'desktop';
}

/** Adds ?engine=1 to a worker URL when this context may use the engine. */
export function withEngineFlag(url: string): string {
  return engineRequested() ? `${url}${url.includes('?') ? '&' : '?'}engine=1` : url;
}

let known: EngineStatus | undefined;
let pending: Promise<EngineStatus | undefined> | undefined;
let checkedAt = -Infinity;
let broken = false;

/**
 * The engine's state. The first call also starts its preparation (model
 * download and loading) in the app. Rechecks every few seconds until ready.
 */
export function engineStatus(): Promise<EngineStatus | undefined> {
  if (!engineRequested() || broken) return Promise.resolve(undefined);
  if (known?.state.phase === 'ready' || known?.state.phase === 'failed') return Promise.resolve(known);
  if (pending) return pending;
  if (performance.now() - checkedAt < 3000) return Promise.resolve(known);
  checkedAt = performance.now();
  pending = fetch(`${ENGINE_ORIGIN}/status`, { cache: 'no-store', signal: AbortSignal.timeout(3000) })
    .then(response => response.ok ? response.json() as Promise<EngineStatus> : undefined)
    .catch(() => undefined)
    .then(status => {
      known = status;
      // An app without the engine answers nothing; stop asking.
      if (!status) broken = true;
      return status;
    })
    .finally(() => { pending = undefined; });
  return pending;
}

/** Starts downloading the CUDA pack (about 1.5 GB) in the app. */
export async function engineInstallCuda(): Promise<EngineCuda> {
  return installPack('cuda') as Promise<EngineCuda>;
}

/** Starts downloading the OpenVINO pack (about 80 MB) in the app. */
export async function engineInstallOpenVino(): Promise<EnginePack> {
  return installPack('openvino');
}

async function installPack(name: 'cuda' | 'openvino'): Promise<EnginePack> {
  const response = await fetch(`${ENGINE_ORIGIN}/${name}/install`, { method: 'POST', cache: 'no-store' });
  if (!response.ok) throw new Error(await response.text().catch(() => `Engine error ${response.status}`));
  return response.json() as Promise<EnginePack>;
}

/** True when the engine has this model loaded and has not failed in this context. */
export async function engineReady(model: 'highres' | 'lama'): Promise<boolean> {
  const status = await engineStatus();
  return status?.state.phase === 'ready' && Boolean(status[model]);
}

/** True when the engine can return a page's finished HighRes layout. */
export async function engineHasLayout(): Promise<boolean> {
  return (await engineStatus())?.layout === true;
}

/** State of the speech models, or nothing when the app has none or is still starting. */
export async function engineSpeech(): Promise<EngineSpeech | undefined> {
  const status = await engineStatus();
  if (!status?.speech || !['ready', 'failed'].includes(status.state.phase)) return undefined;
  const response = await fetch(`${ENGINE_ORIGIN}/speech`, { cache: 'no-store' });
  return response.ok ? response.json() as Promise<EngineSpeech> : undefined;
}

export async function engineInstallSpeech(): Promise<EngineSpeech> {
  return (await post('/speech/install', '')).json() as Promise<EngineSpeech>;
}

/** Loads the speech model, so that it is ready when the user has finished speaking. */
export async function engineOpenListening(): Promise<void> {
  await post('/speech/listen/open', '');
}

/** Whether anyone spoke in these samples (mono, 16 kHz), and the seconds of quiet since. */
export async function engineHeard(samples: Float32Array): Promise<{ speech: boolean; quiet: number }> {
  return (await post('/speech/heard', owned(samples))).json() as Promise<{ speech: boolean; quiet: number }>;
}

/** What was said in these samples, or null when nobody spoke. No samples free the model. */
export async function engineListen(samples: Float32Array): Promise<string | null> {
  return ((await (await post('/speech/listen', owned(samples))).json()) as { text: string | null }).text;
}

/** The JVR models the engine can run, by their name in Studio, or nothing when it has none. */
export async function engineJvr(): Promise<Record<string, EngineJvr> | undefined> {
  if (!(await engineStatus())?.jvr) return undefined;
  const response = await fetch(`${ENGINE_ORIGIN}/jvr`, { cache: 'no-store' });
  return response.ok ? response.json() as Promise<Record<string, EngineJvr>> : undefined;
}

/**
 * install downloads a model; stop breaks off a download or a translation; close also
 * frees the graphics card; remove deletes the models.
 */
export async function engineJvrDo(action: 'install' | 'stop' | 'close' | 'remove', model = ''): Promise<void> {
  await post(`/jvr/${action}?model=${encodeURIComponent(model)}`, '');
}

/** One chat completion. The app cannot see an aborted fetch, so an abort is sent on its own. */
export async function engineJvrChat(model: string, request: object, signal?: AbortSignal): Promise<unknown> {
  signal?.throwIfAborted();
  const stop = () => { engineJvrDo('stop').catch(() => {}); };
  signal?.addEventListener('abort', stop, { once: true });
  try {
    return await (await post(`/jvr/chat?model=${encodeURIComponent(model)}`, JSON.stringify(request))).json();
  } catch (error) {
    signal?.throwIfAborted();
    throw error;
  } finally {
    signal?.removeEventListener('abort', stop);
  }
}

/** Stops using the engine in this context after an error; the browser path takes over. */
export function disableEngine(reason: unknown): void {
  if (broken) return;
  broken = true;
  console.warn('Lilyzono engine:', reason);
}

/** fetch and Blob need an ArrayBuffer-backed view; WASM memory may be shared. */
function owned(view: Float32Array): Float32Array<ArrayBuffer> {
  return view.buffer instanceof ArrayBuffer ? view as Float32Array<ArrayBuffer> : new Float32Array(view);
}

async function post(path: string, body: BodyInit): Promise<Response> {
  const response = await fetch(`${ENGINE_ORIGIN}${path}`, {
    method: 'POST', body, cache: 'no-store', headers: { 'Content-Type': 'application/octet-stream' },
  });
  if (!response.ok) throw new Error(await response.text().catch(() => `Engine error ${response.status}`));
  return response;
}

interface EngineHighRes {
  id: string;
  labels: Float32Array;
  boxes: Float32Array;
  provider: string;
  inferenceMs: number;
}

async function highResResult(response: Response): Promise<EngineHighRes> {
  const values = new Float32Array(await response.arrayBuffer());
  if (values.length !== 1500 + 1200) throw new Error('Engine HighRes output has the wrong size');
  return {
    id: response.headers.get('X-Engine-Id') ?? '',
    labels: values.subarray(0, 1500),
    boxes: values.subarray(1500),
    provider: response.headers.get('X-Engine-Provider') ?? '',
    inferenceMs: Number(response.headers.get('X-Engine-Ms')) || 0,
  };
}

/** HighRes from the page's RGB bytes (width x height x 3). The app resizes and
 * normalizes with the same Rust code as Studio's core, so the 44 MB tensor
 * never crosses the boundary. */
export async function engineHighResPage(rgb: Uint8Array, width: number, height: number, cpu: boolean): Promise<EngineHighRes> {
  const response = await post(`/highres/page?width=${width}&height=${height}&device=${cpu ? 'cpu' : 'gpu'}`, new Uint8Array(rgb));
  return highResResult(response);
}

/** The page's finished HighRes layout from its RGB bytes (width x height x 3):
 * the layout's numbers as little-endian f64, then its mask bytes. The model
 * and everything after it run in the app; no mask logits cross. */
export async function engineHighResLayout(
  rgb: Uint8Array, width: number, height: number, cpu: boolean, rtl: boolean,
): Promise<{ body: ArrayBuffer; provider: string; inferenceMs: number }> {
  const response = await post(`/highres/layout?width=${width}&height=${height}&device=${cpu ? 'cpu' : 'gpu'}&rtl=${rtl ? 1 : 0}`, new Uint8Array(rgb));
  return {
    body: await response.arrayBuffer(),
    provider: response.headers.get('X-Engine-Provider') ?? '',
    inferenceMs: Number(response.headers.get('X-Engine-Ms')) || 0,
  };
}

/** Mask logits of the given queries from the last HighRes run. */
export async function engineHighResMasks(id: string, queries: number[], side: number): Promise<Map<number, Float32Array>> {
  const unique = [...new Set(queries)];
  const result = new Map<number, Float32Array>();
  if (!unique.length) return result;
  const response = await post(`/highres/masks?id=${encodeURIComponent(id)}`, new Uint32Array(unique));
  const values = new Float32Array(await response.arrayBuffer());
  const area = side * side;
  if (values.length !== unique.length * area) throw new Error('Engine HighRes masks have the wrong size');
  unique.forEach((query, index) => result.set(query, values.subarray(index * area, (index + 1) * area)));
  return result;
}

/** LaMa on one window: RGB (3xHxW) and mask (HxW) in, 3xHxW out. */
export async function engineLama(rgb: Float32Array, mask: Float32Array, width: number, height: number, cpu: boolean): Promise<Float32Array> {
  const response = await post(`/lama?width=${width}&height=${height}&device=${cpu ? 'cpu' : 'gpu'}`, new Blob([owned(rgb), owned(mask)]));
  const values = new Float32Array(await response.arrayBuffer());
  if (values.length !== width * height * 3) throw new Error('Engine LaMa output has the wrong size');
  return values;
}
