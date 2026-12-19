const { assert, spawn, existsSync, mkdtempSync, readFileSync, rmSync, tmpdir, path, ROOT, DOCS_DIR, findBrowserExecutable, startStaticDocsServer, CdpClient, waitFor, launchBrowser } = require('./helpers/browser-support.cts');
const { createHash } = require('node:crypto');

(async () => {
  const browserBin = findBrowserExecutable();
  assert.ok(browserBin, 'No Chromium/Edge binary found; set CHROME_PATH to run E2E smoke test.');

  const server = await startStaticDocsServer();
  server.on('request', (req, res) => {
    res.on('finish', () => {
      if (res.statusCode >= 400) console.error(`[static] ${res.statusCode} ${req.method} ${req.url.split('?')[0]}`);
    });
  });
  const profileDir = mkdtempSync(path.join(tmpdir(), 'lilyzono-e2e-'));
  let chromeProc;
  let cdp;

  try {
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    // 1. Verify SEO / PWA endpoints over live HTTP with Cloudflare production headers
    const rootRes = await fetch(`${baseUrl}/`);
    assert.equal(rootRes.status, 200);
    assert.equal(rootRes.headers.get('cross-origin-opener-policy'), 'same-origin');
    assert.equal(rootRes.headers.get('cross-origin-embedder-policy'), 'credentialless');
    assert.ok(rootRes.headers.get('content-security-policy'), 'Missing CSP header on /');

    for (const staticPath of ['/sw.js', '/robots.txt', '/sitemap.xml', '/manifest.webmanifest', '/assets/og-preview.png']) {
      const r = await fetch(`${baseUrl}${staticPath}`);
      assert.equal(r.status, 200, `Expected HTTP 200 on ${staticPath}, got ${r.status}`);
      if (staticPath === '/assets/og-preview.png') {
        const bytes = Buffer.from(await r.arrayBuffer());
        assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
      }
    }

    // 2. Launch real headless Chromium and attach CDP WebSocket
    let debugPort;
    ({ proc: chromeProc, port: debugPort } = await launchBrowser(profileDir));

    const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
    const pageTarget = targets.find(t => t.type === 'page' && t.webSocketDebuggerUrl) || targets[0];
    assert.ok(pageTarget?.webSocketDebuggerUrl, 'No CDP page target found');

    cdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    await cdp.send('Network.enable');
    const sampleRequests = [];
    const readerSampleRequests = [];
    const startupDownloads = [];
    const downloadAttempts = [];
    // Track attempts across onboarding reloads and direct links, including images and failed requests.
    const unexpectedRequests = [];
    const assertLocalRequests = () => assert.deepEqual(unexpectedRequests, [], 'Unexpected network requests in local-only flows');
    await cdp.send('Network.setBlockedURLs', { urls: ['*://*.anilist.co/*', '*://shonenjumpplus.com/*'] });
    cdp.on('Browser.downloadWillBegin', event => downloadAttempts.push(event.suggestedFilename));
    cdp.on('Network.requestWillBeSent', ({ request }) => {
      if (/^https?:/.test(request.url)) {
        const url = new URL(request.url);
        // The shell still loads web fonts and analytics, and may check the loopback native helper.
        const shell = /^(fonts\.googleapis\.com|fonts\.gstatic\.com|www\.googletagmanager\.com|([\w-]+\.)?google-analytics\.com)$/.test(url.hostname);
        if (url.hostname !== '127.0.0.1' && !shell) {
          unexpectedRequests.push(url.origin + url.pathname);
        }
      }
      if (/sample-manga|studio-sample\.lzp/i.test(request.url)) sampleRequests.push(request.url);
      if (/\/read\/img\/page-[1-4]-(ja|vi)\.webp/.test(request.url)) readerSampleRequests.push(request.url);
    });
    cdp.on('Page.downloadWillBegin', event => startupDownloads.push(event.suggestedFilename));

    const runtimeErrors = [];
    const cspErrors = [];
    const sameOriginErrors = [];
    cdp.on('Runtime.exceptionThrown', params => {
      const desc =
        params.exceptionDetails?.exception?.description ||
        params.exceptionDetails?.text ||
        JSON.stringify(params);
      runtimeErrors.push(desc);
    });
    cdp.on('Log.entryAdded', params => {
      const entry = params.entry || {};
      const text = `${entry.source || ''}: ${entry.text || ''}`;
      if (entry.source === 'security' || /Content Security Policy/i.test(entry.text || '')) {
        cspErrors.push(text);
      } else if (
        entry.level === 'error' &&
        (!entry.url || entry.url.startsWith(baseUrl)) &&
        !/fonts\.googleapis|fonts\.gstatic|googletagmanager/i.test(text)
      ) {
        const pathname = entry.url ? new URL(entry.url).pathname : '(unknown URL)';
        sameOriginErrors.push(`${text} [${pathname}]`);
      }
    });

    // A stale preference must not change the default for an unqualified home visit.
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `
      if (location.pathname === '/' && !location.hash) localStorage.setItem('lilyzono.home.tab', 'library');
    ` });

    const loadDone = new Promise(resolve => {
      cdp.on('Page.loadEventFired', resolve);
    });
    await cdp.send('Page.navigate', { url: `${baseUrl}/` });
    await loadDone;
    await require('./onboarding.browser.cts')(cdp);
    const assertLocalHome = async () => {
      assert.deepEqual(await cdp.evaluate(`[...document.querySelectorAll('[data-home-tab]')].map(tab => tab.id)`),
        ['home-tab-local', 'home-tab-library']);
      const removed = await cdp.evaluate(`[
        '[data-comic-category]', '#weekly-shelf', '#weekly-list', '#discovery-shelves', '#official-search-input',
        '#official-search-btn', '#official-results-card', '#official-manga-grid', '#official-detail-dialog',
        'a[href^="#series/"]', '.reader-sample-open',
      ].filter(selector => document.querySelector(selector))`);
      assert.deepEqual(removed, [], 'Public discovery, search, results and series links must be absent, not hidden');
      assertLocalRequests();
    };
    await assertLocalHome();
    assert.ok(await cdp.evaluate(`document.querySelector('#home-tab-local').getAttribute('aria-selected') === 'true' &&
      document.querySelector('#home-panel-library').hidden &&
      ['#reader-open-files', '.reader-local-heading .scan-launch[href="#scan"]', '#home-panel-local .scan-banner a[href="#scan"]']
        .every(selector => document.querySelector(selector)?.getClientRects().length)`), 'Local files and both scanner entries are visible by default');
    if (process.argv.includes('--reader-fullscreen')) {
      await require('./reader_fullscreen.browser.cts')(cdp);
      assertLocalRequests();
      assert.deepEqual(runtimeErrors, []);
      return;
    }

    // 3. Verify crossOriginIsolated + SEO metadata + Service Worker active
    await waitFor(
      () => cdp.evaluate(`Boolean(document.getElementById('ui-lang-toggle'))`),
      'UI bootstrap',
    );
    const envCheck = await cdp.evaluate(`(async () => {
      let swState = 'unsupported';
      let precacheOk = false;
      const brand = document.querySelector('img[src^="assets/icon.png?"]');
      await brand?.decode();
      let cacheKeys = [];
      if ('serviceWorker' in navigator) {
        const reg = await navigator.serviceWorker.ready;
        const worker = reg.active;
        if (worker) {
          if (worker.state !== 'activated') {
            await new Promise(resolve => {
              const onChange = () => {
                if (worker.state === 'activated' || worker.state === 'redundant') {
                  worker.removeEventListener('statechange', onChange);
                  resolve();
                }
              };
              worker.addEventListener('statechange', onChange);
            });
          }
          swState = worker.state;
        } else {
          swState = 'missing';
        }
        cacheKeys = await caches.keys();
        const shellKey = cacheKeys.find(k => k.startsWith('lilyzono-shell-'));
        if (shellKey) {
          const c = await caches.open(shellKey);
          const rootHit = await c.match('./');
          const manifestHit = await c.match('./manifest.webmanifest');
          const logoHit = brand?.currentSrc && await c.match(brand.currentSrc);
          precacheOk = Boolean(rootHit?.ok && manifestHit?.ok && logoHit?.ok);
        }
      }
      return {
        isolated: Boolean(window.crossOriginIsolated),
        lang: document.documentElement.lang,
        ogImage: document.querySelector('meta[property="og:image"]')?.getAttribute('content') || '',
        brandUrl: brand?.currentSrc || '',
        brandWidth: brand?.naturalWidth || 0,
        canonical: document.querySelector('link[rel="canonical"]')?.getAttribute('href') || '',
        swState,
        precacheOk,
        cacheKeys,
      };
    })()`);
    assert.equal(envCheck.isolated, true, 'Expected window.crossOriginIsolated === true');
    assert.equal(envCheck.lang, 'vi');
    assert.equal(envCheck.canonical, 'https://lilyzono.pages.dev/');
    const brandingVersion = name => createHash('sha256').update(readFileSync(path.join(DOCS_DIR, 'assets', name))).digest('hex').slice(0, 8);
    assert.equal(envCheck.ogImage, `https://lilyzono.pages.dev/assets/og-preview.png?v=${brandingVersion('og-preview.png')}`);
    assert.equal(envCheck.brandUrl, `${baseUrl}/assets/icon.png?v=${brandingVersion('icon.png')}`);
    assert.equal(envCheck.brandWidth, 256, 'Expected the new header logo to decode');
    assert.equal(envCheck.swState, 'activated', `Expected activated service worker, got ${envCheck.swState}`);
    assert.equal(envCheck.precacheOk, true, `Expected populated SW shell cache, got ${JSON.stringify(envCheck.cacheKeys)}`);

    // 4. Test EN <-> VI full live language toggle across header, reader pill, Studio & Layer Editor modal
    const enState = await cdp.evaluate(`(() => {
      document.getElementById('ui-lang-toggle').click();
      return {
        lang: document.documentElement.lang,
        readTab: document.getElementById('mode-read-tab')?.textContent?.trim(),
        pill: document.getElementById('reader-mode-pill')?.textContent?.trim(),
        translateBtn: document.getElementById('translate-submit-btn')?.textContent?.trim(),
        layerTitle: document.getElementById('layer-title')?.textContent?.trim(),
        layerSave: document.getElementById('layer-save')?.textContent?.trim(),
        brushInputAlive: Boolean(document.getElementById('layer-brush-size')?.closest('label')),
      };
    })()`);
    assert.equal(enState.lang, 'en');
    assert.equal(await cdp.evaluate(`document.querySelector('#join-discord').getAttribute('aria-label')`), 'Join Lilyzono on Discord');
    assert.ok(await cdp.evaluate(`(() => {
      document.querySelector('#open-guide').click();
      const skip = document.querySelector('#guide-skip');
      const english = skip.textContent === 'Skip' && document.querySelector('#guide-heading').textContent.includes('Welcome');
      skip.click();
      return english;
    })()`), 'Quick guide uses the selected UI language');

    assert.equal(enState.readTab, 'Read');
    assert.equal(await cdp.evaluate(`document.querySelector('#mode-edit-tab').textContent.trim()`), 'Edit');
    assert.equal(enState.pill, 'Google Translate');
    assert.equal(enState.translateBtn, 'Translate & Typeset');
    assert.equal(enState.layerTitle, 'Layer Editor');
    assert.equal(enState.layerSave, 'Save PSD');
    assert.equal(enState.brushInputAlive, true);

    const viState = await cdp.evaluate(`(() => {
      document.getElementById('ui-lang-toggle').click();
      return {
        lang: document.documentElement.lang,
        readTab: document.getElementById('mode-read-tab')?.textContent?.trim(),
        pill: document.getElementById('reader-mode-pill')?.textContent?.trim(),
      };
    })()`);
    assert.equal(viState.lang, 'vi');
    const invite = await cdp.evaluate(`(() => {
      const link = document.querySelector('.header-actions a#join-discord');
      return { href: link.href, target: link.target, rel: link.rel, label: link.getAttribute('aria-label') };
    })()`);
    assert.deepEqual(invite, { href: 'https://discord.gg/H8TKBS5xdZ', target: '_blank', rel: 'noopener noreferrer', label: 'Tham gia Discord của Lilyzono' });

    assert.equal(viState.readTab, 'Đọc');
    const checkModeSwitch = async () => {
      const state = await cdp.evaluate(`(() => {
        const tabs = document.querySelector('.app-mode-tabs');
        const rect = tabs.getBoundingClientRect();
        const header = tabs.parentElement;
        const right = header.getBoundingClientRect().right - parseFloat(getComputedStyle(header).paddingRight);
        if (document.body.dataset.appMode === 'read' || innerWidth <= 760) {
          const discord = header.querySelector('#join-discord').getBoundingClientRect();
          const project = header.querySelector('.project-tools').getBoundingClientRect();
          if (discord.width < 34 || discord.height < 34 || discord.left < 0 || discord.right > right + 1 ||
              (project.right > discord.left && project.top < discord.bottom && project.bottom > discord.top)) {
            throw Error('Discord link hidden, clipped or overlapping project controls: ' + JSON.stringify({ discord, project }));
          }
        }
        return { labels: [...tabs.children].map(el => el.textContent.trim()),
          rightAligned: Math.abs(rect.right - right) <= 1, topRow: rect.top < document.querySelector('#brand-home').getBoundingClientRect().bottom };
      })()`);
      assert.deepEqual(state, { labels: ['Đọc', 'Chỉnh sửa'], rightAligned: true, topRow: true });
    };
    await checkModeSwitch();
    assert.equal(viState.pill, 'Google Dịch');

    assert.deepEqual(sampleRequests, [], 'Opening the site must not fetch sample manga');
    assert.deepEqual(startupDownloads, [], 'Opening the site must not start a file download');
    assert.equal(await cdp.evaluate(`Boolean(document.getElementById('reader-open-sample'))`), false);
    assert.equal(await cdp.evaluate(`document.getElementById('welcome-sample-btn').getClientRects().length`), 0,
      'The opt-in Studio sample must not appear on the default reader homepage');

    // 5. Upload a test-only fixture (never shipped on the website), then exercise Studio and exports.
    const langSync = await cdp.evaluate(`(() => {
      document.getElementById('mode-edit-tab').click();
      const src = document.getElementById('source-lang');
      src.value = 'ko';
      src.dispatchEvent(new Event('change', { bubbles: true }));
      const koState = {
        appMode: document.body.dataset.appMode,
        orderAfterKo: document.getElementById('reading-order')?.value,
        rawSrcAfterKo: document.getElementById('raw-source-lang')?.value,
      };
      src.value = 'ja';
      src.dispatchEvent(new Event('change', { bubbles: true }));
      return { ...koState, orderAfterJa: document.getElementById('reading-order')?.value };
    })()`);
    assert.equal(langSync.appMode, 'edit');
    await checkModeSwitch();
    assert.equal(langSync.orderAfterKo, 'ltr');
    assert.equal(langSync.rawSrcAfterKo, 'ko');
    assert.equal(langSync.orderAfterJa, 'rtl');

    await cdp.evaluate(`(async () => {
      const bytes = Uint8Array.from(atob(${JSON.stringify(readFileSync(path.join(__dirname, 'fixtures/editor-page.png')).toString('base64'))}), c => c.charCodeAt(0));
      window.__e2eImage = new Blob([bytes], { type: 'image/png' });
      const files = new DataTransfer(); files.items.add(new File([window.__e2eImage], 'test-page.png', { type: 'image/png' }));
      const input = document.getElementById('file-input'); input.files = files.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await waitFor(
      () => cdp.evaluate(`Boolean(document.getElementById('canvas-preview') && !document.getElementById('canvas-preview').hidden)`),
      'Uploaded image loaded into Studio canvas preview',
    );
    const koharuChrome = await cdp.evaluate(`(() => ({
      dockEditVisible: !document.getElementById('dock-edit')?.hidden,
      displayBarVisible: !document.getElementById('canvas-display-bar')?.hidden,
      detectBtnPresent: Boolean(document.getElementById('detect-submit-btn')),
    }))()`);
    assert.equal(koharuChrome.dockEditVisible, true, '#dock-edit must be visible once pages are loaded');
    assert.equal(koharuChrome.displayBarVisible, true, '#canvas-display-bar must be visible once pages are loaded');
    assert.equal(koharuChrome.detectBtnPresent, true, '#detect-submit-btn must exist in Studio form');

    // Clicking #dock-edit auto-opens the editable Koharu Studio canvas
    await cdp.evaluate(`document.getElementById('dock-edit').click()`);
    const studioRendered = await waitFor(
      () => cdp.evaluate(`(() => {
        const img = document.querySelector('#manual-typeset-results .qwen-page img');
        const cmp = document.querySelector('#manual-typeset-results button[data-ga-button="page_compare"]');
        const addBtn = document.querySelector('button[data-ga-button="dialogue_add"]');
        const boxesBtn = document.getElementById('canvas-toggle-boxes');
        const frame = document.querySelector('#manual-typeset-results .lettering-frame');
        return img && img.complete && img.naturalWidth > 0 && cmp && addBtn && boxesBtn && frame ? {
          width: img.naturalWidth,
          src: img.src,
          cmpVi: cmp.textContent,
          boxesPressed: boxesBtn.getAttribute('aria-pressed'),
          hasShowBoxes: frame.classList.contains('show-boxes'),
        } : null;
      })()`),
      'Studio manual preview image rendered via #dock-edit',
    );
    assert.ok(studioRendered.width > 0);
    assert.equal(studioRendered.cmpVi, 'Xem ảnh gốc');
    assert.equal(studioRendered.boxesPressed, 'true');
    assert.equal(studioRendered.hasShowBoxes, true);

    // Add a bubble, double-click box 0 on canvas -> opens .inline-bubble-editor, live-syncs to sidebar, closes on Escape & renders via WASM
    await cdp.evaluate(`document.querySelector('button[data-ga-button="dialogue_add"]').click()`);
    await waitFor(
      () => cdp.evaluate(`(() => {
        const guide = document.querySelector('#manual-typeset-results .lettering-guide[data-box-index="0"]');
        const outline = document.querySelector('#manual-typeset-results .lettering-outline');
        return Boolean(guide || (outline && !outline.hidden));
      })()`),
      'Overlay box marker 0 rendered on canvas',
    );
    const inlineSync = await cdp.evaluate(`(() => {
      const frame = document.querySelector('#manual-typeset-results .lettering-frame');
      const img = frame.querySelector('img');
      const rect = img.getBoundingClientRect();
      frame.dispatchEvent(new MouseEvent('dblclick', {
        bubbles: true,
        cancelable: true,
        clientX: rect.left + rect.width * 0.5,
        clientY: rect.top + rect.height * 0.5,
      }));
      const pop = frame.querySelector('.inline-bubble-editor');
      const inlineTa = pop?.querySelector('.inline-bubble-textarea');
      const sidebarTa = document.querySelector('.dialogue-list textarea[lang="vi"]');
      if (!pop || pop.hidden || !inlineTa || !sidebarTa) {
        return {
          opened: Boolean(pop && !pop.hidden),
          hasInlineTa: Boolean(inlineTa),
          hasSidebarTa: Boolean(sidebarTa),
          rectWidth: rect.width,
        };
      }
      inlineTa.value = 'Xin chào Koharu Web!';
      inlineTa.dispatchEvent(new Event('input', { bubbles: true }));
      const syncedValue = sidebarTa.value;
      inlineTa.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      return { opened: true, syncedValue, closedAfterEsc: pop.hidden === true, rectWidth: rect.width };
    })()`);
    assert.ok(inlineSync.rectWidth >= 150, `Expected readable Studio page width >= 150px, got ${inlineSync.rectWidth}`);
    assert.equal(inlineSync.opened, true, `Double-clicking canvas bubble must open .inline-bubble-editor: ${JSON.stringify(inlineSync)}`);
    assert.equal(inlineSync.syncedValue, 'Xin chào Koharu Web!');
    assert.equal(inlineSync.closedAfterEsc, true);

    const typesetUpdated = await waitFor(
      () => cdp.evaluate(`(() => {
        const img = document.querySelector('#manual-typeset-results .qwen-page img');
        return img && img.src && img.src !== ${JSON.stringify(studioRendered.src)} && img.complete && img.naturalWidth > 0 ? img.naturalWidth : null;
      })()`),
      'Canvas + WASM updated manual typeset preview image',
    );
    assert.ok(typesetUpdated > 0);

    // Test Koharu Display Bar view modes (original -> split -> rendered) & Show Boxes toggle
    const displayBarFlow = await cdp.evaluate(`(async () => {
      const origBtn = document.querySelector('#canvas-view-modes button[data-view-mode="original"]');
      const splitBtn = document.querySelector('#canvas-view-modes button[data-view-mode="split"]');
      const renderedBtn = document.querySelector('#canvas-view-modes button[data-view-mode="rendered"]');
      const boxesBtn = document.getElementById('canvas-toggle-boxes');
      const frame = document.querySelector('#manual-typeset-results .lettering-frame');
      const settle = () => new Promise(r => setTimeout(r, 50));

      const splitVisible = () => {
        const layer = frame.querySelector('.split-compare-layer');
        return Boolean(layer && !layer.hidden);
      };

      origBtn.click();
      await settle();
      const origPressed = origBtn.getAttribute('aria-pressed');
      const splitOnOrig = splitVisible();

      splitBtn.click();
      await settle();
      const splitPressed = splitBtn.getAttribute('aria-pressed');
      const splitRendered = splitVisible();

      renderedBtn.click();
      await settle();
      const renderedPressed = renderedBtn.getAttribute('aria-pressed');
      const splitAfterRendered = splitVisible();

      boxesBtn.click();
      await settle();
      const boxesOffPressed = boxesBtn.getAttribute('aria-pressed');
      const showBoxesOff = frame.classList.contains('show-boxes');
      boxesBtn.click();
      await settle();
      const boxesOnPressed = boxesBtn.getAttribute('aria-pressed');
      const showBoxesOn = frame.classList.contains('show-boxes');

      return {
        origPressed,
        splitOnOrig,
        splitPressed,
        splitRendered,
        renderedPressed,
        splitAfterRendered,
        boxesOffPressed,
        showBoxesOff,
        boxesOnPressed,
        showBoxesOn,
      };
    })()`);
    assert.equal(displayBarFlow.origPressed, 'true');
    assert.equal(displayBarFlow.splitOnOrig, false);
    assert.equal(displayBarFlow.splitPressed, 'true');
    assert.equal(displayBarFlow.splitRendered, true);
    assert.equal(displayBarFlow.renderedPressed, 'true');
    assert.equal(displayBarFlow.splitAfterRendered, false);
    assert.equal(displayBarFlow.boxesOffPressed, 'false');
    assert.equal(displayBarFlow.showBoxesOff, false);
    assert.equal(displayBarFlow.boxesOnPressed, 'true');
    assert.equal(displayBarFlow.showBoxesOn, true);

    // Verify real PNG & LZP exports emit valid file headers
    const exportCheck = await cdp.evaluate(`(async () => {
      const captured = [];
      const blobs = new Map();
      const origCreate = URL.createObjectURL.bind(URL);
      const origClick = HTMLAnchorElement.prototype.click;
      URL.createObjectURL = function(obj) {
        const url = origCreate(obj);
        if (obj instanceof Blob) blobs.set(url, obj);
        return url;
      };
      HTMLAnchorElement.prototype.click = function() {
        const blob = blobs.get(this.href);
        if (blob) { captured.push({ download: this.download, blob }); return; }
        return origClick.apply(this, arguments);
      };
      try {
        document.querySelector('#manual-typeset-results button[data-ga-button="page_export_png"]').click();
        document.querySelector('#manual-typeset-exports button[data-format="lzp"]').click();
        const deadline = Date.now() + 10000;
        while (captured.length < 2 && Date.now() < deadline) {
          await new Promise(r => setTimeout(r, 100));
        }
        const results = [];
        for (const item of captured) {
          const buf = new Uint8Array(await item.blob.slice(0, 8).arrayBuffer());
          const hex = Array.from(buf, b => b.toString(16).padStart(2, '0')).join('');
          results.push({ download: item.download, size: item.blob.size, hex });
        }
        return results;
      } finally {
        URL.createObjectURL = origCreate;
        HTMLAnchorElement.prototype.click = origClick;
      }
    })()`);
    assert.equal(exportCheck.length, 2, `Expected 2 exports (PNG + LZP), got ${JSON.stringify(exportCheck)}`);
    const pngExport = exportCheck.find(x => x.download.endsWith('.png'));
    const lzpExport = exportCheck.find(x => x.download.endsWith('.lzp'));
    assert.ok(pngExport && pngExport.hex.startsWith('89504e47') && pngExport.size > 1000, `Invalid PNG export: ${JSON.stringify(pngExport)}`);
    assert.ok(lzpExport && lzpExport.hex.startsWith('504b0304') && lzpExport.size > 1000, `Invalid LZP export: ${JSON.stringify(lzpExport)}`);

    const studioEnBtn = await cdp.evaluate(`(() => {
      // Test Studio Duplicate Bubble + Chapter Find & Replace
      const dupBtn = document.querySelector('button[data-ga-button="dialogue_duplicate"]');
      dupBtn.click();
      const countAfterDup = document.querySelectorAll('.dialogue-list li').length;
      const findBox = document.querySelector('.dialogue-find-replace');
      const inputs = findBox.querySelectorAll('input[type="text"]');
      inputs[0].value = 'Koharu';
      inputs[1].value = 'Lilyzono';
      document.querySelector('button[data-ga-button="dialogue_replace_all"]').click();
      const replacedText = document.querySelector('.dialogue-list textarea[lang="vi"]')?.value || '';
      document.getElementById('ui-lang-toggle').click();
      const text = document.querySelector('#manual-typeset-results button[data-ga-button="page_compare"]')?.textContent;
      const cleanupLabels = ['koharu', 'medium'].map(value =>
        document.querySelector('#cleanup-strategy option[value="' + value + '"]')?.textContent.trim());
      document.getElementById('ui-lang-toggle').click();
      return { text, cleanupLabels, countAfterDup, replacedText };
    })()`);
    assert.equal(studioEnBtn.text, 'View original');
    assert.deepEqual(studioEnBtn.cleanupLabels, ['With NVIDIA', 'Without NVIDIA']);
    assert.equal(studioEnBtn.countAfterDup, 2);
    assert.match(studioEnBtn.replacedText, /Lilyzono/);

    // 5b. Verify Koharu-style Mask Layer, Cleanup Strategy selector, Style Presets & Auto size reset
    const koharuStudio = await cdp.evaluate(`(async () => {
      const settle = () => new Promise(r => setTimeout(r, 60));
      const strategy = document.getElementById('cleanup-strategy');
      const initialStrategy = strategy.value;
      const strategyOptions = Array.from(strategy.options, option => option.value);
      const highLabel = strategy.querySelector('option[value="medium"]')?.textContent.trim();
      strategy.value = 'koharu';
      strategy.dispatchEvent(new Event('change', { bubbles: true }));
      const persistedStrategy = localStorage.getItem('lilyzono.cleanup.strategy');
      strategy.value = 'medium';
      strategy.dispatchEvent(new Event('change', { bubbles: true }));
      const defaultLabel = strategy.selectedOptions[0]?.textContent.trim();
      const persistedDefault = localStorage.getItem('lilyzono.cleanup.strategy');

      // Koharu Typeset Presets + Auto size reset
      const presetSelect = document.querySelector('.text-style-bar .text-style-preset');
      presetSelect.value = 'shout';
      presetSelect.dispatchEvent(new Event('change', { bubbles: true }));
      await settle();
      const plusSizeBtn = document.querySelectorAll('.text-style-bar .size-step')[1];
      plusSizeBtn.click();
      await settle();
      const sizeInput = document.querySelector('.text-style-bar .size-stepper input[type="number"]');
      const sizeAfterStep = sizeInput.value;
      const autoSizeBtn = document.querySelector('.text-style-bar button[data-ga-button="typography_size_auto"]');
      autoSizeBtn.click();
      await settle();
      const sizeAfterAuto = sizeInput.value;
      const presetQuickFont = document.querySelector('.text-style-bar .font-quick-select')?.value || '';

      // Verify Pronoun Matrix UI & API Key SoM / Pre-pass settings checkboxes in Settings tab
      document.getElementById('dock-settings').click();
      await settle();
      document.getElementById('script-api-tab').click();
      await settle();
      const sendImgCb = document.getElementById('api-send-image');
      const prepassCb = document.getElementById('api-chapter-prepass');
      const sendImgDefaultChecked = Boolean(sendImgCb && sendImgCb.checked);
      if (prepassCb) {
        prepassCb.checked = true;
        prepassCb.dispatchEvent(new Event('change', { bubbles: true }));
      }
      const pronounBuilder = document.getElementById('pronoun-builder-details');
      if (pronounBuilder) pronounBuilder.open = true;
      document.getElementById('pronoun-genre-apply')?.click();
      await settle();
      const charAEl = document.getElementById('pronoun-char-a');
      const charBEl = document.getElementById('pronoun-char-b');
      const selfEl = document.getElementById('pronoun-self');
      const otherEl = document.getElementById('pronoun-other');
      if (charAEl && charBEl && selfEl && otherEl) {
        charAEl.value = 'Minh';
        charBEl.value = 'Linh';
        selfEl.value = 'em';
        otherEl.value = 'chị';
      }
      document.getElementById('pronoun-pair-add')?.click();
      await settle();
      const apiGuideAfterPronoun = document.getElementById('api-guide')?.value || '';
      if (prepassCb) {
        prepassCb.checked = false;
        prepassCb.dispatchEvent(new Event('change', { bubbles: true }));
      }
      document.getElementById('dock-edit').click();
      await settle();

      // Koharu Interactive Mask View & Mask Brush / Dilate / Clear
      const maskViewBtn = document.querySelector('#canvas-view-modes button[data-view-mode="mask"]');
      const maskBar = document.getElementById('canvas-mask-bar');
      // Tool changes and mask painting may wait for a canvas redraw. Wait for the
      // actual control state rather than issuing a stroke before the brush is active.
      const waitForTool = async (ready, description, timeout = 3500) => {
        const limit = performance.now() + timeout;
        while (!ready() && performance.now() < limit) await settle();
        if (!ready()) throw Error('Studio control not ready: ' + description + ' ' + JSON.stringify({
          view: document.querySelector('#canvas-view-modes [aria-pressed="true"]')?.dataset.viewMode,
          maskBarHidden: maskBar.hidden, disabled: [...maskBar.querySelectorAll('button:disabled')].map(b => b.id),
          boxes: document.querySelectorAll('.dialogue-list li').length,
          exportDisabled: document.querySelector('#manual-typeset-exports button[data-format="lzp"]').disabled,
        }));
      };
      maskViewBtn.click();
      await waitForTool(() => !maskBar.hidden, 'mask view');
      const maskBarVisible = !maskBar.hidden;
      const maskClearBtn = document.getElementById('mask-clear');
      const maskDilateBtn = document.getElementById('mask-dilate');
      const disabledInitially = maskClearBtn.disabled && maskDilateBtn.disabled;

      const maskBrushBtn = document.querySelector('#canvas-toolrail button[data-page-tool="mask-add"]');
      maskBrushBtn.click();
      await waitForTool(() => maskBrushBtn.getAttribute('aria-pressed') === 'true', 'mask brush');
      const frame = document.querySelector('#manual-typeset-results .lettering-frame');
      const rect = frame.getBoundingClientRect();
      frame.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true, button: 0, isPrimary: true, pointerId: 1,
        clientX: rect.left + rect.width * 0.3, clientY: rect.top + rect.height * 0.3,
      }));
      frame.dispatchEvent(new PointerEvent('pointermove', {
        bubbles: true, button: 0, isPrimary: true, pointerId: 1,
        clientX: rect.left + rect.width * 0.45, clientY: rect.top + rect.height * 0.35,
      }));
      frame.dispatchEvent(new PointerEvent('pointerup', {
        bubbles: true, button: 0, isPrimary: true, pointerId: 1,
        clientX: rect.left + rect.width * 0.45, clientY: rect.top + rect.height * 0.35,
      }));
      await waitForTool(() => !maskClearBtn.disabled && !maskDilateBtn.disabled, 'painted mask');
      const hasMaskAfterPaint = !maskClearBtn.disabled && !maskDilateBtn.disabled;
      const maskErodeBtn = document.getElementById('mask-erode');
      const erodeEnabled = !maskErodeBtn.disabled;
      maskDilateBtn.click();
      await settle();
      maskErodeBtn.click();
      await settle();
      const canUndoAfterDilate = !document.getElementById('mask-undo').disabled;

      // Capture LZP while mask is active and confirm pages/0/mask.png is serialized into the project
      const capturedLzp = [];
      const lzpBlobs = new Map();
      const origCreateUrl = URL.createObjectURL.bind(URL);
      const origAnchorClick = HTMLAnchorElement.prototype.click;
      URL.createObjectURL = function(obj) {
        const u = origCreateUrl(obj);
        if (obj instanceof Blob) lzpBlobs.set(u, obj);
        return u;
      };
      HTMLAnchorElement.prototype.click = function() {
        const b = lzpBlobs.get(this.href);
        if (b && this.download.endsWith('.lzp')) { capturedLzp.push(b); return; }
        return origAnchorClick.apply(this, arguments);
      };
      let lzpHasMask = false;
      try {
        const saveProject = document.querySelector('#manual-typeset-exports button[data-format="lzp"]');
        await waitForTool(() => !saveProject.disabled && !maskClearBtn.disabled, 'masked project ready to save');
        saveProject.click();
        const dlDeadline = Date.now() + 15000;
        while (!capturedLzp.length && Date.now() < dlDeadline) await settle();
        if (!capturedLzp[0]) throw Error('Masked LZP download missing: ' + document.getElementById('status-banner')?.textContent);
        const lzpText = new TextDecoder('latin1').decode(new Uint8Array(await capturedLzp[0].arrayBuffer()));
        lzpHasMask = lzpText.includes('pages/0/mask.png');
      } finally {
        URL.createObjectURL = origCreateUrl;
        HTMLAnchorElement.prototype.click = origAnchorClick;
      }

      // 5c. Verify Pro Mask UX (#mask-from-boxes, #mask-opacity, Ctrl+Z undo, real worker WASM fast-fill & #mask-undo-clean) + curve + inline preset
      const fromBoxesBtn = document.getElementById('mask-from-boxes');
      // Export temporarily disables the entire tool bar; disabled Clear alone
      // doesn't mean the mask was cleared. Verify both transitions while idle.
      await waitForTool(() => !maskClearBtn.disabled && !fromBoxesBtn.disabled, 'mask controls after export');
      maskClearBtn.click();
      await waitForTool(() => maskClearBtn.disabled && !fromBoxesBtn.disabled, 'cleared mask');
      const clearedMask = maskClearBtn.disabled;
      fromBoxesBtn.click();
      await waitForTool(() => !maskClearBtn.disabled && !fromBoxesBtn.disabled, 'mask from dialogue boxes');
      const maskAfterFromBoxes = !maskClearBtn.disabled;
      const opacityInput = document.getElementById('mask-opacity');
      opacityInput.value = '75';
      opacityInput.dispatchEvent(new Event('input', { bubbles: true }));
      const appliedOpacity = frame.querySelector('.koharu-mask-overlay')?.style?.opacity || '';

      // Ctrl+Z in Mask view must undo mask rather than deleting dialogue boxes
      const countBeforeMaskCtrlZ = document.querySelectorAll('.dialogue-list li').length;
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
      await settle();
      const countAfterMaskCtrlZ = document.querySelectorAll('.dialogue-list li').length;

      // Locate a guaranteed flat white >=40x40 region on the image and paint a mask dot there,
      // then run REAL Worker + WASM paperFill fast-inpaint (#mask-inpaint-lama) & #mask-undo-clean!
      maskClearBtn.click();
      await settle();
      const imgEl = frame.querySelector('img');
      const scanCvs = document.createElement('canvas');
      scanCvs.width = imgEl.naturalWidth;
      scanCvs.height = imgEl.naturalHeight;
      const scanCtx = scanCvs.getContext('2d');
      scanCtx.drawImage(imgEl, 0, 0);
      const pxData = scanCtx.getImageData(0, 0, scanCvs.width, scanCvs.height).data;
      let flatSpot = { u: 0.05, v: 0.05 };
      outer: for (let py = 24; py < scanCvs.height - 24; py += 16) {
        for (let px = 24; px < scanCvs.width - 24; px += 16) {
          let white = true;
          for (let dy = -16; dy <= 16 && white; dy += 8) {
            for (let dx = -16; dx <= 16; dx += 8) {
              const idx = ((py + dy) * scanCvs.width + (px + dx)) * 4;
              if (pxData[idx] < 245 || pxData[idx + 1] < 245 || pxData[idx + 2] < 245) {
                white = false;
                break;
              }
            }
          }
          if (white) {
            flatSpot = { u: px / scanCvs.width, v: py / scanCvs.height };
            break outer;
          }
        }
      }
      if (maskBrushBtn.getAttribute('aria-pressed') !== 'true') {
        maskBrushBtn.click();
        await settle();
      }
      const spotRect = frame.getBoundingClientRect();
      const sx = spotRect.left + spotRect.width * flatSpot.u;
      const sy = spotRect.top + spotRect.height * flatSpot.v;
      frame.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true, button: 0, isPrimary: true, pointerId: 1, clientX: sx, clientY: sy,
      }));
      frame.dispatchEvent(new PointerEvent('pointerup', {
        bubbles: true, button: 0, isPrimary: true, pointerId: 1, clientX: sx, clientY: sy,
      }));
      await settle();

      const inpaintBtn = document.getElementById('mask-inpaint-lama');
      const cleanBtn = document.querySelector('#canvas-view-modes button[data-view-mode="clean"]');
      const undoCleanBtn = document.getElementById('mask-undo-clean');
      const inpaintBtnWasDisabled = inpaintBtn.disabled;
      inpaintBtn.click();
      const inpaintDeadline = Date.now() + 15000;
      while (cleanBtn.disabled && Date.now() < inpaintDeadline) {
        await new Promise(r => setTimeout(r, 120));
      }
      const inpaintStatus = document.querySelector('.local-typeset-status')?.textContent || '';
      const cleanReadyAfterInpaint = !cleanBtn.disabled;
      const undoCleanEnabled = !undoCleanBtn.disabled;
      if (undoCleanEnabled) {
        undoCleanBtn.click();
        // Undo Clean disables every mask control while the image redraws. The
        // disabled undo button alone does not mean the next stroke can start.
        await waitForTool(() => undoCleanBtn.disabled && !opacityInput.disabled, 'undo clean finished', 8000);
      }
      const undoCleanCleared = undoCleanBtn.disabled;

      // 5d. Verify Mask Rect drag, Mask Redo (Ctrl+Y), and . / , brush sizing
      maskClearBtn.click();
      await settle();
      const maskRectBtn = document.querySelector('#canvas-toolrail button[data-page-tool="mask-rect"]');
      const maskUndoBtn = document.getElementById('mask-undo');
      const maskRedoBtn = document.getElementById('mask-redo');
      maskRectBtn.click();
      await waitForTool(() => maskRectBtn.getAttribute('aria-pressed') === 'true' && !opacityInput.disabled &&
        imgEl.complete && imgEl.naturalWidth && imgEl.getBoundingClientRect().width, 'mask rectangle ready');
      const rectFrame = frame.getBoundingClientRect();
      frame.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true, button: 0, isPrimary: true, pointerId: 1,
        clientX: rectFrame.left + rectFrame.width * 0.15,
        clientY: rectFrame.top + rectFrame.height * 0.15,
      }));
      frame.dispatchEvent(new PointerEvent('pointermove', {
        bubbles: true, button: 0, isPrimary: true, pointerId: 1,
        clientX: rectFrame.left + rectFrame.width * 0.35,
        clientY: rectFrame.top + rectFrame.height * 0.35,
      }));
      frame.dispatchEvent(new PointerEvent('pointerup', {
        bubbles: true, button: 0, isPrimary: true, pointerId: 1,
        clientX: rectFrame.left + rectFrame.width * 0.35,
        clientY: rectFrame.top + rectFrame.height * 0.35,
      }));
      await settle();
      const rectUndoEnabled = !maskUndoBtn.disabled;
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
      await settle();
      const redoEnabledAfterUndo = !maskRedoBtn.disabled;
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'y', ctrlKey: true, bubbles: true, cancelable: true }));
      await settle();
      const redoClearedAfterCtrlY = maskRedoBtn.disabled && !maskClearBtn.disabled;

      maskBrushBtn.click();
      await settle();
      const brushSizeEl = document.getElementById('canvas-brush-size');
      const brushSizeBefore = Number(brushSizeEl.value);
      document.dispatchEvent(new KeyboardEvent('keydown', { key: '.', bubbles: true, cancelable: true }));
      await settle();
      const brushSizeAfterDot = Number(brushSizeEl.value);
      document.dispatchEvent(new KeyboardEvent('keydown', { key: ',', bubbles: true, cancelable: true }));
      await settle();
      const brushSizeAfterComma = Number(brushSizeEl.value);

      document.querySelector('#canvas-view-modes button[data-view-mode="rendered"]').click();
      await waitForTool(() => maskBar.hidden, 'rendered view');
      const maskBarHiddenAfter = maskBar.hidden;

      // Auto-contrast ink detection, batch page contrast, Custom Style Preset & Pro Paint
      const contrastBtn = document.querySelector('.text-style-bar button[data-ga-button="typography_contrast"]');
      contrastBtn?.click();
      await new Promise(r => setTimeout(r, 260));
      const fillInputAfterContrast = document.querySelector('.text-style-bar .is-fill input[type="color"]')?.value || '';

      const batchContrastBtn = document.querySelector('.text-style-bar button[data-ga-button="batch_contrast"]');
      batchContrastBtn?.click();
      await new Promise(r => setTimeout(r, 280));
      const batchContrastDone = Boolean(batchContrastBtn && !batchContrastBtn.disabled);

      const paintBrushBtn = document.querySelector('#canvas-toolrail button[data-page-tool="brush"]');
      const paintCountBefore = document.querySelectorAll('.dialogue-list li').length;
      paintBrushBtn?.click();
      await settle();
      await new Promise(r => setTimeout(r, 120));
      const paintRect = frame.getBoundingClientRect();
      frame.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true, button: 0, isPrimary: true, pointerId: 1, altKey: true,
        clientX: paintRect.left + paintRect.width * 0.2,
        clientY: paintRect.top + paintRect.height * 0.2,
      }));
      frame.dispatchEvent(new PointerEvent('pointerup', {
        bubbles: true, button: 0, isPrimary: true, pointerId: 1, altKey: true,
        clientX: paintRect.left + paintRect.width * 0.2,
        clientY: paintRect.top + paintRect.height * 0.2,
      }));
      await settle();
      const paintColorPicked = document.getElementById('canvas-brush-color')?.value || '';
      frame.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true, button: 0, isPrimary: true, pointerId: 1,
        clientX: paintRect.left + paintRect.width * 0.22,
        clientY: paintRect.top + paintRect.height * 0.22,
      }));
      frame.dispatchEvent(new PointerEvent('pointermove', {
        bubbles: true, button: 0, isPrimary: true, pointerId: 1,
        clientX: paintRect.left + paintRect.width * 0.28,
        clientY: paintRect.top + paintRect.height * 0.28,
      }));
      frame.dispatchEvent(new PointerEvent('pointerup', {
        bubbles: true, button: 0, isPrimary: true, pointerId: 1,
        clientX: paintRect.left + paintRect.width * 0.28,
        clientY: paintRect.top + paintRect.height * 0.28,
      }));
      await settle();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
      await settle();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'y', ctrlKey: true, bubbles: true, cancelable: true }));
      await settle();
      const paintCountAfter = document.querySelectorAll('.dialogue-list li').length;
      paintBrushBtn.click();
      await waitForTool(() => paintBrushBtn.getAttribute('aria-pressed') === 'false', 'brush released before clone');

      // Clone Stamp (S) + visual Paint Undo/Redo toolbar buttons
      const cloneBtn = document.querySelector('#canvas-toolrail button[data-page-tool="clone"]');
      const paintUndoBtn = document.getElementById('paint-undo');
      const paintRedoBtn = document.getElementById('paint-redo');
      cloneBtn.click();
      // The previous paint layer is decoded asynchronously before Clone can
      // accept the source point. A fixed delay can send the stroke too early.
      await waitForTool(() => cloneBtn.getAttribute('aria-pressed') === 'true', 'clone stamp ready');
      frame.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true, button: 0, isPrimary: true, pointerId: 1, altKey: true,
        clientX: paintRect.left + paintRect.width * 0.25,
        clientY: paintRect.top + paintRect.height * 0.25,
      }));
      frame.dispatchEvent(new PointerEvent('pointerup', {
        bubbles: true, button: 0, isPrimary: true, pointerId: 1, altKey: true,
        clientX: paintRect.left + paintRect.width * 0.25,
        clientY: paintRect.top + paintRect.height * 0.25,
      }));
      await settle();
      const cloneReticleVisible = frame.querySelector('.page-clone-source')?.hidden === false;
      frame.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true, button: 0, isPrimary: true, pointerId: 1,
        clientX: paintRect.left + paintRect.width * 0.4,
        clientY: paintRect.top + paintRect.height * 0.4,
      }));
      frame.dispatchEvent(new PointerEvent('pointerup', {
        bubbles: true, button: 0, isPrimary: true, pointerId: 1,
        clientX: paintRect.left + paintRect.width * 0.42,
        clientY: paintRect.top + paintRect.height * 0.42,
      }));
      await settle();
      const paintUndoEnabled = Boolean(paintUndoBtn && !paintUndoBtn.disabled && !paintUndoBtn.hidden);
      paintUndoBtn?.click();
      await settle();
      const paintRedoEnabledAfterBtn = Boolean(paintRedoBtn && !paintRedoBtn.disabled);
      paintRedoBtn?.click();
      await settle();
      const paintRedoClearedAfterBtn = Boolean(paintRedoBtn && paintRedoBtn.disabled);
      cloneBtn?.click();
      await settle();

      document.querySelector('.text-style-bar button[data-ga-button="preset_save"]')?.click();
      await settle();
      const customFormInput = document.querySelector('.text-style-bar .custom-preset-form input[type="text"]');
      if (customFormInput) {
        customFormInput.value = 'Boss SFX';
        customFormInput.dispatchEvent(new Event('input', { bubbles: true }));
      }
      document.querySelector('.text-style-bar button[data-ga-button="preset_save_confirm"]')?.click();
      await settle();
      const savedPresetJson = localStorage.getItem('lilyzono.custom.presets') || '';
      const customChip = document.querySelector('.text-style-bar button[data-ga-button="preset_custom"]');
      const customChipCreated = Boolean(customChip && savedPresetJson.includes('Boss SFX'));
      customChip?.click();
      await settle();
      document.querySelector('.text-style-bar button[data-ga-button="preset_delete"]')?.click();
      await settle();
      const customChipDeleted = !document.querySelector('.text-style-bar button[data-ga-button="preset_custom"]');

      // Toggle Vertical text, Gradient color fill, and Arc Curve + Inline Preset selector on-canvas
      const moreBtn = document.querySelector('.text-style-more-btn');
      if (moreBtn.getAttribute('aria-expanded') !== 'true') moreBtn.click();
      const gradToggle = document.querySelector('.text-style-bar .gradient-toggle');
      const vertCb = document.querySelector('.text-style-bar .is-vertical input');
      const curveInput = Array.from(document.querySelectorAll('.text-style-bar .dialogue-typography input[type="number"]'))
        .find(el => el.min === '-100' && el.max === '100');
      if (curveInput) {
        curveInput.value = '40';
        curveInput.dispatchEvent(new Event('input', { bubbles: true }));
      }
      if (vertCb && !vertCb.checked) vertCb.click();
      if (gradToggle && !gradToggle.checked) gradToggle.click();
      await new Promise(r => setTimeout(r, 260));
      if (vertCb?.checked) vertCb.click();
      if (gradToggle?.checked) gradToggle.click();
      if (curveInput) {
        curveInput.value = '0';
        curveInput.dispatchEvent(new Event('input', { bubbles: true }));
      }
      await new Promise(r => setTimeout(r, 220));

      // Double-click canvas bubble & test inline preset select
      const r2 = imgEl.getBoundingClientRect();
      frame.dispatchEvent(new MouseEvent('dblclick', {
        bubbles: true, cancelable: true, clientX: r2.left + r2.width * 0.5, clientY: r2.top + r2.height * 0.5,
      }));
      await settle();
      const inlinePreset = frame.querySelector('.inline-bubble-editor .inline-preset-select');
      let inlinePresetApplied = false;
      if (inlinePreset) {
        inlinePreset.value = 'dark';
        inlinePreset.dispatchEvent(new Event('change', { bubbles: true }));
        inlinePresetApplied = true;
      }
      document.querySelector('.inline-bubble-done')?.click();
      await new Promise(r => setTimeout(r, 220));

      return {
        initialStrategy,
        strategyOptions,
        persistedStrategy,
        highLabel,
        defaultLabel,
        persistedDefault,
        sizeAfterStep,
        sizeAfterAuto,
        presetQuickFont,
        sendImgDefaultChecked,
        apiGuideHasPair: apiGuideAfterPronoun.includes('Minh → Linh') && apiGuideAfterPronoun.includes('Linh → Minh'),
        maskBarVisible,
        disabledInitially,
        hasMaskAfterPaint,
        erodeEnabled,
        lzpHasMask,
        canUndoAfterDilate,
        clearedMask,
        maskAfterFromBoxes,
        appliedOpacity,
        countBeforeMaskCtrlZ,
        countAfterMaskCtrlZ,
        cleanReadyAfterInpaint,
        inpaintBtnWasDisabled,
        inpaintStatus,
        undoCleanEnabled,
        undoCleanCleared,
        rectUndoEnabled,
        redoEnabledAfterUndo,
        redoClearedAfterCtrlY,
        brushSizeBefore,
        brushSizeAfterDot,
        brushSizeAfterComma,
        fillInputAfterContrast,
        batchContrastDone,
        paintColorPicked,
        paintUndoKeptBoxes: paintCountBefore === paintCountAfter,
        cloneReticleVisible,
        paintUndoEnabled,
        paintRedoEnabledAfterBtn,
        paintRedoClearedAfterBtn,
        customChipCreated,
        customChipDeleted,
        hasCurveInput: Boolean(curveInput),
        inlinePresetApplied,
        maskBarHiddenAfter,
      };
    })()`);
    // Headless Chromium renders without an NVIDIA GPU, so the CPU mode is the default.
    assert.equal(koharuStudio.initialStrategy, 'medium');
    assert.deepEqual(koharuStudio.strategyOptions, ['koharu', 'medium']);
    assert.equal(koharuStudio.persistedStrategy, 'koharu');
    assert.equal(koharuStudio.highLabel, 'Không có NVIDIA');
    assert.equal(koharuStudio.defaultLabel, 'Không có NVIDIA');
    assert.equal(koharuStudio.persistedDefault, 'medium');
    assert.ok(Number(koharuStudio.sizeAfterStep) >= 5, `Expected stepped font size, got ${koharuStudio.sizeAfterStep}`);
    assert.equal(koharuStudio.sizeAfterAuto, '');
    assert.equal(koharuStudio.presetQuickFont, 'Bangers');
    assert.equal(koharuStudio.sendImgDefaultChecked, true);
    assert.equal(koharuStudio.apiGuideHasPair, true);
    assert.equal(koharuStudio.maskBarVisible, true);
    assert.equal(koharuStudio.disabledInitially, true);
    assert.equal(koharuStudio.hasMaskAfterPaint, true);
    assert.equal(koharuStudio.erodeEnabled, true);
    assert.equal(koharuStudio.lzpHasMask, true);
    assert.equal(koharuStudio.canUndoAfterDilate, true);
    assert.equal(koharuStudio.clearedMask, true);
    assert.equal(koharuStudio.maskAfterFromBoxes, true);
    assert.equal(koharuStudio.appliedOpacity, '0.75');
    assert.equal(koharuStudio.countAfterMaskCtrlZ, koharuStudio.countBeforeMaskCtrlZ);
    assert.equal(
      koharuStudio.cleanReadyAfterInpaint,
      true,
      `cleanReadyAfterInpaint=false (wasDisabled=${koharuStudio.inpaintBtnWasDisabled}, status=${koharuStudio.inpaintStatus})`,
    );
    assert.equal(koharuStudio.undoCleanEnabled, true);
    assert.equal(koharuStudio.undoCleanCleared, true);
    assert.equal(koharuStudio.rectUndoEnabled, true);
    assert.equal(koharuStudio.redoEnabledAfterUndo, true);
    assert.equal(koharuStudio.redoClearedAfterCtrlY, true);
    assert.equal(koharuStudio.brushSizeAfterDot, Math.min(96, koharuStudio.brushSizeBefore + 4));
    assert.equal(koharuStudio.brushSizeAfterComma, koharuStudio.brushSizeBefore);
    assert.match(koharuStudio.fillInputAfterContrast, /^#[0-9a-f]{6}$/i);
    assert.equal(koharuStudio.batchContrastDone, true);
    assert.match(koharuStudio.paintColorPicked, /^#[0-9a-f]{6}$/i);
    assert.equal(koharuStudio.paintUndoKeptBoxes, true);
    assert.equal(koharuStudio.cloneReticleVisible, true);
    assert.equal(koharuStudio.paintUndoEnabled, true);
    assert.equal(koharuStudio.paintRedoEnabledAfterBtn, true);
    assert.equal(koharuStudio.paintRedoClearedAfterBtn, true);
    assert.equal(koharuStudio.customChipCreated, true);
    assert.equal(koharuStudio.customChipDeleted, true);
    assert.equal(koharuStudio.hasCurveInput, true);
    assert.equal(koharuStudio.inlinePresetApplied, true);
    assert.equal(koharuStudio.maskBarHiddenAfter, true);

    // 5b. Read with open pages: the page alone, then back to editing
    const reading = await cdp.evaluate(`(async () => {
      const shown = selector => Boolean(document.querySelector(selector)?.getClientRects().length);
      const frame = () => new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 60)));
      const panels = ['.page-dock', '.inspector', '.canvas-toolbar', '.canvas-toolrail', '.canvas-footer', '.header-actions'];
      document.getElementById('mode-read-tab').click();
      await frame();
      const surface = document.getElementById('canvas-surface').getBoundingClientRect();
      const result = {
        left: panels.filter(shown),
        title: document.getElementById('desk-document-title').textContent,
        selected: document.getElementById('mode-read-tab').getAttribute('aria-selected'),
        page: [...document.querySelectorAll('#canvas-surface img')].some(img => img.getClientRects().length),
        fills: Math.round(surface.width) === innerWidth && Math.round(surface.bottom) === innerHeight,
        library: shown('#reader-view'),
      };
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await frame();
      result.back = panels.filter(shown).length;
      result.editing = document.getElementById('mode-edit-tab').getAttribute('aria-selected');
      return result;
    })()`);
    assert.deepEqual({ ...reading, title: /\S+\s+\/\s+(Trang|Page) \d+/.test(reading.title) }, {
      left: [], title: true, selected: 'true', page: true, fills: true, library: false, back: 6, editing: 'true',
    });

    // 6. Switch to Reader Local tab, verify Multi-Chapter Series Shelf + End Nav
    await cdp.evaluate(`(async () => {
      document.getElementById('brand-home').click();
      document.getElementById('home-tab-local').click();
      const blob = window.__e2eImage;
      const f1 = new File([blob], 'p01.png', { type: 'image/png' });
      const f2 = new File([blob], 'p01.png', { type: 'image/png' });
      Object.defineProperty(f1, 'webkitRelativePath', { value: 'E2E Manga/Chap 1/p01.png' });
      Object.defineProperty(f2, 'webkitRelativePath', { value: 'E2E Manga/Chap 2/p01.png' });
      const dt = new DataTransfer();
      dt.items.add(f1);
      for (let n = 2; n <= 36; n++) {
        const name = 'p' + String(n).padStart(2, '0') + '.png';
        const file = new File([blob], name, { type: 'image/png' });
        Object.defineProperty(file, 'webkitRelativePath', { value: 'E2E Manga/Chap 1/' + name });
        dt.items.add(file);
      }
      dt.items.add(f2);
      const folderInput = document.getElementById('reader-folder-input');
      folderInput.files = dt.files;
      folderInput.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    const multiChapCheck = await waitFor(
      () => cdp.evaluate(`(() => {
        const shelf = document.getElementById('raw-series-shelf');
        const cards = document.querySelectorAll('#raw-chapter-grid .reader-chap-card');
        if (!shelf || shelf.hidden || cards.length !== 2) return null;
        return {
          seriesCards: shelf.querySelectorAll('.local-series-card').length,
          seriesText: shelf.querySelector('.local-series-card')?.textContent || '',
          firstChap: cards[0].querySelector('strong')?.textContent || '',
          secondChap: cards[1].querySelector('strong')?.textContent || '',
          addFilesPresent: Boolean(document.getElementById('raw-add-files')),
        };
      })()`),
      'Local multi-chapter series shelf & 2 chapter cards loaded',
    );
    assert.equal(multiChapCheck.seriesCards, 1);
    assert.match(multiChapCheck.seriesText, /E2E Manga/);
    assert.equal(multiChapCheck.firstChap, 'Chap 1');
    assert.equal(multiChapCheck.secondChap, 'Chap 2');
    assert.equal(multiChapCheck.addFilesPresent, true);

    const chapSortFlow = await cdp.evaluate(`(() => {
      const sortBtn = document.getElementById('raw-chapter-sort');
      sortBtn.click();
      const firstAfterSort = document.querySelector('#raw-chapter-grid .reader-chap-card strong')?.textContent || '';
      sortBtn.click();
      return { firstAfterSort };
    })()`);
    assert.equal(chapSortFlow.firstAfterSort, 'Chap 2');

    await cdp.evaluate(`document.getElementById('raw-read').click()`);
    const readerPage = await waitFor(
      () => cdp.evaluate(`(() => {
        const sec = document.getElementById('chapter-reader');
        const img = document.querySelector('#chapter-reader-pages img');
        const endNext = document.getElementById('chapter-end-next');
        return sec && !sec.hidden && img && img.complete && img.naturalWidth > 0
          ? { width: img.naturalWidth, endNextVisible: !document.getElementById('chapter-reader-end-nav')?.hidden, endNextText: endNext?.textContent || '' }
          : null;
      })()`),
      'Chapter reader image & end-of-chapter next button visible',
    );
    assert.ok(readerPage.width > 0);
    assert.equal(readerPage.endNextVisible, true);
    assert.match(readerPage.endNextText, /Chap 2/);
    const analyticsPages = await cdp.evaluate(`window.dataLayer
      .filter(entry => entry[0] === 'event' && entry[1] === 'page_view')
      .map(entry => [entry[2].page_title, new URL(entry[2].page_location).pathname])`);
    assert.deepEqual(analyticsPages[0], ['Lilyzono – Thư viện', '/']);
    assert.ok(analyticsPages.some(([title, path]) => title === 'Lilyzono – Studio' && path === '/studio'));
    assert.deepEqual(analyticsPages.filter(([title]) => title === 'Lilyzono – Đọc truyện'),
      [['Lilyzono – Đọc truyện', '/reader']]);

    await waitFor(() => cdp.evaluate(`document.querySelector('#chapter-offline-save')?.disabled === false &&
      !document.querySelector('#chapter-offline-tools')?.hidden`), 'Reader can pin the opened chapter offline');
    assert.ok(await cdp.evaluate(`(() => {
      const crop = document.querySelector('#chapter-reader-crop');
      const initial = crop.getAttribute('aria-pressed');
      const selected = document.querySelector('#chapter-reader-range').value;
      const startsOptOut = document.querySelector('#chapter-reader-lookahead').value === '0' &&
        document.querySelector('#chapter-reader-translate-page').disabled === false;
      crop.click();
      const changed = crop.getAttribute('aria-pressed') !== initial;
      crop.click();
      return startsOptOut && changed && crop.getAttribute('aria-pressed') === initial && document.querySelector('#chapter-reader-range').value === selected;
    })()`), 'Selected-page translation is available, lookahead defaults off and auto crop preserves position');
    assert.ok(await cdp.evaluate(`(() => {
      const panel = document.querySelector('#reader-bubble-overlay');
      document.querySelector('#reader-bubble-toggle').click();
      const waitsForSelection = !panel.hidden && document.querySelector('#reader-bubble-send').hidden;
      document.querySelector('#reader-bubble-close').click();
      return waitsForSelection && panel.hidden;
    })()`), 'Single-bubble tool opens without sending anything before selection');
    await waitFor(() => cdp.evaluate(`document.querySelectorAll('#chapter-reader-jump option:enabled').length === 36`), 'Long local chapter is ready');
    for (const index of [28, 0]) {
      await cdp.evaluate(`(() => {
        const jump = document.querySelector('#chapter-reader-jump');
        jump.value = '${index}';
        jump.dispatchEvent(new Event('change'));
      })()`);
      await waitFor(() => cdp.evaluate(`(() => {
        const originals = [...document.querySelectorAll('#chapter-reader-pages .chapter-page-view > img')];
        return originals[${index}]?.naturalWidth > 0 && !originals[${index === 0 ? 28 : 0}].hasAttribute('src') &&
          originals.filter(img => img.hasAttribute('src')).length <= 5;
      })()`), 'Reader wakes the jump target and retires distant image URLs');
    }
    await cdp.evaluate(`document.querySelector('#chapter-offline-save').click()`);
    await waitFor(() => cdp.evaluate(`document.querySelector('#chapter-offline-tools')?.dataset.offlineState === 'saved' &&
      document.querySelector('#chapter-offline-status')?.textContent.includes('36/36') &&
      !document.querySelector('#chapter-offline-remove')?.hidden`), 'Offline copy includes every original page in IndexedDB');
    await cdp.evaluate(`document.querySelector('#chapter-offline-remove').click()`);
    await waitFor(() => cdp.evaluate(`document.querySelector('#chapter-offline-tools')?.dataset.offlineState !== 'saved' &&
      document.querySelector('#chapter-offline-remove')?.hidden`), 'Removing the offline copy does not close the active chapter');

    await cdp.evaluate(`document.getElementById('chapter-end-next').click()`);
    const steppedToChap2 = await waitFor(
      () => cdp.evaluate(`(() => {
        const heading = document.getElementById('chapter-reader-heading')?.textContent || '';
        return heading.includes('Chap 2') && document.getElementById('chapter-end-next')?.disabled ? heading : null;
      })()`),
      'End-of-chapter button advanced cleanly to Chap 2',
    );
    assert.match(steppedToChap2, /Chap 2/);

    await cdp.evaluate(`document.getElementById('chapter-reader-open-edit').click()`);
    await waitFor(
      () => cdp.evaluate(`document.body.dataset.appMode === 'edit'`),
      'Reader -> Studio handoff switches back to Studio mode',
    );

    // 6b. Only an explicit Share inside the scanner starts the synthetic blank stream.
    const scanCheck = await cdp.evaluate(`(async () => {
      // Return to the home screen, not the chapter still open behind the Studio handoff.
      document.getElementById('brand-home').click();
      document.getElementById('home-tab-local').click();
      const origGdmDesc = navigator.mediaDevices
        ? Object.getOwnPropertyDescriptor(navigator.mediaDevices, 'getDisplayMedia')
        : undefined;
      const fakeCvs = document.createElement('canvas');
      fakeCvs.width = 640;
      fakeCvs.height = 360;
      const fakeCtx = fakeCvs.getContext('2d');
      const stream = fakeCvs.captureStream(5);
      fakeCtx.fillStyle = '#ffffff';
      fakeCtx.fillRect(0, 0, 640, 360);
      const tracks = stream.getTracks();
      let gdmCalls = 0;
      const gdmFn = async () => { gdmCalls++; return stream; };
      if (navigator.mediaDevices) {
        Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {
          configurable: true,
          value: gdmFn,
        });
      }
      try {
        const dialog = document.getElementById('chapter-scan');
        const links = [...document.querySelectorAll('a[href="#scan"][aria-controls="chapter-scan"]')];
        // The launcher has two responsive labels. textContent on the whole link
        // also includes its hidden mobile label, unlike the other entry points.
        const labels = () => ({
          desktop: links.map(link => (link.querySelector('[data-i18n="scan.title"]') ?? link).textContent.trim()),
          mobile: document.querySelector('.scan-launch .scan-mobile-label').textContent.trim(),
        });
        const waitUntil = async (check, label) => {
          const deadline = Date.now() + 3000;
          while (!check()) {
            if (Date.now() > deadline) throw new Error('Scan not ready: ' + label);
            await new Promise(resolve => requestAnimationFrame(resolve));
          }
        };
        document.getElementById('ui-lang-toggle').click();
        const en = labels();
        document.getElementById('ui-lang-toggle').click();
        const vi = labels();
        const idle = () => dialog.open && dialog.dataset.phase === 'idle';
        const close = async () => {
          document.getElementById('scan-close').click();
          await waitUntil(() => !dialog.open && location.hash !== '#scan', 'closed');
        };
        const rights = document.getElementById('scan-rights');
        const share = document.getElementById('scan-share');
        const pick = document.getElementById('scan-pick-images');
        const locked = () => !rights.checked && share.disabled && pick.disabled;
        document.querySelector('.scan-launch').click();
        await waitUntil(idle, 'toolbar');
        if (!locked()) throw Error('Sharing and image import must start disabled');
        await close();
        document.querySelector('.scan-banner a').click();
        await waitUntil(idle, 'banner');
        if (!locked()) throw Error('Reopening the scanner requires fresh confirmation');
        rights.click();
        if (share.disabled || pick.disabled) throw Error('Confirmation did not enable scan sources');
        const beforeShare = gdmCalls;
        share.click();
        await waitUntil(() => dialog.dataset.phase === 'live', 'shared');
        const pause = document.getElementById('scan-pause');
        pause.click();
        const paused = dialog.dataset.phase;
        pause.click();
        const resumed = dialog.dataset.phase;
        document.getElementById('scan-finish').click();
        await waitUntil(idle, 'blank scan finished');
        if (!locked()) throw Error('Confirmation must be consumed even for a blank scan');
        await close();
        return { en, vi, beforeShare, gdmCalls, paused, resumed, trackEnded: tracks.every(t => t.readyState === 'ended') };
      } finally {
        if (navigator.mediaDevices) {
          if (origGdmDesc) Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', origGdmDesc);
          else delete navigator.mediaDevices.getDisplayMedia;
        }
        for (const t of tracks) {
          try { t.stop(); } catch {}
        }
      }
    })()`);
    assert.deepEqual(scanCheck.en, { desktop: Array(2).fill('Scan chapter'), mobile: 'Translate tab' });
    assert.deepEqual(scanCheck.vi, { desktop: Array(2).fill('Quét chương'), mobile: 'Dịch tab' });
    assert.equal(scanCheck.beforeShare, 0);
    assert.equal(scanCheck.gdmCalls, 1);
    assert.equal(scanCheck.paused, 'paused');
    assert.equal(scanCheck.resumed, 'live');
    assert.equal(scanCheck.trackEnded, true);

    // 7. Legacy saved titles keep their local edits, without loading covers or linking out.
    const checkSavedTitle = async () => {
      const saved = await waitFor(() => cdp.evaluate(`(() => {
        const card = document.querySelector('#official-library-grid [data-library-key="official:801"]');
        if (!card?.getClientRects().length) return null;
        return {
          title: card.querySelector('h3')?.textContent,
          progress: card.querySelector('.library-chapter-row input')?.value,
          note: card.querySelector('.library-note-input')?.value,
          links: card.querySelectorAll('a[href]').length,
          remoteCovers: [...card.querySelectorAll('img')].filter(img => img.src && new URL(img.src).origin !== location.origin).length,
        };
      })()`), 'Legacy title in local library');
      assert.deepEqual(saved, { title: 'Sync Test Manga', progress: '7', note: 'e2e sync', links: 0, remoteCovers: 0 });
      assertLocalRequests();
    };
    await cdp.evaluate(`(() => {
      document.getElementById('brand-home').click();
      const publisher = 'https://shonenjumpplus.com/episode/801';
      localStorage.setItem('lilyzono.official.library', JSON.stringify([{
        id: 801,
        title: 'Sync Test Manga',
        nativeTitle: 'テスト',
        subtitle: '',
        genres: ['Action'],
        status: 'Releasing',
        chapters: 12,
        score: 85,
        coverUrl: 'https://s4.anilist.co/file/anilistcdn/media/manga/cover/large/801.jpg',
        links: [{ url: publisher, label: 'Jump+' }],
        preferredUrl: publisher,
        preferredLabel: 'Jump+',
        currentChapter: '7',
        note: 'e2e sync',
        addedAt: Date.now(),
        updatedAt: Date.now()
      }]));
      document.getElementById('home-tab-library').click();
    })()`);
    await checkSavedTitle();

    // Cross-device sync code roundtrip in Library.
    await cdp.evaluate(`document.getElementById('reader-sync-code-btn').click()`);
    const generatedCode = await waitFor(
      () => cdp.evaluate(`(() => {
        const val = document.getElementById('sync-code-textarea')?.value || '';
        return val.startsWith('LZSYNC') ? val : null;
      })()`),
      'Generated LZSYNC code in modal',
    );
    assert.ok(generatedCode.startsWith('LZSYNC1:'), `Expected LZSYNC1 gzip code, got ${generatedCode.slice(0, 12)}`);
    const qrCheck = await cdp.evaluate(`(() => {
      const stats = document.querySelectorAll('#reader-insights-metrics .reader-insight-stat').length;
      document.getElementById('sync-code-qr').click();
      const wrap = document.getElementById('sync-qr-wrap');
      const hasSvg = Boolean(wrap && !wrap.hidden && wrap.querySelector('svg'));
      localStorage.removeItem('lilyzono.official.library');
      const ta = document.getElementById('sync-code-textarea');
      ta.value = ${JSON.stringify(generatedCode)};
      document.getElementById('sync-code-import').click();
      return { stats, hasSvg };
    })()`);
    assert.ok(qrCheck.stats >= 4, `Expected Insights cards >= 4, got ${qrCheck.stats}`);
    assert.equal(qrCheck.hasSvg, true, 'Clicking QR Code button must render inline QR SVG');
    const restored = await waitFor(
      () => cdp.evaluate(`(() => {
        if (document.getElementById('sync-code-dialog')?.open) return null;
        const items = JSON.parse(localStorage.getItem('lilyzono.official.library') || '[]');
        const entry = items.find(item => item.id === 801);
        return entry && [entry.title, entry.currentChapter, entry.note, entry.coverUrl, entry.preferredUrl, entry.links];
      })()`),
      'Sync code imported back into localStorage library',
    );
    assert.deepEqual(restored, ['Sync Test Manga', '7', 'e2e sync', '', '', []]);

    // 8. Mobile Viewport (390x844) Zero Horizontal Overflow + Full-Screen Reader & Studio UX
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    const mobileOverflow = await cdp.evaluate(`(() => {
      const checks = [];
      document.getElementById('brand-home').click();
      for (const tabId of ['home-tab-local', 'home-tab-library']) {
        document.getElementById(tabId).click();
        checks.push({
          view: tabId,
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
        });
      }
      document.getElementById('mode-edit-tab').click();
      checks.push({
        view: 'studio',
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      });
      return checks;
    })()`);
    await checkModeSwitch();
    for (const c of mobileOverflow) {
      assert.ok(
        c.scrollWidth <= c.innerWidth + 2,
        `Mobile horizontal overflow in ${c.view}: scrollWidth=${c.scrollWidth} > innerWidth=${c.innerWidth}`,
      );
    }

    // 8b. Mobile Full-Screen Chapter Reader + On-Demand Controls Sheet
    await cdp.evaluate(`(() => {
      document.getElementById('brand-home').click();
      document.getElementById('home-tab-local').click();
      document.getElementById('raw-read').click();
    })()`);
    const mobileReader = await waitFor(
      () => cdp.evaluate(`(() => {
        const sec = document.getElementById('chapter-reader');
        const img = document.querySelector('#chapter-reader-pages img');
        const heading = document.querySelector('#chapter-reader .chapter-reader-heading');
        const controls = document.getElementById('chapter-reader-controls');
        if (!sec || sec.hidden || !img || !img.complete || !img.naturalWidth) return null;
        const imgRect = img.getBoundingClientRect();
        const headingRect = heading.getBoundingClientRect();
        return {
          siteHeaderDisplay: getComputedStyle(document.querySelector('.site-header')).display,
          imgWidth: imgRect.width,
          headingHeight: headingRect.height,
          sheetOpenInitially: sec.classList.contains('is-controls-open'),
          controlsVisibility: getComputedStyle(controls).visibility,
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
        };
      })()`),
      'Mobile full-screen chapter reader rendered',
    );
    assert.equal(mobileReader.siteHeaderDisplay, 'none');
    assert.ok(mobileReader.imgWidth >= 380, `Expected full-width mobile reader image >= 380px, got ${mobileReader.imgWidth}`);
    assert.ok(mobileReader.headingHeight <= 76, `Expected compact mobile top bar <= 76px, got ${mobileReader.headingHeight}`);
    assert.equal(mobileReader.sheetOpenInitially, false);
    assert.equal(mobileReader.controlsVisibility, 'hidden');
    assert.ok(mobileReader.scrollWidth <= mobileReader.innerWidth + 2);

    const readerTapFlow = await cdp.evaluate(`(async () => {
      const sec = document.getElementById('chapter-reader');
      const pages = document.getElementById('chapter-reader-pages');
      const heading = document.querySelector('#chapter-reader .chapter-reader-heading');
      const controls = document.getElementById('chapter-reader-controls');
      const menuBtn = document.getElementById('chapter-reader-mobile-controls');
      const closeBtn = document.getElementById('chapter-reader-controls-close');
      pages.click();
      await new Promise(r => setTimeout(r, 260));
      const hiddenClassAfterTap = sec.classList.contains('is-chrome-hidden');
      const headingBottomAfterTap = heading.getBoundingClientRect().bottom;
      menuBtn.click();
      await new Promise(r => setTimeout(r, 280));
      const openAfterBtn = sec.classList.contains('is-controls-open');
      const controlsVisOpen = getComputedStyle(controls).visibility;
      const seamlessBtn = document.getElementById('chapter-reader-seamless');
      const seamlessBefore = pages.getAttribute('data-reader-seamless');
      seamlessBtn.click();
      const seamlessAttr = pages.getAttribute('data-reader-seamless');
      if (seamlessBefore !== seamlessAttr) seamlessBtn.click();
      closeBtn.click();
      await new Promise(r => setTimeout(r, 280));
      const openAfterClose = sec.classList.contains('is-controls-open');
      return {
        hiddenClassAfterTap,
        headingBottomAfterTap,
        openAfterBtn,
        controlsVisOpen,
        seamlessAttr,
        openAfterClose,
      };
    })()`);
    assert.equal(readerTapFlow.hiddenClassAfterTap, true);
    assert.ok(readerTapFlow.headingBottomAfterTap <= 1, `Top bar must slide completely off-screen, bottom=${readerTapFlow.headingBottomAfterTap}`);
    assert.equal(readerTapFlow.openAfterBtn, true);
    assert.equal(readerTapFlow.controlsVisOpen, 'visible');
    assert.equal(readerTapFlow.seamlessAttr, 'true');
    assert.equal(readerTapFlow.openAfterClose, false);

    // 8c. Mobile Studio Fullscreen Toggle
    const studioFs = await cdp.evaluate(`(async () => {
      document.getElementById('chapter-reader-back').click();
      document.getElementById('mode-edit-tab').click();
      const fsBtn = document.getElementById('canvas-fullscreen');
      const wb = document.querySelector('.workbench');
      const board = document.querySelector('.canvas-board');
      fsBtn.click();
      await new Promise(r => setTimeout(r, 80));
      const active = wb.classList.contains('is-canvas-fullscreen');
      const rect = board.getBoundingClientRect();
      fsBtn.click();
      await new Promise(r => setTimeout(r, 80));
      const exited = !wb.classList.contains('is-canvas-fullscreen');
      return { active, width: rect.width, height: rect.height, exited };
    })()`);
    assert.equal(studioFs.active, true);
    assert.ok(studioFs.width >= 380, `Expected full-screen Studio canvas width >= 380px, got ${studioFs.width}`);
    assert.ok(studioFs.height >= 700, `Expected full-screen Studio canvas height >= 700px, got ${studioFs.height}`);
    assert.equal(studioFs.exited, true);

    await cdp.send('Emulation.clearDeviceMetricsOverride');

    await require('./studio_scope.browser.cts')(cdp, baseUrl);

    await cdp.evaluate(`document.getElementById('confirm-clear-pages')?.click()`);
    await cdp.send('Emulation.setUserAgentOverride', {
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',
    });
    const cleanupPref = 'lilyzono.cleanup.strategy';
    for (const [saved, expected] of [[null, 'medium'], ['safe', 'medium'], ['koharu', 'koharu']]) {
      await cdp.evaluate(saved
        ? `localStorage.setItem('${cleanupPref}', '${saved}')`
        : `localStorage.removeItem('${cleanupPref}')`);
      const marker = `#mobile-cleanup-${saved}-${expected}`;
      const url = `${baseUrl}/?mobile-cleanup=${saved}${marker}`;
      await cdp.send('Page.navigate', { url });
      await waitFor(() => cdp.evaluate(`location.hash === '${marker}' &&
        document.querySelector('#cleanup-strategy')?.value === '${expected}'`), `Mobile cleanup choice ${expected}`);
    }

    // A normal return visit must not show onboarding. A shared guide link overrides dismissal.
    const returnUrl = `${baseUrl}/?return-visit`;
    await cdp.send('Page.navigate', { url: returnUrl });
    // The previous page can still fire its load event. Navigation timing keeps
    // the requested URL even after the app strips the query at startup.
    await waitFor(() => cdp.evaluate(`performance.getEntriesByType('navigation')[0]?.name === '${returnUrl}' &&
      document.readyState === 'complete' && !!document.querySelector('#quick-guide')`), 'Return visit initialized');
    assert.ok(await cdp.evaluate(`!location.hash && document.querySelector('#quick-guide')?.open === false`), 'Guide does not reopen after Skip');
    await cdp.evaluate(`location.hash = '#guide'`);
    await waitFor(() => cdp.evaluate(`document.querySelector('#quick-guide')?.open && !location.hash`), 'Explicit guide link opens once without leaving a reload trigger');
    assert.ok(await cdp.evaluate(`(() => {
      const guide = document.querySelector('#quick-guide');
      guide.querySelector('[data-topic=read]').click();
      for (let n = 0; n < 4; n++) guide.querySelector('.guide-primary').click();
      guide.querySelector('.guide-primary').click();
      return !guide.open && !location.hash && document.querySelector('#home-tab-local').getAttribute('aria-selected') === 'true' &&
        document.querySelector('#reader-open-files').classList.contains('guide-spotlight');
    })()`), 'Explicit handoff focuses the actual file control, without opening the file chooser');

    // Old sample bookmarks now open the personal library, including those with the #read hash.
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await cdp.send('Page.navigate', { url: `${baseUrl}/read/index.html#read` });
    const libraryReady = () => cdp.evaluate(`location.pathname === '/' && location.hash === '#library' &&
      document.querySelector('#home-tab-library')?.getAttribute('aria-selected') === 'true' &&
      document.querySelector('#home-panel-library')?.hidden === false`);
    await waitFor(libraryReady, 'Retired sample opens the personal library');
    assert.deepEqual(readerSampleRequests, [], 'No sample pages are requested');
    assert.equal(await cdp.evaluate(`document.querySelectorAll('#home-tab-library').length === 1 &&
      !document.querySelector('a[href^="/read/"]') && !document.querySelector('#shelf-grid')`), true);

    // Test old bookmarks from the opposite tab, as well as both native Reader routes.
    const expectReaderRoute = async (hash, tab) => {
      await waitFor(() => cdp.evaluate(`location.hash === '#${hash}' && document.body?.dataset.appMode === 'read' &&
        document.querySelector('#home-tab-${tab}')?.getAttribute('aria-selected') === 'true' &&
        document.querySelector('#home-panel-${tab}')?.hidden === false`), `Reader route #${hash} selects ${tab}`);
      await assertLocalHome();
    };
    for (const [hash, tab] of [['discover', 'local'], ['library', 'library'], ['local', 'local']]) {
      await cdp.evaluate(`location.hash = '#${hash}'`);
      await expectReaderRoute(hash, tab);
    }
    await checkModeSwitch();
    await cdp.send('Page.navigate', { url: `${baseUrl}/?e2e=shared-series#series/801` });
    await expectReaderRoute('series/801', 'library');
    await checkSavedTitle();
    assert.ok(await cdp.evaluate(`document.documentElement.scrollWidth <= innerWidth`), 'Library fits mobile on a legacy series bookmark');
    await cdp.evaluate(`localStorage.removeItem('lilyzono.official.library')`);

    // A previously imported chapter remains readable from local history, without a public title page.
    await waitFor(() => cdp.evaluate(`(() => {
      const chapter = [...document.querySelectorAll('#raw-history-list .reader-history-open')]
        .find(button => button.textContent.includes('Chap 2'));
      if (!chapter) return false;
      chapter.click();
      return true;
    })()`), 'Reopen cached chapter from Library history');
    await waitFor(() => cdp.evaluate(`document.querySelector('#home-tab-local').getAttribute('aria-selected') === 'true' &&
      !document.querySelector('#chapter-reader').hidden && document.querySelector('#chapter-reader-heading').textContent.includes('Chap 2') &&
      document.querySelector('#chapter-reader-pages img')?.naturalWidth > 0`), 'Library opens local chapter without loading a series page');
    // The explicit Studio demo is an editable local project, not a screenshot.
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 588, deviceScaleFactor: 1, mobile: false });
    await cdp.send('Page.navigate', { url: `${baseUrl}/?e2e=studio#studio-demo` });
    await waitFor(() => cdp.evaluate(`document.body?.dataset.appMode === 'edit' &&
      document.querySelector('#dock-layers')?.getAttribute('aria-selected') === 'true' &&
      !document.querySelector('#local-typeset-results')?.hidden &&
      document.querySelector('#file-list .page-select[aria-current="page"] strong')?.textContent === 'Trang 03' &&
      document.querySelectorAll('#file-list .page-select').length === 4 &&
      document.querySelector('#local-typeset-results .qwen-page:not([hidden]) .lettering-frame img')?.naturalWidth === 1411 &&
      !document.querySelector('#canvas-toolrail')?.hidden`), 'Editable page 3 of the four-page demo with layer inspector and canvas tools');
    assertLocalRequests();
    const desk = await cdp.evaluate(`(() => {
      const r = sel => document.querySelector(sel).getBoundingClientRect();
      const pages = r('.page-dock'), board = r('.canvas-board'), inspector = r('.inspector');
      return { columns: pages.right <= board.left + 1 && board.right <= inspector.left + 1,
        surface: getComputedStyle(document.querySelector('.canvas-surface')).backgroundColor,
        primary: getComputedStyle(document.querySelector('#translate-submit-btn')).backgroundColor,
        hasDialogue: !document.querySelector('#dock-edit').hidden,
        left: Math.round(pages.width), right: Math.round(inspector.width), bar: Math.round(r('.canvas-toolbar').height),
        header: Math.round(r('.site-header').height), scrollHeight: document.documentElement.scrollHeight,
        art: Math.round(r('.qwen-page:not([hidden]) .lettering-frame').height) };
    })()`);
    assert.equal(desk.columns, true);
    assert.equal(desk.surface, 'rgb(8, 9, 10)');
    assert.equal(desk.primary, 'rgb(80, 181, 249)');
    assert.equal(desk.hasDialogue, true);
    assert.ok(Math.abs(desk.left - 108) <= 2 && Math.abs(desk.right - 230) <= 2, JSON.stringify(desk));
    assert.ok(Math.abs(desk.header - 28) <= 2 && Math.abs(desk.bar - 27) <= 2 && desk.scrollHeight <= 589, JSON.stringify(desk));
    assert.ok(desk.art >= 480 && desk.art <= 508, JSON.stringify(desk));
    const deskControls = await cdp.evaluate(`(() => {
      const menu = document.querySelector('#desk-menus summary');
      menu.click();
      const fileMenu = menu.parentElement.open && [...menu.parentElement.querySelectorAll('button')].some(b => !b.disabled && b.textContent === 'Mở LZP');
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      const help = document.querySelector('#desk-menus details:last-child summary');
      help.click();
      const discord = [...help.parentElement.querySelectorAll('button')].find(b => b.textContent === 'Discord');
      // Verify the menu forwards to the same invite without navigating to Discord.
      let inviteClicked = false;
      document.querySelector('#join-discord').addEventListener('click', event => {
        event.preventDefault();
        inviteClicked = true;
      }, { once: true });
      discord.click();
      if (!inviteClicked || help.parentElement.open) throw Error('Discord menu command did not activate the invite');
      const treeRows = document.querySelectorAll('.studio-layers-tree [data-layer-key]').length;
      const cleanStart = document.querySelector('#canvas-toggle-boxes').getAttribute('aria-pressed') === 'false';
      document.querySelector('.studio-layers-tree [data-layer-key="text-0"]').click();
      return { fileMenu, menuClosed: !menu.parentElement.open, treeRows, cleanStart,
        dialogueSelected: document.querySelector('#dock-edit').getAttribute('aria-selected') === 'true',
        source: document.querySelector('#dock-edit-panel textarea[lang="ja"]')?.value,
        translation: document.querySelector('#dock-edit-panel textarea[lang="vi"]')?.value };
    })()`);
    assert.deepEqual(deskControls, { fileMenu: true, menuClosed: true, treeRows: 12, cleanStart: true, dialogueSelected: true,
      source: '終電だ。まだ間に合う。', translation: 'Chuyến cuối.\nVẫn còn kịp.' });
    assert.ok(await cdp.evaluate(`(() => {
      document.querySelector('#studio-batch-open').click();
      const dialog = document.querySelector('#studio-batch-dialog');
      const input = document.querySelector('#studio-batch-folder');
      const picked = new DataTransfer();
      for (const chapter of ['Chap 10', 'Chap 2']) {
        const file = new File([], '001.png', { type: 'image/png' });
        Object.defineProperty(file, 'webkitRelativePath', { value: 'Batch fixture/' + chapter + '/001.png' });
        picked.items.add(file);
      }
      input.files = picked.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      const order = [...dialog.querySelectorAll('#studio-batch-queue li[data-batch-state="pending"] strong')].map(el => el.textContent).join();
      const formats = [...dialog.querySelectorAll('#studio-batch-format option')].map(el => el.value).sort().join();
      const format = dialog.querySelector('#studio-batch-format');
      const save = dialog.querySelector('#studio-batch-save');
      const supported = isSecureContext && typeof window.showSaveFilePicker === 'function' && typeof AbortSignal.prototype.throwIfAborted === 'function';
      const saveState = ['pdf', 'cbz', 'psd', 'png'].every(value => {
        format.value = value;
        format.dispatchEvent(new Event('change'));
        return save.hidden === (value === 'pdf' || !supported) && !save.getClientRects().length;
      });
      const hasQueue = dialog.open && order === 'Chap 2,Chap 10' && formats === 'cbz,pdf,png,psd' && saveState;
      document.querySelector('#studio-batch-close').click();
      return hasQueue && !dialog.open && document.querySelectorAll('#file-list .page-select').length === 4;
    })()`), 'Batch adds local chapters in natural order without replacing the Studio project');
    await cdp.evaluate(`document.querySelector('#studio-quality-open').click(); document.querySelector('#studio-quality-scan').click()`);
    await waitFor(() => cdp.evaluate(`!document.querySelector('#studio-quality-panel')?.hidden &&
      document.querySelector('#studio-quality-panel .studio-quality-hint:nth-of-type(1)') &&
      document.querySelector('#studio-quality-panel').textContent.includes('4 trang')`), 'Studio quality review scans all pages, not just the current one');

    assert.ok(await cdp.evaluate(`(() => {
      const dialog = document.querySelector('#quick-guide');
      if (dialog.open) return false;
      const help = [...document.querySelectorAll('#desk-menus details')].at(-1);
      help.querySelector('summary').click();
      [...help.querySelectorAll('button')].find(button => button.textContent === 'Hướng dẫn')?.click();
      const available = dialog.open;
      document.querySelector('#guide-skip').click();
      return available && !dialog.open && document.querySelectorAll('#file-list .page-select').length === 4;
    })()`), 'Studio Help reopens the guide without touching the active project');
    assertLocalRequests();
    assert.deepEqual(downloadAttempts, [], 'Tests must inspect exports in memory, never start actual file downloads');
    assert.deepEqual(runtimeErrors, [], `Unexpected Runtime exceptions: ${runtimeErrors.join(' | ')}`);
    assert.deepEqual(cspErrors, [], `Unexpected CSP violations: ${cspErrors.join(' | ')}`);
    assert.deepEqual(sameOriginErrors, [], `Unexpected same-origin console errors: ${sameOriginErrors.join(' | ')}`);
    console.log('✓ Real Chromium E2E smoke test passed: crossOriginIsolated=true, SW precache, Layer/UI EN↔VI, WASM typeset + PNG/LZP export, Sync code, 390px mobile layout (0 errors).');
  } finally {
    if (cdp) {
      await cdp.send('Browser.close').catch(() => {});
      cdp.close();
    }
    if (chromeProc && !chromeProc.killed) {
      const exited = new Promise(resolve => chromeProc.once('exit', resolve));
      chromeProc.kill();
      await Promise.race([exited, new Promise(r => setTimeout(r, 2000))]);
    }
    server?.close();
    try {
      rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {}
  }
})().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
