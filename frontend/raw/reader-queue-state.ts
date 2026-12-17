import { chapterId, readChapterHistory, type ChapterHistoryRecord } from './history.js';
import { RAW_MAX_PAGES } from './images.js';
import { approveTranslation, QUEUE_LIMIT, type Pricing, type QueueSettings } from './reader-queue-cost.js';

export const QUEUE_KEY = 'lilyzono.reader.queue.v1';
export interface ReaderQueueOptions {
  currentId: () => string | undefined;
  busy: () => boolean;
  settings: () => QueueSettings;
  run: (id: string) => Promise<void>;
  pause: () => void;
}

export interface QueueJob {
  id: string;
  total: number;
  done: number;
  state: 'waiting' | 'running' | 'paused' | 'failed' | 'complete';
}

const validId = (id: unknown): id is string => typeof id === 'string' && id.length > 0 && id.length <= 2048;
const validTotal = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= RAW_MAX_PAGES;
export function queueable(row?: ChapterHistoryRecord): row is ChapterHistoryRecord & { total: number } {
  return !!row && validId(row.id) && validTotal(row.total) && typeof row.title === 'string' &&
    typeof row.manga === 'string' && typeof row.chapter === 'string' && row.id === chapterId(row.manga, row.chapter);
}

/** Never restore consent or a running task. Keep only a reference and bounded counters. */
export function restoreQueue(raw: string | null): QueueJob[] {
  if (!raw || raw.length > 160_000) return [];
  try {
    const rows: unknown = JSON.parse(raw);
    if (!Array.isArray(rows)) return [];
    const result: QueueJob[] = [];
    for (const row of rows.slice(0, QUEUE_LIMIT)) {
      if (!validId(row?.id) || !validTotal(row.total) || result.some(job => job.id === row.id)) continue;
      const state = row.state === 'running' ? 'paused' : row.state;
      if (!['waiting', 'paused', 'failed', 'complete'].includes(state)) continue;
      const done = state === 'complete' ? row.total : Number.isInteger(row.done) ? Math.min(row.total, Math.max(0, row.done)) : 0;
      result.push({ id: row.id, total: row.total, done, state });
    }
    return result;
  } catch { return []; }
}

type Message = [vi: string, en: string];
const busy: Message = ['Trình đọc đang bận. Vui lòng thử lại sau.', 'Reader is busy. Try again later.'];
const changed: Message = ['Cài đặt đã đổi. Kiểm tra rồi xác nhận lại.', 'Settings changed. Review and confirm again.'];
const otherTab: Message = ['Hàng đợi thay đổi ở thẻ khác. Kiểm tra lại trước khi dịch.', 'Queue changed in another tab. Review it before starting.'];
const missing: Message = ['Mở lại chương từ máy, kiểm tra số trang rồi thêm lại.', 'Reopen the chapter from your files, check the page count and add it again.'];

export class ReaderQueue {
  jobs: QueueJob[] = [];
  running = false;
  stopping = false;
  active?: QueueJob;
  message?: Message;
  temporary = false;
  private snapshot: string | null = null;

  constructor(private opts: ReaderQueueOptions, private render: () => void) {
    this.snapshot = this.read();
    this.jobs = restoreQueue(this.snapshot);
  }

  private read(): string | null {
    try {
      if (globalThis.localStorage) return localStorage.getItem(QUEUE_KEY);
    } catch { /* Disabled browser storage: keep this tab usable. */ }
    this.temporary = true;
    return null;
  }

  // Do not overwrite a newer queue, even if its storage event is still pending.
  sync(): boolean {
    if (this.temporary) return true;
    const raw = this.read();
    if (this.temporary || raw === this.snapshot) return true;
    this.snapshot = raw;
    this.jobs = restoreQueue(raw);
    if (this.running && !this.stopping) this.pause();
    this.notice(otherTab);
    return false;
  }

  notice(message: Message): void {
    this.message = message;
    this.render();
  }

  private save(): void {
    if (!this.sync()) return;
    if (!this.temporary) {
      try {
        const serialized = JSON.stringify(this.jobs);
        localStorage.setItem(QUEUE_KEY, serialized);
        this.snapshot = serialized;
      } catch { this.temporary = true; }
    }
    this.render();
  }

  add(record?: ChapterHistoryRecord): void {
    if (this.running) return this.notice(busy);
    if (!this.sync()) return;
    if (!queueable(record)) return this.notice(missing);
    if (this.jobs.some(job => job.id === record.id)) return this.notice(['Chương đã có trong hàng đợi.', 'Chapter already in queue.']);
    if (this.jobs.length >= QUEUE_LIMIT) return this.notice(['Hàng đợi đã đầy. Hãy bỏ bớt chương.', 'Queue full. Remove a chapter first.']);
    this.jobs.push({ id: record.id, total: record.total, done: 0, state: 'waiting' });
    this.message = ['Đã thêm. Chưa bắt đầu dịch.', 'Added. Translation has not started.'];
    this.save();
  }

  remove(matches: (job: QueueJob) => boolean): void {
    if (this.running || !this.sync() || !this.jobs.some(matches)) return;
    this.jobs = this.jobs.filter(job => !matches(job));
    this.message = undefined;
    this.save();
  }

  progress(count: number): void {
    const job = this.active;
    if (!job || !this.jobs.includes(job) || job.id !== this.opts.currentId()) return;
    if (!Number.isInteger(count) || count < 0 || count > job.total || count === job.done) return;
    job.done = count;
    this.save();
  }

  pause(signalReader = true): void {
    if (!this.running || this.stopping) return;
    this.stopping = true;
    if (this.active && signalReader) this.opts.pause();
    this.render();
  }

  async start(price: Pricing, only?: QueueJob): Promise<void> {
    if (this.running || !this.sync()) return;
    if (this.opts.busy()) return this.notice(busy);
    const batch = this.jobs.filter(job => job.state !== 'complete' && (!only || job === only));
    if (!batch.length) return;
    this.running = true;
    this.message = undefined;
    try {
      const approved = { ...this.opts.settings() };
      if (!approveTranslation(approved, batch.length, batch.reduce((sum, job) => sum + job.total, 0), price)) return;
      this.render();
      // Never wait in the background for another tab to finish and then double bill.
      const locks = globalThis.navigator?.locks;
      if (locks?.request) {
        await locks.request(QUEUE_KEY, { ifAvailable: true }, async lock => {
          if (lock) await this.process(batch, approved);
          else this.notice(['Hàng đợi đang chạy ở thẻ khác.', 'The queue is running in another tab.']);
        });
      } else await this.process(batch, approved);
    } catch {
      this.message = ['Không thể bắt đầu. Kiểm tra cài đặt dịch và bộ nhớ.', 'Cannot start. Check translation settings and storage.'];
    } finally {
      this.active = undefined;
      this.running = this.stopping = false;
      this.render();
    }
  }

  private async process(batch: QueueJob[], approved: QueueSettings): Promise<void> {
    for (const job of batch) {
      if (this.stopping || !this.sync()) return;
      // Revalidate only metadata, one chapter at a time; never preload page blobs.
      const row = await readChapterHistory(job.id).catch(() => undefined);
      if (this.stopping || !this.sync()) return;
      if (!queueable(row) || row.id !== job.id || row.total !== job.total) {
        this.message = missing;
        job.state = 'failed';
        this.save();
        return;
      }
      if (this.opts.busy()) return this.notice(busy);
      const next = this.opts.settings();
      if (next.signature !== approved.signature || next.label !== approved.label ||
          next.sendsImages !== approved.sendsImages || next.api !== approved.api) {
        return this.notice(changed);
      }
      this.active = job;
      job.state = 'running';
      this.save();
      if (this.stopping) return;
      let complete = false;
      try {
        await this.opts.run(job.id);
        complete = true;
      } catch { /* Reader owns error details. Never persist provider messages. */ }
      this.active = undefined;
      if (!this.sync() || !this.jobs.includes(job)) return;
      // The last page can finish while pause is in flight. Do not bill it again.
      if (complete) {
        job.state = 'complete';
        job.done = job.total;
      } else if (this.stopping) {
        job.state = 'paused';
      } else {
        job.state = 'failed';
        this.message = ['Chưa dịch xong. Kiểm tra tệp gốc và cài đặt rồi thử lại.', 'Incomplete. Check originals and settings, then retry.'];
      }
      if (this.stopping) this.message = ['Đã tạm dừng hàng đợi.', 'Queue paused.'];
      this.save();
      if (!complete || this.stopping) return;
    }
    this.message = ['Đã dịch xong các chương đã chọn.', 'Selected chapters finished.'];
  }
}
