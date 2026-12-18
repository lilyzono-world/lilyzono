// Shared by the splash and the update notice, placed before each page's own script.
interface Window {
  ipc?: { postMessage(word: string): void };
}

const vi = (navigator.language || '').toLowerCase().startsWith('vi');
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
