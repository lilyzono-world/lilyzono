import type { CleanupStrategy } from '../types/domain.js';

export const DEFAULT_CLEANUP_STRATEGY: CleanupStrategy = 'koharu';
export const LIGHT_CLEANUP = { strategy: 'safe', detector: 'legacy' } as const;

export function cleanupLayoutDetector(strategy?: CleanupStrategy) {
  return strategy === LIGHT_CLEANUP.strategy ? LIGHT_CLEANUP.detector : undefined;
}

export function defaultCleanupStrategy(): CleanupStrategy {
  const phone = /iPhone|iPod|Android.*Mobile|Windows Phone/i.test(globalThis.navigator?.userAgent ?? '')
    || globalThis.matchMedia?.('(max-width: 760px) and (pointer: coarse)').matches;
  return phone ? LIGHT_CLEANUP.strategy : DEFAULT_CLEANUP_STRATEGY;
}

// Increment when automatic cleanup changes, so raw chapters do not reuse
// results produced by an older mask/reconstruction pipeline.
export const CLEANUP_REVISION = 25;
