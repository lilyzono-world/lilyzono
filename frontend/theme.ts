(() => {
  type Theme = 'light' | 'dark';
  const storageKey = 'lilyzono_theme';
  const systemTheme = window.matchMedia('(prefers-color-scheme: dark)');
  const themeColor = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  let toggle: HTMLButtonElement | null = null;
  let preference = readPreference();

  function readPreference(): Theme | null {
    try {
      const stored = localStorage.getItem(storageKey);
      return stored === 'light' || stored === 'dark' ? stored : null;
    } catch {
      return null;
    }
  }

  function applyTheme(): void {
    // The drawing desk starts dark; an explicit user preference always wins.
    const desk = document.body?.dataset.appMode === 'edit';
    const theme: Theme = preference ?? (desk || systemTheme.matches ? 'dark' : 'light');
    const dark = theme === 'dark';
    document.documentElement.dataset.theme = theme;
    if (themeColor) {
      themeColor.content = dark ? (desk ? '#14171a' : '#101d31') : '#e8eff8';
    }
    if (toggle) {
      toggle.setAttribute('aria-pressed', String(dark));
      toggle.title = dark ? 'Bật giao diện sáng' : 'Bật giao diện tối';
    }
  }

  applyTheme();
  systemTheme.addEventListener('change', applyTheme);
  window.addEventListener('storage', (event: StorageEvent) => {
    if (event.key === storageKey || event.key === null) {
      preference = readPreference();
      applyTheme();
    }
  });

  document.addEventListener(
    'DOMContentLoaded',
    () => {
      toggle = document.getElementById('theme-toggle') as HTMLButtonElement | null;
      new MutationObserver(applyTheme).observe(document.body, {
        attributes: true, attributeFilter: ['data-app-mode'],
      });
      applyTheme();
      if (!toggle) return;
      toggle.hidden = false;
      toggle.addEventListener('click', () => {
        preference = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
        try {
          localStorage.setItem(storageKey, preference);
        } catch {
          // The toggle still works for this page when storage is unavailable.
        }
        applyTheme();
      });
    },
    { once: true },
  );
})();
