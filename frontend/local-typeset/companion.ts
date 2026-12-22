import { reviewScan, ScanImportBlocked } from '../editor/scan-import.js';
import { getUiLanguage, localize, t } from '../i18n.js';
import { failFrame, finishFrame, framePicture, nextStep, reportStep, showCompanion, scanPage, releaseScan, type FollowStep } from './window-follow.js';
import { translateWindowFrame, windowTranslator, resetLiveSession, type FrameStep } from './window-translation.js';

/** Carries the latest progress to the companion, one request at a time. */
function reporter(session: number, job: number): (step: FrameStep, note: string) => void {
  let latest: [FrameStep, string] | undefined;
  let sending = false;
  return (step, note) => {
    latest = [step, note];
    if (sending) return;
    sending = true;
    void (async () => {
      while (latest) {
        const [nowStep, nowNote] = latest;
        latest = undefined;
        await reportStep(session, job, nowStep, nowNote).catch(() => {});
      }
      sending = false;
    })();
  };
}

async function translate(session: number, job: number, signal: AbortSignal, mode: 'fast' | 'quality'): Promise<void> {
  let stats = '';
  // Refused once the area has moved on, which the next step reports.
  const frame = await framePicture(session, job).catch(() => undefined);
  let output: ImageData | null | undefined;
  try {
    if (frame && !signal.aborted) {
      output = await translateWindowFrame(frame, windowTranslator(), signal, reporter(session, job), {
        session, mode,
        onStats({ readMs, translateMs, renderMs, input, output: tokensOut, reused }) {
          stats = t('window.stats', 'Đọc, dịch, vẽ (ms): ') + [readMs, translateMs, renderMs].map(Math.round).join(' / ')
            + t('window.reused', ' · Dùng lại: ') + reused
            + t('window.tokens', ' · Token vào/ra: ') + `${input ?? '–'} / ${tokensOut ?? '–'}`;
        },
      });
    }
  } catch (error) {
    // Following goes on: the next page may work.
    const reason = error instanceof Error && error.message
      ? localize(error.message)
      : t('window.error', 'Không xử lý được vùng này. Thử lại hoặc đổi cách dịch trong Studio.');
    if (!signal.aborted) return void await failFrame(session, job, reason).catch(() => {});
  }
  // A cancelled job ends too, or the app would send no other frame.
  await finishFrame(session, job, signal.aborted ? undefined : output ?? undefined, stats || undefined).catch(() => {});
}

function retryImport(reason: string): Promise<boolean> {
  const panel = document.createElement('aside');
  panel.id = 'pending-scan';
  panel.setAttribute('role', 'alert');
  const retry = document.createElement('button');
  const discard = document.createElement('button');
  retry.textContent = t('window.retryImport', 'Nhập lại chương');
  discard.textContent = t('window.discardScan', 'Bỏ bản quét');
  panel.append(reason, retry, discard);
  document.body.append(panel);
  return new Promise<boolean>(resolve => {
    retry.onclick = () => resolve(true);
    discard.onclick = () => resolve(false);
  }).finally(() => panel.remove());
}

// A scan never enters the live translator, even if a stale job accompanies it.
async function importChapter({ session, review }: NonNullable<FollowStep['chapter']>): Promise<void> {
  try {
    const pages: File[] = [];
    for (let i = 0; i < review.length; ++i) pages.push(await scanPage(session, i));
    if (!pages.length) throw new Error('Empty scan');
    for (;;) {
      try {
        await reviewScan(pages, review);
        break;
      } catch (error) {
        if (!(error instanceof ScanImportBlocked)) throw error;
        // Keep the temporary chapter available while the user resolves a draft
        // or finishes another job. A modal would prevent them from doing so.
        if (!await retryImport(error.message)) break;
      }
    }
  } catch (error) {
    console.warn('Scan import:', error);
    alert(t('window.scanFailed', 'Không thể mở chương đã quét. Kiểm tra dung lượng trống và quét lại.'));
  } finally {
    await releaseScan(session).catch(error => console.warn('Scan release:', error));
  }
}

/** Translates the frames of whatever window the companion follows, as long as Studio is open. */
async function serveFrames(): Promise<never> {
  const jobs = new Map<number, AbortController>();
  let session = 0;
  for (;;) {
    const step = await nextStep(session).catch(() => undefined);
    if (!step) {
      await new Promise(resolve => setTimeout(resolve, 1000));
      continue;
    }
    if (step.session !== session) {
      for (const controller of jobs.values()) controller.abort();
      jobs.clear();
      resetLiveSession();
      session = step.session;
    }
    if (step.cancel !== null) jobs.get(step.cancel)?.abort();
    if (step.chapter) {
      await importChapter(step.chapter);
      continue;
    }
    if (step.start === null || (step.mode && step.mode !== 'fast' && step.mode !== 'quality')) continue;
    const job = step.start;
    const controller = new AbortController();
    jobs.set(job, controller);
    void translate(session, job, controller.signal, step.mode ?? 'fast').finally(() => {
      if (jobs.get(job) === controller) jobs.delete(job);
    });
  }
}

let serving = false;

export async function callCompanion(): Promise<void> {
  await showCompanion(getUiLanguage());
  if (serving) return;
  serving = true;
  void serveFrames();
}
