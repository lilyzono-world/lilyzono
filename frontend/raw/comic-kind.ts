import { t } from '../i18n.js';
import { comicKind } from './library-presentation.js';
import type { OfficialMangaItem } from './official-directory.js';

export function renderComicKind(el: HTMLElement, item: Pick<OfficialMangaItem, 'countryOfOrigin' | 'format'>): void {
  const kind = document.createElement('span');
  kind.className = 'official-kind';
  kind.textContent = comicKind(item.countryOfOrigin, item.format) || t('official.kindUnknown', 'Truyện tranh');
  el.replaceChildren(kind);
  if (item.format === 'ONE_SHOT') {
    const format = document.createElement('span');
    format.className = 'official-format';
    format.textContent = 'One-shot';
    el.append(format);
  }
}
