import type { CleanupStrategy } from '../types/domain.js';

export const DEFAULT_CLEANUP_STRATEGY: CleanupStrategy = 'koharu';
export const LIGHT_CLEANUP = { strategy: 'safe', detector: 'legacy' } as const;

export function cleanupLayoutDetector(strategy?: CleanupStrategy) {
  return strategy === LIGHT_CLEANUP.strategy ? LIGHT_CLEANUP.detector : undefined;
}

/** The two modes offered to users: HighRes on an NVIDIA GPU, or HighRes on the CPU. */
export type ProcessingMode = 'koharu' | 'medium';
export const NVIDIA_MODE: ProcessingMode = 'koharu';
export const CPU_MODE: ProcessingMode = 'medium';

/**
 * Saved settings and chapters may still name the retired light mode ('safe').
 * Anything that is not the NVIDIA mode runs the strongest CPU pipeline.
 */
export function processingMode(value: unknown): ProcessingMode | undefined {
  if (value === NVIDIA_MODE || value === CPU_MODE) return value as ProcessingMode;
  return value === LIGHT_CLEANUP.strategy ? CPU_MODE : undefined;
}

let nvidia: boolean | undefined;

/** WebGL names the GPU the browser renders with; WebView2 in the app uses the high-performance one. */
export function hasNvidiaGpu(): boolean {
  if (nvidia !== undefined) return nvidia;
  nvidia = false;
  try {
    const canvas = globalThis.document?.createElement('canvas');
    const gl = canvas?.getContext('webgl') ?? canvas?.getContext('experimental-webgl');
    if (gl && 'getExtension' in gl) {
      const info = gl.getExtension('WEBGL_debug_renderer_info');
      const renderer = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
      nvidia = /nvidia|geforce|rtx|quadro/i.test(String(renderer ?? ''));
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
  } catch {}
  return nvidia;
}

export function defaultCleanupStrategy(): ProcessingMode {
  return hasNvidiaGpu() ? NVIDIA_MODE : CPU_MODE;
}

// Increment when automatic cleanup changes, so raw chapters do not reuse
// results produced by an older mask/reconstruction pipeline.
export const CLEANUP_REVISION = 27;
