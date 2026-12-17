// Limits apply to explicitly retained copies, not temporary reading history.
export const OFFLINE_MAX_CHAPTERS = 12;
export const OFFLINE_MAX_BYTES = 256 * 1024 * 1024;

export interface OfflinePin {
  id: string;
  label: string;
  total: number;
  /** Estimated bytes of originals and saved lettering for this chapter. */
  bytes: number;
}

export function offlineLimit(pins: ReadonlyArray<OfflinePin>, id: string, bytes: number): 'count' | 'size' | undefined {
  const others = pins.filter(pin => pin.id !== id);
  if (others.length >= OFFLINE_MAX_CHAPTERS) return 'count';
  if (bytes + others.reduce((sum, pin) => sum + pin.bytes, 0) > OFFLINE_MAX_BYTES) return 'size';
}

/** Approximate structured-clone cost without reading the contents of image blobs. */
export function letteringBytes(value: unknown, seen = new Set<object>()): number {
  if (typeof value === 'string') return 8 + 2 * value.length;
  if (value === null || typeof value !== 'object') return 8;
  if (seen.has(value)) return 8;
  seen.add(value);
  if (value instanceof Blob) return 64 + value.size;
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return 32 + value.byteLength;
  if (Array.isArray(value)) return 32 + value.reduce((sum, item) => sum + letteringBytes(item, seen), 0);
  return Object.entries(value).reduce((sum, [key, item]) => sum + 2 * key.length + letteringBytes(item, seen), 32);
}
