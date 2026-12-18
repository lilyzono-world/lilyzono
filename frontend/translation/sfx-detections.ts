import { pageJson, requireEditorCore } from '../local-typeset/wasm.js';
import { TranslationJsonOp } from '../types/wasm-translation.js';

export type DetectionBoxTuple = [number, number, number, number, number, number];

// The Rust layout keeps scores at or above .30. Preserve which proposals
// were corroborated only by the small-text fallback for cleanup verification.
export const CORROBORATED_SMALL_SCORE = 0.301;

export function uncertainEffects(
  views: ReadonlyArray<ReadonlyArray<DetectionBoxTuple>>,
  accepted: ReadonlyArray<DetectionBoxTuple>,
): DetectionBoxTuple[] {
  return (
    pageJson(requireEditorCore(), TranslationJsonOp.SFX_DETECTIONS, {
      kind: 'uncertain',
      views,
      accepted,
    }).boxes ?? []
  );
}

export function confirmedZoomEffect(
  proposal: DetectionBoxTuple,
  enlarged: ReadonlyArray<DetectionBoxTuple>,
): DetectionBoxTuple | undefined {
  return (
    pageJson(requireEditorCore(), TranslationJsonOp.SFX_DETECTIONS, {
      kind: 'confirmed_zoom',
      proposal,
      enlarged,
    }).box ?? undefined
  );
}

export function supplementalEffects(
  primary: ReadonlyArray<DetectionBoxTuple>,
  tiles: ReadonlyArray<ReadonlyArray<DetectionBoxTuple>>,
  cleanup = false,
): DetectionBoxTuple[] {
  return (
    pageJson(requireEditorCore(), TranslationJsonOp.SFX_DETECTIONS, {
      kind: 'supplemental',
      primary,
      tiles,
      cleanup,
    }).boxes ?? []
  );
}
