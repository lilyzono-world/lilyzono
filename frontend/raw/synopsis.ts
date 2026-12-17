import { t } from '../i18n.js';
import type { OfficialMangaItem } from './official-directory.js';

/** Keep AniList's source wording regardless of which UI language is selected. */
export function renderSynopsis(el: HTMLElement, item: OfficialMangaItem, full = false): void {
  const source = full ? item.fullSynopsis || item.synopsis : item.synopsis;
  el.textContent = source || t('official.noSynopsis', 'Chưa có giới thiệu từ AniList.');
}
