import {
  deriveDirectFeedUrl,
  extractGigaViewerFeedUrl,
  matchOfficialFeedHost,
  type OfficialChaptersResponse,
  type OfficialFeedRule,
  parseOfficialFeedXml,
} from './_rss.js';

import {
  chapterCache, FETCHED_AT, FRESH_SECONDS, readChapters, RETAIN_SECONDS, storeChapters,
} from './_cache.js';

const JSON_HEADERS: Record<string, string> = {
  'Content-Type': 'application/json; charset=utf-8',
  'X-Content-Type-Options': 'nosniff',
};

function jsonResponse(
  body: OfficialChaptersResponse & { stale?: true; fetchedAt?: number },
  status = 200,
  cacheControl = 'no-store',
  headers?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...JSON_HEADERS,
      ...headers,
      'Cache-Control': cacheControl,
    },
  });
}

function freshResponse(feed: OfficialChaptersResponse, fetchedAt: number, ttl = FRESH_SECONDS): Response {
  return jsonResponse(feed, 200, `public, max-age=${ttl}, s-maxage=${ttl}`, {
    [FETCHED_AT]: String(fetchedAt),
  });
}

async function readResponseTextBounded(res: Response, maxBytes = 600_000): Promise<string> {
  if (!res.body) {
    const text = await res.text();
    return text.length > maxBytes ? text.slice(0, maxBytes) : text;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { value, done } = await reader.read();
      if (done || !value) break;
      const room = maxBytes - total;
      const slice = value.length > room ? value.subarray(0, room) : value;
      chunks.push(slice);
      total += slice.length;
      if (value.length > room) break;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.length;
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(merged);
}

class PublisherRejection extends Error {}

async function fetchPublisherText(targetUrl: string, rule: OfficialFeedRule): Promise<string> {
  const res = await fetch(targetUrl, {
    headers: {
      Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, text/html;q=0.8',
      'User-Agent': 'Lilyzono-Catalog/1.0 (+https://lilyzono.pages.dev)',
    },
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  });
  if (res.url) {
    const finalHost = matchOfficialFeedHost(res.url);
    if (!finalHost || finalHost.rule.host !== rule.host) {
      throw new PublisherRejection('Cross-domain publisher redirect rejected.');
    }
  }
  if (!res.ok) {
    const message = `Publisher responded with HTTP ${res.status}.`;
    if (res.status >= 500 || res.status === 408 || res.status === 429) throw new Error(message);
    throw new PublisherRejection(message);
  }
  return readResponseTextBounded(res);
}

export async function onRequestGet(context: PagesContext): Promise<Response> {
  const reqUrl = new URL(context.request.url);
  const rawTarget = reqUrl.searchParams.get('url')?.trim() ?? '';
  if (!rawTarget) {
    return jsonResponse(
      {
        publisher: '',
        region: 'jp',
        sourceUrl: '',
        feedUrl: '',
        total: 0,
        chapters: [],
        error: 'Missing url query parameter.',
      },
      400,
    );
  }

  let parsedRaw: URL;
  try {
    parsedRaw = new URL(rawTarget);
    if (parsedRaw.protocol !== 'https:' || parsedRaw.username || parsedRaw.password) {
      return jsonResponse(
        {
          publisher: '',
          region: 'jp',
          sourceUrl: '',
          feedUrl: '',
          total: 0,
          chapters: [],
          error: 'Invalid official publisher URL.',
        },
        400,
      );
    }
  } catch {
    return jsonResponse(
      {
        publisher: '',
        region: 'jp',
        sourceUrl: '',
        feedUrl: '',
        total: 0,
        chapters: [],
        error: 'Invalid official publisher URL.',
      },
      400,
    );
  }

  const matched = matchOfficialFeedHost(parsedRaw.toString());
  if (!matched) {
    return jsonResponse(
      {
        publisher: parsedRaw.hostname.replace(/^www\./, ''),
        region: 'jp',
        sourceUrl: parsedRaw.toString(),
        feedUrl: '',
        total: 0,
        chapters: [],
        unsupported: true,
      },
    );
  }

  const { url: sourceUrl, rule } = matched;
  const slot = chapterCache(context.request, sourceUrl.href);
  const cached = await readChapters(slot, rule);
  if (cached) {
    const remaining = FRESH_SECONDS - Math.floor((Date.now() - cached.fetchedAt) / 1000);
    if (remaining > 0) return freshResponse(cached.feed, cached.fetchedAt, remaining);
  }

  try {
    let feedUrl = deriveDirectFeedUrl(sourceUrl, rule);
    if (!feedUrl && rule.kind === 'gigaviewer') {
      const html = await fetchPublisherText(sourceUrl.toString(), rule);
      feedUrl = extractGigaViewerFeedUrl(html, sourceUrl, rule);
    }
    if (!feedUrl) {
      return jsonResponse(
        {
          publisher: rule.label,
          region: rule.region,
          sourceUrl: sourceUrl.toString(),
          feedUrl: '',
          total: 0,
          chapters: [],
          unsupported: true,
        },
        200,
        'public, max-age=600',
      );
    }

    const xml = await fetchPublisherText(feedUrl, rule);
    const chapters = parseOfficialFeedXml(xml, rule, 200);
    const feed = {
      publisher: rule.label, region: rule.region, sourceUrl: sourceUrl.href,
      feedUrl, total: chapters.length, chapters,
    };
    const fetchedAt = Date.now();
    await storeChapters(context, slot, feed, fetchedAt);
    return freshResponse(feed, fetchedAt);
  } catch (error) {
    const retryable = !(error instanceof PublisherRejection);
    if (retryable && cached && Date.now() - cached.fetchedAt < RETAIN_SECONDS * 1000) {
      return jsonResponse({ ...cached.feed, stale: true, fetchedAt: cached.fetchedAt });
    }
    return jsonResponse(
      {
        publisher: rule.label,
        region: rule.region,
        sourceUrl: sourceUrl.toString(),
        feedUrl: '',
        total: 0,
        chapters: [],
        error: error instanceof Error ? error.message : 'Could not reach official publisher feed.',
      },
      502,
      'no-store',
      retryable ? undefined : { 'X-Chapters-Retryable': '0' },
    );
  }
}
