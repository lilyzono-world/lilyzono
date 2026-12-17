import { trackFeatureUse } from './analytics.js';
import { setStatus } from './status.js';

export interface PhotoshopTarget {
  ticket: string;
  index: number;
}

const targets = new WeakMap<Blob, PhotoshopTarget>();
const route = (ticket: string): string => `/api/photoshop/${ticket}`;
export const photoshopTarget = (file: Blob): PhotoshopTarget | undefined => targets.get(file);

async function request(path: string, options?: RequestInit): Promise<Response> {
  const response = await fetch(path, {
    cache: 'no-store',
    signal: AbortSignal.timeout(60_000),
    ...options,
  });
  if (!response.ok) {
    const error = (await response.json().catch(() => ({}))) as { detail?: string };
    throw new Error(error.detail || 'Không kết nối được với Lilyzono for Photoshop.');
  }
  return response;
}

export async function importPhotoshop(
  acceptFiles: (files: File[]) => void,
  openLayers: (file: File) => Promise<boolean>,
): Promise<void> {
  if (location.origin !== 'http://127.0.0.1:16343') return;
  const ticket = location.hash.match(/^#photoshop=([a-zA-Z0-9]{24})$/)?.[1];
  if (!ticket) return;
  history.replaceState(history.state, '', location.pathname + location.search);
  try {
    const { pages, layers } = (await (await request(route(ticket))).json()) as {
      pages: string[];
      layers: boolean;
    };
    const files: File[] = [];
    for (const [index, name] of pages.entries()) {
      const blob = await (await request(`${route(ticket)}/${index}`)).blob();
      const file = new File([blob], name, { type: blob.type });
      targets.set(file, { ticket, index });
      files.push(file);
    }
    if (layers) await openLayers(files[0]);
    else acceptFiles(files);
    trackFeatureUse('photoshop_import');
  } catch (error) {
    setStatus(error instanceof Error ? error.message : String(error), true);
  }
}

export async function sendPhotoshop({ ticket, index }: PhotoshopTarget, psd: Blob): Promise<void> {
  await request(`${route(ticket)}/${index}`, { method: 'POST', body: psd });
  trackFeatureUse('photoshop_send');
}
