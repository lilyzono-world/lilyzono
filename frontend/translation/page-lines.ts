import { pageJson, requireEditorCore } from '../local-typeset/wasm.js';
import { type DetectedLayoutEntry, type SourceLanguage } from '../types/domain.js';
import {
  TranslationJsonOp,
  type WasmPageContext,
  type WasmPageReply,
  type WasmPageSummary,
} from '../types/wasm-translation.js';

export type Lines = Record<string, string>;

/** The key a line has in what is sent to the model; the first box is `B001`. */
export function bubbleId(index: number): string {
  return 'B' + String(index + 1).padStart(3, '0');
}

export const pageEntries = (entries: readonly DetectedLayoutEntry[]) =>
  entries.map(({ ja, kind, panel }) => ({ ja, kind, panel }));

export const pageSummaries = (pages: readonly WasmPageSummary[]): WasmPageSummary[] =>
  pages.map(page => ({ entries: page.entries.map(({ ja, translation }) => ({ ja, translation })) }));

/** The page's numbered lines, panels, recurring names and the pages before it. */
export function pageContext(
  entries: readonly DetectedLayoutEntry[],
  pages: readonly WasmPageSummary[],
  sourceLang: SourceLanguage,
): WasmPageContext {
  return pageJson(requireEditorCore(), TranslationJsonOp.PAGE_CONTEXT, {
    entries: pageEntries(entries),
    pages: pageSummaries(pages),
    sourceLang,
  });
}

/** Check the lines a model returned for a page, as the JSON object it wrote. */
export function checkPageReply(
  reply: string,
  context: WasmPageContext,
  options: { sourceLang: SourceLanguage; strict: boolean; repair: boolean },
): WasmPageReply {
  return pageJson(requireEditorCore(), TranslationJsonOp.PAGE_REPLY, {
    reply,
    source: context.source,
    previous: context.turns.at(-1),
    ...options,
  });
}
