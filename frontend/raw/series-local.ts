import { onUiLanguageChange, t, tf } from '../i18n.js';
import { maybeById } from '../types/dom.js';
import { matchingLocalChapters } from './discovery-data.js';
import { formatChapterTitle, readingHistory, type ChapterHistoryRecord } from './history.js';
import type { OfficialMangaItem } from './official-directory.js';

/** Offer locally imported chapters from the title page without looking up private file names online. */
export function setupSeriesLocalChapters(): void {
  const page = maybeById('official-detail-dialog');
  const host = maybeById('series-content');
  if (!page?.isConnected || !host?.append || maybeById('series-local-matches')) return;
  const section = document.createElement('section');
  section.id = 'series-local-matches';
  section.className = 'series-local-matches';
  section.hidden = true;
  const title = document.createElement('h2');
  title.id = 'series-local-title';
  section.setAttribute('aria-labelledby', title.id);
  const list = document.createElement('ul');
  section.append(title, list);
  host.append(section);
  let currentHash = '';
  let revision = 0;
  let matches: ChapterHistoryRecord[] = [];

  const render = () => {
    title.textContent = t('discovery.localMatches', 'Chương đã mở trên thiết bị này');
    section.hidden = !matches.length;
    list.replaceChildren(...matches.map(record => {
      const row = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.gaButton = 'series_resume_local';
      const pageNumber = record.position + 1;
      const progress = record.total
        ? tf('dyn.catalog.historyPageTotal', 'Trang {pos}/{total}', { pos: pageNumber, total: record.total })
        : tf('dyn.catalog.historyPage', 'Trang {pos}', { pos: pageNumber });
      button.textContent = `${formatChapterTitle(record.title, record.chapter)} · ${progress}`;
      button.onclick = () => {
        if (window.location.hash !== currentHash) return;
        window.addEventListener('hashchange', () => {
          if (window.location.hash === '#local') document.dispatchEvent(new CustomEvent('lilyzono:resume-local', { detail: record.id }));
        }, { once: true });
        window.location.hash = '#local';
      };
      row.append(button);
      return row;
    }));
  };
  document.addEventListener('lilyzono:series-viewed', event => {
    const item = (event as CustomEvent<OfficialMangaItem>).detail;
    if (!item) return;
    const hash = currentHash = `#series/${item.id}`;
    const ticket = ++revision;
    matches = [];
    render();
    void readingHistory().then(records => {
      if (ticket !== revision || window.location.hash !== hash || page.hidden) return;
      matches = matchingLocalChapters(item, records);
      render();
    }).catch(() => {});
  });
  onUiLanguageChange(render);
}
