import { editorCore, pageJson } from '../local-typeset/wasm.js';
import type { DetectedLayoutEntry, ProgressCallback } from '../types/domain.js';
import { TranslationJsonOp, type WasmJvrAttempt, type WasmPageSummary } from '../types/wasm-translation.js';
import { BROWSER_MODELS, browserChat, jvrNamesSpeakers, jvrThinks, type JvrModel } from './browser-llm.js';
import { bubbleId, pageEntries, pageSummaries, type Lines } from './page-lines.js';

/**
 * Who speaks to whom in the lines JVR 7 wrote since Studio opened. A page's lines are saved without
 * it, and the next page keeps its people and forms of address better when it is told.
 */
const spokenBy = new Map<string, string>();
const spokenKey = (ja: string, text: string) => `${ja.replace(/\s+/g, ' ').trim()}\n${text.replace(/\s+/g, ' ').trim()}`;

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
  const speakers: Record<string, string> = {};
  for (const { ja, translation } of options.pages.flatMap(page => page.entries)) {
    const key = spokenKey(ja ?? '', translation ?? '');
    const speaker = spokenBy.get(key);
    if (speaker) speakers[key] = speaker;
  }
  const planned = pageJson(core, TranslationJsonOp.JVR_PAGE_PLAN, {
    entries: pageEntries(entries),
    pages: pageSummaries(options.pages),
    guide,
    think: jvrThinks(model),
    scene: jvrNamesSpeakers(model),
    speakers,
  });
  if (!planned.ok) throw new Error(planned.error);
  const { plan } = planned;
  const total = plan.rows.length;
  const done: Lines = {};
  const doneBy: Lines = {};

  async function ask(
    { systemPrompt, think, temperature, maxTokens, drafts }: WasmJvrAttempt,
    content: string,
    start: number,
    end: number,
  ): Promise<Lines | undefined> {
    const reply = await browserChat(
      model,
      {
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content },
        ],
        temperature,
        top_k: 64,
        top_p: 0.9,
        seed: 1412,
        max_tokens: maxTokens,
        penalty_repeat: 1.0,
        chat_template_kwargs: { enable_thinking: think },
        abortSignal: signal,
      },
      progress,
      drafts ?? undefined,
    );
    signal?.throwIfAborted();
    const raws = (reply.choices ?? []).map(choice =>
      choice.finish_reason === 'stop' ? (choice.message?.content ?? '') : '');
    const { lines, repaired, speakers } = pageJson(core, TranslationJsonOp.JVR_PAGE_REPLY, {
      plan,
      start,
      end,
      raws,
    });
    const answer = lines ?? repaired ?? undefined;
    if (answer) Object.assign(doneBy, speakers);
    return answer;
  }

  async function translateBlock(start: number, end: number): Promise<void> {
    signal?.throwIfAborted();
    const request = pageJson(core, TranslationJsonOp.JVR_PAGE_PROMPT, { plan, start, end, done, speakers: doneBy });
    if (!request.ok) throw new Error(request.error);
    for (const [index, attempt] of plan.attempts.entries()) {
      progress(index ? `${label} · thử lại ${start + 1}–${end}/${total}` : `${label} · ${start + 1}–${end}/${total}`);
      const lines = await ask(attempt, request.prompt, start, end);
      if (lines) {
        Object.assign(done, lines);
        return;
      }
    }
    if (end - start === 1) {
      throw new Error(`${label}: thiếu bản dịch cho ${plan.rows[start].key}. Hãy kiểm tra OCR.`);
    }
    const middle = start + Math.floor((end - start) / 2);
    await translateBlock(start, middle);
    await translateBlock(middle, end);
  }

  for (const { start, end } of plan.batches) await translateBlock(start, end);
  for (const [index, { ja }] of entries.entries()) {
    const key = bubbleId(index);
    if (doneBy[key]) spokenBy.set(spokenKey(ja, done[key]), doneBy[key]);
  }
  return done;
}
