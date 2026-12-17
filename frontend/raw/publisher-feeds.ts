export interface OfficialFeedRule {
  host: string;
  label: string;
  region: 'jp' | 'global';
  kind: 'gigaviewer' | 'webtoon';
}

// Linking to a publisher does not authorize automated access or republication.
// Add a rule only after confirming both permissions for the relevant endpoints.
export const OFFICIAL_FEED_HOSTS: readonly OfficialFeedRule[] = [];

/** Shared by the UI and the Pages endpoint, before any cache lookup or request. */
export function matchOfficialFeedHost(
  rawUrl: string | null | undefined,
): { url: URL; rule: OfficialFeedRule } | null {
  if (!OFFICIAL_FEED_HOSTS.length || typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  try {
    const url = new URL(rawUrl.trim());
    if (url.protocol !== 'https:' || url.port || url.username || url.password) return null;
    const hostname = url.hostname.toLowerCase().replace(/^www\./, '');
    const rule = OFFICIAL_FEED_HOSTS.find(entry => hostname === entry.host);
    return rule ? { url, rule } : null;
  } catch {
    return null;
  }
}
