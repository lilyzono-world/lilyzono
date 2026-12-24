import { completedStages, matchesLayoutSettings } from '../quality/quality-check.js';
import { editorCore } from '../core/wasm.js';
import { localize, t, tf } from '../i18n.js';
import { cleanupLayoutDetector } from '../cleanup/cleanup-version.js';
import { googleProvider, readScript, scriptProvider, translateGoogleText } from '../translation/providers.js';
import { writeProject } from '../project/project.js';
import { download, type TypesetSession } from './session.js';
import { setStatus, setStatusProgress } from '../status.js';
import { thinkingProgress } from '../thinking-progress.js';
import { abortBrowserModelDownload } from '../translation/browser-llm.js';
import { detectLayout, expectPage, readJapaneseLayout } from '../page-worker/japanese-page.js';
import {
  encodeBlobForVision,
  translatePageWithVisionApi,
  translateWithApiKey,
  VisionUnsupportedError,
} from '../translation/api-key.js';
import { isVisionCapableApiConfig } from '../translation/api-providers.js';
import { byId, maybeById } from '../types/dom.js';
import {
  type ApiKeyConfig,
  type CleanupStrategy,
  type DetectedLayoutEntry,
  type DialogueEntry,
  type LocalTranslationMode,
  type PageState,
  type ProgressCallback,
  type ReadingOrder,
  type SourceLanguage,
  type TargetLanguage,
  type TranslationProvider,
  type TypesetSettings,
} from '../types/domain.js';
import type { BatchPlan, BatchStage } from '../batch/batch-queue.js';
import { glossaryGuide } from '../translation/glossary.js';
import { saveStudioDraft, setProcessing, tooManyPages, updateTranslateButton, uploadTypeset } from './form.js';
import {
  lockedTargetForModel,
  parseLocalModel,
  readApiKeyConfigFromDom,
  readCleanupStrategyFromDom,
  readSelectedJvrModel,
  readSfxModeFromDom,
  readSourceLangFromDom,
} from './shared-settings.js';
import { editorState as state, STUDIO_PAGE_LIMIT, type TranslationMode } from './state.js';
import { getWorkbenchSelection, setWorkbenchActivePage } from './workbench.js';

/** The pages chosen by the switch between this page and all pages; undefined for all. */
export function chosenPages(): number[] | undefined {
  return maybeById('process-all-pages')?.getAttribute('aria-pressed') === 'true' ? undefined : openPage();
}

export const openPage = (): number[] => [getWorkbenchSelection()?.index ?? 0];

export function handleProcessSubmit(e: SubmitEvent | Event): Promise<unknown> {
  e.preventDefault();
  const action = (e as SubmitEvent).submitter?.id;
  return runEditorProcess({
    pageIndices: chosenPages(),
    manual: action === 'manual-submit-btn',
    stage:
      action === 'clean-submit-btn'
        ? 'cleanup'
        : action === 'submit-btn'
          ? 'typeset'
          : action === 'detect-submit-btn'
            ? 'detect'
            : 'full',
  });
}

interface DeviceJob {
  files: File[];
  signature: string;
  scriptFile?: File;
  settings: {
    translationModel?: LocalTranslationMode;
    apiKeyConfig?: ApiKeyConfig;
    readingOrder: ReadingOrder;
    keepScreentone: boolean;
    cleanupStrategy: CleanupStrategy;
    sfxMode: 'keep' | 'remove';
    sourceLang: SourceLanguage;
    target: TargetLanguage;
    /** Names and terms, one `name → translation` per line. */
    guide: string;
    pageCount: number;
  };
}

let deviceJob: DeviceJob | undefined;
let stopRequested = false;

/** Pause batch processing cleanly after the current page finishes and abort active downloads. */
export function requestStopProcessing(): void {
  if (!state.processing) return;
  stopRequested = true;
  abortBrowserModelDownload();
  const stopBtn = maybeById<HTMLButtonElement>('stop-process-btn');
  if (stopBtn) {
    stopBtn.disabled = true;
    stopBtn.textContent = t('dyn.process.stopping', 'Đang dừng…');
  }
  setStatus(t('dyn.process.stopAfterPage', 'Đang dừng sau khi hoàn tất trang hiện tại…'));
}

export function closeEditorPage(files: File[], index: number): boolean {
  if (state.processing || files !== state.files || !files[index]) return false;
  const filename = files[index].name;
  uploadTypeset.removePage(files, index);
  if (!uploadTypeset.completed) {
    byId('local-typeset-results').hidden = true;
    byId('local-typeset-exports').hidden = true;
  }
  if (deviceJob?.files === files) deviceJob.settings.pageCount = files.length - 1;
  files.splice(index, 1);
  saveStudioDraft();
  if (files === state.files && !files.length) {
    state.translationJob = null;
  }
  setStatus(tf('dyn.process.closedPage', 'Đã đóng {name}.', { name: filename }));
  updateTranslateButton();
  return true;
}

/** Reorder pages before cleanup or lettering has started. */
export function moveEditorPage(files: File[], from: number, to: number): boolean {
  if (
    state.processing ||
    uploadTypeset.completed > 0 ||
    from === to ||
    from < 0 ||
    to < 0 ||
    from >= files.length ||
    to >= files.length
  ) {
    return false;
  }
  const [moved] = files.splice(from, 1);
  files.splice(to, 0, moved);
  if (files === state.files) {
    state.translationJob = null;
    updateTranslateButton();
  }
  return true;
}

export async function openManualPage(files: File[], index: number): Promise<boolean> {
  if (state.processing || files !== state.files || !files[index]) return false;
  if (files.length > STUDIO_PAGE_LIMIT) {
    throw new Error(tooManyPages());
  }
  const results = byId('local-typeset-results');
  setProcessing(true);
  try {
    await uploadTypeset.appendManual(files[index], results, index, chosenTarget(state.translationMode));
    byId('local-typeset-exports').hidden = false;
    return true;
  } finally {
    setProcessing(false);
  }
}

/** Text was only removed from this page. Projects of older versions do not say what was done. */
const onlyCleaned = (page: PageState) => page.completedStages?.join() === 'cleanup';
/** The page was only opened: it holds no text, no removed text and nothing that the user drew or changed. */
const untouched = ({ completedStages, cleanupMode, entries, scene, paint, mask, history }: PageState) => !completedStages?.length
  && !entries.some(entry => entry.manual || entry.ja.trim() || entry.translation.trim()) && !scene?.blocks.length && !scene?.past.length
  && cleanupMode !== 'all' && !paint && !mask && !history?.past.length && !history?.future.length;
const unreadBox = (page: PageState) => page.entries.some(entry => !entry.manual && !entry.ja.trim());

/** The pages whose text was not read, without those on which a scan would replace what the user did. */
async function unreadPages(files: File[]): Promise<number[]> {
  const opened = await uploadTypeset.exportPages();
  if (opened.length) await editorCore();
  const scans = await uploadTypeset.prepareScans(layoutSettings());
  return files.flatMap((file, index) => {
    const page = opened.find(page => page.image === file && page.index === index);
    if (!page) return [index];
    if (page.ocr) return [];
    // Reading goes on from removed text and keeps what was typed. Any other page is scanned afresh.
    return (scans.has(file) && onlyCleaned(page) ? !page.entries.length || unreadBox(page) : untouched(page)) ? [index] : [];
  });
}

/** The text of all pages for Index-Translate, without translations. Pages not read yet are scanned in Studio first. */
export async function exportOcrProject(): Promise<void> {
  if (state.processing || !state.files.length) return;
  const files = state.files;
  setProcessing(true);
  try {
    const unread = await unreadPages(files);
    setProcessing(false);
    if (unread.length) await runEditorProcess({ stage: 'detect', pageIndices: unread });
    if (state.files !== files) return;
    setProcessing(true);
    const read = (await uploadTypeset.exportPages()).filter(page => page.ocr
      || (page.entries.some(entry => entry.ja.trim()) && !(onlyCleaned(page) && unreadBox(page))));
    if (!read.length) {
      // A scan has said why it stopped.
      if (!unread.length) setStatus(t('dyn.process.noOcr', 'Chưa trang nào có chữ gốc để xuất. Hãy quét thoại từng trang rồi xuất lại.'), true);
      return;
    }
    const pages = read.map(({ image, entries, sourceLang, readingOrder, keepScreentone, sfxMode }): PageState => ({
      image,
      clean: null,
      entries: entries.map(entry => ({ ...entry, translation: '' })),
      font: 'Arial',
      ...(sourceLang ? { sourceLang } : {}),
      language: chosenTarget(state.translationMode),
      readingOrder,
      keepScreentone,
      sfxMode,
      cleanupSkipped: [],
      ocr: true,
    }));
    download(await writeProject(pages, state.glossary), 'lilyzono-ocr.lzp');
    const missing = files.length - pages.length;
    setStatus(missing
      ? tf('dyn.process.exportedOcrPart', 'Đã xuất OCR cho {count} trang. Còn {missing} trang chưa có chữ gốc nên không có trong tệp. Hãy quét thoại từng trang đó rồi xuất lại.', { count: pages.length, missing })
      : tf('dyn.process.exportedOcr', 'Đã xuất OCR cho {count} trang.', { count: pages.length }), missing > 0);
  } catch (error) {
    setStatus(error instanceof Error ? error.message : String(error), true);
  } finally {
    setProcessing(false);
  }
}

type ProcessStage = BatchStage | 'typeset' | 'detect';

export type StudioTranslationSettings = DeviceJob['settings'];

/** The translator, languages and cleanup chosen in Studio settings, for translating one page outside a project.
 * Undefined for a ready-made script, which belongs to the pages of a chapter. Without a model or an API it is Google. */
export function readStudioTranslationSettings(): StudioTranslationSettings | undefined {
  const mode = state.translationMode;
  return mode === 'file' ? undefined : processSettings(mode, 'full', 1);
}

function layoutSettings() {
  return {
    readingOrder: (byId<HTMLSelectElement>('reading-order').value || 'rtl') as ReadingOrder,
    sfxMode: readSfxModeFromDom(),
    sourceLang: readSourceLangFromDom(),
  };
}

/** The language in "Translate to", in the settings of this translator. JVR offers no choice: its models write Vietnamese. */
export function chosenTarget(mode: TranslationMode): TargetLanguage {
  return ((mode === 'jvr' ? '' : maybeById<HTMLSelectElement>(`${mode}-target`)?.value) || 'vi') as TargetLanguage;
}

/** Read the same Studio settings for an interactive job or a detached batch chapter. */
function processSettings(
  mode: TranslationMode,
  stage: ProcessStage,
  pageCount: number,
  guide = '',
  layout = layoutSettings(),
): DeviceJob['settings'] {
  // Standalone image and lettering jobs must not consult the selected translator.
  const localModel = stage !== 'full' ? undefined : mode === 'jvr' ? readSelectedJvrModel() : mode === 'local'
    ? parseLocalModel(byId<HTMLSelectElement>('local-model').value) : undefined;
  const target = (localModel && lockedTargetForModel(localModel)) ?? chosenTarget(mode);
  return {
    translationModel: localModel,
    apiKeyConfig: stage === 'full' && mode === 'api' ? readApiKeyConfigFromDom() : undefined,
    ...layout,
    keepScreentone: byId<HTMLInputElement>('keep-screentone').checked,
    cleanupStrategy: readCleanupStrategyFromDom(),
    target,
    guide,
    pageCount,
  };
}

function processSignature(
  settings: DeviceJob['settings'], mode: TranslationMode, stage: ProcessStage, targets: number[], script: string | null = '',
): string {
  const { apiKeyConfig: api, readingOrder, keepScreentone, cleanupStrategy, sfxMode, sourceLang } = settings;
  const common = [stage, readingOrder, keepScreentone, cleanupStrategy, sfxMode, sourceLang];
  return JSON.stringify([
    targets,
    stage === 'cleanup' || stage === 'detect' ? common : [
      ...common, stage === 'full' ? mode : stage, settings.target, settings.translationModel,
      api ? [api.provider, api.model, api.baseUrl ?? null] : null,
      settings.translationModel ? 'browser-llm-v1' : null,
      settings.guide,
      script,
    ],
  ]);
}

function pageSettings(
  settings: DeviceJob['settings'], mode: TranslationMode | undefined, pageIndex: number, provider: TranslationProvider | undefined,
): TypesetSettings {
  return {
    ...(mode ? {
      translationModel: settings.translationModel,
      apiKeyConfig: settings.apiKeyConfig,
      instructions: settings.guide,
      scanFirst: mode === 'free',
    } : {}),
    language: settings.target,
    sourceLang: settings.sourceLang,
    ...(provider ? { provider } : {}),
    keepScreentone: settings.keepScreentone,
    cleanupStrategy: settings.cleanupStrategy,
    sfxMode: settings.sfxMode,
    readingOrder: settings.readingOrder,
    pageIndex,
  };
}

function batchApiProvider(settings: DeviceJob['settings'], session: TypesetSession, index: number): TranslationProvider | undefined {
  const config = settings.apiKeyConfig;
  if (!config) return undefined;
  return async (image, progress, known) => {
    const { sourceLang, sfxMode, cleanupStrategy } = settings;
    const rtl = settings.readingOrder !== 'ltr';
    const cpuOnly = cleanupStrategy === 'medium';
    const detector = cleanupLayoutDetector(cleanupStrategy);
    const options = {
      config, language: settings.target, sourceLang, instructions: settings.guide, progress,
      pages: await session.exportPages(), chapterMemory: session.getChapterMemory?.(), pageIndex: index,
    };
    if (sourceLang !== 'ja' && isVisionCapableApiConfig(config)) {
      const visionImage = await encodeBlobForVision(image);
      if (visionImage) {
        const detectedRegions = known ?? await detectLayout(image, rtl, false, progress, undefined, sfxMode,
          sourceLang, { cpuOnly, detector });
        try {
          return { ...await translatePageWithVisionApi({ ...options, image, visionImage, detectedRegions, sfxMode }), ocr: true };
        } catch (error) {
          if (!(error instanceof VisionUnsupportedError)) throw error;
          known = detectedRegions;
        }
      }
    }
    const regions = known?.some(region => region.ja.trim()) ? known : await readJapaneseLayout(
      image, progress, rtl, undefined, sfxMode, sourceLang, cpuOnly, detector,
    );
    return {
      ...await translateWithApiKey(regions, { ...options, image }), ocr: true,
    };
  };
}

/** The short-lived plan owns the provider, never the queue, the autosave sessions or deviceJob. */
export async function prepareStudioBatch(files: File[], stage: BatchStage): Promise<BatchPlan> {
  const mode = state.translationMode;
  if (stage === 'full' && mode === 'file') {
    throw new Error('Batch requires a translation provider');
  }
  const targets = files.map((_, i) => i);
  const settings = processSettings(mode, stage, files.length, stage === 'full' ? await glossaryGuide() : '');
  const provider = stage === 'full' && mode === 'free' ? googleProvider(settings) : undefined;
  return {
    signature: processSignature(settings, mode, stage, targets),
    async run(session, stopping, onPage, progress) {
      for (let i = session.completed; i < files.length && !stopping(); i++) {
        const pageProvider = provider ?? batchApiProvider(settings, session, i);
        const options = pageSettings(settings, stage === 'full' ? mode : undefined, i, pageProvider);
        if (pageProvider && mode === 'api') options.apiKeyConfig = undefined;
        const pageProgress = thinkingProgress(progress, i, files.length);
        if (stage === 'cleanup') await session.appendCleanup(files[i], options, null, pageProgress);
        else await session.append(files[i], options, null, pageProgress);
        if (session.completed !== i + 1) throw new Error('Incomplete page');
        onPage(session.completed);
      }
    },
  };
}

/** Resolves to the number of pages it worked on. Pages that were done before are left as they are. */
export async function runEditorProcess({
  manual = false,
  stage = 'full',
  pageIndices,
}: {
  manual?: boolean;
  stage?: ProcessStage;
  pageIndices?: number[];
} = {}): Promise<number> {
  const fresh = new Set<number>();
  if (state.processing) return fresh.size;
  const field = <T extends HTMLElement = HTMLElement>(id: string): T => byId<T>(id);
  const files = state.files;
  if (!files.length) {
    setStatus(t('dyn.process.needOneImage', 'Chọn, kéo thả hoặc dán ít nhất 1 ảnh.'), true);
    return fresh.size;
  }
  if (files.length > STUDIO_PAGE_LIMIT) {
    setStatus(tooManyPages(), true);
    return fresh.size;
  }
  const targets = pageIndices ? [...new Set(pageIndices)].filter(i => Number.isInteger(i) && i >= 0 && i < files.length) : files.map((_, i) => i);
  if (!targets.length) return fresh.size;
  let completed = 0;
  let skipped = 0;
  const keptEdits = new Set<number>();
  const failed = new Map<number, string>();
  const editsKeptStatus = () => tf('dyn.process.keptEdits', 'Đã giữ chỉnh sửa trên {count} trang có cài đặt khác. Chạy riêng từng trang nếu muốn thay thế chỉnh sửa.', { count: keptEdits.size });
  let currentIndex = targets[0];
  const session = uploadTypeset;
  const results = field('local-typeset-results');
  const toolbar = field('local-typeset-exports');
  const mode = state.translationMode;
  stopRequested = false;
  const stopBtn = maybeById<HTMLButtonElement>('stop-process-btn');
  setProcessing(true);
  if (stopBtn && !manual) {
    stopBtn.hidden = false;
    stopBtn.disabled = false;
    stopBtn.textContent = t('dyn.process.stop', 'Dừng');
  }
  try {
    if (manual) {
      for (const index of targets) {
        await session.appendManual(files[index], results, index, chosenTarget(mode));
      }
    } else {
      setStatus('Thinking 0%');
      setStatusProgress(0, targets.length, true);
      const active = new Map<number, PageState>();
      for (const page of await session.exportPages()) {
        if (page.index !== undefined && files[page.index] === page.image) active.set(page.index, page);
      }
      if (active.size) await editorCore();
      const layout = layoutSettings();
      const stages = new Map([...active].map(([index, page]) => [index, completedStages(page, layout)]));
      // Only All is incremental. Selecting a page explicitly requests a fresh run.
      const done = new Set(pageIndices ? [] : targets.filter(i => stages.get(i)?.includes(stage)));
      if (!pageIndices) {
        for (const i of targets) {
          const page = active.get(i);
          if (!page || matchesLayoutSettings(page, layout)) continue;
          // Older projects may have hand-entered translations without history.
          if ((page.manual && page.entries.length) || page.entries.some(entry => entry.manual) ||
            page.history?.past?.length || page.history?.future?.length ||
            (!page.completedStages?.includes('full') && completedStages(page, page).includes('full'))) {
            keptEdits.add(i);
            done.add(i);
          }
        }
      }
      skipped = done.size;
      if (skipped === targets.length) {
        if (stage === 'cleanup') await session.showClean(targets.filter(i => !keptEdits.has(i)).map(i => files[i]));
        setStatus(keptEdits.size ? editsKeptStatus() : stage === 'full'
          ? tf('dyn.process.alreadyTranslated', '{count} trang đã được dịch từ trước nên giữ nguyên. Muốn dịch lại trang nào, mở trang đó, chọn “Trang này” rồi bấm nút dịch.', { count: skipped })
          : tf('dyn.process.alreadyDone', 'Đã hoàn tất {count} trang đã chọn. Không cần xử lý lại.', { count: skipped }));
        return fresh.size;
      }
      const usesScript = stage === 'typeset' || (stage === 'full' && mode === 'file');
      const scriptFile = usesScript ? field<HTMLInputElement>('translation-file').files?.[0] : undefined;
      const scriptText = usesScript ? field<HTMLTextAreaElement>('translation-text').value : '';
      const guide = stage === 'full' ? await glossaryGuide() : '';
      const settings = processSettings(mode, stage, targets.length, guide, layout);
      const resultMode = stage === 'full' ? mode : stage;
      const signature = processSignature(settings, mode, stage, targets, scriptFile ? null : scriptText);
      const drafts = stage === 'typeset' ? await session.prepareLettering(layout)
        : await session.prepareScans(settings);
      // A page that is scanned or translated again starts afresh. A line translated by hand does not mean that the step has run.
      const again = (i: number) => {
        const ran = active.get(i)?.completedStages ?? stages.get(i);
        return ran?.includes('full') || (stage === 'detect' && (ran?.includes('detect') || ran?.includes('typeset')));
      };
      if (stage === 'detect' || stage === 'full') for (const i of targets) if (again(i)) drafts.delete(files[i]);
      let provider: TranslationProvider | undefined;
      if (usesScript && (scriptFile || scriptText.trim())) {
        provider = scriptProvider(await readScript(scriptFile, scriptText), {
          ...settings, pageOffset: targets[0],
          slots: targets.map(i => ({ index: i, skipped: done.has(i) ? active.get(i)?.entries : undefined })),
        });
      } else if (stage === 'full' && mode === 'file') {
        setStatus(t('dyn.process.needScript', 'Chọn tệp bản dịch hoặc dán lời thoại trong tab “Chọn Model xử lý ảnh”.'), true);
        return fresh.size;
      } else if (stage === 'full' && mode === 'free') {
        provider = googleProvider(settings);
      }
      // A script counts its lines from the first page that is not finished, so none may be half done.
      if ((usesScript && provider) || !state.translationJob || deviceJob?.files !== files || deviceJob.signature !== signature || deviceJob.scriptFile !== scriptFile) {
        session.clearPending();
      }
      deviceJob = { files, signature, scriptFile, settings };
      state.translationJob = { provider: resultMode };
      completed = done.size;
      setStatusProgress(completed, targets.length, true);
      // A model that translates on this computer needs the graphics card for itself.
      const aheadOfTime = stage === 'detect' || stage === 'cleanup' || (stage === 'full' && mode !== 'local' && mode !== 'jvr');
      for (const i of targets) {
        if (stopRequested) break;
        if (done.has(i)) continue;
        currentIndex = i;
        setWorkbenchActivePage(i);
        setStatusProgress(completed, targets.length, true);
        const options = pageSettings(settings, stage === 'full' ? mode : undefined, i, provider);
        options.draft = drafts.get(files[i]);
        const previous = active.get(i);
        if (!options.draft && !pageIndices && previous && !previous.manual && stages.get(i)?.includes('cleanup')) options.cleaned = previous.clean;
        const progress = thinkingProgress(setStatus, completed, targets.length);
        const next = aheadOfTime ? targets.slice(targets.indexOf(i) + 1).find(index => !done.has(index)) : undefined;
        void expectPage(next === undefined || drafts.has(files[next]) ? undefined : files[next]).catch(() => {});
        try {
          if (stage === 'cleanup') await session.appendCleanup(files[i], options, results, progress);
          else if (stage === 'detect') await session.appendDetect(files[i], options, results, progress);
          else if (stage === 'typeset') await session.appendLettering(files[i], options, results, progress);
          else await session.append(files[i], options, results, progress);
        } catch (error) {
          // One page can be refused or unreadable. When the page after it fails as well, the cause is
          // elsewhere, such as the connection or the key, and going on would only repeat it.
          // The lines of a script follow the pages in order, so the pages after this one need it.
          const last = targets.filter(index => !done.has(index)).at(-1) === i;
          if (stopRequested || (usesScript && provider) || failed.has(targets[targets.indexOf(i) - 1]) || (last && !fresh.size)) throw error;
          failed.set(i, localize(error instanceof Error ? error.message : String(error)).replace(/[.\s]+$/, ''));
          continue;
        }
        done.add(i);
        fresh.add(i);
        completed = done.size;
        setStatusProgress(completed, targets.length, true);
        if (stopRequested) break;
      }
      // Lines may already have a translation; this step is about the page without any text.
      if (stage === 'cleanup') await session.showClean(targets.filter(i => done.has(i) && !keptEdits.has(i)).map(i => files[i]));
      if (stopRequested && completed < targets.length) {
        toolbar.hidden = !session.completed;
        setStatus(
          tf(
            'dyn.process.paused',
            'Đã tạm dừng sau {done}/{total} trang. Bấm lại thao tác để tiếp tục các trang còn thiếu.',
            { done: completed, total: targets.length },
          ),
        );
        return fresh.size;
      }
      if (failed.size) {
        toolbar.hidden = !session.completed;
        const reasons = [...failed].slice(0, 3).map(([index, message]) =>
          tf('dyn.process.failedPage', 'trang {page}: {message}', { page: index + 1, message }));
        setStatus(tf('dyn.process.someFailed', 'Xong {done}/{total} trang, còn {count} trang bị lỗi ({reasons}). Bấm lại thao tác để thử lại các trang đó.', {
          done: completed, total: targets.length, count: failed.size, reasons: reasons.join('; ') + (failed.size > 3 ? '…' : ''),
        }), true);
        return fresh.size;
      }
      state.translationJob = null;
    }
    toolbar.hidden = false;
    if (keptEdits.size) {
      setStatus(editsKeptStatus());
      return fresh.size;
    }
    // Studio did its work, and still nothing was translated on a page where it read no words.
    const read = stage !== 'full' || mode === 'file' || manual ? undefined : await session.exportPages();
    const silent = read?.filter(page => page.index !== undefined && fresh.has(page.index)
      && !page.entries.some(entry => entry.ja?.trim() || entry.translation?.trim())).length ?? 0;
    const nothing = silent > 0 && silent === fresh.size;
    const finish = (message: string) => setStatus(!silent ? message : `${message} ${nothing
      ? t('dyn.process.noDialogue', 'Không đọc được lời thoại nào để dịch. Nếu trang có chữ, kiểm tra ô Nguồn trong Cấu hình.')
      : tf('dyn.process.someSilent', 'Không thấy lời thoại trên {count} trang.', { count: silent })}`, nothing);
    if (skipped) {
      finish(tf('dyn.process.remainingDone', 'Đã hoàn tất {total} trang: xử lý thêm {done}, bỏ qua {skipped} trang đã xong.', {
        total: targets.length, done: completed - skipped, skipped,
      }));
      return fresh.size;
    }
    finish(
      stage === 'cleanup'
        ? tf('dyn.process.doneCleanup', 'Đã xử lý xóa chữ và phục hồi nền cho {count} trang.', { count: targets.length })
        : stage === 'detect'
          ? tf(
              'dyn.process.doneDetect',
              'Đã quét bóng thoại & OCR cho {count} trang. Bấm đúp vào vùng thoại hoặc sửa ở bảng Thoại bên phải.',
              { count: targets.length },
            )
          : tf('dyn.process.doneTypeset', 'Đã mở {count} trang trong trình dàn chữ.', { count: targets.length }),
    );
  } catch (error) {
    toolbar.hidden = !session.completed;
    const message = error instanceof Error ? error.message : String(error);
    setStatus(
      tf('dyn.reader.pageProgress', 'Trang {current}/{total} · {message}', {
        current: currentIndex + 1,
        total: files.length,
        message: localize(message),
      }),
      true,
    );
  } finally {
    stopRequested = false;
    if (stopBtn) stopBtn.hidden = true;
    setWorkbenchActivePage(null);
    setStatusProgress();
    setProcessing(false);
  }
  return fresh.size;
}

/** Retranslate existing detected entries (page or single bubble) using the active translation settings. */
export async function retranslateEntries(
  entries: ReadonlyArray<DialogueEntry>,
  pages: ReadonlyArray<PageState>,
  progress: ProgressCallback,
  extraInstruction?: string,
  pageImage?: Blob,
): Promise<string[]> {
  if (!entries.length || !entries.some(entry => entry.ja?.trim())) {
    throw new Error(t('dyn.process.noSourceRetranslate', 'Trang hoặc vùng này chưa có chữ gốc để dịch lại.'));
  }
  const sourceLang = pages[0]?.sourceLang ?? readSourceLangFromDom();
  const mode = state.translationMode;
  if (mode === 'file') {
    throw new Error(
      t('dyn.process.needTranslateTab', 'Chọn tab Google Dịch, API Key hoặc Index / Hy-MT3 / JVR để dịch lại.'),
    );
  }
  const localModel: LocalTranslationMode =
    mode === 'jvr'
      ? readSelectedJvrModel()
      : mode === 'local'
        ? parseLocalModel(maybeById<HTMLSelectElement>('local-model')?.value ?? '')
        : 'index-translate-9b';
  const lockedTarget = mode === 'local' || mode === 'jvr' ? lockedTargetForModel(localModel) : null;
  const target = lockedTarget ?? chosenTarget(mode);
  await editorCore();
  const guide = [await glossaryGuide(), extraInstruction?.trim()].filter(Boolean).join('\n');

  if (mode === 'free') {
    const out: string[] = entries.map(entry => entry.translation);
    const pending = entries.flatMap((entry, index) => (entry.ja?.trim() ? [{ entry, index }] : []));
    const concurrency = Math.min(4, pending.length);
    let cursor = 0;
    let finished = 0;
    if (pending.length) {
      progress(tf('dyn.process.retranslating', 'Đang dịch lại {done}/{total} vùng…', { done: 0, total: pending.length }));
    }
    await Promise.all(
      Array.from({ length: concurrency }, async () => {
        while (cursor < pending.length) {
          const { entry, index } = pending[cursor++];
          out[index] = await translateGoogleText(entry.ja, target, guide, 2, sourceLang);
          finished++;
          progress(
            tf('dyn.process.retranslating', 'Đang dịch lại {done}/{total} vùng…', {
              done: finished,
              total: pending.length,
            }),
          );
        }
      }),
    );
    return out;
  }

  const recognized: DetectedLayoutEntry[] = entries.map(entry => ({ ...entry }));
  if (mode === 'api') {
    const result = await translateWithApiKey(recognized, {
      language: target,
      sourceLang,
      instructions: guide,
      progress,
      pages,
      config: readApiKeyConfigFromDom(),
      ...(pageImage ? { image: pageImage } : {}),
    });
    return entries.map((entry, idx) =>
      entry.ja?.trim() ? result.entries[idx]?.translation || entry.translation : entry.translation,
    );
  }

  const { translateIndexPage } = await import('../translation/index-page.js');
  const result = await translateIndexPage(recognized, {
    language: target,
    sourceLang,
    instructions: guide,
    progress,
    pages,
    translationModel: localModel,
  });
  return entries.map((entry, idx) =>
    entry.ja?.trim() ? result.entries[idx]?.translation || entry.translation : entry.translation,
  );
}
