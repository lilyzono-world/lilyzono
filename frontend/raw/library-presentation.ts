// Shared presentation for saved titles. Keep this module independent of catalog APIs and title indexes.
export const OFFICIAL_GENRES: ReadonlyArray<{ value: string; label: string }> = [
  { value: '', label: 'Tất cả thể loại' },
  { value: 'Action', label: 'Hành động' },
  { value: 'Adventure', label: 'Phiêu lưu' },
  { value: 'Comedy', label: 'Hài hước' },
  { value: 'Drama', label: 'Drama' },
  { value: 'Fantasy', label: 'Giả tưởng' },
  { value: 'Horror', label: 'Kinh dị' },
  { value: 'Mystery', label: 'Trinh thám' },
  { value: 'Psychological', label: 'Tâm lý' },
  { value: 'Romance', label: 'Tình cảm' },
  { value: 'Sci-Fi', label: 'Khoa học viễn tưởng' },
  { value: 'Slice of Life', label: 'Slice of Life' },
  { value: 'Sports', label: 'Thể thao' },
  { value: 'Supernatural', label: 'Siêu nhiên' },
];

const genreLabels = new Map(OFFICIAL_GENRES.map(({ value, label }) => [value, label]));
for (const [genre, label] of [
  ['Shonen', 'Shounen'], ['Shojo', 'Shoujo'],
  ['Ecchi', 'Gợi cảm'], ['Hentai', 'Người lớn'],
  ['Mecha', 'Robot'], ['Music', 'Âm nhạc'], ['Thriller', 'Giật gân'],
]) genreLabels.set(genre, label);

export function displayGenres(genres: string[], isEn: boolean): string[] {
  return isEn ? genres : genres.map(genre => genreLabels.get(genre) ?? genre);
}

export function comicKind(country?: string, format?: string): string {
  if (format === 'NOVEL') return 'Novel';
  if (country === 'JP') return 'Manga';
  if (country === 'KR') return 'Manhwa';
  if (country === 'CN' || country === 'TW' || country === 'HK') return 'Manhua';
  return '';
}

/** Extracts a 1-2 character uppercase monogram for fallback cover badges. */
export function getTitleMonogram(title: string): string {
  const words = title
    .normalize('NFKC')
    .trim()
    .split(/[\s:：·・\-–—/]+/)
    .map(w => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))
    .filter(Boolean);
  if (!words.length) return 'LZ';
  if (words.length === 1) {
    const chars = Array.from(words[0]).slice(0, 2);
    return chars.join('').toUpperCase();
  }
  const first = Array.from(words[0])[0] ?? '';
  const second = Array.from(words[1])[0] ?? '';
  return `${first}${second}`.toUpperCase();
}

/** Returns a deterministic accent hue (0-359) based on primary genre and title. */
export function coverAccentHue(title: string, genre = ''): number {
  const genreHues: Record<string, number> = {
    action: 12,
    adventure: 28,
    comedy: 42,
    drama: 215,
    fantasy: 262,
    horror: 348,
    mystery: 240,
    romance: 332,
    'sci-fi': 195,
    'slice of life': 154,
    sports: 174,
    supernatural: 280,
  };
  const key = genre.trim().toLowerCase();
  if (key && Object.hasOwn(genreHues, key)) return genreHues[key];
  let hash = 0;
  for (let i = 0; i < title.length; i++) {
    hash = (hash * 31 + title.charCodeAt(i)) % 360;
  }
  return hash;
}
