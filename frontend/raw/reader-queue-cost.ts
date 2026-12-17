import { getUiLanguage } from '../i18n.js';
import { RAW_MAX_PAGES } from './images.js';

export const queueText = (vi: string, en: string): string => getUiLanguage() === 'en' ? en : vi;
const text = queueText;
export const QUEUE_LIMIT = 12;
export const PRICE_KEY = 'lilyzono.reader.pricing.v1';

/** The signature may contain private settings. Compare in memory only. */
export interface QueueSettings {
  signature: string;
  label: string;
  api: boolean;
  sendsImages: boolean;
}

export const priceFields = ['page', 'input', 'output', 'inputTokens', 'outputTokens'] as const;
type PriceField = typeof priceFields[number];
export type Pricing = { mode: 'page' | 'tokens' } & Partial<Record<PriceField, number>>;

export function normalizePricing(raw: unknown): Pricing {
  const data = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const result: Pricing = { mode: data.mode === 'tokens' ? 'tokens' : 'page' };
  for (const key of priceFields) {
    const value = data[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1e9) continue;
    if (key.endsWith('Tokens') && (!Number.isInteger(value) || !value)) continue;
    result[key] = value;
  }
  return result;
}

export function readPricing(): Pricing {
  try { return normalizePricing(JSON.parse(globalThis.localStorage?.getItem(PRICE_KEY) ?? '{}')); }
  catch { return { mode: 'page' }; }
}

/** Include the entire chapter even on retry. Cached pages can reduce the actual bill. */
export function estimateCost(pages: number, price: Pricing): number | undefined {
  if (!Number.isInteger(pages) || pages < 1 || pages > QUEUE_LIMIT * RAW_MAX_PAGES) return;
  const { mode, page, input, output, inputTokens, outputTokens } = normalizePricing(price);
  if (mode === 'page') return page === undefined ? undefined : pages * page;
  if (input === undefined || output === undefined || !inputTokens || !outputTokens) return;
  return pages * (input * inputTokens + output * outputTokens) / 1_000_000;
}

export function costText(pages: number, price: Pricing): string {
  const cost = estimateCost(pages, price);
  if (cost === undefined) return text(
    'Chưa rõ chi phí. API có thể tính phí. Nhập giá ở Tủ truyện → Hàng đợi dịch để ước tính.',
    'Cost unknown. API charges may apply. Set rates in Library → Translation queue for an estimate.',
  );
  const amount = cost > 0 && cost < 0.000001 ? '<0.000001' : cost.toLocaleString(getUiLanguage(), { maximumFractionDigits: 6 });
  const basis = price.mode === 'page'
    ? text(`${price.page} USD/trang`, `${price.page} USD/page`)
    : text(`${price.inputTokens} token vào + ${price.outputTokens} token ra/trang · ${price.input}/${price.output} USD mỗi triệu token vào/ra`,
      `${price.inputTokens} input + ${price.outputTokens} output tokens/page · ${price.input}/${price.output} USD per million in/out`);
  return text(`Ước tính theo giá bạn nhập: ${amount} USD (${basis}).`, `Estimate at your rates: USD ${amount} (${basis}).`);
}

/** Shared synchronous consent gate. No OCR, provider lookup or model load to estimate. */
export function approveTranslation(settings: QueueSettings, chapters: number, pages: number, price: Pricing): boolean {
  if (!Number.isInteger(chapters) || chapters < 1 || chapters > QUEUE_LIMIT ||
      !Number.isInteger(pages) || pages < chapters || pages > chapters * RAW_MAX_PAGES || !settings.label.trim()) return false;
  const privacy = settings.sendsImages
    ? text('Ảnh trang và văn bản nhận diện sẽ được gửi đến nhà cung cấp. Chỉ tiếp tục nếu bạn đồng ý chia sẻ.',
      'Page images and recognized text will be sent to the provider. Continue only if you agree to share them.')
    : settings.api
      ? text('Gửi văn bản nhận diện đến API. Ảnh trang không rời thiết bị.', 'Recognized text goes to the API. Page images stay on this device.')
      : text('Ảnh trang ở trên thiết bị. Dịch trực tuyến gửi văn bản nhận diện; dịch cục bộ có thể cần tải model.',
        'Page images stay on this device. Online translation sends recognized text; on-device translation may download a model.');
  const prompt = [
    text(`Dịch ${chapters} chương · ${pages} trang?`, `Translate ${chapters} chapter(s) · ${pages} pages?`),
    text(`Nhà cung cấp: ${settings.label}`, `Provider: ${settings.label}`), privacy,
    settings.api ? costText(pages, price) : text('Không chọn API trả phí.', 'No paid API selected.'),
    settings.api ? text('Tính cả chương. Phí thực tế có thể khác do ảnh, bộ nhớ đệm và lần thử lại.',
      'Counts full chapters. Images, cached pages and retries may change actual charges.') : '',
    text('Giữ bản gốc. Tiếp tục?', 'Originals are kept. Continue?'),
  ].filter(Boolean).join('\n\n');
  return globalThis.window?.confirm?.(prompt) === true;
}
