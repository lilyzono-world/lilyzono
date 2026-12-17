export interface VisionThreadOptions {
  cores?: number;
  memory?: number;
  isolated?: boolean;
  safe?: boolean;
}

// Parallelize inference inside one page; retain CPU capacity for the UI and
// avoid loading several copies of the models for a chapter.
export function chooseVisionThreads({
  cores = 2,
  memory,
  isolated = false,
  safe = false,
}: VisionThreadOptions = {}): number {
  if (!isolated || safe) return 1;
  const available = Number.isFinite(cores) ? Math.max(1, Math.floor(cores)) : 2;
  const limit = memory !== undefined && memory > 0 && memory <= 4 ? 2 : 8;
  return Math.max(1, Math.min(limit, available <= 4 ? Math.floor(available / 2) : available - 2));
}

export const visionThreads = chooseVisionThreads({
  cores: globalThis.navigator?.hardwareConcurrency,
  memory: globalThis.navigator?.deviceMemory,
  isolated: Boolean(globalThis.crossOriginIsolated && typeof SharedArrayBuffer === 'function'),
  safe: /[?&]cpu=1(?:&|$)/.test(globalThis.location?.search || ''),
});
