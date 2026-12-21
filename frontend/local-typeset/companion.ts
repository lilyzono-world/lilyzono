import { getUiLanguage, localize, t } from '../i18n.js';
import { failFrame, finishFrame, framePicture, nextStep, reportStep, showCompanion } from './window-follow.js';
import { translateWindowFrame, windowTranslator, type FrameStep } from './window-translation.js';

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

async function translate(session: number, job: number, signal: AbortSignal): Promise<void> {
  // Refused once the area has moved on, which the next step reports.
  const frame = await framePicture(session, job).catch(() => undefined);
  let output: ImageData | null | undefined;
  try {
    if (frame && !signal.aborted) {
      output = await translateWindowFrame(frame, windowTranslator(), signal, reporter(session, job));
    }
  } catch (error) {
    // Following goes on: the next page may work.
    const reason = error instanceof Error && error.message
      ? localize(error.message)
      : t('window.error', 'Không xử lý được vùng này. Thử lại hoặc đổi cách dịch trong Studio.');
    if (!signal.aborted) return void await failFrame(session, job, reason).catch(() => {});
  }
  // A cancelled job ends too, or the app would send no other frame.
  await finishFrame(session, job, signal.aborted ? undefined : output ?? undefined).catch(() => {});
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
      session = step.session;
    }
    if (step.cancel !== null) jobs.get(step.cancel)?.abort();
    if (step.start === null) continue;
    const job = step.start;
    const controller = new AbortController();
    jobs.set(job, controller);
    void translate(session, job, controller.signal).finally(() => {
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
