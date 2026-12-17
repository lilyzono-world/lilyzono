import { matchOfficialFeedHost, type OfficialFeedRule } from '../../../frontend/raw/publisher-feeds.js';
export { matchOfficialFeedHost, type OfficialFeedRule };

export interface OfficialChapterMeta {
  title: string;
  url: string;
  publishedAt: string;
  chapterNumber: string;
}

export interface OfficialChaptersResponse {
  publisher: string;
  region: 'jp' | 'global';
  sourceUrl: string;
  feedUrl: string;
  total: number;
  chapters: OfficialChapterMeta[];
  unsupported?: boolean;
  error?: string;
}

export function deriveDirectFeedUrl(parsed: URL, rule: OfficialFeedRule): string | null {
  if (rule.kind === 'webtoon') {
    const titleNo = parsed.searchParams.get('title_no')?.trim() ?? '';
    if (!/^\d+$/.test(titleNo)) return null;
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length < 3) return null;
    return `https://www.webtoons.com/${segments[0]}/${segments[1]}/${segments[2]}/rss?title_no=${titleNo}`;
  }
  if (/^\/(?:rss|atom)\/series\/\d+\/?$/.test(parsed.pathname)) {
    return parsed.toString();
  }
  return null;
}

export function extractGigaViewerFeedUrl(
  html: string,
  baseUrl: URL,
  rule: OfficialFeedRule,
): string | null {
  if (!html) return null;
  const candidates: string[] = [];

  for (const match of html.matchAll(/<link\b([^>]*)>/gi)) {
    const attrs = match[1] ?? '';
    if (!/\brel=["']?alternate["']?/i.test(attrs)) continue;
    const hrefMatch = /\bhref=["']([^"']+)["']/i.exec(attrs);
    if (hrefMatch?.[1]) candidates.push(hrefMatch[1]);
  }

  for (const match of html.matchAll(/(?:https:\/\/[^"'<>\s]+)?\/(?:rss|atom)\/series\/\d+/gi)) {
    if (match[0]) candidates.push(match[0]);
  }

  const validFeeds: string[] = [];
  for (const candidate of candidates) {
    try {
      const resolved = new URL(candidate, baseUrl.origin);
      if (resolved.protocol !== 'https:' || resolved.username || resolved.password) continue;
      const checked = matchOfficialFeedHost(resolved.toString());
      if (!checked || checked.rule.host !== rule.host) continue;
      if (!/^\/(?:rss|atom)\/series\/\d+\/?$/.test(resolved.pathname)) continue;
      validFeeds.push(resolved.toString());
    } catch {
      // Ignore malformed href candidates.
    }
  }

  const rssPreferred = validFeeds.find(u => /\/rss\/series\/\d+/.test(u));
  return rssPreferred ?? validFeeds[0] ?? null;
}

export function extractChapterNumber(title: string): string {
  const jpMatch = /第\s*(\d+(?:\.\d+)?)\s*(?:話|回|章)/.exec(title);
  if (jpMatch?.[1]) return jpMatch[1];

  const enMatch = /\b(?:Ep\.?|Episode|Ch\.?|Chap\.?|Chapter)\s*#?\s*(\d+(?:\.\d+)?)/i.exec(title);
  if (enMatch?.[1]) return enMatch[1];

  const hashMatch = /(?:^|\s)#(\d+(?:\.\d+)?)\b/.exec(title);
  if (hashMatch?.[1]) return hashMatch[1];

  return '';
}

export function decodeXmlText(raw: string): string {
  if (!raw) return '';
  let text = raw.trim();
  const cdataMatch = /^<!\[CDATA\[([\s\S]*?)\]\]>$/i.exec(text);
  if (cdataMatch) text = cdataMatch[1];
  return text
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#0*39;/g, "'")
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const code = Number(dec);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    })
    .replace(/\s+/g, ' ')
    .trim();
}

function readTagText(block: string, tag: string): string {
  const match = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i').exec(block);
  return match?.[1] ? decodeXmlText(match[1]) : '';
}

function readEntryLink(block: string, isAtom: boolean): string {
  if (isAtom) {
    for (const m of block.matchAll(/<link\b([^>]*)\/?>/gi)) {
      const attrs = m[1] ?? '';
      if (/\brel=["']?alternate["']?/i.test(attrs) || !/\brel=/i.test(attrs)) {
        const href = /\bhref=["']([^"']+)["']/i.exec(attrs);
        if (href?.[1]) return decodeXmlText(href[1]);
      }
    }
  }
  const rssLink = /<link\b[^>]*>([\s\S]*?)<\/link>/i.exec(block);
  return rssLink?.[1] ? decodeXmlText(rssLink[1]) : '';
}

/** Parses public RSS/Atom metadata strictly (no images, descriptions, or media payloads). */
export function parseOfficialFeedXml(
  xml: string,
  rule: OfficialFeedRule,
  maxChapters = 200,
): OfficialChapterMeta[] {
  if (!xml || maxChapters <= 0) return [];
  const isAtom = !/<item\b/i.test(xml) && /<entry\b/i.test(xml);
  const blockRegex = isAtom ? /<entry\b[\s\S]*?<\/entry>/gi : /<item\b[\s\S]*?<\/item>/gi;
  const chapters: OfficialChapterMeta[] = [];
  const seenUrls = new Set<string>();

  for (const match of xml.matchAll(blockRegex)) {
    const block = match[0];
    const title = readTagText(block, 'title').slice(0, 160);
    const rawLink = readEntryLink(block, isAtom);
    if (!title || !rawLink) continue;

    const validated = matchOfficialFeedHost(rawLink);
    if (!validated || validated.rule.host !== rule.host) continue;
    const url = validated.url.toString();
    if (seenUrls.has(url)) continue;
    seenUrls.add(url);

    const rawDate =
      readTagText(block, 'pubDate') ||
      readTagText(block, 'updated') ||
      readTagText(block, 'published');
    let publishedAt = '';
    if (rawDate) {
      const ms = Date.parse(rawDate);
      if (Number.isFinite(ms)) publishedAt = new Date(ms).toISOString();
    }

    chapters.push({
      title,
      url,
      publishedAt,
      chapterNumber: extractChapterNumber(title),
    });
    if (chapters.length >= maxChapters) break;
  }

  return chapters;
}
