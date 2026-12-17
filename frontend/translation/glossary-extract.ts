export interface GlossarySuggestion {
  source: string;
  target: string;
  count: number;
}

const HONORIFIC_RE = /([\u4e00-\u9faf\u3040-\u309f\u30a0-\u30ff]{1,8}(?:さん|くん|ちゃん|様|先生|先輩|殿))/gu;
const KATAKANA_RE = /([ァ-ヶー]{3,16})/gu;
const TARGET_WORD_RE = /\b(\p{Lu}[\p{L}'-]{1,18})\b/gu;

const STOP_CAP_WORDS = new Set([
  'Anh', 'Em', 'Tôi', 'Ta', 'Ngươi', 'Cậu', 'Tớ', 'Mình', 'Bạn', 'Chị', 'Cô', 'Chú', 'Bác', 'Ông', 'Bà',
  'Không', 'Có', 'Đây', 'Kia', 'Đó', 'Này', 'Vậy', 'Thật', 'Nhưng', 'Nếu', 'Vì', 'Khi', 'Đừng', 'Hãy',
  'Xin', 'Cảm', 'Chào', 'Này', 'Ồ', 'À', 'Ừ', 'Ơ', 'Khoan', 'Đợi', 'Mau', 'Đi', 'Về', 'Sao', 'Gì', 'Tên',
  'Kìa', 'Chà', 'Thôi', 'Rồi', 'Mà', 'Thì', 'Là', 'Với', 'Cho', 'Đến', 'Từ', 'Ở',
  'The', 'This', 'That', 'What', 'When', 'Where', 'Why', 'How', 'You', 'Wait', 'Stop', 'Hey', 'No', 'Yes',
]);

function parseExistingGlossarySources(existing: string): Set<string> {
  const seen = new Set<string>();
  for (const line of existing.split(/\r?\n/)) {
    const clean = line.trim();
    if (!clean) continue;
    const parts = clean.split(/→|=>|=|:/);
    const left = parts[0]?.trim();
    if (left) seen.add(left);
  }
  return seen;
}

/**
 * Extracts recurring character names and honorific terms from translated page entries
 * so users can save them into their series glossary with one click.
 */
export function extractGlossarySuggestions(
  entries: ReadonlyArray<{ ja?: string; translation?: string }>,
  existingGlossary = '',
  limit = 12,
): GlossarySuggestion[] {
  const existing = parseExistingGlossarySources(existingGlossary);
  const bySource = new Map<string, { count: number; targetVotes: Map<string, number> }>();

  for (const entry of entries) {
    const ja = entry.ja?.trim();
    const tr = entry.translation?.trim();
    if (!ja || !tr) continue;

    const terms = new Set<string>();
    for (const match of ja.matchAll(HONORIFIC_RE)) {
      if (match[1]) terms.add(match[1]);
    }
    for (const match of ja.matchAll(KATAKANA_RE)) {
      if (match[1]) terms.add(match[1]);
    }
    if (!terms.size) continue;

    const candidates = new Set<string>();
    const rawWords = Array.from(tr.matchAll(TARGET_WORD_RE), m => m[1]?.trim() ?? '').filter(Boolean);
    for (const token of rawWords) {
      if (!STOP_CAP_WORDS.has(token)) candidates.add(token);
    }

    for (const term of terms) {
      if (existing.has(term)) continue;
      let bucket = bySource.get(term);
      if (!bucket) {
        bucket = { count: 0, targetVotes: new Map() };
        bySource.set(term, bucket);
      }
      bucket.count += 1;
      for (const cand of candidates) {
        bucket.targetVotes.set(cand, (bucket.targetVotes.get(cand) ?? 0) + 1);
      }
    }
  }

  const results: GlossarySuggestion[] = [];
  for (const [source, bucket] of bySource.entries()) {
    if (bucket.count < 2) continue;
    let bestTarget = '';
    let bestVotes = 0;
    for (const [cand, votes] of bucket.targetVotes.entries()) {
      if (votes > bestVotes) {
        bestTarget = cand;
        bestVotes = votes;
      }
    }
    if (!bestTarget || bestVotes < 2) continue;
    results.push({ source, target: bestTarget, count: bucket.count });
  }

  results.sort((a, b) => b.count - a.count || a.source.localeCompare(b.source));
  return results.slice(0, Math.max(1, limit));
}
