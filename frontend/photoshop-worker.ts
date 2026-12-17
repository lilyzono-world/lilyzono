import { trackFeatureUse } from './analytics.js';
import { applyGaiBang } from './local-typeset/gai-bang.js';
import { readScript, scriptProvider } from './local-typeset/providers.js';
import { createTypesetSession } from './local-typeset/session.js';
import { editorCore, pageJson } from './local-typeset/wasm.js';
import { balloonProfiles } from './photoshop-balloon.js';
import { detectLayout } from './translation/japanese-page.js';
import {
  type DialogueEntry,
  type FontRole,
  type ProgressCallback,
  type ReadingOrder,
  type TargetLanguage,
  type TranslationOutput,
  type TranslationProvider,
  type TypesetSettings,
} from './types/domain.js';
import { PageJsonOp } from './types/wasm.js';

interface FontChoice {
  postscript?: string;
  italic?: boolean;
  style?: string;
}

interface FontPickSelection {
  frames: Record<string, FontChoice>;
  kinds: Partial<Record<FontRole, FontChoice>>;
}

async function request(path: string, options?: RequestInit): Promise<Response> {
  const response = await fetch(path, {
    signal: AbortSignal.timeout(60_000),
    ...options,
  });
  if (!response.ok) {
    const { detail } = (await response.json().catch(() => ({}))) as { detail?: string };
    throw new Error(detail || 'Lỗi khi trao đổi tài liệu với Photoshop.');
  }
  return response;
}

async function scanFonts(
  route: string,
  pages: ReadonlyArray<string>,
  order: ReadingOrder,
  provider: TranslationProvider,
  progressFor: (index: number) => ProgressCallback,
): Promise<{
  files: Array<{ image: File; translated: TranslationOutput }>;
  picks: FontPickSelection;
}> {
  const files: Array<{ image: File; translated: TranslationOutput }> = [];
  const preview: string[] = [];
  for (const [index, name] of pages.entries()) {
    const progress = progressFor(index);
    progress('Đang nhận diện khung để chọn font…');
    const blob = await (await request(`${route}/${index}`)).blob();
    const image = new File([blob], name, { type: blob.type });
    const header = new DataView(await blob.slice(0, 24).arrayBuffer());
    const regions = await detectLayout(image, order !== 'ltr', false, progress);
    const translated = await provider(image, progress, regions);
    const entries = await applyGaiBang(image, translated.entries);
    files.push({ image, translated: { ...translated, entries } });
    preview.push(['p', index, header.getUint32(16), header.getUint32(20), encodeURIComponent(name)].join('\t'));
    for (const [id, entry] of entries.entries()) {
      const { left, top, right, bottom } = entry.source;
      preview.push(
        ['f', index, id, entry.fontRole, left, top, right, bottom, encodeURIComponent(entry.translation || '')].join(
          '\t',
        ),
      );
    }
  }
  await request(`${route}/font-scan`, { method: 'POST', body: preview.join('\n') });
  for (;;) {
    const reply = await request(`${route}/font-pick`, { cache: 'no-store' });
    if (reply.status !== 204) return { files, picks: (await reply.json()) as FontPickSelection };
    await new Promise(resolve => setTimeout(resolve, 500));
  }
}

async function textPlan(
  image: File,
  entries: ReadonlyArray<DialogueEntry>,
  page: number,
  picks: FontPickSelection | false | undefined,
  defaults: Map<FontRole, string> | null,
  language: TargetLanguage,
): Promise<{ body: string; count: number; unplaced: number }> {
  const header = new DataView(await image.slice(0, 24).arrayBuffer());
  const width = header.getUint32(16), height = header.getUint32(20);
  const lines = [`size\t${width}\t${height}\t3`];
  const profiles = await balloonProfiles(image, entries, width, height);
  let unplaced = 0;
  for (const [index, entry] of entries.entries()) {
    const text = entry.translation?.trim();
    if (!text) continue;
    const outline = profiles[index];
    const exterior = entry.kind === 'free_text' || (!outline && !entry.balloon);
    const room = entry.source;
    const { left, top, right, bottom } = room;
    if (
      ![left, top, right, bottom].every(value => Number.isFinite(value) && value >= 0 && value <= 1) ||
      right <= left ||
      bottom <= top
    ) {
      unplaced++;
      continue;
    }
    const key = `${page}:${index}`;
    const choice = picks
      ? Object.hasOwn(picks.frames, key)
        ? picks.frames[key]
        : entry.fontRole
          ? picks.kinds[entry.fontRole]
          : undefined
      : undefined;
    const italic = choice
      ? Boolean(choice.italic && !/italic|oblique/i.test(choice.style ?? ''))
      : entry.style?.italic;
    const preferred =
      language === 'en' && entry.fontRole && /^(normal|thought)$/.test(entry.fontRole)
        ? 'ComicNeue-Bold'
        : '';
    lines.push(
      [
        index + 1,
        left,
        top,
        right,
        bottom,
        encodeURIComponent(choice?.postscript || ''),
        encodeURIComponent(preferred),
        encodeURIComponent((entry.fontRole && defaults?.get(entry.fontRole)) || ''),
        italic ? 1 : 0,
        encodeURIComponent(text),
        exterior ? 1 : outline?.outlined ? 2 : 0,
        outline
          ? [outline.x.toFixed(2), outline.y.toFixed(2), outline.step, ...outline.rows.map(row => row.join(','))].join(
              ';',
            )
          : '',
        outline?.lobe ? 1 : 0,
      ].join('\t'),
    );
  }
  return { body: lines.join('\n'), count: lines.length - 1, unplaced };
}

async function processJob(ticket: string): Promise<void> {
  const route = `/api/photoshop/${ticket}`;
  function notify(type: 'progress' | 'done' | 'error', message: string): Promise<Response> {
    return request(`${route}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type, message: message.slice(0, 400) }),
    });
  }
  try {
    const { pages, action, language, translation, readingOrder, chooseFonts } = (await (
      await request(route)
    ).json()) as {
      pages: string[];
      action: 'cleanup' | 'typeset';
      language: TargetLanguage;
      translation: string;
      readingOrder: ReadingOrder;
      chooseFonts?: boolean;
    };
    const session = action === 'cleanup' ? createTypesetSession() : null;
    const settings: TypesetSettings = {
      language,
      keepScreentone: true,
      readingOrder,
      pageCount: pages.length,
      surface: 'photoshop',
    };
    if (action === 'typeset') {
      const data = await (await request(`${route}/translation`)).blob();
      const script = await readScript(new File([data], translation), '');
      if (!script.length) throw new Error('Tệp bản dịch chưa có lời thoại.');
      settings.provider = scriptProvider(script, {
        readingOrder,
        pageCount: pages.length,
        surface: 'photoshop',
      });
      trackFeatureUse('photoshop_script');
    }
    let unplaced = 0;
    let written = 0;
    let lastProgress = 0;
    const progressFor = (index: number): ProgressCallback => message => {
      if (Date.now() - lastProgress < 450) return;
      lastProgress = Date.now();
      notify('progress', `Trang ${index + 1}/${pages.length} · ${message}`).catch(() => {});
    };
    const selected =
      chooseFonts && settings.provider
        ? await scanFonts(route, pages, readingOrder, settings.provider, progressFor)
        : false;
    const defaults = session
      ? null
      : new Map(
          pageJson(await editorCore(), PageJsonOp.FONT_PROFILE_DEFS, {}).map(({ role, postscript }) => [
            role,
            postscript,
          ]),
        );
    for (const [index, name] of pages.entries()) {
      await notify('progress', `Trang ${index + 1}/${pages.length} · Đang chuẩn bị ảnh…`);
      const image = selected
        ? selected.files[index].image
        : new File([await (await request(`${route}/${index}`)).blob()], name, { type: 'image/png' });
      const progress = progressFor(index);
      if (session) {
        await session.appendCleanup(image, settings, null, progress);
        const result = await session.exportPhotoshop(index);
        if (result.hasCleanup) {
          await request(`${route}/${index}`, { method: 'POST', body: result.blob });
          written++;
        }
      } else {
        const translated = selected
          ? selected.files[index].translated
          : await settings.provider!(image, progress);
        const entries = selected ? translated.entries : await applyGaiBang(image, translated.entries);
        const plan = await textPlan(image, entries, index, selected ? selected.picks : false, defaults, language);
        unplaced += (translated.unplaced?.length ?? 0) + plan.unplaced;
        if (plan.count) {
          await request(`${route}/text-plan/${index}`, { method: 'POST', body: plan.body });
          written++;
        }
      }
    }
    if (written) trackFeatureUse(action === 'cleanup' ? 'photoshop_cleanup' : 'photoshop_typeset');
    const summary = written
      ? `Đã xử lý ${written}/${pages.length} trang.`
      : action === 'cleanup'
        ? 'Chưa tìm thấy vùng chữ cần xóa.'
        : 'Chưa ghép được lời dịch vào khung thoại.';
    await notify('done', summary + (unplaced ? ` Còn ${unplaced} dòng chưa đặt được.` : ''));
  } catch (error) {
    await notify('error', error instanceof Error ? error.message : String(error));
  }
}

const ticket = location.hash.match(/^#photoshop=([a-zA-Z0-9]{24})$/)?.[1];
if (ticket && location.origin === 'http://127.0.0.1:16343') processJob(ticket);
