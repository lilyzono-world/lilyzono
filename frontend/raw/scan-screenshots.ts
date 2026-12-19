import { getUiLanguage } from '../i18n.js';
import { checkRecoverySource } from './reader-enhance-pixels.js';
import { readScanReplacement, type ScanImage } from './chapter-scan-capture.js';
import type { ScanRegion } from './scan-pro.js';

const bi = (vi: string, en: string) => getUiLanguage() === 'en' ? en : vi;
const types = ['image/png', 'image/jpeg', 'image/webp'];

/** Only called from the paste button. Don't read text, HTML, URLs or remote images. */
export async function readScreenshotClipboard(): Promise<File[]> {
  const items = await navigator.clipboard.read();
  const files: File[] = [];
  for (const item of items) {
    const type = types.find(t => item.types.includes(t));
    if (type) files.push(new File([await item.getType(type)], 'screenshot', { type }));
  }
  return files;
}

/** One decoder at a time on phones. Keep the selected order and original bytes,
 * including intentional duplicates. Review flags suspect frames without discarding them. */
export async function loadScreenshots(files: File[], slots: number, bytes: number, region: ScanRegion | undefined,
  active: () => boolean, progress: (text: string) => void): Promise<{ images: ScanImage[]; warning: string }> {
  const images: ScanImage[] = [];
  let invalid = 0, limited = 0;
  for (const [index, file] of files.entries()) {
    if (!active()) break;
    if (images.length >= slots || file.size > bytes) { limited = files.length - index; break; }
    if (!types.includes(file.type)) { invalid++; continue; }
    progress(bi(`Đang đọc ảnh ${index + 1}/${files.length}…`, `Reading image ${index + 1}/${files.length}…`));
    try {
      await checkRecoverySource(file);
      if (!active()) break;
      const image = await readScanReplacement(file, region);
      if (!active()) break;
      images.push(image);
      bytes -= image.blob.size;
    } catch { invalid++; }
  }
  const warning = [
    invalid ? bi(`Bỏ qua ${invalid} ảnh. Chọn PNG, JPEG hoặc WebP tối đa 16 MP và 32 MB mỗi ảnh.`,
      `Skipped ${invalid} images. Use PNG, JPEG or WebP up to 16 MP and 32 MB each.`) : '',
    limited ? bi(`Còn ${limited} ảnh vượt giới hạn chương. Hãy mở riêng phần còn lại.`,
      `${limited} images exceed the chapter limit. Open them separately.`) : '',
  ].filter(Boolean).join(' ');
  return { images, warning };
}
