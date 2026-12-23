import { t } from '../i18n.js';
import { canvas } from '../layer-editor/pixels.js';
import { require2d } from '../types/dom.js';

/** Both pages next to each other, or one page that changes from the original to the result at the divider. */
export type CompareLayout = 'side' | 'split';

/** Largest canvas Chromium can draw on and encode. */
const MAX_CANVAS_PIXELS = 268_435_456;
const MAX_CANVAS_SIDE = 65_535;

/** Where the pages and the strip between them go. Neither page is scaled. */
export function comparePlan(width: number, height: number, layout: CompareLayout, percent: number) {
  if (layout === 'side') {
    const gap = Math.max(8, Math.round(width / 60));
    return { width: 2 * width + gap, height, original: width, result: { from: 0, at: width + gap }, strip: { left: width, width: gap } };
  }
  const cut = Math.round((width * percent) / 100);
  const line = 6 * Math.max(1, Math.round(width / 900));
  return { width, height, original: cut, result: { from: cut, at: cut }, strip: { left: cut - line / 2, width: line } };
}

/** Compose the original page and its result, both at full size, into one picture. */
export async function comparePicture(
  original: Blob, result: Blob, layout: CompareLayout, percent: number,
): Promise<HTMLCanvasElement> {
  const pages = await Promise.all([createImageBitmap(original), createImageBitmap(result)]);
  try {
    const [before, after] = pages;
    const plan = comparePlan(before.width, before.height, layout, percent);
    if (after.width !== before.width || after.height !== before.height) {
      throw new Error(t('dyn.compare.sizes', 'Ảnh gốc và thành phẩm khác kích thước. Hãy xử lý lại trang này rồi lưu ảnh so sánh.'));
    }
    if (plan.width * plan.height > MAX_CANVAS_PIXELS || Math.max(plan.width, plan.height) > MAX_CANVAS_SIDE) {
      throw new Error(t('dyn.compare.tooBig', 'Trang quá lớn để đặt hai ảnh cạnh nhau. Hãy lưu một trang chia tại vạch.'));
    }
    const picture = canvas(plan.width, plan.height);
    const context = require2d(picture);
    const { height, strip } = plan;
    // Each side is drawn on its own, so a transparent page never shows the other one through.
    if (plan.original) context.drawImage(before, 0, 0, plan.original, height, 0, 0, plan.original, height);
    const rest = after.width - plan.result.from;
    if (rest) context.drawImage(after, plan.result.from, 0, rest, height, plan.result.at, 0, rest, height);
    context.fillStyle = layout === 'side' ? '#14171a' : '#ffffff';
    context.fillRect(strip.left, 0, strip.width, height);
    if (layout === 'split') {
      // The blue line with white edges seen in Studio. Black or white would pass for a panel border.
      context.fillStyle = '#50b5f9';
      context.fillRect(strip.left + strip.width / 6, 0, (strip.width * 2) / 3, height);
    }
    return picture;
  } finally {
    for (const page of pages) page.close();
  }
}
