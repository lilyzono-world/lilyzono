import { editorCore, pageJson, requireEditorCore } from '../local-typeset/wasm.js';
import type { ProgressCallback } from '../types/domain.js';
import { TranslationJsonOp } from '../types/wasm-translation.js';
import { browserChat } from './browser-llm.js';

export const JVR9_QUALITY_REASONING_BUDGET = 768;
export const JVR9_QUALITY_REASONING_MESSAGE = '\nDone thinking. Output ONLY the numbered Vietnamese lines now.';

type Lines = Record<string, string>;

export function parseJvr9Numbered(raw: string, keys: string[]): Lines | undefined {
  return (
    pageJson(requireEditorCore(), TranslationJsonOp.JVR9_PARSE_NUMBERED, { raw, keys }).lines ?? undefined
  );
}

export async function translateJvr9Quality(
  src: Lines,
  sfx: string[],
  guide: string,
  progress: ProgressCallback,
  signal?: AbortSignal,
): Promise<Lines> {
  const keys = Object.keys(src);
  if (!keys.length) return {};
  const core = await editorCore();
  const plan = pageJson(core, TranslationJsonOp.JVR9_PLAN, {
    src: Object.entries(src),
    sfx,
    guide,
  });
  if (!plan.ok) {
    throw new Error(plan.error);
  }
  const readyPlan = plan;
  const output: Lines = {};

  async function translateBlock(start: number, end: number, prebuiltPrompt?: string): Promise<void> {
    signal?.throwIfAborted();
    const group = keys.slice(start, end);
    let content = prebuiltPrompt;
    if (!content) {
      const built = pageJson(core, TranslationJsonOp.JVR9_BUILD_PROMPT, {
        rows: readyPlan.rows.slice(start, end),
        terms: readyPlan.terms,
        directives: readyPlan.directives,
      });
      if (!built.ok) throw new Error(built.error);
      content = built.prompt;
    }

    const extract = (reply: Awaited<ReturnType<typeof browserChat>>) => {
      const choice = reply.choices?.[0];
      const raw = choice?.message?.content;
      return choice?.finish_reason === 'stop' && typeof raw === 'string'
        ? parseJvr9Numbered(raw, group)
        : undefined;
    };

    progress(`JVR 9 Quality · ${start + 1}–${end}/${keys.length}`);
    const reply = await browserChat(
      'jvr-9-quality',
      {
        messages: [
          { role: 'system', content: readyPlan.systemPrompt },
          { role: 'user', content },
        ],
        temperature: 0.2,
        top_k: 64,
        top_p: 0.9,
        seed: 1412,
        max_tokens: 2200,
        penalty_repeat: 1.0,
        chat_template_kwargs: { enable_thinking: true },
        abortSignal: signal,
      },
      progress,
    );
    signal?.throwIfAborted();
    let parsed = extract(reply);

    if (!parsed) {
      progress(`JVR 9 Quality · thử nhanh ${start + 1}–${end}/${keys.length}`);
      const fast = await browserChat(
        'jvr-9-quality',
        {
          messages: [
            { role: 'system', content: readyPlan.fastSystemPrompt },
            { role: 'user', content },
          ],
          temperature: 0,
          top_k: 64,
          top_p: 0.9,
          seed: 1412,
          max_tokens: Math.min(600, 80 + 64 * group.length),
          penalty_repeat: 1.0,
          chat_template_kwargs: { enable_thinking: false },
          abortSignal: signal,
        },
        progress,
      );
      signal?.throwIfAborted();
      parsed = extract(fast);
    }

    if (parsed) {
      Object.assign(output, parsed);
      return;
    }
    if (group.length === 1) {
      throw new Error(`JVR 9 Quality: thiếu bản dịch cho ${group[0]}. Hãy kiểm tra OCR.`);
    }
    const mid = start + Math.floor(group.length / 2);
    await translateBlock(start, mid);
    await translateBlock(mid, end);
  }

  for (const batch of plan.batches) {
    await translateBlock(batch.start, batch.end, batch.prompt);
  }
  return output;
}
