export type DetectionBoxTuple = [number, number, number, number, number, number];

const area = ([l, t, r, b]: DetectionBoxTuple): number => (r - l) * (b - t);

// The Rust layout keeps scores at or above .30. Preserve which proposals
// were corroborated only by the small-text fallback for cleanup verification.
export const CORROBORATED_SMALL_SCORE = 0.301;

function intersect(
  [left, top, right, bottom]: DetectionBoxTuple,
  [l, t, r, b]: DetectionBoxTuple,
): number {
  return (
    Math.max(0, Math.min(r, right) - Math.max(l, left)) *
    Math.max(0, Math.min(b, bottom) - Math.max(t, top))
  );
}

// Only filter *supplemental* detections. Never reclassify the detector's own
// dialogue or remove a primary result. Fine rules, borders and specks often
// repeat at exactly the same location in overlapping crops.
function plausibleEffect(box: DetectionBoxTuple): boolean {
  const width = box[2] - box[0], height = box[3] - box[1];
  const short = Math.min(width, height);
  return box[5] === 2 && box.every(Number.isFinite) && box[4] >= 0 && box[4] <= 1 &&
    short >= 8 && Math.max(width, height) <= 10 * short && area(box) >= 144;
}

// Label 0 is a speech balloon, 1 is dialogue. A cropped view may recognize
// speech missed on the full page. Protect text even from a larger overlapping
// effect, but let an effect merely touching a balloon rim through.
function speechGuard(boxes: ReadonlyArray<DetectionBoxTuple>): (candidate: DetectionBoxTuple) => boolean {
  const speech = boxes.filter(box =>
    ((box[5] === 1 && box[4] >= 0.20) || (box[5] === 0 && box[4] >= 0.55)) &&
    box[2] > box[0] && box[3] > box[1],
  );
  return candidate => speech.some(box => {
    const shared = intersect(candidate, box);
    if (box[5] === 0) return shared >= 0.80 * area(candidate);
    const overlap = box[4] >= 0.30 ? 0.30 : 0.65;
    return shared >= overlap * Math.min(area(candidate), area(box));
  });
}

export function uncertainEffects(
  views: ReadonlyArray<ReadonlyArray<DetectionBoxTuple>>,
  accepted: ReadonlyArray<DetectionBoxTuple>,
): DetectionBoxTuple[] {
  const seen = accepted.filter(box => box[5] !== 0 && box[4] >= 0.30);
  const candidates = views.flat();
  const protectedSpeech = speechGuard([...accepted, ...candidates]);
  const proposals = candidates
    .filter(box => {
      const width = box[2] - box[0], height = box[3] - box[1];
      return plausibleEffect(box) && box[4] >= 0.13 && Math.min(width, height) >= 12 &&
        Math.max(width, height) <= 320 && !protectedSpeech(box);
    })
    .sort((a, b) => b[4] - a[4]);
  const ranked: DetectionBoxTuple[] = [];
  for (const box of proposals) {
    if ([...seen, ...ranked].some(other => intersect(box, other) > 0.50 * Math.min(area(box), area(other)))) {
      continue;
    }
    ranked.push(box);
    if (ranked.length === 4) break;
  }
  return ranked;
}

export function confirmedZoomEffect(
  proposal: DetectionBoxTuple,
  enlarged: ReadonlyArray<DetectionBoxTuple>,
): DetectionBoxTuple | undefined {
  if (!plausibleEffect(proposal)) return undefined;
  const protectedSpeech = speechGuard(enlarged);
  if (protectedSpeech(proposal)) return undefined;
  const confirmed = enlarged
    .filter(box => {
      if (!plausibleEffect(box) || box[4] < 0.43 || protectedSpeech(box)) return false;
      const shared = intersect(box, proposal);
      return shared >= 0.55 * (area(box) + area(proposal) - shared);
    })
    .sort((a, b) => b[4] - a[4])[0];
  return confirmed && [confirmed[0], confirmed[1], confirmed[2], confirmed[3], 0.30, 2];
}

export function supplementalEffects(
  primary: ReadonlyArray<DetectionBoxTuple>,
  tiles: ReadonlyArray<ReadonlyArray<DetectionBoxTuple>>,
  cleanup = false,
): DetectionBoxTuple[] {
  const groups: Array<{ best: DetectionBoxTuple; scans: Set<number> }> = [];
  const fullText = primary.filter(box => box[5] !== 0 && box[4] >= 0.30);
  const crops = tiles.flat();
  const protectedSpeech = speechGuard([...primary, ...crops]);
  const weakPageEffects = primary.filter(box => plausibleEffect(box) && box[4] >= 0.03 && box[4] < 0.30);
  const cropEffects = crops.filter(box => plausibleEffect(box) && box[4] >= 0.07 && !protectedSpeech(box));
  if (cleanup) weakPageEffects.sort((a, b) => area(a) - area(b));
  for (const [index, candidates] of tiles.entries()) {
    for (const effect of candidates) {
      if (
        effect[4] < 0.18 ||
        !plausibleEffect(effect) || protectedSpeech(effect) ||
        fullText.some(box => intersect(effect, box) > 0.70 * Math.min(area(effect), area(box)))
      ) {
        continue;
      }
      const group = groups.find(({ best }) => {
        const shared = intersect(effect, best);
        return shared >= 0.65 * (area(effect) + area(best) - shared);
      });
      if (!group) groups.push({ best: effect, scans: new Set([index]) });
      else {
        group.scans.add(index);
        if (effect[4] > group.best[4]) group.best = effect;
      }
    }
  }
  // A weak SFX needs matching boxes from two different views of the page.
  const accepted: DetectionBoxTuple[] = groups.flatMap(({ best, scans }) => {
    // A lone crop just above the normal page cutoff is often a texture.
    // Use the zoom confidence cutoff unless another view corroborates it.
    if (scans.size < 2 && best[4] < 0.43) return [];
    if (best[4] >= 0.30) return [best];
    const confirmed = best.slice() as DetectionBoxTuple;
    confirmed[4] = 0.30;
    return [confirmed];
  });
  for (const effect of weakPageEffects) {
    if (
      protectedSpeech(effect) ||
      [...fullText, ...accepted].some(box => intersect(effect, box) > 0.70 * Math.min(area(effect), area(box)))
    ) {
      continue;
    }
    // The page and a zoomed view can both see a faint effect without either
    // scoring it like dialogue. Require close agreement between those views.
    const threshold = effect[4] < 0.15 ? 0.16 : 0.07;
    const matching = cropEffects.filter(box => {
      const shared = intersect(box, effect);
      return shared >= 0.74 * (area(box) + area(effect) - shared);
    });
    if (matching.some(box => box[4] >= threshold)) {
      accepted.push([effect[0], effect[1], effect[2], effect[3], 0.30, 2]);
    } else if (cleanup && effect[4] >= 0.05) {
      const zoomed = matching.find(box => box[4] >= 0.10 && Math.min(box[2] - box[0], box[3] - box[1]) >= 20);
      if (zoomed) accepted.push([zoomed[0], zoomed[1], zoomed[2], zoomed[3], CORROBORATED_SMALL_SCORE, 2]);
    }
  }
  return accepted;
}
