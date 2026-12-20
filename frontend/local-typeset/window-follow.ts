/**
 * Client of the app's own window capture (desktop/src/follow.rs). The app
 * takes the pictures, decides which frames are sent and lays the result over
 * the window; this module only carries them.
 */
import type { UiLanguage } from '../i18n.js';

const ORIGIN = 'https://lilyzono-windows.localhost';

export interface FollowStep {
  /** Counts the windows followed so far. Work for an earlier one is void. */
  session: number;
  /** The area changed, so what was shown over it is gone. */
  moved: boolean;
  cancel: number | null;
  start: number | null;
}

async function ask(method: 'GET' | 'POST', path: string, query: Record<string, string | number>, body?: BodyInit): Promise<Response> {
  const search = new URLSearchParams(Object.entries(query).map(([key, value]) => [key, String(value)]));
  const response = await fetch(`${ORIGIN}${path}?${search}`, { method, body, cache: 'no-store' });
  if (!response.ok) throw new Error(`${path} ${response.status}: ${await response.text()}`);
  return response;
}

/** Shows the companion, where the reader chooses the window, starts and pauses. */
export const showCompanion = async (lang: UiLanguage): Promise<void> => { await ask('POST', '/companion', { lang }); };

/** Waits up to 20 seconds for something to happen. */
export const nextStep = async (session: number): Promise<FollowStep> => (await ask('GET', '/next', { session })).json();

export async function framePicture(session: number, job: number): Promise<ImageData> {
  const response = await ask('GET', '/frame', { session, job });
  const [width, height] = ['X-Width', 'X-Height'].map(name => Number(response.headers.get(name)));
  return new ImageData(new Uint8ClampedArray(await response.arrayBuffer()), width, height);
}

/** What is being done with a frame, for the companion to show. */
export async function reportStep(session: number, job: number, step: 'reading' | 'translating', note: string): Promise<void> {
  await ask('POST', '/report', { session, job, step }, note);
}

/** Ends a job. The picture is laid over the window; without one, nothing was found. */
export async function finishFrame(session: number, job: number, picture?: ImageData): Promise<void> {
  await ask('POST', '/finish', { session, job }, picture?.data as Uint8ClampedArray<ArrayBuffer> | undefined);
}

export async function failFrame(session: number, job: number, reason: string): Promise<void> {
  await ask('POST', '/fail', { session, job }, reason);
}
