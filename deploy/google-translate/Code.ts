// The parts of the Apps Script runtime this backend uses.
interface TextOutput {
  setMimeType(type: unknown): TextOutput;
}
declare const PropertiesService: { getScriptProperties(): { getProperty(name: string): string | null } };
declare const LanguageApp: {
  translate(text: string, source: string, target: string, options: { contentType: 'html' }): string;
};
declare const ContentService: { createTextOutput(text: string): TextOutput; MimeType: { JSON: unknown } };

interface PostEvent {
  postData?: { contents: string; length: number };
}

const MAX_SEGMENTS = 20;
const MAX_SEGMENT_LENGTH = 1500;
const MAX_PAGE_SEGMENTS = 96;
const MAX_PAGE_LENGTH = 4500;

function doPost(event?: PostEvent): TextOutput {
  const post = event?.postData;
  if (!post || post.length > 200000) return reply_({ error: 'invalid_request' });

  let payload: { token?: unknown; target?: unknown; segments?: unknown; page?: unknown } | null;
  try {
    payload = JSON.parse(post.contents);
  } catch {
    return reply_({ error: 'invalid_request' });
  }

  const token = PropertiesService.getScriptProperties().getProperty('LILYZONO_GOOGLE_TRANSLATE_TOKEN');
  if (!token || typeof payload?.token !== 'string' || !sameToken_(token, payload.token)) {
    return reply_({ error: 'unauthorized' });
  }

  const { target, segments } = payload as { target: string; segments: unknown };
  if (payload.page !== undefined) {
    const page = payload.page;
    if (target !== 'en' || !validSegments_(page, MAX_PAGE_SEGMENTS)
      || page.reduce((length, text) => length + text.length, 0) > MAX_PAGE_LENGTH) {
      return reply_({ error: 'invalid_request' });
    }
    try {
      return reply_({ translations: translatePage_(page) });
    } catch {
      return reply_({ error: 'unavailable' });
    }
  }
  if (!['vi', 'en'].includes(target) || !validSegments_(segments, MAX_SEGMENTS)) {
    return reply_({ error: 'invalid_request' });
  }

  try {
    const results = new Map<string, string>();
    return reply_({ translations: segments.map((text) => {
      if (!results.has(text)) {
        results.set(text, LanguageApp.translate(text, 'ja', target, { contentType: 'html' }));
      }
      return results.get(text);
    }) });
  } catch {
    return reply_({ error: 'unavailable' });
  }
}

function validSegments_(segments: unknown, maxSegments: number): segments is string[] {
  return Array.isArray(segments) && segments.length > 0 && segments.length <= maxSegments
    && segments.every(text => typeof text === 'string' && text.length > 0 && [...text].length <= MAX_SEGMENT_LENGTH);
}

function translatePage_(page: string[]): string[] {
  const source = page.map((text, index) => `<p id="lilyzono-${index}">${escapeHtml_(text)}</p>`).join('');
  const translated = LanguageApp.translate(source, 'ja', 'en', { contentType: 'html' });
  const entries = new Map<number, string>();
  for (const match of translated.matchAll(/<p\b[^>]*\bid\s*=\s*["']lilyzono-(\d+)["'][^>]*>([\s\S]*?)<\/p>/gi)) {
    const index = Number(match[1]);
    if (index >= page.length || entries.has(index)) throw new Error('Invalid translation index');
    const text = unescapeHtml_(match[2].replace(/<[^>]*>/g, '')).trim();
    if (!text) throw new Error('Empty translation');
    entries.set(index, text);
  }
  if (entries.size !== page.length) throw new Error('Missing translation');
  return page.map((_, index) => entries.get(index) as string);
}

function escapeHtml_(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function unescapeHtml_(text: string): string {
  const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return text.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (entity: string, value: string) => {
    if (value[0] !== '#') return named[value.toLowerCase()];
    const numeric = value.slice(1);
    const code = /^x/i.test(numeric) ? parseInt(numeric.slice(1), 16) : Number(numeric);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
  });
}

function sameToken_(expected: string, supplied: string): boolean {
  if (expected.length !== supplied.length) return false;
  let difference = 0;
  for (let index = 0; index < expected.length; index++) {
    difference |= expected.charCodeAt(index) ^ supplied.charCodeAt(index);
  }
  return difference === 0;
}

function reply_(body: unknown): TextOutput {
  return ContentService.createTextOutput(JSON.stringify(body)).setMimeType(ContentService.MimeType.JSON);
}
