const OCR_JOBS = 'https://paddleocr.aistudio-app.com/api/v2/ocr/jobs';
const OCR_MODEL = 'PP-OCRv6';
const MODEL_NAME = 'PaddleOCR + Google Translate';
const JAPANESE_TEXT = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;
const SCRIPT_URL = /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/;
const MAX_REGIONS = 96;
const MAX_PAGE_TEXT = 4500;
const MAX_RESULTS_LENGTH = 512 * 1024;

interface OcrStatusData {
  jobId?: unknown;
  state?: unknown;
  resultUrl?: { jsonUrl?: unknown };
}

interface OcrRegion {
  ja: string;
  box: unknown;
}

interface BoxedOcrRegion {
  ja: string;
  box: [number, number, number, number];
}

export async function translateOnPaddle(
  env: PagesEnv,
  image: string,
  requestSignal: AbortSignal,
): Promise<TranslationResponse | null> {
  const { PADDLEOCR_ACCESS_TOKEN, LILYZONO_GOOGLE_TRANSLATE_URL, LILYZONO_GOOGLE_TRANSLATE_TOKEN } = env;
  if (
    !PADDLEOCR_ACCESS_TOKEN ||
    !LILYZONO_GOOGLE_TRANSLATE_TOKEN ||
    !LILYZONO_GOOGLE_TRANSLATE_URL ||
    !SCRIPT_URL.test(LILYZONO_GOOGLE_TRANSLATE_URL)
  ) {
    return null;
  }

  try {
    const ocrSignal = AbortSignal.any([requestSignal, AbortSignal.timeout(32_000)]);
    const page = await readJapanesePage(image, PADDLEOCR_ACCESS_TOKEN, ocrSignal);
    const translations = page.length
      ? await translatePage(
          page,
          LILYZONO_GOOGLE_TRANSLATE_URL,
          LILYZONO_GOOGLE_TRANSLATE_TOKEN,
          AbortSignal.any([requestSignal, AbortSignal.timeout(10_000)]),
        )
      : [];
    return {
      model: MODEL_NAME,
      entries: page.map((ja, index) => ({ kind: 'dialogue' as const, ja, en: translations[index] })),
    };
  } catch {
    return null;
  }
}

async function readJapanesePage(image: string, token: string, signal: AbortSignal): Promise<string[]> {
  const prefix = /^data:(image\/(png|jpeg|webp));base64,/.exec(image);
  if (!prefix) throw new Error('Invalid image format');
  const encoded = image.slice(prefix[0].length);
  let bytes: Uint8Array<ArrayBuffer>;
  if (Uint8Array.fromBase64) {
    bytes = Uint8Array.fromBase64(encoded);
  } else {
    const decoded = atob(encoded);
    bytes = new Uint8Array(decoded.length);
    for (let index = 0; index < decoded.length; index++) bytes[index] = decoded.charCodeAt(index);
  }
  const form = new FormData();
  form.set('file', new Blob([bytes], { type: prefix[1] }), `page.${prefix[2]}`);
  form.set('model', OCR_MODEL);
  form.set('optionalPayload', JSON.stringify({ useDocOrientationClassify: false, useDocUnwarping: false }));

  const headers = { Authorization: `Bearer ${token}` };
  const job = await readOcrResponse(await fetch(OCR_JOBS, { method: 'POST', headers, body: form, signal, redirect: 'error' }));
  if (typeof job.jobId !== 'string' || !/^ocrjob-[a-z0-9-]{1,96}$/i.test(job.jobId)) throw new Error('Invalid OCR job');

  for (let attempt = 0; attempt < 16; attempt++) {
    const status = await readOcrResponse(await fetch(`${OCR_JOBS}/${job.jobId}`, { headers, signal, redirect: 'error' }));
    if (status.state === 'done') return readOcrLines(status.resultUrl?.jsonUrl, signal);
    if (status.state !== 'pending' && status.state !== 'running') throw new Error('OCR did not complete');
    await new Promise(resolve => setTimeout(resolve, 2_000));
    signal.throwIfAborted();
  }
  throw new Error('OCR polling limit reached');
}

async function readOcrResponse(response: Response): Promise<OcrStatusData> {
  if (!response.ok) throw new Error('OCR request failed');
  const payload = (await response.json()) as { code?: number; data?: OcrStatusData };
  if (payload?.code !== 0 || !payload.data) throw new Error('OCR rejected the request');
  return payload.data;
}

function isBox(box: unknown): box is [number, number, number, number] {
  return Array.isArray(box) && box.length === 4 && box.every((value): value is number => typeof value === 'number' && Number.isFinite(value));
}

async function readOcrLines(resultUrl: unknown, signal: AbortSignal): Promise<string[]> {
  if (typeof resultUrl !== 'string') throw new Error('Invalid OCR result URL');
  const url = new URL(resultUrl);
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.bcebos.com') || url.port || url.username || url.password) {
    throw new Error('Invalid OCR result URL');
  }
  const response = await fetch(url, { signal, redirect: 'error' });
  if (!response.ok || Number(response.headers.get('Content-Length')) > MAX_RESULTS_LENGTH) throw new Error('Invalid OCR result');
  // The submitted file is a single image, so its JSONL result has one record.
  const body = await response.text();
  if (body.length > MAX_RESULTS_LENGTH) throw new Error('OCR result is too large');
  const parsed = JSON.parse(body.trim()) as {
    result?: { ocrResults?: Array<{ prunedResult?: { rec_texts?: unknown; rec_boxes?: unknown[] } }> };
  };
  const pages = parsed?.result?.ocrResults;
  const result = pages?.[0]?.prunedResult;
  if (!Array.isArray(pages) || pages.length !== 1 || !Array.isArray(result?.rec_texts)) throw new Error('Missing OCR text');
  if (result.rec_texts.length > MAX_REGIONS) throw new Error('Too many OCR regions');

  const regions: OcrRegion[] = [];
  let length = 0;
  for (const [index, text] of result.rec_texts.entries()) {
    if (typeof text !== 'string') throw new Error('Invalid OCR text');
    const ja = text.trim();
    if (!JAPANESE_TEXT.test(ja)) continue;
    if (ja.length > 1500 || (length += ja.length) > MAX_PAGE_TEXT) throw new Error('OCR text is too long');
    regions.push({ ja, box: result.rec_boxes?.[index] });
  }
  // Group lines at overlapping heights before reading each row from right to left.
  if (!regions.every((region): region is BoxedOcrRegion => isBox(region.box))) {
    return regions.map(({ ja }) => ja);
  }
  const rows: Array<{ anchor: [number, number, number, number]; regions: BoxedOcrRegion[] }> = [];
  for (const region of regions.sort((a, b) => a.box[1] - b.box[1])) {
    const [, top, , bottom] = region.box;
    const row = rows.find(({ anchor }) => {
      const [, anchorTop, , anchorBottom] = anchor;
      const overlap = Math.min(bottom, anchorBottom) - Math.max(top, anchorTop);
      return overlap > 0 && overlap >= 0.5 * Math.min(bottom - top, anchorBottom - anchorTop);
    });
    if (row) row.regions.push(region);
    else rows.push({ anchor: region.box, regions: [region] });
  }
  return rows.flatMap(row => row.regions.sort((a, b) => b.box[0] - a.box[0]).map(({ ja }) => ja));
}

async function translatePage(page: string[], url: string, token: string, signal: AbortSignal): Promise<string[]> {
  let response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token, target: 'en', page }),
    redirect: 'manual',
    signal,
  });
  if (response.status === 302 || response.status === 303) {
    const location = response.headers.get('Location');
    if (!location) throw new Error('Invalid Apps Script redirect');
    const destination = new URL(location);
    if (destination.origin !== 'https://script.googleusercontent.com' || destination.username || destination.password) {
      throw new Error('Invalid Apps Script redirect');
    }
    response = await fetch(destination, { redirect: 'error', signal });
  }
  if (!response.ok) throw new Error('Apps Script request failed');
  const { translations } = (await response.json()) as { translations?: unknown };
  if (
    !Array.isArray(translations) ||
    translations.length !== page.length ||
    !translations.every((text): text is string => typeof text === 'string' && text.trim().length > 0 && text.length <= 3000)
  ) {
    throw new Error('Incomplete translation');
  }
  return translations.map(text => text.trim());
}
