// Shared by the splash, the update notice and the companion, placed before each page's own script.
interface Window {
  ipc?: { postMessage(word: string): void };
}

// The companion speaks Studio's language; the other two open before Studio.
const vi = (new URLSearchParams(location.search).get('lang') ?? navigator.language).toLowerCase().startsWith('vi');
document.documentElement.lang = vi ? 'vi' : 'en';
for (const el of document.querySelectorAll<HTMLElement>('[data-vi]')) {
  el.textContent = (vi ? el.dataset.vi : el.dataset.en) ?? '';
}
/** One of the fixed words src/main.rs acts on. */
const send = (word: string): void => window.ipc?.postMessage(word);
for (const el of document.querySelectorAll<HTMLElement>('[data-send]')) {
  el.addEventListener('click', () => send(el.dataset.send ?? ''));
}
const byId = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;
document.addEventListener('contextmenu', event => event.preventDefault());
