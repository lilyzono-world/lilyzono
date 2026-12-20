import { t } from '../i18n.js';
import {
  finishFrame, followWindow, framePicture, listWindows, nextStep, stopFollowing, windowPicture,
  type Corner, type OpenWindow,
} from './window-follow.js';
import type { StudioTranslationSettings } from '../editor/process.js';
import { translateWindowFrame, windowTranslator } from './window-translation.js';

const THUMBNAIL = 320;
const WHOLE: [Corner, Corner] = [[0, 0], [1, 1]];

export function openWindowReader(): void {
  const dialog = document.querySelector<HTMLDialogElement>('#window-reader')!;
  if (dialog.open) return;
  const button = (name: string) => dialog.querySelector<HTMLButtonElement>(`#window-${name}`)!;
  const back = button('back');
  const start = button('start');
  const stop = button('stop');
  const list = dialog.querySelector<HTMLElement>('#window-list')!;
  const stage = dialog.querySelector<HTMLElement>('.window-stage')!;
  const help = dialog.querySelector<HTMLElement>('#window-help')!;
  const message = dialog.querySelector<HTMLElement>('#window-message')!;
  const preview = dialog.querySelector<HTMLCanvasElement>('canvas')!;
  const ctx = preview.getContext('2d')!;

  /** Changes whenever another window is chosen, following stops or the dialog closes. */
  let turn = 0;
  let chosen: OpenWindow | undefined;
  let picture: ImageData | undefined;
  let area = WHOLE;
  let anchor: Corner | undefined;
  let session: number | undefined;
  const jobs = new Map<number, AbortController>();

  function sync(): void {
    const following = session !== undefined;
    list.hidden = Boolean(chosen);
    stage.hidden = !chosen;
    back.hidden = !chosen || following;
    start.hidden = !chosen || following;
    stop.hidden = !following;
    preview.classList.toggle('selecting', !following);
    help.textContent = chosen
      ? t('window.area', 'Kéo chuột trên ảnh nếu chỉ muốn dịch phần truyện, rồi bấm Bắt đầu dịch.')
      : t('window.help', 'Chọn cửa sổ đang mở truyện. Lướt đến đâu, bản dịch hiện ngay trên cửa sổ đó.');
  }

  /** Stops following without touching what the dialog shows. */
  function halt(): void {
    turn++;
    for (const controller of jobs.values()) controller.abort();
    if (session !== undefined) void stopFollowing(session).catch(() => {});
    session = undefined;
  }

  function draw(): void {
    if (!picture) return;
    const { width, height } = preview;
    ctx.putImageData(picture, 0, 0);
    const [[ax, ay], [bx, by]] = area;
    const left = Math.min(ax, bx) * width, top = Math.min(ay, by) * height;
    const w = Math.abs(bx - ax) * width, h = Math.abs(by - ay) * height;
    ctx.fillStyle = 'rgba(0, 0, 0, .58)';
    ctx.beginPath();
    ctx.rect(0, 0, width, height);
    ctx.rect(left, top, w, h);
    ctx.fill('evenodd');
    ctx.strokeStyle = '#70d9ff';
    ctx.lineWidth = Math.max(2, width / 400);
    ctx.strokeRect(left, top, w, h);
  }

  function corner(event: PointerEvent): Corner {
    const rect = preview.getBoundingClientRect();
    const within = (value: number): number => Math.min(1, Math.max(0, value));
    return [within((event.clientX - rect.left) / rect.width), within((event.clientY - rect.top) / rect.height)];
  }
  preview.onpointerdown = event => {
    if (!event.isPrimary || event.button !== 0 || session !== undefined) return;
    preview.setPointerCapture(event.pointerId);
    anchor = corner(event);
  };
  preview.onpointermove = event => {
    if (!anchor || !event.isPrimary) return;
    area = [anchor, corner(event)];
    draw();
  };
  preview.onpointerup = event => {
    if (!anchor || !event.isPrimary) return;
    const [x, y] = corner(event);
    // A click without a drag goes back to the whole window.
    area = Math.abs(x - anchor[0]) < 0.02 || Math.abs(y - anchor[1]) < 0.02 ? WHOLE : [anchor, [x, y]];
    anchor = undefined;
    draw();
  };
  preview.onpointercancel = () => { anchor = undefined; };

  async function showList(status = ''): Promise<void> {
    halt();
    const token = turn;
    chosen = picture = undefined;
    list.replaceChildren();
    message.textContent = status;
    sync();
    try {
      const windows = await listWindows();
      if (token !== turn) return;
      if (!windows.length) {
        message.textContent = t('window.none', 'Chưa thấy cửa sổ nào khác đang mở. Mở truyện rồi bấm lại Dịch cửa sổ.');
        return;
      }
      const pictures = windows.map(entry => {
        const item = document.createElement('button');
        item.type = 'button';
        const canvas = document.createElement('canvas');
        const name = document.createElement('span');
        name.textContent = entry.title;
        item.title = entry.app ? `${entry.title} · ${entry.app}` : entry.title;
        item.append(canvas, name);
        item.onclick = () => void choose(entry);
        list.append(item);
        return [entry, canvas] as const;
      });
      for (const [entry, canvas] of pictures) {
        const small = await windowPicture(entry.id, THUMBNAIL).catch(() => undefined);
        if (token !== turn) return;
        if (!small) continue;
        canvas.width = small.width;
        canvas.height = small.height;
        canvas.getContext('2d')!.putImageData(small, 0, 0);
      }
    } catch {
      if (token === turn) message.textContent = t('window.failed', 'Không đọc được danh sách cửa sổ. Đóng hộp này rồi thử lại.');
    }
  }

  async function choose(entry: OpenWindow): Promise<void> {
    const token = ++turn;
    try {
      const full = await windowPicture(entry.id);
      if (token !== turn) return;
      chosen = entry;
      picture = full;
      area = WHOLE;
      preview.width = full.width;
      preview.height = full.height;
      message.textContent = '';
      draw();
      sync();
    } catch {
      if (token === turn) void showList(t('window.gone', 'Cửa sổ đó đã đóng hoặc không chụp được. Chọn cửa sổ khác.'));
    }
  }

  async function translate(current: number, job: number, translator: StudioTranslationSettings): Promise<void> {
    const controller = new AbortController();
    jobs.set(job, controller);
    const { signal } = controller;
    const say = (text: string): void => { if (!signal.aborted) message.textContent = text; };
    let output: ImageData | null | undefined;
    try {
      say(t('window.ocr', 'Đang đọc chữ…'));
      // Refused once the area has moved on, which the next step reports.
      const frame = await framePicture(current, job).catch(() => undefined);
      if (!frame || signal.aborted) return;
      output = await translateWindowFrame(frame, translator, signal, () => say(t('window.translating', 'Đang dịch…')));
      if (!output) say(t('window.empty', 'Không thấy lời thoại nào ở chỗ này.'));
    } catch (error) {
      // Keep following: the next page may work.
      say(error instanceof Error && error.message
        ? error.message
        : t('window.error', 'Không xử lý được vùng này. Thử lại hoặc đổi cách dịch trong Studio.'));
    } finally {
      jobs.delete(job);
      const shown = await finishFrame(current, job, signal.aborted ? undefined : output ?? undefined).catch(() => false);
      if (shown) say(t('window.done', 'Đã dịch. Cứ lướt tiếp, bản dịch sẽ theo.'));
    }
  }

  async function follow(current: number, translator: StudioTranslationSettings): Promise<void> {
    while (session === current) {
      const step = await nextStep(current);
      if (session !== current) return;
      if (step.cancel !== null) jobs.get(step.cancel)?.abort();
      if (step.closed) {
        void showList(t('window.gone', 'Cửa sổ đó đã đóng hoặc không chụp được. Chọn cửa sổ khác.'));
        return;
      }
      if (step.moved) message.textContent = t('window.stable', 'Đang chờ bạn dừng lướt…');
      if (step.start !== null) void translate(current, step.start, translator);
    }
  }

  start.onclick = async () => {
    if (!chosen) return;
    let translator: StudioTranslationSettings;
    try {
      translator = windowTranslator();
    } catch (error) {
      message.textContent = error instanceof Error ? error.message : String(error);
      return;
    }
    const token = ++turn;
    start.disabled = true;
    try {
      const current = await followWindow(chosen.id, ...area);
      if (token !== turn) {
        void stopFollowing(current).catch(() => {});
        return;
      }
      session = current;
      sync();
      await follow(current, translator);
    } catch {
      if (token === turn) void showList(t('window.gone', 'Cửa sổ đó đã đóng hoặc không chụp được. Chọn cửa sổ khác.'));
    } finally {
      start.disabled = false;
    }
  };
  stop.onclick = () => {
    halt();
    message.textContent = t('window.paused', 'Đã dừng. Kéo trên ảnh để đổi vùng, hoặc bấm Bắt đầu dịch để tiếp tục.');
    sync();
  };
  back.onclick = () => void showList();

  window.addEventListener('pagehide', halt);
  dialog.onclose = () => {
    window.removeEventListener('pagehide', halt);
    halt();
    list.replaceChildren();
    preview.width = preview.height = 0;
  };
  button('close').onclick = () => dialog.close();
  dialog.showModal();
  void showList();
}
