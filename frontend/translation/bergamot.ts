import { editorCore, pageJson } from '../local-typeset/wasm.js';
import { type DetectedLayoutEntry, type DialogueEntry, type ProgressCallback, type TargetLanguage } from '../types/domain.js';
import { type EditorCoreExports, PageJsonOp } from '../types/wasm.js';
import { mozillaBacking } from './bergamot-models.js';

const runtime = '/assets/bergamot/translator.js?v=0.4.9';
let translator: BergamotBatchTranslator | undefined;
const loaded = new Set<string>();

async function engine(core: EditorCoreExports): Promise<BergamotBatchTranslator> {
  const { BatchTranslator, TranslatorBacking } = (await import(runtime)) as BergamotRuntimeModule;
  return new BatchTranslator(
    { workers: 1, batchSize: 12 },
    mozillaBacking(TranslatorBacking, pageJson(core, PageJsonOp.BERGAMOT_MODELS, {})),
  );
}

export async function translatePage(
  entries: DetectedLayoutEntry[],
  {
    language,
    instructions,
    progress,
    signal,
  }: {
    language: TargetLanguage;
    instructions?: string;
    progress: ProgressCallback;
    signal?: AbortSignal;
  },
): Promise<{ entries: DialogueEntry[] }> {
  signal?.throwIfAborted();
  if (!entries.length) return { entries: [] };
  const core = await editorCore();
  const { from, to, texts, rows } = pageJson(core, PageJsonOp.BERGAMOT_PLAN, {
    texts: entries.map(entry => entry.ja),
    language,
    instructions,
  });
  const translated: string[] = [];
  if (texts.length) {
    if (!loaded.has(to)) {
      progress(`Đang nạp model Bergamot${to === 'vi' ? ' Nhật → Anh → Việt' : ' Nhật → Anh'}…`);
    }
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      translator ??= await engine(core);
      for (let start = 0; start < texts.length; start += 12) {
        signal?.throwIfAborted();
        const group = texts.slice(start, start + 12);
        if (loaded.has(to)) progress(`Bergamot · ${start + 1}–${start + group.length}/${texts.length} đoạn…`);
        const activeTranslator = translator;
        const values = await Promise.race([
          Promise.all(group.map(text => activeTranslator.translate({ from, to, text, html: false }))),
          new Promise<never>((_, reject) => {
            timeout = setTimeout(() => reject(new Error('Quá thời gian nạp model hoặc dịch.')), 120000);
          }),
        ]);
        clearTimeout(timeout);
        translated.push(...values.map(value => value.target.text));
        loaded.add(to);
      }
    } catch (error) {
      signal?.throwIfAborted();
      translator?.delete();
      translator = undefined;
      loaded.clear();
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Bergamot gặp lỗi: ${message}. Bấm Dịch tiếp để thử lại.`);
    } finally {
      clearTimeout(timeout);
    }
  }
  signal?.throwIfAborted();
  const values = pageJson(core, PageJsonOp.BERGAMOT_FINISH, { rows, translated });
  return { entries: entries.map((entry, i) => ({ ...entry, translation: values[i] })) };
}

/**
 * Translates already-contextualized English manga lines to Vietnamese locally
 * using Mozilla Bergamot EN->VI weights while preserving punctuation-only items.
 */
export async function translateEnglishLinesToVietnamese(
  texts: readonly string[],
  progress: ProgressCallback,
): Promise<string[]> {
  if (!texts.length) return [];
  const activeIndices: number[] = [];
  const activeTexts: string[] = [];
  for (const [index, raw] of texts.entries()) {
    const trimmed = raw.trim();
    if (trimmed && /[A-Za-z]/.test(trimmed)) {
      activeIndices.push(index);
      activeTexts.push(trimmed);
    }
  }
  const output = texts.map(text => text.trim());
  if (!activeTexts.length) return output;

  const core = await editorCore();
  if (!loaded.has('en-vi')) {
    progress('Đang nạp model Bergamot Anh → Việt (~20 MB lần đầu)…');
  }
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    translator ??= await engine(core);
    for (let start = 0; start < activeTexts.length; start += 12) {
      const group = activeTexts.slice(start, start + 12);
      if (loaded.has('en-vi')) {
        progress(`Bergamot EN→VI · ${start + 1}–${start + group.length}/${activeTexts.length} câu…`);
      }
      const activeTranslator = translator;
      const values = await Promise.race([
        Promise.all(group.map(text => activeTranslator.translate({ from: 'en', to: 'vi', text, html: false }))),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(new Error('Quá thời gian nạp model hoặc dịch EN→VI.')), 120000);
        }),
      ]);
      clearTimeout(timeout);
      values.forEach((value, offset) => {
        const targetIndex = activeIndices[start + offset];
        const translated = value.target.text.trim();
        if (translated) output[targetIndex] = translated;
      });
      loaded.add('en-vi');
    }
    return output;
  } catch (error) {
    translator?.delete();
    translator = undefined;
    loaded.clear();
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Bergamot EN→VI gặp lỗi: ${message}. Bấm Dịch tiếp để thử lại.`);
  } finally {
    clearTimeout(timeout);
  }
}
