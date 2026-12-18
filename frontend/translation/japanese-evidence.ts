import { pageJson, requireEditorCore } from '../local-typeset/wasm.js';
import { type DialogueKind, type OcrEvidenceRead } from '../types/domain.js';
import { TranslationJsonOp } from '../types/wasm-translation.js';

export function corroboratedJapanesePhrase(reads: ReadonlyArray<OcrEvidenceRead>): boolean {
  return pageJson(requireEditorCore(), TranslationJsonOp.JAPANESE_EVIDENCE, {
    kind: 'phrase',
    reads,
  }).confirmed;
}

export function corroboratedJapaneseBlock(reads: ReadonlyArray<OcrEvidenceRead>, score: number): boolean {
  return pageJson(requireEditorCore(), TranslationJsonOp.JAPANESE_EVIDENCE, {
    kind: 'block',
    reads,
    score,
  }).confirmed;
}

export function confirmedSceneJapanese(
  reads: ReadonlyArray<OcrEvidenceRead>,
  {
    japanesePage = false,
    support = 0,
    matched = false,
    isolatedEffect = false,
    sfx = false,
  }: { japanesePage?: boolean; support?: number; matched?: boolean; isolatedEffect?: boolean; sfx?: boolean } = {},
): boolean {
  return pageJson(requireEditorCore(), TranslationJsonOp.JAPANESE_EVIDENCE, {
    kind: 'scene',
    reads,
    japanesePage,
    support,
    matched,
    isolatedEffect,
    sfx,
  }).confirmed;
}

export function confirmedJapanese(
  reads: ReadonlyArray<OcrEvidenceRead>,
  kind: DialogueKind,
  {
    separated = false,
    japanesePage = false,
    detected = false,
    inBalloon = false,
  }: { separated?: boolean; japanesePage?: boolean; detected?: boolean; inBalloon?: boolean } = {},
): boolean {
  return pageJson(requireEditorCore(), TranslationJsonOp.JAPANESE_EVIDENCE, {
    kind: 'confirmed',
    reads,
    dialogueKind: kind,
    separated,
    japanesePage,
    detected,
    inBalloon,
  }).confirmed;
}

export function corroboratedOutlinedJapanese(
  reads: ReadonlyArray<OcrEvidenceRead>,
  isolated: OcrEvidenceRead,
  contrast: OcrEvidenceRead,
): boolean {
  return pageJson(requireEditorCore(), TranslationJsonOp.JAPANESE_EVIDENCE, {
    kind: 'outlined',
    reads,
    isolated,
    contrast,
  }).confirmed;
}

export function confirmedWhiteJapanese(reads: ReadonlyArray<OcrEvidenceRead>): boolean {
  return pageJson(requireEditorCore(), TranslationJsonOp.JAPANESE_EVIDENCE, {
    kind: 'white',
    reads,
  }).confirmed;
}

export function numericCaptionEvidence(reads: ReadonlyArray<OcrEvidenceRead>): boolean {
  return pageJson(requireEditorCore(), TranslationJsonOp.JAPANESE_EVIDENCE, {
    kind: 'numeric',
    reads,
  }).confirmed;
}
