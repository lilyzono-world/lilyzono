import { localize, tf } from './i18n.js';
import type { ProgressCallback } from './types/domain.js';

/** Stage-weighted progress: holds during opaque model inference, never a timer. */
export function thinkingProgress(report: ProgressCallback, completed = 0, total = 1): ProgressCallback {
  let highest = 2;
  const show = (aside = ''): void => {
    const percent = Math.min(99, Math.floor((100 * completed + highest) / Math.max(1, total)));
    report(`Thinking ${percent}%${aside ? ` · ${aside}` : ''}`);
  };
  return message => {
    // Say what the user waits for: time and downloads, never provider messages or request details.
    const wait = /^API (\d+)s$/.exec(message);
    if (wait) return show(tf('dyn.api.wait', 'Đang chờ AI: {seconds}s', { seconds: wait[1] }));
    if (/^(?:Đang tải mô hình lần đầu|Đang nạp mô hình|Card đồ họa chạy chậm)/.test(message)) return show(localize(message));
    const text = message.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/đ/g, 'd');
    const fraction = /(?:vung|khoi|chu|mask|cum)\s+(\d+)\/(\d+)/.exec(text);
    const part = fraction ? Math.min(1, Number(fraction[1]) / Math.max(1, Number(fraction[2]))) : 0;
    let value = 2;
    if (/layout highres.*nhan dien|layout highres dang xu ly/.test(text)) value = 10;
    if (/chieu va chinh mask|tach mask tung khoi/.test(text)) value = 45 + part * 5;
    if (/^highres:/.test(text)) value = 50;
    if (/ocr|doc.*(?:chu|vung)|reading/.test(text)) value = 52 + part * 12;
    if (/dich|translat/.test(text)) value = 65 + part * 12;
    if (/kiem tra nen|tach net|to trang/.test(text)) value = 78;
    if (/lama|phuc hoi|va vung/.test(text)) value = 80 + part * 16;
    if (/đang dựng|đang dàn chữ|render/i.test(message)) value = 98;
    highest = Math.max(highest, value);
    show();
  };
}
