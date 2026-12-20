import { requireEditorCore } from '../local-typeset/wasm.js';
import { type DialogueKind, type OcrEvidenceRead } from '../types/domain.js';
import { type EditorCoreExports, wasmF64, wasmU8 } from '../types/wasm.js';

// Checks whether OCR readings across views confirm Japanese lettering. The
// rules run in crates/pipeline::evidence; this file moves the UTF-8 strings
// and confidence scores across the WASM boundary.

let encoder: TextEncoder | undefined;

function loadReads(core: EditorCoreExports, reads: ReadonlyArray<OcrEvidenceRead>): EditorCoreExports {
  const encode = encoder ??= new TextEncoder();
  const encoded = reads.map(read => encode.encode(read.text));
  let total = 0;
  for (const bytes of encoded) total += bytes.length;
  // Either call can grow the core's memory, which detaches earlier views.
  const textPtr = core.prepare_evidence_text(total);
  const metaPtr = core.prepare_evidence_reads(reads.length);
  const textOut = wasmU8(core, textPtr, total);
  const metaOut = wasmF64(core, metaPtr, reads.length * 2);
  let offset = 0;
  for (let i = 0; i < reads.length; i++) {
    const bytes = encoded[i];
    textOut.set(bytes, offset);
    offset += bytes.length;
    metaOut[i * 2] = bytes.length;
    metaOut[i * 2 + 1] = reads[i].confidence;
  }
  return core;
}

function kindCode(kind: DialogueKind): number {
  return kind === 'dialogue' ? 0 : kind === 'free_text' ? 1 : 2;
}

export function corroboratedJapanesePhrase(reads: ReadonlyArray<OcrEvidenceRead>): boolean {
  const core = loadReads(requireEditorCore(), reads);
  return Boolean(core.corroborated_japanese_phrase());
}

export function corroboratedJapaneseBlock(reads: ReadonlyArray<OcrEvidenceRead>, score: number): boolean {
  const core = loadReads(requireEditorCore(), reads);
  return Boolean(core.corroborated_japanese_block(score));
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
  const core = loadReads(requireEditorCore(), reads);
  return Boolean(core.confirmed_scene_japanese(japanesePage, support, matched, isolatedEffect, sfx));
}

/** Whether the manga reader confirms text read on the white-ink view. */
export function confirmedWhiteReading(
  negative: ReadonlyArray<OcrEvidenceRead>,
  manga: OcrEvidenceRead,
  { japanesePage, matched, sfx }: { japanesePage: boolean; matched: boolean; sfx: boolean },
): boolean {
  const core = loadReads(requireEditorCore(), [...negative, manga]);
  return Boolean(core.confirmed_white_reading(japanesePage, matched, sfx));
}

/** Whether every reading is confidently Latin text. */
export function latinReadings(reads: ReadonlyArray<OcrEvidenceRead>): boolean {
  return Boolean(loadReads(requireEditorCore(), reads).latin_readings());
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
  const core = loadReads(requireEditorCore(), reads);
  return Boolean(core.confirmed_japanese(kindCode(kind), separated, japanesePage, detected, inBalloon));
}

export function corroboratedOutlinedJapanese(
  reads: ReadonlyArray<OcrEvidenceRead>,
  isolated: OcrEvidenceRead,
  contrast: OcrEvidenceRead,
): boolean {
  const core = loadReads(requireEditorCore(), [...reads, isolated, contrast]);
  return Boolean(core.corroborated_outlined_japanese());
}

export function confirmedWhiteJapanese(reads: ReadonlyArray<OcrEvidenceRead>): boolean {
  const core = loadReads(requireEditorCore(), reads);
  return Boolean(core.confirmed_white_japanese());
}

export function numericCaptionEvidence(reads: ReadonlyArray<OcrEvidenceRead>): boolean {
  const core = loadReads(requireEditorCore(), reads);
  return Boolean(core.numeric_caption_evidence());
}
