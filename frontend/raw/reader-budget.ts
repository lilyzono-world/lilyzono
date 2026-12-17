// Approximate decoded RGBA bytes, not compressed file size or a browser heap limit.
const MiB = 1024 * 1024;

export function readerBudget(total: number, mobile: boolean, memoryGiB?: number) {
  const constrained = mobile || (memoryGiB !== undefined && memoryGiB > 0 && memoryGiB <= 4);
  if (constrained) return { radius: 1, bytes: 32 * MiB, prefetchOcr: false };
  if (total >= 32) return { radius: 2, bytes: 64 * MiB, prefetchOcr: true };
  return { radius: 3, bytes: 96 * MiB, prefetchOcr: true };
}

interface DecodePage {
  image?: Blob;
  dimensions?: { width: number; height: number };
}

/** Visible pages always win, even for oversized strips. Spend the remainder nearest first. */
export function readerDecodeWindow(
  pages: readonly DecodePage[], current: number, required: ReadonlySet<number>, budget: ReturnType<typeof readerBudget>,
): Set<number> {
  const result = new Set<number>();
  let remaining = budget.bytes;
  function include(index: number, pinned: boolean): void {
    const page = pages[index];
    if (!page?.image || result.has(index)) return;
    const size = page.dimensions;
    const bytes = size ? size.width * size.height * 4 : 8 * MiB;
    if (!pinned && (bytes > remaining || result.size >= budget.radius * 2 + 1)) return;
    result.add(index);
    remaining -= bytes;
  }
  include(current, true);
  for (const index of required) include(index, true);
  for (let distance = 1; distance <= budget.radius; distance++) {
    include(current + distance, false);
    include(current - distance, false);
  }
  return result;
}
