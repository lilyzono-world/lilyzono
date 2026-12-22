import { editorCore, pageJson } from '../local-typeset/wasm.js';
import type { DetectedLayoutEntry, ProgressCallback } from '../types/domain.js';
import { TranslationJsonOp, type WasmPageReply, type WasmPageSummary } from '../types/wasm-translation.js';
import { BROWSER_MODELS, browserChat, type JvrModel } from './browser-llm.js';
import { pageEntries, pageSummaries, type Lines } from './page-lines.js';

/** Translate a Japanese page into Vietnamese; the lines come back under their bubble keys. */
export async function translateJvrPage(
  model: JvrModel,
  entries: readonly DetectedLayoutEntry[],
  options: {
    pages: readonly WasmPageSummary[];
    guide: string;
    progress: ProgressCallback;
    signal?: AbortSignal;
  },
): Promise<Lines> {
  const { guide, progress, signal } = options;
  const { label } = BROWSER_MODELS[model];
  const core = await editorCore();
  const planned = pageJson(core, TranslationJsonOp.JVR_PAGE_PLAN, {
    entries: pageEntries(entries),
    pages: pageSummaries(options.pages),
    guide,
  });
  if (!planned.ok) throw new Error(planned.error);
  const { plan } = planned;
  const total = plan.rows.length;
  const done: Lines = {};

  async function ask(content: string, start: number, end: number, retry: boolean): Promise<WasmPageReply> {
    const reply = await browserChat(
      model,
      {
        messages: [
          { role: 'system', content: plan.systemPrompt },
          { role: 'user', content },
        ],
        // The same request at temperature 0 would only repeat the reply that was refused.
        temperature: retry ? 0.4 : 0,
        top_k: 64,
        top_p: 0.9,
        seed: 1412,
        max_tokens: 1600,
        penalty_repeat: 1.0,
        chat_template_kwargs: { enable_thinking: false },
        abortSignal: signal,
      },
      progress,
    );
    signal?.throwIfAborted();
    const choice = reply.choices?.[0];
    const raw = choice?.finish_reason === 'stop' ? (choice.message?.content ?? '') : '';
    return pageJson(core, TranslationJsonOp.JVR_PAGE_REPLY, { raw, rows: plan.rows.slice(start, end) });
  }

  async function translateBlock(start: number, end: number): Promise<void> {
    signal?.throwIfAborted();
    const request = pageJson(core, TranslationJsonOp.JVR_PAGE_PROMPT, { plan, start, end, done });
    if (!request.ok) throw new Error(request.error);
    progress(`${label} · ${start + 1}–${end}/${total}`);
    let reply = await ask(request.prompt, start, end, false);
    if (!reply.lines && !reply.repaired) {
      progress(`${label} · thử lại ${start + 1}–${end}/${total}`);
      reply = await ask(request.prompt, start, end, true);
    }
    const lines = reply.lines ?? reply.repaired;
    if (lines) {
      Object.assign(done, lines);
      return;
    }
    if (end - start === 1) {
      throw new Error(`${label}: thiếu bản dịch cho ${plan.rows[start].key}. Hãy kiểm tra OCR.`);
    }
    const middle = start + Math.floor((end - start) / 2);
    await translateBlock(start, middle);
    await translateBlock(middle, end);
  }

  for (const { start, end } of plan.batches) await translateBlock(start, end);
  return done;
}
