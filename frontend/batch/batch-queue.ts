import type { TypesetSession } from '../editor/session.js';
import type { UnreadPdfPages } from '../project/pdf-import.js';
import type { PageState, ProgressCallback } from '../types/domain.js';

export type BatchStage = 'full' | 'cleanup';
type BatchStatus = 'pending' | 'running' | 'paused' | 'error' | 'completed' | 'skipped';
export type BatchIssue = 'archive' | 'pages' | 'settings' | 'changed' | 'process';

type BatchFiles = { archive: File } | { images: File[] };

export interface BatchSource {
  label: string;
  path: string;
  /** `load` reads the chapter when its turn comes. */
  input: BatchFiles | { load(): Promise<BatchFiles> };
  /** Known before the chapter is read. */
  pageCount?: number;
  /** Called once the finished chapter, translated, was exported. */
  saved?(): void;
}

export interface BatchChapter {
  readonly id: number;
  readonly label: string;
  readonly path: string;
  readonly status: BatchStatus;
  readonly pageCount: number;
  readonly done: number;
  readonly issue?: BatchIssue;
  /** Which page a failed run stopped at, from 1, and why. */
  readonly failure?: { page: number; message: string };
  /** The pages of its PDF that are not among the pages here. */
  readonly unread?: UnreadPdfPages;
  /** What was done with it. */
  readonly stage?: BatchStage;
  readonly saved?: () => void;
  /** The finished pages, of a skipped chapter as well. */
  readonly result?: readonly PageState[];
}

type Row = { -readonly [K in keyof BatchChapter]: BatchChapter[K] } & { input?: BatchSource['input'] };

export interface BatchPlan {
  signature: string;
  run(session: TypesetSession, stopping: () => boolean, onPage: (count: number) => void, progress: ProgressCallback): Promise<void>;
}

const archiveName = /\.(?:cbz|zip|pdf)$/i;
const imageName = /\.(?:png|jpe?g|webp|gif|avif)$/i;
const pagesFolder = /^(?:pages?|images?|scans?|trang|ảnh|part\s+\d+)$/iu;
const MAX_CHAPTER_PAGES = 120;
const naturalNames = new Intl.Collator('vi', { numeric: true, sensitivity: 'base' });
const byName = (a: string, b: string): number => naturalNames.compare(a, b) || a.localeCompare(b, 'vi');

/** Natural ordering within each selection. An archive is one chapter; images group by chapter directory. */
export function groupStudioBatch(
  files: Iterable<File>, relativePath: (file: File) => string = file => file.webkitRelativePath,
): BatchSource[] {
  const sources: BatchSource[] = [];
  const groups = new Map<string, { source: BatchSource; images: Array<{ file: File; path: string }> }>();
  for (const file of files) {
    const parts = (relativePath(file) || file.name).split(/[\\/]/).filter(Boolean);
    if (parts.some(part => part.startsWith('.') || part === '__MACOSX')) continue;
    const folders = parts.slice(0, -1);
    if (archiveName.test(file.name)) {
      sources.push({
        label: file.name.replace(archiveName, ''), path: parts.join('/'),
        input: { archive: file },
      });
    } else if (imageName.test(file.name) || /^(?:image\/(?:png|jpe?g|webp))$/i.test(file.type)) {
      // Group by the parent chapter folder, including common nested page/scan/part folders.
      let chapter = folders.length - 1;
      while (chapter > 0 && pagesFolder.test(folders[chapter])) chapter--;
      const path = folders.slice(0, chapter + 1).join('/');
      let group = groups.get(path);
      if (!group) {
        const label = folders[chapter] ?? '';
        const source: BatchSource = { label, path, input: { images: [] } };
        group = { source, images: [] };
        groups.set(path, group);
        sources.push(source);
      }
      group.images.push({ file, path: parts.join('/') });
    }
  }
  for (const { source, images } of groups.values()) {
    source.input = { images: images.sort((a, b) => byName(a.path, b.path)).map(item => item.file) };
  }
  return sources.sort((a, b) => byName(a.path, b.path));
}

interface BatchServices {
  createSession(): TypesetSession;
  readArchive(file: File, limit: number, onUnread: (unread: UnreadPdfPages) => void): Promise<File[]>;
  split(files: File[]): Promise<File[]>;
  prepare(files: File[], stage: BatchStage): BatchPlan | Promise<BatchPlan>;
  stopDownload(): void;
  update(): void;
  progress(message: string): void;
}

/** Single worker. Only the unresolved chapter owns a live session; completed chapters own detached results. */
export function createStudioBatchQueue(services: BatchServices) {
  const chapters: Row[] = [];
  let nextId = 1;
  let busy = false;
  let stopping = false;
  let session: TypesetSession | undefined;
  let active: { files: File[]; signature?: string } | undefined;
  const next = () => chapters.find(row => row.status !== 'completed' && row.status !== 'skipped');

  function release(): void {
    session?.reset();
    active = undefined;
  }

  function setIssue(chapter: Row, issue: BatchIssue, cause?: unknown): void {
    chapter.status = 'error';
    chapter.issue = issue;
    chapter.failure = cause === undefined ? undefined
      : { page: chapter.done + 1, message: cause instanceof Error ? cause.message : String(cause) };
  }

  return {
    get chapters(): readonly BatchChapter[] { return chapters; },
    get next(): BatchChapter | undefined { return next(); },
    get busy(): boolean { return busy; },
    get stopping(): boolean { return stopping; },
    add(sources: readonly BatchSource[]): void {
      if (busy) return;
      for (const { label, path, input, pageCount, saved } of sources) {
        chapters.push({
          id: nextId++, label, path, input, saved, status: 'pending',
          pageCount: pageCount ?? ('images' in input ? input.images.length : 0), done: 0,
        });
      }
      services.update();
    },
    clear(): void {
      if (busy) return;
      release();
      chapters.length = 0;
      services.update();
    },
    /** Leaves out the rest of a chapter. Its finished pages can still be exported. */
    async skip(): Promise<void> {
      const row = next();
      if (busy || !row || (row.status !== 'paused' && row.status !== 'error')) return;
      busy = true;
      try {
        const pages = active && session?.completed ? await session.exportPages() : [];
        row.result = pages.length ? pages : undefined;
        row.status = 'skipped';
        row.done = pages.length;
        row.issue = row.failure = undefined;
        row.input = undefined;
        release();
      } finally {
        busy = false;
        services.update();
      }
    },
    restart(): void {
      const row = next();
      if (busy || !row || row.issue !== 'changed') return;
      release();
      row.status = 'pending';
      row.issue = row.failure = undefined;
      row.done = 0;
      services.update();
    },
    stop(): void {
      if (!busy || stopping) return;
      stopping = true;
      services.stopDownload();
      services.update();
    },
    async run(stage: BatchStage): Promise<void> {
      if (busy || !next()) return;
      busy = true;
      stopping = false;
      try {
        while (!stopping) {
          const row = next();
          if (!row) break;
          row.status = 'running';
          row.issue = row.failure = undefined;
          services.update();
          if (!active) {
            try {
              const input = 'load' in row.input! ? await row.input.load() : row.input!;
              row.unread = undefined;
              const images = 'archive' in input
                ? await services.readArchive(input.archive, MAX_CHAPTER_PAGES, unread => { row.unread = unread; })
                : input.images;
              const files = await services.split(images);
              active = { files };
              row.pageCount = files.length;
            } catch {
              if (stopping) row.status = 'paused';
              else setIssue(row, 'archive');
              break;
            }
          }
          if (stopping) { row.status = 'paused'; break; }
          const { files } = active;
          if (!files.length || files.length > MAX_CHAPTER_PAGES) { setIssue(row, 'pages'); break; }

          let plan: BatchPlan;
          try {
            plan = await services.prepare(files, stage);
          } catch {
            setIssue(row, 'settings');
            break;
          }
          if (active.signature !== undefined && active.signature !== plan.signature) {
            // The failed/in-flight page may hold OCR or translation from the previous settings.
            if (row.done) { setIssue(row, 'changed'); break; }
            session?.reset();
          }
          active.signature = plan.signature;
          try {
            session ??= services.createSession();
            await plan.run(session, () => stopping, count => {
              row.done = count;
              services.update();
            }, services.progress);
            row.done = session.completed;
            if (row.done === files.length) {
              const pages = await session.exportPages();
              if (pages.length !== files.length || pages.some((page, index) => !page.output || page.image !== files[index])) {
                throw new Error('Incomplete chapter result');
              }
              row.result = pages;
              row.status = 'completed';
              row.stage = stage;
              row.input = undefined;
              release();
            } else if (stopping) {
              row.status = 'paused';
            } else {
              setIssue(row, 'process');
            }
          } catch (error) {
            row.done = session?.completed ?? 0;
            if (stopping && row.done < files.length) row.status = 'paused';
            else setIssue(row, 'process', error);
          }
          services.update();
          if (row.status !== 'completed') break;
        }
      } finally {
        stopping = false;
        busy = false;
        services.update();
      }
    },
  };
}
