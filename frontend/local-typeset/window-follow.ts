/**
 * Client of the app's own window capture (desktop/src/follow.rs). The app
 * takes the pictures, decides which frames are sent and lays the result over
 * the window; this module only carries them.
 */
const ORIGIN = 'https://lilyzono-windows.localhost';

export interface OpenWindow {
  id: number;
  title: string;
  app: string;
}

export interface FollowStep {
  /** The area changed, so what was shown over it is gone. */
  moved: boolean;
  cancel: number | null;
  start: number | null;
  /** The window was closed or following has ended. */
  closed: boolean;
}

/** A position in the window as fractions of its width and height. */
export type Corner = [number, number];

async function ask(method: 'GET' | 'POST', path: string, query: Record<string, number> = {}, body?: BodyInit): Promise<Response> {
  const search = new URLSearchParams(Object.entries(query).map(([key, value]) => [key, String(value)]));
  const response = await fetch(`${ORIGIN}${path}?${search}`, { method, body, cache: 'no-store' });
  if (!response.ok) throw new Error(`${path} ${response.status}: ${await response.text()}`);
  return response;
}

async function pixels(response: Response): Promise<ImageData> {
  const [width, height] = ['X-Width', 'X-Height'].map(name => Number(response.headers.get(name)));
  return new ImageData(new Uint8ClampedArray(await response.arrayBuffer()), width, height);
}

export const listWindows = async (): Promise<OpenWindow[]> => (await ask('GET', '/list')).json();

/** The window as it looks now; `max` limits the longer side. */
export const windowPicture = async (id: number, max?: number): Promise<ImageData> =>
  pixels(await ask('GET', '/picture', max ? { id, max } : { id }));

/** Starts following an area and returns the session the other calls take. */
export async function followWindow(id: number, [x0, y0]: Corner, [x1, y1]: Corner): Promise<number> {
  return (await (await ask('POST', '/follow', { id, x0, y0, x1, y1 })).json()).session;
}

/** Waits up to 20 seconds for something to happen. */
export const nextStep = async (session: number): Promise<FollowStep> => (await ask('GET', '/next', { session })).json();

export const framePicture = async (session: number, job: number): Promise<ImageData> =>
  pixels(await ask('GET', '/frame', { session, job }));

/** Ends a job. With a picture, resolves to whether it was laid over the window. */
export async function finishFrame(session: number, job: number, picture?: ImageData): Promise<boolean> {
  return (await (await ask('POST', '/finish', { session, job }, picture?.data as Uint8ClampedArray<ArrayBuffer> | undefined)).json()).shown;
}

export const stopFollowing = async (session: number): Promise<void> => { await ask('POST', '/stop', { session }); };
