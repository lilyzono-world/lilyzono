import { tf } from './i18n.js';
import type { ProgressCallback } from './types/domain.js';

/** Stage-weighted progress: holds during opaque model inference, never a timer. */
export function thinkingProgress(report: ProgressCallback, completed = 0, total = 1): ProgressCallback {
  let highest = 0;
  return message => {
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
    if (/dang dung|dang dan chu|render/.test(text)) value = 98;
    highest = Math.max(highest, value);
    const percent = Math.min(99, Math.floor((100 * completed + highest) / Math.max(1, total)));
    // Show only elapsed seconds, never provider messages or request details.
    const wait = /^API (\d+)s$/.exec(message);
    const elapsed = wait ? tf('dyn.api.wait', 'Đang chờ AI: {seconds}s', { seconds: wait[1] }) : '';
    report(`Thinking ${percent}%${elapsed ? ` · ${elapsed}` : ''}`);
  };
}
