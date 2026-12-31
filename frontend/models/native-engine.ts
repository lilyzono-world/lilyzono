/**
 * Client for the inference engine built into Lilyzono Desktop
 * (desktop/src/engine.rs, crates/engine). The app serves it at
 * ENGINE_ORIGIN to its own Studio window only; browsers never see it, and
 * Studio does not try to reach it outside the app.
 *
 * The engine and Studio's WASM core share their processing (crates/pipeline),
 * so a page cleaned by the engine matches one cleaned in the browser.
 */
import type { UiLanguage } from '../i18n.js';
import { downloadMessage, PREPARING_MODEL } from './model-fetch.js';
import type { OcrEvidenceRead, ProgressCallback } from '../types/domain.js';

export const ENGINE_ORIGIN = 'https://lilyzono-engine.localhost';

const FLAG = /[?&]engine=1(?:&|$)/;

export interface EngineStatus {
  engine: string;
  /** `retry`: ready, but LaMa could not be downloaded; the app tries again when it is asked. */
  state: { phase: 'idle' | 'loading' | 'downloading' | 'ready' | 'failed'; retry?: boolean; error?: string; file?: string; received?: number; total?: number };
  highres: string | null;
  lama: string | null;
  /** The optional CUDA pack for NVIDIA cards; null in builds without it. */
  cuda?: EngineCuda | null;
  /** The optional OpenVINO pack for machines without a usable GPU. */
  openvino?: EnginePack | null;
  /** Runs the whole HighRes layout (/highres/layout); absent before app 0.9. */
  layout?: boolean;
  /** The app came with the speech models, for the /speech routes. */
  speech?: boolean;
  /** /speech/languages, /speech/fetch and `only`. Absent before app 0.17. */
  speechLanguages?: boolean;
  /** The /read routes: finding and reading the text of a page. Absent before app 0.13. */
  reader?: EngineReader;
}

interface EngineReader {
  phase: 'idle' | 'downloading' | 'loading' | 'ready' | 'failed';
  provider?: string;
  received?: number;
  total?: number;
  error?: string | null;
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

/** How long work waits for the service worker. After that it is tried without. */
const CONTROL_LIMIT = 15_000;

/**
 * Inside the app, WebView2 hands over the script of a worker that was started by another worker (HighRes, the
 * threads of ONNX Runtime) only when the request passes through Studio's service worker, see desktop/src/studio.rs.
 * That one is installed anew each time the app starts. Work started before it takes the requests of this page, or
 * after its registration was lost to a reload, would fail with "Could not start Layout HighRes".
 */
export async function nestedWorkersReady(): Promise<void> {
  const sw = typeof document === 'undefined' ? undefined : globalThis.navigator?.serviceWorker;
  if (!sw || !engineRequested()) return;
  const end = performance.now() + CONTROL_LIMIT;
  while (!sw.controller && performance.now() < end) {
    // Gives the registration that is there, or makes one.
    const registration = await sw.register('./sw.js', { scope: './', updateViaCache: 'none' }).catch(() => undefined);
    // A page that was still loading when the worker took over the others is left out until it asks.
    registration?.active?.postMessage('claim');
    if (!sw.controller) await new Promise(done => setTimeout(done, 50));
  }
}

/** Adds ?engine=1 to a worker URL when this context may use the engine. */
export function withEngineFlag(url: string): string {
  return engineRequested() ? `${url}${url.includes('?') ? '&' : '?'}engine=1` : url;
}

const RECHECK_MS = 500;
/** After a failure the app tries again when it is asked, once a minute. */
const FAILED_MS = 30_000;
/** The app is stuck when its state stays the same this long. */
const STUCK_MS = 120_000;

let known: EngineStatus | undefined;
let pending: Promise<EngineStatus | undefined> | undefined;
let checkedAt = -Infinity;
let broken = false;

function readStatus(query = ''): Promise<EngineStatus | undefined> {
  return fetch(`${ENGINE_ORIGIN}/status${query}`, { cache: 'no-store', signal: AbortSignal.timeout(3000) })
    .then(response => response.ok ? response.json() as Promise<EngineStatus> : undefined)
    .catch(() => undefined);
}

/** True when LaMa is already ready; do not start preparation for optional work. */
export async function engineLamaIsReady(): Promise<boolean> {
  if (!engineRequested() || broken) return false;
  if (known?.lama) return true;
  const status = await readStatus('?prepare=0');
  return !broken && Boolean(status?.lama);
}

/**
 * The engine's state. The first call also starts its preparation (model
 * download and loading) in the app. Rechecks until ready.
 */
export function engineStatus(): Promise<EngineStatus | undefined> {
  if (!engineRequested() || broken) return Promise.resolve(undefined);
  if (known?.state.phase === 'ready' && !known.state.retry) return Promise.resolve(known);
  if (pending) return pending;
  if (performance.now() - checkedAt < (known?.state.phase === 'failed' || known?.state.retry ? FAILED_MS : RECHECK_MS)) return Promise.resolve(known);
  checkedAt = performance.now();
  pending = readStatus()
    .then(status => {
      known = status ?? known;
      // An app without the engine answers nothing; stop asking.
      if (!known) broken = true;
      return known;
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

/**
 * True when the engine has this model loaded and has not failed in this context. Waits while the app is still
 * downloading or loading it: the browser would download its own copy and take minutes for the same page.
 */
export async function engineReady(model: 'highres' | 'lama', progress?: ProgressCallback): Promise<boolean> {
  let last = '', since = performance.now();
  for (;;) {
    const status = await engineStatus();
    if (status?.[model]) return true;
    const state = status?.state;
    if (!state || state.phase === 'ready' || state.phase === 'failed') return false;
    const current = JSON.stringify(state);
    if (current !== last) { last = current; since = performance.now(); }
    else if (performance.now() - since > STUCK_MS) return false;
    progress?.(state.phase === 'downloading' ? downloadMessage(state.received ?? 0, state.total ?? 0) : PREPARING_MODEL);
    await new Promise(resolve => setTimeout(resolve, RECHECK_MS));
  }
}

let reads: Promise<boolean> | undefined;
let readsUntil = 0;
let readsBroken = false;

/**
 * True when the app finds and reads text. While it is still getting ready, the browser does it if `saved` says
 * that it has its own copy of the models; otherwise this waits, so that they are not downloaded twice.
 */
export function engineReads(saved: () => Promise<boolean>, progress?: ProgressCallback): Promise<boolean> {
  if (!engineRequested() || broken || readsBroken) return Promise.resolve(false);
  if (reads && performance.now() < readsUntil) return reads;
  readsUntil = Infinity;
  reads = (async () => {
    let last = '', since = performance.now();
    for (;;) {
      const reader = (await readStatus('?prepare=0'))?.reader;
      if (reader?.phase === 'ready') return true;
      if (!reader || reader.phase === 'failed') { readsUntil = performance.now() + FAILED_MS; return false; }
      if (reader.phase === 'idle') await post('/read/open', '');
      if (await saved()) { readsUntil = performance.now() + RECHECK_MS; return false; }
      const current = JSON.stringify(reader);
      if (current !== last) { last = current; since = performance.now(); }
      else if (performance.now() - since > STUCK_MS) { readsUntil = performance.now() + FAILED_MS; return false; }
      progress?.(reader.phase === 'downloading' ? downloadMessage(reader.received ?? 0, reader.total ?? 0) : PREPARING_MODEL);
      await new Promise(resolve => setTimeout(resolve, RECHECK_MS));
    }
  })().catch(error => { stopEngineReads(error); return false; });
  return reads;
}

/** The browser reads from now on. The rest of the engine goes on. */
export function stopEngineReads(reason: unknown): void {
  readsBroken = true;
  console.warn('Lilyzono engine, reading:', reason);
}

type Views = ReadonlyArray<{ left: number; top: number; width: number; height: number }>;

/** What the detector finds in each view of an RGBA page: 300 rows of left, top, right, bottom, score and label. */
export async function engineReadViews(
  rgba: Uint8ClampedArray<ArrayBuffer>, width: number, height: number, views: Views, cpu: boolean, picture?: string,
): Promise<Float64Array[]> {
  const list = views.map(view => [view.left, view.top, view.width, view.height].join()).join(';');
  const response = await post(`/read/views?width=${width}&height=${height}&views=${list}&device=${cpu ? 'cpu' : 'gpu'}${picture ? `&picture=${picture}` : ''}`, rgba);
  const values = new Float64Array(await response.arrayBuffer());
  const size = 300 * 6;
  if (values.length !== views.length * size) throw new Error('Engine detections have the wrong size');
  return views.map((_, index) => values.subarray(index * size, (index + 1) * size));
}

/** The same for a picture of the followed window, which the app has itself. Undefined when it has let go of it. */
export const engineReadHeld = (picture: string, width: number, height: number, views: Views, cpu: boolean): Promise<Float64Array[] | undefined> =>
  engineReadViews(new Uint8ClampedArray(), width, height, views, cpu, picture).catch(() => undefined);

/** The Japanese text in each RGBA crop, and how sure the model is of it. */
export async function engineReadCrops(
  crops: ReadonlyArray<{ data: Uint8ClampedArray<ArrayBuffer>; width: number; height: number }>, cpu: boolean,
): Promise<OcrEvidenceRead[]> {
  const sizes = crops.map(({ width, height }) => `${width},${height}`).join(';');
  const response = await post(`/read/crops?sizes=${sizes}&device=${cpu ? 'cpu' : 'gpu'}`, new Blob(crops.map(crop => crop.data)));
  const read = await response.json() as OcrEvidenceRead[];
  if (read.length !== crops.length) throw new Error('Engine texts do not match the crops');
  return read;
}

/** True when the engine can return a page's finished HighRes layout. */
export async function engineHasLayout(): Promise<boolean> {
  return (await engineStatus())?.layout === true;
}

/** True when the app came with the speech models. They need neither the graphics card nor the page models. */
export async function engineHasSpeech(): Promise<boolean> {
  return (await engineStatus())?.speech === true;
}

/** A language the engine can recognize when it is told that it is spoken. */
export interface SpeechLanguage {
  code: string;
  /** Its model is on this computer. */
  ready: boolean;
  /** Size of the download. */
  bytes: number;
  /** How much of it is there, while it is downloaded. */
  received: number | null;
}

/** The languages to pick from; none with an app that only knows Vietnamese and English. */
export async function engineSpeechLanguages(): Promise<SpeechLanguage[]> {
  if (!(await engineStatus())?.speechLanguages) return [];
  const response = await fetch(`${ENGINE_ORIGIN}/speech/languages`, { cache: 'no-store' });
  if (!response.ok) throw new Error(await response.text());
  return response.json() as Promise<SpeechLanguage[]>;
}

/** Downloads the model of a language, and resolves once it is there. */
export async function engineFetchSpeech(language: string): Promise<void> {
  await post(`/speech/fetch?only=${language}`, '');
}

/** Loads the speech models, so that they are ready when the user has finished speaking. `only` is the language they have picked. */
export async function engineOpenListening(only?: string): Promise<void> {
  await post(only ? `/speech/open?only=${only}` : '/speech/open', '');
}

/** Frees the speech models. */
export async function engineCloseListening(): Promise<void> {
  await post('/speech/close', '');
}

/** Whether anyone spoke in these samples (mono, 16 kHz), and the seconds of quiet since. */
export async function engineHeard(samples: Float32Array): Promise<{ speech: boolean; quiet: number }> {
  return (await post('/speech/heard', owned(samples))).json() as Promise<{ speech: boolean; quiet: number }>;
}

/** What was said in these samples, or null when nobody spoke. Both languages of Studio are understood, `language` being the likelier one, unless the user speaks `only` another. */
export async function engineListen(samples: Float32Array, language: UiLanguage, only?: string): Promise<string | null> {
  return ((await (await post(`/speech/listen?language=${language}${only ? `&only=${only}` : ''}`, owned(samples))).json()) as { text: string | null }).text;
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
  // Without a type of content the browser need not ask first whether it may send this.
  const response = await fetch(`${ENGINE_ORIGIN}${path}`, { method: 'POST', body, cache: 'no-store' });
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
