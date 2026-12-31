const { assert, spawn, existsSync, mkdtempSync, readFileSync, rmSync, tmpdir, path, ROOT, DOCS_DIR, findBrowserExecutable, startStaticDocsServer, CdpClient, waitFor, launchBrowser } = require('../helpers/browser-support.cts');
const { createHash } = require('node:crypto');
const { bundleFrontend } = require('../helpers/bundle-frontend.cts');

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

    // 1. The page headers the app sends
    const rootRes = await fetch(`${baseUrl}/`);
    assert.equal(rootRes.status, 200);
    assert.equal(rootRes.headers.get('cross-origin-opener-policy'), 'same-origin');
    assert.equal(rootRes.headers.get('cross-origin-embedder-policy'), 'credentialless');
    assert.ok(rootRes.headers.get('content-security-policy'), 'Missing CSP header on /');

    const worker = await fetch(`${baseUrl}/sw.js`);
    assert.equal(worker.status, 200);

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
    const startupDownloads = [];
    const downloadAttempts = [];
    // Track attempts across onboarding reloads and direct links, including images and failed requests.
    const unexpectedRequests = [];
    const assertLocalRequests = () => assert.deepEqual(unexpectedRequests, [], 'Unexpected network requests in local-only flows');
    cdp.on('Browser.downloadWillBegin', event => downloadAttempts.push(event.suggestedFilename));
    cdp.on('Network.requestWillBeSent', ({ request }) => {
      if (/^https?:/.test(request.url)) {
        const url = new URL(request.url);
        // The shell still loads web fonts, and may check the loopback native helper.
        const shell = /^(fonts\.googleapis\.com|fonts\.gstatic\.com)$/.test(url.hostname);
        const local = ['127.0.0.1', 'lilyzono-engine.localhost'].includes(url.hostname);
        if (!local && !shell) {
          unexpectedRequests.push(url.origin + url.pathname);
        }
      }
      if (/sample-manga|studio-sample\.lzp/i.test(request.url)) sampleRequests.push(request.url);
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
        !/fonts\.googleapis|fonts\.gstatic/i.test(text)
      ) {
        const pathname = entry.url ? new URL(entry.url).pathname : '(unknown URL)';
        sameOriginErrors.push(`${text} [${pathname}]`);
      }
    });

    const loadDone = new Promise(resolve => {
      cdp.on('Page.loadEventFired', resolve);
    });
    await cdp.send('Page.navigate', { url: `${baseUrl}/` });
    await loadDone;
    await require('./onboarding.browser.cts').onboarding(cdp);
    assertLocalRequests();
    assert.deepEqual(await cdp.evaluate(`[
      '#reader-view', '#chapter-reader', '#chapter-scan', '#home-tab-library', 'a[href="#scan"]', '#translator-config-dialog',
    ].filter(selector => document.querySelector(selector))`), [], 'The library, the chapter reader and the scanner are gone');
    assert.ok(await cdp.evaluate(`document.querySelector('#workspace').getClientRects().length > 0 &&
      document.querySelector('#mode-edit-tab').getAttribute('aria-selected') === 'true'`), 'The app opens in Studio');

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
          const logoHit = brand?.currentSrc && await c.match(brand.currentSrc);
          precacheOk = Boolean(rootHit?.ok && logoHit?.ok);
        }
      }
      return {
        isolated: Boolean(window.crossOriginIsolated),
        lang: document.documentElement.lang,
        brandUrl: brand?.currentSrc || '',
        brandWidth: brand?.naturalWidth || 0,
        swState,
        precacheOk,
        cacheKeys,
      };
    })()`);
    assert.equal(envCheck.isolated, true, 'Expected window.crossOriginIsolated === true');
    assert.equal(envCheck.lang, 'vi');
    const brandingVersion = name => createHash('sha256').update(readFileSync(path.join(DOCS_DIR, 'assets', name))).digest('hex').slice(0, 8);
    assert.equal(envCheck.brandUrl, `${baseUrl}/assets/icon.png?v=${brandingVersion('icon.png')}`);
    assert.equal(envCheck.brandWidth, 256, 'Expected the new header logo to decode');
    assert.equal(envCheck.swState, 'activated', `Expected activated service worker, got ${envCheck.swState}`);
    assert.equal(envCheck.precacheOk, true, `Expected populated SW shell cache, got ${JSON.stringify(envCheck.cacheKeys)}`);

    // 4. Test EN <-> VI full live language toggle across header, Studio & Layer Editor modal
    const enState = await cdp.evaluate(`(() => {
      const picker = document.getElementById('ui-language');
      const options = Array.from(picker.options, option => [option.value, option.text]);
      picker.value = 'en';
      picker.dispatchEvent(new Event('change', { bubbles: true }));
      return {
        options,
        saved: localStorage.getItem('lilyzono.ui.lang'),
        label: picker.getAttribute('aria-label'),
        lang: document.documentElement.lang,
        readTab: document.getElementById('mode-read-tab')?.textContent?.trim(),
        translateBtn: document.getElementById('translate-submit-btn')?.textContent?.trim(),
        layerTitle: document.getElementById('layer-title')?.textContent?.trim(),
        layerSave: document.getElementById('layer-save')?.textContent?.trim(),
        brushInputAlive: Boolean(document.getElementById('layer-brush-size')?.closest('label')),
      };
    })()`);
    assert.deepEqual(enState.options, [['vi', 'Tiếng Việt'], ['en', 'English']]);
    assert.equal(enState.saved, 'en');
    assert.equal(enState.label, 'Interface language');
    assert.equal(enState.lang, 'en');
    assert.equal(await cdp.evaluate(`document.querySelector('#join-discord').getAttribute('aria-label')`), 'Join Lilyzono on Discord');
    assert.ok(await cdp.evaluate(`(() => {
      document.querySelector('#open-guide').click();
      const english = document.querySelector('#guide-heading').textContent === 'Practice in the app' &&
        document.querySelector('#quick-guide .guide-actions .btn-primary').textContent === 'Start';
      document.querySelector('#quick-guide .guide-close').click();
      return english;
    })()`), 'Quick guide uses the selected UI language');

    assert.equal(enState.readTab, 'Read');
    assert.equal(await cdp.evaluate(`document.querySelector('#mode-edit-tab').textContent.trim()`), 'Edit');
    assert.equal(enState.translateBtn, 'Translate & Typeset');
    assert.equal(enState.layerTitle, 'Layer Editor');
    assert.equal(enState.layerSave, 'Save PSD');
    assert.equal(enState.brushInputAlive, true);

    const viState = await cdp.evaluate(`(() => {
      document.getElementById('ui-lang-toggle').click();
      return {
        lang: document.documentElement.lang,
        readTab: document.getElementById('mode-read-tab')?.textContent?.trim(),
      };
    })()`);
    assert.equal(viState.lang, 'vi');
    assert.equal(await cdp.evaluate(`document.getElementById('ui-language').value`), 'vi');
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
        if (innerWidth <= 760) {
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
      assert.deepEqual(state, { labels: ['Đọc', 'Chỉnh sửa', 'Tủ truyện'], rightAligned: true, topRow: true });
    };
    await checkModeSwitch();

    assert.deepEqual(sampleRequests, [], 'Opening the site must not fetch sample manga');
    assert.deepEqual(startupDownloads, [], 'Opening the site must not start a file download');

    // 5. Upload a test-only fixture (never shipped on the website), then exercise Studio and exports.
    const langSync = await cdp.evaluate(`(() => {
      const src = document.getElementById('source-lang');
      src.value = 'ko';
      src.dispatchEvent(new Event('change', { bubbles: true }));
      const koState = {
        orderAfterKo: document.getElementById('reading-order')?.value,
      };
      src.value = 'ja';
      src.dispatchEvent(new Event('change', { bubbles: true }));
      return { ...koState, orderAfterJa: document.getElementById('reading-order')?.value };
    })()`);
    assert.equal(langSync.orderAfterKo, 'ltr');
    assert.equal(langSync.orderAfterJa, 'rtl');

    await cdp.evaluate(`(async () => {
      const bytes = Uint8Array.from(atob(${JSON.stringify(readFileSync(path.join(__dirname, '../fixtures/editor-page.png')).toString('base64'))}), c => c.charCodeAt(0));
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

    // Agent is a keyboard-reachable inspector tab; the web fixture must not contact a native CLI.
    const agentCheck = await cdp.evaluate(`(async () => {
      const get = id => document.getElementById(id);
      const settings = get('dock-settings'), tab = get('dock-agent'), panel = get('dock-agent-panel');
      const settle = async () => {
        for (let i = 0; i < 50 && get('agent-run').disabled; i++) await new Promise(resolve => setTimeout(resolve, 20));
      };
      settings.click();
      settings.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
      if (tab.getAttribute('aria-selected') !== 'true' || panel.hidden || document.activeElement !== tab) return 'keyboard tab';
      const provider = get('agent-provider');
      if (provider.value !== 'local' || [...provider.options].filter(option => option.disabled).length !== 5) return 'unexpected native provider';
      if (get('agent-tab-chat').getAttribute('aria-selected') !== 'true' || get('agent-view-chat').hidden) return 'built-in chat not shown';
      if (get('agent-source') || get('agent-source-allow') || get('agent-connect')) return 'obsolete agent gate';
      const command = get('agent-command'), status = get('agent-status');
      command.value = 'Hỏi về Studio';
      get('agent-run').click();
      await settle();
      if (!status.textContent.includes('Không nhận ra lệnh') || !get('agent-chat').textContent.includes('Hỏi về Studio')) return 'built-in chat';
      get('agent-clear').click();
      if (get('agent-chat').textContent.includes('Hỏi về Studio')) return 'conversation not cleared';
      // ChatGPT is asked through the app, so without it there is nothing to choose.
      if (get('model-picker-list').textContent.includes('ChatGPT') || !get('api-provider').querySelector('[value="chatgpt"]').hidden) return 'ChatGPT offered without the app';
      settings.click();
      return true;
    })()`);
    assert.equal(agentCheck, true, 'Agent shows built-in chat on the web');

    // LilyDive on the real controls, with a model whose answers are fixed here.
    await cdp.evaluate(`(() => {
      ${bundleFrontend("export { lilyDive } from './lily-dive/lily-dive.js';")}
      const realFetch = window.fetch;
      const test = window.diveTest = { screens: [], steps: [], plan: [], chat: [], async restore() { await test.close(); window.fetch = realFetch; delete window.diveTest; } };
      window.fetch = async (url, options) => {
        if (!String(url).startsWith('https://lilyzono-agent.localhost/')) return realFetch(url, options);
        if (String(url).endsWith('/cancel')) { test.cancels = (test.cancels ?? 0) + 1; return Response.json({}); }
        const { screen, steps: before } = JSON.parse(options.body);
        test.screens.push(screen);
        test.steps.push(before);
        const steps = [test.plan.shift()].flat();
        if (steps[0].error) return Response.json(steps[0], { status: 500 });
        return Response.json({ plan: { steps: steps.map(({ find, ...step }) => {
          const line = find && screen.split('\\n').find(row => row.includes(find));
          return find ? { ...step, target: line ? Number(line.split(' ')[0]) : 9999 } : step;
        }) }, limits: null });
      };
      test.close = async () => { test.controller?.abort(); await test.done; };
      /** Opens LilyDive and types the first request. */
      test.start = async plan => {
        await test.close();
        Object.assign(test, { plan, chat: [], result: undefined, ended: undefined, controller: new AbortController() });
        test.done = frontend.lilyDive(async () => ({ provider: 'ollama', model: 'test' }), test.controller.signal, {
          tell({ role, text }) { test.chat.push(role + ' ' + text); if (role === 'assistant') test.result = text; },
          explain: error => 'error ' + error.message,
        }).then(() => { test.ended = 'closed'; }, error => { test.ended = 'error ' + error.message; });
        while (!document.querySelector('.lily-dive')) await new Promise(resolve => setTimeout(resolve, 5));
        const field = document.querySelector('.lily-dive input');
        test.opened = [document.querySelector('.lily-dive').dataset.mode, document.activeElement === field];
        field.value = 'x';
        field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      };
    })()`);
    const diveMode = mode => waitFor(() => cdp.evaluate(`document.querySelector('.lily-dive')?.dataset.mode === '${mode}'`), `LilyDive ${mode}`);
    const diveResult = async () => (await waitFor(() => cdp.evaluate(`window.diveTest.result && { text: window.diveTest.result }`), 'LilyDive result')).text;
    const clickBar = async text => {
      // The bar is put in its place a frame after it changed its size.
      const [x, y] = await cdp.evaluate(`(async () => {
        for (let frame = 0; frame < 2; frame++) await new Promise(requestAnimationFrame);
        const button = [...document.querySelectorAll('.lily-dive button')].find(item => !item.hidden && item.textContent === '${text}');
        const { left, top, width, height } = button.getBoundingClientRect();
        return [left + width / 2, top + height / 2];
      })()`);
      for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
    };
    // A menu item that removes pages: only the user's own click allows it, and the menu stays open for it.
    await cdp.evaluate(`window.diveTest.start([{ action: 'click', find: 'menu "Tệp"' }, { action: 'click', find: 'Bỏ tất cả trang' }, { action: 'finish', text: 'Xong' }])`);
    await diveMode('confirm');
    await cdp.evaluate(`[...document.querySelectorAll('.lily-dive button')].find(item => item.textContent === 'Cho phép').click()`);
    assert.equal(await cdp.evaluate(`document.querySelector('.lily-dive').dataset.mode`), 'confirm', 'A click by a script must not allow a step');
    // Neither do words, which any page could have put there.
    const typeOnBar = async text => {
      await cdp.evaluate(`document.querySelector('.lily-dive input').focus()`);
      await cdp.send('Input.insertText', { text });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    };
    await typeOnBar('Cho phép');
    assert.deepEqual(await cdp.evaluate(`[document.querySelector('.lily-dive').dataset.mode, document.querySelector('.lily-dive p').textContent.includes('tự bấm')]`), ['confirm', true]);
    await clickBar('Cho phép');
    assert.equal(await diveResult(), 'Xong');
    assert.deepEqual(await cdp.evaluate(`window.diveTest.opened`), ['idle', true]);
    assert.equal(await cdp.evaluate(`document.querySelector('dialog:modal')?.contains(document.getElementById('confirm-clear-pages'))`), true, 'The allowed step must open its dialog');
    // In a dialog only its controls are listed, and the bar is inside it, where it can be clicked.
    await cdp.evaluate(`window.diveTest.start([{ action: 'click', find: 'button "Bỏ tất cả"' }, { action: 'finish', text: 'Không xóa' }])`);
    await diveMode('confirm');
    assert.equal(await cdp.evaluate(`!!document.querySelector('dialog:modal .lily-dive')`), true);
    assert.match(await cdp.evaluate(`window.diveTest.screens.at(-1)`), /a dialog is open/);
    await clickBar('Không');
    assert.equal(await diveResult(), 'Không xóa');
    assert.ok(await cdp.evaluate(`document.querySelectorAll('.page-select').length`) > 0, 'A refused step must not remove pages');
    await cdp.evaluate(`document.querySelector('dialog:modal').close()`);
    // After a click elsewhere LilyDive goes on by itself, and it gets what is typed on its bar; Pause holds it.
    await cdp.evaluate(`window.diveTest.steps = []; window.diveTest.start([{ action: 'wait' }, { action: 'wait' }, { action: 'finish', text: 'Chỉ trang 1' }])`);
    const wheel = () => cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 5, y: 5, deltaX: 0, deltaY: 1 });
    await wheel();
    await diveMode('paused');
    const pausedAt = Date.now();
    await diveMode('work');
    assert.ok(Date.now() - pausedAt > 4000, 'LilyDive must leave the user time');
    await clickBar('Tạm dừng');
    await diveMode('paused');
    assert.match(await cdp.evaluate(`document.querySelector('.lily-dive p').textContent`), /Đã tạm dừng/);
    await typeOnBar('Chỉ làm trang 1');
    assert.equal(await diveResult(), 'Chỉ trang 1');
    assert.equal(await cdp.evaluate(`window.diveTest.steps.at(-1).includes('The user says: Chỉ làm trang 1')`), true, JSON.stringify(await cdp.evaluate(`window.diveTest.steps`)));
    // LilyDive waits for the next request, and a click elsewhere changes nothing.
    await cdp.evaluate(`window.diveTest.steps = []; window.diveTest.start([{ action: 'finish', text: 'Đã quét' }, { error: 'timeout' }, { action: 'finish', text: 'Đã dàn' }])`);
    const answers = count => waitFor(() => cdp.evaluate(`window.diveTest.chat.length === ${count}`), `LilyDive answer ${count}`);
    await answers(2);
    await diveMode('idle');
    await wheel();
    assert.equal(await cdp.evaluate(`document.querySelector('.lily-dive').dataset.mode`), 'idle');
    // A request that fails is told, and the next one goes on.
    await typeOnBar('Làm sạch bóng thoại');
    await answers(4);
    await diveMode('idle');
    assert.match(await cdp.evaluate(`document.querySelector('.lily-dive p').textContent`), /^error timeout/);
    // The bar moves into a dialog that opens and out again, and the user goes on typing.
    await cdp.evaluate(`document.querySelector('.lily-dive input').focus()`);
    for (const [text, change] of [['Thử', 'showModal'], [' ', 'close']]) {
      await cdp.send('Input.insertText', { text });
      await cdp.evaluate(`(document.getElementById('confirm-clear-pages').closest('dialog')).${change}()`);
      await waitFor(() => cdp.evaluate(`!!document.querySelector('dialog .lily-dive') === ${change === 'showModal'}`), `the bar after ${change}`);
    }
    await cdp.send('Input.insertText', { text: 'lại' });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await answers(6);
    await diveMode('idle');
    assert.deepEqual(await cdp.evaluate(`window.diveTest.chat`), ['user x', 'assistant Đã quét', 'user Làm sạch bóng thoại', 'assistant error timeout', 'user Thử lại', 'assistant Đã dàn']);
    assert.deepEqual(await cdp.evaluate(`window.diveTest.steps.map(steps => steps.length)`), [0, 1, 2], 'The model is told of the requests before');
    // Several steps of one answer: a dialog that the first one opens takes the page out of reach of the second.
    await cdp.evaluate(`window.diveTest.start([[{ action: 'click', find: 'menu "Tệp"' }, { action: 'finish', text: 'Đã mở menu' }]])`);
    assert.equal(await diveResult(), 'Đã mở menu');
    await cdp.evaluate(`window.diveTest.steps = []; window.diveTest.start([[{ action: 'click', find: 'Bỏ tất cả trang' }, { action: 'click', find: 'tab "Cấu hình"' }], { action: 'finish', text: 'Dừng ở hộp thoại' }])`);
    await diveMode('confirm');
    await clickBar('Cho phép');
    assert.equal(await diveResult(), 'Dừng ở hộp thoại');
    assert.deepEqual(await cdp.evaluate(`window.diveTest.steps.at(-1)`), ['click "Bỏ tất cả trang…": done', 'click "Cấu hình": not done, the control has changed']);
    assert.match(await cdp.evaluate(`window.diveTest.screens.at(-1)`), /a dialog is open/, 'The dialog a step opens is on the next screen');
    await cdp.evaluate(`document.querySelector('dialog:modal').close()`);
    // Auto is off at first. Only the user's own click turns it on, and at a question it answers that one, too.
    const barAuto = () => cdp.evaluate(`[document.querySelector('.lily-dive').dataset.mode, document.querySelector('.lily-dive-auto').checkVisibility(), localStorage.getItem('lilyzono.dive.auto')]`);
    const box = name => cdp.evaluate(`document.getElementById('studio-find-${name}').checked`);
    await cdp.evaluate(`document.getElementById('studio-find-open').click()`);
    await cdp.evaluate(`window.diveTest.start([{ action: 'click', find: 'checkbox "Phân biệt hoa thường"' }, { action: 'wait' }, { action: 'click', find: 'checkbox "Nguyên từ"' }, { action: 'wait' }, { action: 'finish', text: 'Đã chọn cả hai' }])`);
    await diveMode('confirm');
    await cdp.evaluate(`[...document.querySelectorAll('.lily-dive button')].find(item => item.textContent === 'Auto').click()`);
    assert.deepEqual(await barAuto(), ['confirm', false, null], 'A click by a script must not turn Auto on');
    await clickBar('Auto');
    assert.equal(await diveResult(), 'Đã chọn cả hai');
    assert.deepEqual([await box('case'), await box('word'), await barAuto()], [true, true, ['idle', true, 'on']], JSON.stringify(await cdp.evaluate(`window.diveTest.steps.at(-1)`)));
    // Removing pages is asked about all the same.
    await cdp.evaluate(`window.diveTest.start([{ action: 'click', find: 'checkbox "Nguyên từ"' }, { action: 'click', find: 'menu "Tệp"' }, { action: 'click', find: 'Bỏ tất cả trang' }, { action: 'finish', text: 'Vẫn hỏi' }])`);
    await diveMode('confirm');
    assert.equal(await box('word'), false);
    await clickBar('Không');
    assert.equal(await diveResult(), 'Vẫn hỏi');
    await clickBar('Auto');
    assert.deepEqual(await barAuto(), ['idle', false, 'off']);
    await cdp.evaluate(`window.diveTest.start([{ action: 'click', find: 'checkbox "Phân biệt hoa thường"' }, { action: 'finish', text: 'Lại hỏi' }])`);
    await diveMode('confirm');
    await clickBar('Không');
    assert.equal(await diveResult(), 'Lại hỏi');
    assert.equal(await box('case'), true, 'A step that was refused changes nothing');
    await cdp.evaluate(`document.getElementById('studio-find-case').click(); document.getElementById('studio-find-open').click()`);
    // A request that only names a tab is done without the model.
    const asked = await cdp.evaluate(`window.diveTest.screens.length`);
    await cdp.evaluate(`document.getElementById('dock-layers').click()`);
    await typeOnBar('Mở cấu hình nhé');
    await waitFor(() => cdp.evaluate(`window.diveTest.result === 'Đã bấm “Cấu hình”.'`), 'the named tab');
    assert.deepEqual(await cdp.evaluate(`[window.diveTest.screens.length, document.getElementById('dock-settings').ariaSelected]`), [asked, 'true']);
    // Neither does one that names several, also in a closed menu.
    const known = async (text, answer) => { await cdp.evaluate(`delete window.diveTest.result`); await typeOnBar(text); await waitFor(() => cdp.evaluate(`window.diveTest.result === '${answer}'`), text); };
    const dark = () => cdp.evaluate(`document.getElementById('theme-toggle').ariaPressed`);
    const theme = () => cdp.evaluate(`document.getElementById('theme-toggle').click()`);
    const wasDark = await dark() === 'true';
    if (wasDark) await theme();
    await known('Mở lớp rồi chuyển sang giao diện tối', 'Đã bấm “Lớp”. Đã bấm “Đổi nền sáng / tối”.');
    assert.equal(await dark(), 'true');
    await known('Giao diện tối', '“Đổi nền sáng / tối” đã như vậy rồi.');
    await known('Giao diện sáng', 'Đã bấm “Đổi nền sáng / tối”.');
    if (wasDark) await theme();
    // A tool changes nothing on the page by itself, so it is not asked about.
    await known('Lấy cọ vẽ', 'Đã bấm “Cọ vẽ”.');
    assert.equal(await cdp.evaluate(`document.querySelector('[data-page-tool="brush"]').ariaPressed`), 'true');
    // Read hides the tools and tabs, and what needs them goes back to Edit.
    await known('Chế độ đọc', 'Đã bấm “Đọc”.');
    await known('Mở cấu hình', 'Đã bấm “Cấu hình”.');
    assert.equal(await cdp.evaluate(`document.getElementById('mode-edit-tab').ariaSelected`), 'true');
    // The Agent tab opens for the user's own words only; the model is never told of it.
    await typeOnBar('Mở Agent');
    await waitFor(() => cdp.evaluate(`document.getElementById('dock-agent').ariaSelected === 'true'`), 'the Agent tab');
    await known('Mở cấu hình nhé', 'Đã bấm “Cấu hình”.');
    await known('Dịch sang tiếng Anh', 'Đã chọn “Tiếng Anh” trong “Dịch sang”.');
    await known('Dịch sang tiếng Việt', 'Đã chọn “Tiếng Việt” trong “Dịch sang”.');
    // It asks about the same steps as the model has to.
    await typeOnBar('Bỏ tất cả trang');
    await diveMode('confirm');
    await clickBar('Không');
    await waitFor(() => cdp.evaluate(`window.diveTest.result === 'Không làm tiếp, vì bạn không cho phép.'`), 'the refused step');
    assert.deepEqual(await cdp.evaluate(`[window.diveTest.screens.length, !!document.querySelector('dialog:modal'), document.querySelectorAll('.page-select').length > 0]`), [asked, false, true]);
    // Without a sign-in there is nothing to go on with.
    await cdp.evaluate(`window.diveTest.start([{ error: 'login' }])`);
    await waitFor(() => cdp.evaluate(`window.diveTest.ended === 'error login' && !document.querySelector('.lily-dive')`), 'LilyDive ends without a sign-in');
    // A key that the user has on show is an ordinary text field, and must still not be sent.
    await cdp.evaluate(`Object.assign(document.getElementById('api-key'), { type: 'text', value: 'secret-test-key' })`);
    assert.equal(await cdp.evaluate(`document.getElementById('api-key').getClientRects().length > 0`), true, 'The key field must be on screen for this check');
    // A key press takes over at once. Escape breaks off the request, and closes LilyDive when there is none.
    await cdp.evaluate(`window.diveTest.start([{ action: 'click', find: 'tab "Cấu hình"' }])`);
    await cdp.evaluate(`document.activeElement.blur()`);
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 });
    await diveMode('paused');
    const escape = () => cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await escape();
    assert.equal(await diveResult(), 'Đã dừng.');
    await diveMode('idle');
    assert.equal(await cdp.evaluate(`window.diveTest.cancels`), 1, 'The app drops the request, too');
    await escape();
    await waitFor(() => cdp.evaluate(`window.diveTest.ended === 'closed'`), 'Escape closes LilyDive');
    assert.match(await cdp.evaluate(`window.diveTest.screens.at(-1)`), /list "Dịch sang" = "Tiếng Việt"; options: Tiếng Việt \| Tiếng Anh/);
    const seen = await cdp.evaluate(`window.diveTest.screens.join('\\n')`);
    assert.deepEqual(seen.match(/.*(?:secret-test-key|Giao cho|Ollama|LilyDive|"Đồng hành).*/g), null, 'Secrets, other windows, Agent and LilyDive itself must never be listed');
    assert.equal(await cdp.evaluate(`!!document.querySelector('.lily-dive')`), false, 'The bar must go away with LilyDive');
    await cdp.evaluate(`document.querySelector('#desk-menus details[open] summary')?.click(); void window.diveTest.restore();
      Object.assign(document.getElementById('api-key'), { type: 'password', value: '' })`);

    // Clicking #dock-edit auto-opens the editable Koharu Studio canvas
    await cdp.evaluate(`document.getElementById('dock-edit').click()`);
    const studioRendered = await waitFor(
      () => cdp.evaluate(`(() => {
        const img = document.querySelector('#local-typeset-results .qwen-page img');
        const cmp = document.querySelector('#local-typeset-results button[data-action="page_compare"]');
        const addBtn = document.querySelector('button[data-action="dialogue_add"]');
        const boxesBtn = document.getElementById('canvas-toggle-boxes');
        const frame = document.querySelector('#local-typeset-results .lettering-frame');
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
    await cdp.evaluate(`document.querySelector('button[data-action="dialogue_add"]').click()`);
    await waitFor(
      () => cdp.evaluate(`(() => {
        const guide = document.querySelector('#local-typeset-results .lettering-guide[data-box-index="0"]');
        const outline = document.querySelector('#local-typeset-results .lettering-outline');
        return Boolean(guide || (outline && !outline.hidden));
      })()`),
      'Overlay box marker 0 rendered on canvas',
    );
    const inlineSync = await cdp.evaluate(`(() => {
      const frame = document.querySelector('#local-typeset-results .lettering-frame');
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
        const img = document.querySelector('#local-typeset-results .qwen-page img');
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
      const frame = document.querySelector('#local-typeset-results .lettering-frame');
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
        document.querySelector('#local-typeset-results button[data-action="page_export_png"]').click();
        const menus = [...document.querySelectorAll('#desk-menus details')];
        const fileMenu = menus.find(menu => ['Tệp', 'File'].includes(menu.querySelector('summary')?.textContent));
        const save = [...fileMenu.querySelectorAll('button')].find(button => button.textContent.includes('LZP') && /Lưu|Save/.test(button.textContent));
        const summary = fileMenu.querySelector('summary');
        summary.click();
        if (save.disabled) throw Error('Save LZP is disabled before exporting');
        save.click();
        summary.click();
        if (!save.disabled) throw Error('The already open File menu did not disable exports');
        const exportRoot = document.getElementById('local-typeset-exports');
        if (exportRoot.querySelector('button:not(:disabled)')) throw Error('The footer still offers an export while busy');
        const deadline = Date.now() + 10000;
        while (captured.length < 2 && Date.now() < deadline) {
          await new Promise(r => setTimeout(r, 100));
        }
        if (save.disabled) throw Error('The open File menu did not re-enable exports');
        summary.click();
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

    // Compare the page with its original through real key and mouse input: the divider follows
    // both, the pictures saved hold the two pages unchanged, and Escape and an edit end it.
    const press = async (key, code, held = 0) => {
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code });
      if (held) await new Promise(resolve => setTimeout(resolve, held));
      const during = held && await cdp.evaluate(compareState);
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code });
      await new Promise(resolve => setTimeout(resolve, 100));
      return during;
    };
    const compareState = `(() => {
      const layer = document.querySelector('#local-typeset-results .split-compare-layer');
      const page = document.querySelector('#local-typeset-results .lettering-frame > img').getBoundingClientRect();
      const divider = layer?.querySelector('[role="slider"]');
      return {
        view: document.querySelector('#canvas-view-modes [aria-pressed="true"]').dataset.viewMode,
        shown: Boolean(layer && !layer.hidden), divider: Boolean(divider?.getClientRects().length),
        now: Number(divider?.getAttribute('aria-valuenow')), text: divider?.getAttribute('aria-valuetext'),
        bar: !document.getElementById('canvas-compare-bar').hidden,
        page: [page.left, page.top, page.width, page.height],
      };
    })()`;
    await cdp.evaluate(`document.activeElement?.blur()`);
    const beforeCompare = await cdp.evaluate(compareState);
    await press('4', 'Digit4');
    const opened = await cdp.evaluate(compareState);
    assert.deepEqual(opened, { ...beforeCompare, view: 'split', shown: true, divider: true, now: 50, text: '50% bản gốc', bar: true });
    const [left, top, width, height] = opened.page;
    const mouse = (type, at) => cdp.send('Input.dispatchMouseEvent',
      { type, x: left + width * at, y: top + Math.min(height / 2, 200), button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
    await mouse('mousePressed', 0.2);
    await mouse('mouseMoved', 0.7);
    await mouse('mouseReleased', 0.7);
    assert.equal((await cdp.evaluate(compareState)).now, 70);
    await press('ArrowLeft', 'ArrowLeft');
    assert.equal((await cdp.evaluate(compareState)).now, 69);
    const pictures = await cdp.evaluate(`(async () => {
      const saved = [];
      const blobs = new Map();
      const create = URL.createObjectURL;
      const click = HTMLAnchorElement.prototype.click;
      URL.createObjectURL = blob => { const url = create.call(URL, blob); blobs.set(url, blob); return url; };
      HTMLAnchorElement.prototype.click = function () { saved.push({ name: this.download, blob: blobs.get(this.href) }); };
      const pixels = async source => {
        const image = await createImageBitmap(source);
        const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
        const context = canvas.getContext('2d', { willReadFrequently: true });
        context.drawImage(image, 0, 0);
        return { width: image.width, height: image.height, part: (x, width) => context.getImageData(x, 0, width, image.height).data };
      };
      const differing = (a, b) => { let count = Math.abs(a.length - b.length); for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) count++; return count; };
      try {
        const frame = document.querySelector('#local-typeset-results .lettering-frame');
        const [result, raw] = await Promise.all([':scope > img', '.split-compare-before'].map(name => pixels(frame.querySelector(name))));
        const checks = [];
        for (const layout of ['side', 'split']) {
          const count = saved.length;
          document.querySelector('#canvas-compare-bar [data-compare-save="' + layout + '"]').click();
          const deadline = Date.now() + 10000;
          while (saved.length === count && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
          const { name, blob } = saved[count];
          const picture = await pixels(blob);
          const { width } = raw;
          const cut = Math.round(width * 0.69);
          // The line covers a few pixels on both sides of the cut.
          const clear = 12;
          checks.push({ layout, name, type: blob.type, width: picture.width - (layout === 'side' ? 2 * width : width), height: picture.height - raw.height,
            original: layout === 'side' ? differing(picture.part(0, width), raw.part(0, width)) : differing(picture.part(0, cut - clear), raw.part(0, cut - clear)),
            result: layout === 'side' ? differing(picture.part(picture.width - width, width), result.part(0, width))
              : differing(picture.part(cut + clear, width - cut - clear), result.part(cut + clear, width - cut - clear)) });
        }
        return { checks, sameSize: raw.width === result.width && raw.height === result.height, changed: differing(raw.part(0, raw.width), result.part(0, raw.width)) };
      } finally {
        URL.createObjectURL = create;
        HTMLAnchorElement.prototype.click = click;
      }
    })()`);
    assert.ok(pictures.sameSize && pictures.changed > 0, `The lettered page must differ from the original: ${JSON.stringify(pictures)}`);
    for (const check of pictures.checks) {
      assert.match(check.name, /-compare\.png$/);
      assert.deepEqual([check.type, check.height, check.original, check.result], ['image/png', 0, 0, 0], JSON.stringify(check));
      assert.ok(check.layout === 'side' ? check.width >= 8 : check.width === 0, JSON.stringify(check));
    }
    await press('Escape', 'Escape');
    assert.deepEqual(await cdp.evaluate(compareState), { ...opened, view: 'rendered', shown: false, divider: false, now: 69, text: '69% bản gốc', bar: false });
    // Held, O covers the page with the original and gives it back; the view stays.
    const held = await press('o', 'KeyO', 400);
    assert.deepEqual([held.view, held.shown, held.divider], ['rendered', true, false]);
    assert.equal((await cdp.evaluate(compareState)).shown, false);
    await press('o', 'KeyO');
    assert.equal((await cdp.evaluate(compareState)).view, 'original');
    await press('4', 'Digit4');
    await cdp.evaluate(`(() => {
      const line = document.querySelector('.dialogue-list textarea[lang="vi"]');
      line.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    assert.equal((await cdp.evaluate(compareState)).view, 'rendered');

    const studioEnBtn = await cdp.evaluate(`(() => {
      const dupBtn = document.querySelector('button[data-action="dialogue_duplicate"]');
      dupBtn.click();
      const countAfterDup = document.querySelectorAll('.dialogue-list li').length;
      document.getElementById('ui-lang-toggle').click();
      const text = document.querySelector('#local-typeset-results button[data-action="page_compare"]')?.textContent;
      const cleanupLabels = ['koharu', 'medium'].map(value =>
        document.querySelector('#cleanup-strategy option[value="' + value + '"]')?.textContent.trim());
      document.getElementById('ui-lang-toggle').click();
      return { text, cleanupLabels, countAfterDup };
    })()`);
    assert.equal(studioEnBtn.text, 'View original');
    assert.deepEqual(studioEnBtn.cleanupLabels, ['With NVIDIA', 'Without NVIDIA']);
    assert.equal(studioEnBtn.countAfterDup, 2);

    // Find and replace: Ctrl+F, one step for every line, one undo.
    const translations = () => cdp.evaluate(`[...document.querySelectorAll('.dialogue-list textarea[lang="vi"]')].map(line => line.value)`);
    const beforeReplacing = await translations();
    assert.ok(beforeReplacing.every(line => line.includes('Koharu')), JSON.stringify(beforeReplacing));
    await cdp.evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true, cancelable: true }))`);
    await cdp.evaluate(`(() => {
      for (const [id, value] of [['studio-find-text', 'koharu'], ['studio-find-replacement', 'Lilyzono']]) {
        const input = document.getElementById(id);
        input.value = value;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
    })()`);
    await waitFor(() => cdp.evaluate(`document.querySelectorAll('#studio-find-matches li').length >= 2`), 'matches in both lines');
    await cdp.evaluate(`document.getElementById('studio-find-replace-all').click()`);
    await waitFor(async () => (await translations()).every(line => line.includes('Lilyzono') && !line.includes('Koharu')), 'every line replaced');
    await cdp.evaluate(`document.getElementById('studio-find-undo').click()`);
    await waitFor(async () => JSON.stringify(await translations()) === JSON.stringify(beforeReplacing), 'one undo for the replacement');
    await cdp.evaluate(`document.getElementById('studio-find-open').click()`);

    // Past lines: kept in IndexedDB, then offered for the same original after its translation was changed.
    const type = (lang, value) => cdp.evaluate(`(() => {
      const line = document.querySelector('.dialogue-list textarea[lang="${lang}"]');
      line.value = ${JSON.stringify(value)};
      line.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await type('ja', 'こんにちは');
    await cdp.evaluate(`(() => {
      document.getElementById('studio-memory-open').click();
      const series = document.getElementById('studio-memory-series');
      series.value = 'E2E';
      series.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('studio-memory-keep').click();
    })()`);
    await waitFor(() => cdp.evaluate(`!document.getElementById('studio-memory-delete').hidden`), 'lines kept for a series');
    await type('vi', 'Một câu khác');
    await waitFor(() => cdp.evaluate(`document.querySelectorAll('#studio-memory-offers li').length === 1`), 'the earlier translation offered');
    await cdp.evaluate(`document.querySelector('#studio-memory-offers li button:nth-of-type(2)').click()`);
    await waitFor(async () => JSON.stringify(await translations()) === JSON.stringify(beforeReplacing), 'the earlier translation used');
    await cdp.evaluate(`document.getElementById('studio-memory-open').click()`);

    // Drag a real corner through Chromium input so pointer capture and modifier
    // keys work exactly as they do with a mouse.
    await cdp.evaluate(`(() => {
      const size = document.querySelector('.text-style-bar .size-stepper input[type="number"]');
      size.value = '40';
      size.dispatchEvent(new Event('input', { bubbles: true }));
      const tool = document.querySelector('#canvas-toolrail [data-page-tool="room"]');
      if (tool.getAttribute('aria-pressed') !== 'true') tool.click();
    })()`);
    const frameQuery = `document.querySelector('#local-typeset-results .lettering-frame.editing')`;
    await waitFor(() => cdp.evaluate(`Boolean((${frameQuery})?.querySelector('[data-corner="se"]')?.getClientRects().length)`), 'room corner ready');
    const measureResize = () => cdp.evaluate(`(() => {
      const frame = ${frameQuery};
      const handle = frame.querySelector('[data-corner="se"]').getBoundingClientRect();
      const outline = frame.querySelector('.lettering-outline');
      const box = ['left', 'top', 'width', 'height'].map(key => parseFloat(outline.style[key]));
      const image = frame.querySelector('img').getBoundingClientRect();
      const size = +document.querySelector('.text-style-bar .size-stepper input[type="number"]').value;
      return { box, size, x: handle.left + handle.width / 2, y: handle.top + handle.height / 2,
        dx: image.width * box[2] * 0.25 / 100, dy: image.height * box[3] * 0.1 / 100 };
    })()`);
    // The style bar heads the Dialogue tab and stays in view while the lines scroll.
    const barAt = await cdp.evaluate(`(() => {
      const bar = document.querySelector('#dock-edit-panel .text-style-bar');
      const view = document.querySelector('.inspector-body');
      const spacer = document.createElement('div');
      spacer.style.height = '3000px';
      bar.parentElement.append(spacer);
      const from = bar.getBoundingClientRect().top;
      view.scrollTop = 900;
      const { top, height } = bar.getBoundingClientRect();
      const seen = { first: from >= view.getBoundingClientRect().top, scrolled: view.scrollTop, gap: Math.round(top - view.getBoundingClientRect().top), height };
      spacer.remove();
      view.scrollTop = 0;
      return seen;
    })()`);
    assert.ok(barAt.first && barAt.height > 0 && barAt.scrolled === 900 && barAt.gap === 0, `The style bar stays at the top of the tab (${JSON.stringify(barAt)})`);
    const resizeFrom = async (before, modifiers) => {
      const dragEvent = (type, x, y, button, buttons) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button, buttons, modifiers, clickCount: 1 });
      await dragEvent('mousePressed', before.x, before.y, 'left', 1);
      await dragEvent('mouseMoved', before.x + before.dx, before.y + before.dy, 'left', 1);
      await dragEvent('mouseReleased', before.x + before.dx, before.y + before.dy, 'left', 0);
      await waitFor(async () => (await measureResize()).size > before.size, 'scaled font after corner drop');
      return measureResize();
    };
    const undoResize = () => cdp.evaluate(`(${frameQuery}).dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }))`);
    const beforeResize = await measureResize();
    assert.equal(beforeResize.size, 40);
    const unlocked = await resizeFrom(beforeResize, 0);
    const ratio = state => state.box[2] / state.box[3];
    assert.ok(Math.abs(ratio(unlocked) - ratio(beforeResize)) > 0.01, 'ordinary corner drag changes aspect ratio');
    await undoResize();
    await waitFor(async () => (await measureResize()).size === 40, 'one undo restores the original font size');
    assert.deepEqual((await measureResize()).box, beforeResize.box, 'one undo restores the original box');
    const locked = await resizeFrom(await measureResize(), 8);
    const scaleX = locked.box[2] / beforeResize.box[2];
    const scaleY = locked.box[3] / beforeResize.box[3];
    // CSSOM rounds each of the four percentages before we compare scales.
    assert.ok(Math.abs(scaleX - scaleY) < 2.5e-5 * Math.max(scaleX, scaleY),
      `Shift preserves the original aspect ratio: ${beforeResize.box} → ${locked.box}; scales ${scaleX}, ${scaleY}`);
    assert.deepEqual(locked.box.slice(0, 2), beforeResize.box.slice(0, 2), 'opposite corner remains anchored');
    await undoResize();
    console.log(`✓ Studio corner resize scales text; Shift preserves ratio (scales ${scaleX}, ${scaleY}); one undo restores both.`);

    // 5a. The rail undoes and redoes the same steps as the keys, and a click beside the page clears the selection.
    const railStep = async (name, size) => {
      assert.equal(await cdp.evaluate(`document.getElementById('canvas-${name}').disabled`), false, `${name} is enabled`);
      await cdp.evaluate(`document.getElementById('canvas-${name}').click()`);
      await waitFor(async () => (await measureResize()).size === size, `${name} on the rail`);
    };
    const resized = (await resizeFrom(await measureResize(), 0)).size;
    await railStep('undo', 40);
    await railStep('redo', resized);
    assert.equal(await cdp.evaluate(`document.getElementById('canvas-redo').disabled`), true, 'nothing is left to redo');
    await railStep('undo', 40);
    const selection = () => cdp.evaluate(`(() => {
      const frame = document.querySelector('#local-typeset-results .lettering-frame');
      return { tool: frame.classList.contains('editing'), boxes: frame.classList.contains('show-boxes'),
        outline: !frame.querySelector('.lettering-outline').hidden, bar: !document.querySelector('.text-style-bar').inert };
    })()`);
    const beside = await cdp.evaluate(`(() => {
      const view = document.querySelector('.canvas-surface').getBoundingClientRect();
      const page = document.querySelector('#local-typeset-results .lettering-frame').getBoundingClientRect();
      for (let y = view.top + 20; y < view.bottom - 20; y += 10) for (let x = view.right - 25; x > page.right + 4; x -= 5) {
        if (document.elementFromPoint(x, y)?.closest('.canvas-surface')) return { x, y };
      }
    })()`);
    const pressAt = (type, { x, y }) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
    assert.deepEqual({ ...(await selection()), boxes: true }, { tool: true, boxes: true, outline: true, bar: true });
    await pressAt('mousePressed', beside);
    await pressAt('mouseReleased', beside);
    assert.deepEqual(await selection(), { tool: false, boxes: false, outline: false, bar: false }, 'a click beside the page leaves nothing selected');
    await cdp.evaluate(`document.querySelector('#canvas-toolrail [data-page-tool="room"]').click()`);
    await waitFor(async () => (await selection()).tool, 'box tool after clearing');
    assert.deepEqual(await selection(), { tool: true, boxes: true, outline: false, bar: false }, 'the box tool shows the boxes again');
    await cdp.evaluate(`document.querySelector('.dialogue-list .dialogue-number').click()`);
    await waitFor(async () => (await selection()).bar, 'line selected again');
    console.log('✓ Undo and redo on the rail; a click beside the page clears the selection and the boxes.');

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
      const autoSizeBtn = document.querySelector('.text-style-bar button[data-action="typography_size_auto"]');
      autoSizeBtn.click();
      await settle();
      const sizeAfterAuto = sizeInput.value;
      const presetQuickFont = document.querySelector('.text-style-bar .font-quick-select')?.value || '';

      // Settings has two tabs, the API key and text removal, and nothing else
      document.getElementById('dock-settings').click();
      await settle();
      const visible = id => Boolean(document.getElementById(id)?.getClientRects().length);
      const settingsTabs = [...document.querySelectorAll('#dock-settings-panel [role="tab"]')].map(tab => tab.id);
      document.getElementById('settings-cleanup-tab').click();
      await settle();
      const cleanupSettings = visible('cleanup-strategy') && visible('sfx-mode') && !visible('settings-api-panel');
      // The cleaning mode belongs to Ultra, which is chosen first.
      const speed = () => [document.getElementById('speed-fast').checked, document.getElementById('speed-ultra').checked, strategy.disabled, visible('cleanup-locked'), visible('cleanup-note')];
      const speeds = [speed()];
      for (const id of ['speed-fast', 'speed-ultra']) {
        document.getElementById(id).click();
        await settle();
        speeds.push(speed(), localStorage.getItem('lilyzono.processing.speed'));
      }
      document.getElementById('settings-api-tab').click();
      await settle();
      const keySettings = visible('source-lang') && !visible('cleanup-strategy');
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
          exportDisabled: document.querySelector('#local-typeset-exports button[data-format="lzp"]').disabled,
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
      const frame = document.querySelector('#local-typeset-results .lettering-frame');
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
        const saveProject = document.querySelector('#local-typeset-exports button[data-format="lzp"]');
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
      const contrastBtn = document.querySelector('.text-style-bar button[data-action="typography_contrast"]');
      contrastBtn?.click();
      await new Promise(r => setTimeout(r, 260));
      const fillInputAfterContrast = document.querySelector('.text-style-bar .is-fill input[type="color"]')?.value || '';

      const batchContrastBtn = document.querySelector('.text-style-bar button[data-action="batch_contrast"]');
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
      const paintUndoBtn = document.getElementById('canvas-undo');
      const paintRedoBtn = document.getElementById('canvas-redo');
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

      document.querySelector('.text-style-bar button[data-action="preset_save"]')?.click();
      await settle();
      const customFormInput = document.querySelector('.text-style-bar .custom-preset-form input[type="text"]');
      if (customFormInput) {
        customFormInput.value = 'Boss SFX';
        customFormInput.dispatchEvent(new Event('input', { bubbles: true }));
      }
      document.querySelector('.text-style-bar button[data-action="preset_save_confirm"]')?.click();
      await settle();
      const savedPresetJson = localStorage.getItem('lilyzono.custom.presets') || '';
      const customChip = document.querySelector('.text-style-bar button[data-action="preset_custom"]');
      const customChipCreated = Boolean(customChip && savedPresetJson.includes('Boss SFX'));
      customChip?.click();
      await settle();
      document.querySelector('.text-style-bar button[data-action="preset_delete"]')?.click();
      await settle();
      const customChipDeleted = !document.querySelector('.text-style-bar button[data-action="preset_custom"]');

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
        settingsTabs, cleanupSettings, speeds, keySettings,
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
    assert.deepEqual(koharuStudio.settingsTabs, ['settings-api-tab', 'settings-cleanup-tab']);
    assert.equal(koharuStudio.cleanupSettings, true);
    assert.deepEqual(koharuStudio.speeds, [
      [false, true, false, false, true],
      [true, false, true, true, false], 'fast',
      [false, true, false, false, true], 'ultra',
    ]);
    assert.equal(koharuStudio.keySettings, true);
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
      };
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await frame();
      result.back = panels.filter(shown).length;
      result.editing = document.getElementById('mode-edit-tab').getAttribute('aria-selected');
      return result;
    })()`);
    assert.deepEqual({ ...reading, title: /\S+\s+\/\s+(Trang|Page) \d+/.test(reading.title) }, {
      left: [], title: true, selected: 'true', page: true, fills: true, back: 6, editing: 'true',
    });

    await cdp.evaluate(`document.getElementById('brand-home').click()`);
    assert.ok(await cdp.evaluate(`document.querySelectorAll('#file-list .page-select').length > 0 &&
      document.querySelector('#workspace').getClientRects().length > 0`), 'The logo stays in Studio with the open pages');

    // 6. A font picked from the File menu's entry is offered in the text style bar.
    await cdp.evaluate(`(() => {
      const files = new DataTransfer();
      files.items.add(new File([new Uint8Array([1, 2, 3])], 'Broken.ttf'));
      const input = document.getElementById('font-file');
      input.files = files.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await waitFor(() => cdp.evaluate(`document.querySelector('#status-banner').classList.contains('error') &&
      document.querySelector('#status-banner').textContent.length > 0`), 'A file that is not a font says so');

    // 8. Mobile Viewport (390x844) Zero Horizontal Overflow + Studio UX
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    const mobileOverflow = await cdp.evaluate(`(() => {
      const checks = [{ view: 'studio', scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth }];
      return checks;
    })()`);
    await checkModeSwitch();
    for (const c of mobileOverflow) {
      assert.ok(
        c.scrollWidth <= c.innerWidth + 2,
        `Mobile horizontal overflow in ${c.view}: scrollWidth=${c.scrollWidth} > innerWidth=${c.innerWidth}`,
      );
    }

    // 8c. The canvas fills the window in full screen, on a phone and with the panels of a desktop.
    for (const [width, height] of [[390, 844], [1440, 900]]) {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 761 });
      const studioFs = await cdp.evaluate(`(async () => {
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
      assert.deepEqual([studioFs.width, studioFs.height], [width, height]);
      assert.equal(studioFs.exited, true);
    }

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
    assert.ok(await cdp.evaluate(`!location.hash && document.querySelector('#quick-guide')?.hidden === true`), 'Guide does not reopen on its own');
    await cdp.evaluate(`location.hash = '#guide'`);
    await waitFor(() => cdp.evaluate(`document.querySelector('#quick-guide')?.hidden === false && !location.hash`), 'Explicit guide link opens once without leaving a reload trigger');
    await cdp.evaluate(`document.querySelector('#quick-guide .guide-close').click()`);

    // The narrowest window of the desktop app: each row of buttons is one line and stays clear of the panel.
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 780, height: 560, deviceScaleFactor: 1, mobile: false });
    // What the app answers. Windows refuses the microphone until the test says otherwise.
    const { identifier: appStub } = await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
      window.__lilyzonoAgent = true;
      const realFetch = window.fetch;
      const app = window.appTest = { plan: [], goals: [], refused: true };
      window.fetch = async (url, options) => {
        const { hostname, pathname } = new URL(url, location.href);
        if (hostname === 'lilyzono-engine.localhost') {
          if (pathname === '/status') return Response.json({ engine: 'test', state: { phase: 'ready' }, highres: null, lama: null, speech: true, speechLanguages: true });
          if (pathname === '/speech/languages') return Response.json([['ja', app.japanese ?? null], ['en', true], ['vi', true]]
            .map(([code, ready]) => ({ code, ready: ready === true, bytes: 40_000_000, received: ready === true ? null : ready })));
          if (pathname === '/speech/fetch') return new Promise((resolve, reject) => { app.fetched = ok => {
            app.japanese = ok || null;
            resolve(ok ? Response.json({}) : new Response('offline', { status: 500 }));
          }; });
          if (pathname === '/speech/open') app.opened = new URL(url, location.href).search;
          // Someone speaks while the test has a sentence for them, then says nothing for 'quiet' seconds, or for as many as each check hears.
          if (pathname === '/speech/heard') {
            const { saying } = app;
            if (!saying) return Response.json({ speech: false, quiet: 0 });
            const quiet = saying.quiet.length ? saying.quiet.shift() : saying.quiet;
            if (quiet > 1 || saying.quiet.length === 0) app.saying = undefined;
            app.said = saying.text;
            return Response.json({ speech: true, quiet });
          }
          if (pathname === '/speech/listen') return Response.json({ text: app.said });
          if (pathname.startsWith('/speech/')) return Response.json({});
          return new Response('', { status: 404 });
        }
        if (hostname !== 'lilyzono-agent.localhost') return realFetch(url, options);
        if (pathname === '/connect') {
          const { provider, operation } = JSON.parse(options.body);
          if (provider !== 'chatgpt') return Response.json({ state: 'connected', models: [{ id: 'test', name: 'Test' }], account: null });
          app.connects = [...app.connects ?? [], operation];
          if (operation === 'logout') app.linked = false;
          if (operation === 'login') app.linked = true;
          return Response.json({ state: app.linked ? 'connected' : 'ready', account: app.linked === undefined ? null : 'a@example.org',
            models: operation === 'models' ? [{ id: 'gpt-listed', name: 'GPT Listed' }, { id: 'gpt-small', name: 'GPT Small' }] : [] });
        }
        if (pathname === '/cancel') return Response.json({});
        const { goal, screen } = JSON.parse(options.body);
        app.goals.push(goal);
        app.screen = screen;
        const steps = [app.plan.shift()].flat();
        // Without a step the model goes on thinking.
        if (!steps[0]) return new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason)));
        return steps[0].error ? Response.json(steps[0], { status: 500 }) : Response.json({ plan: { steps }, limits: null });
      };
      // The sound of a silent source, through the app's own recorder.
      navigator.mediaDevices.getUserMedia = async () => {
        if (app.refused) throw new DOMException('denied', 'NotAllowedError');
        const context = new AudioContext(), source = new ConstantSourceNode(context, { offset: 0 }), sink = context.createMediaStreamDestination();
        source.connect(sink); source.start();
        return app.stream = sink.stream;
      };
    })()` });
    await cdp.send('Page.navigate', { url: `${baseUrl}/?shell=desktop#studio-demo` });
    await waitFor(() => cdp.evaluate(`document.documentElement?.dataset.shell === 'desktop' &&
      Boolean(document.querySelector('.app-scope-switch')?.getClientRects().length) &&
      document.querySelectorAll('#file-list .page-select').length === 4`), 'the demo in the desktop layout');
    for (const lang of ['en', 'vi']) {
      const rows = await cdp.evaluate(`(() => {
        const language = document.querySelector('#ui-language');
        language.value = '${lang}';
        language.dispatchEvent(new Event('change', { bubbles: true }));
        const board = document.querySelector('.canvas-toolbar').getBoundingClientRect();
        return ['.canvas-toolbar button', '.canvas-display-bar button'].map(row => {
          const boxes = [...document.querySelectorAll(row)].map(button => button.getBoundingClientRect()).filter(box => box.width);
          return { buttons: boxes.length, inside: boxes.every(box => box.left >= board.left && box.right <= board.right),
            oneLine: boxes.every(box => box.top < boxes[0].bottom && box.bottom > boxes[0].top) };
        });
      })()`);
      for (const row of rows) assert.ok(row.buttons >= 5 && row.inside && row.oneLine, `${lang}: ${JSON.stringify(rows)}`);
      for (const width of [780, 900, 1600]) {
        await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 560, deviceScaleFactor: 1, mobile: false });
        const header = await cdp.evaluate(`(() => {
          const boxes = [...document.querySelectorAll('.header-inner button, .header-inner summary, .header-inner a')].filter(item => item.checkVisibility() && !item.closest('.desk-menu-commands'))
            .map(item => ({ name: item.id || item.textContent.trim(), box: item.getBoundingClientRect() })).filter(({ box }) => box.width).sort((a, b) => a.box.left - b.box.left);
          return { button: boxes.some(({ name }) => name === 'lily-dive-toggle'), wrong: boxes.filter(({ box }, index) =>
            box.left < 0 || box.right > innerWidth || (index > 0 && box.left < boxes[index - 1].box.right - 1)).map(({ name }) => name) };
        })()`);
        assert.deepEqual(header, { button: true, wrong: [] }, `${lang} ${width}`);
      }
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 780, height: 560, deviceScaleFactor: 1, mobile: false });
    }

    // One button turns LilyDive on and off. It asks for a model when it needs one.
    const pressDive = async () => {
      const [x, y] = await cdp.evaluate(`(({ left, top, width, height }) => [left + width / 2, top + height / 2])(document.getElementById('lily-dive-toggle').getBoundingClientRect())`);
      for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
    };
    const diveOn = on => waitFor(() => cdp.evaluate(`!!document.querySelector('.lily-dive') === ${on} && document.getElementById('lily-dive-toggle').ariaPressed === '${on}'`), `LilyDive ${on ? 'on' : 'off'}`);
    const barSays = text => waitFor(() => cdp.evaluate(`document.querySelector('.lily-dive')?.textContent.includes('${text}')`), `the bar says ${text}`);
    await pressDive();
    await diveOn(true);
    // Studio knows what is missing for a language that the translator does not have, and how to change that.
    const translator = await cdp.evaluate(`document.querySelector('#model-picker-list [aria-pressed="true"]').dataset.translator`);
    // Chosen in the open list, as by hand; the closed list has to know it at once.
    await cdp.evaluate(`document.getElementById('model-picker-toggle').click(); document.querySelector('#model-picker-list [data-translator="free"]').click()`);
    await typeOnBar('Dùng JVR 9 Quality');
    await barSays('Đã bấm “JVR 9 Quality”.');
    await typeOnBar('Dùng JVR 9 Quality');
    await barSays('“JVR 9 Quality” đã như vậy rồi.');
    await typeOnBar('Dịch sang tiếng Việt');
    await barSays('“Dịch sang” đang là “Tiếng Việt” rồi.');
    await typeOnBar('Dịch trang này sang tiếng Anh rồi xuất PDF');
    await barSays('JVR 9 Quality không dịch sang “Tiếng Anh”.');
    assert.equal(await cdp.evaluate(`document.getElementById('agent-view-connect').checkVisibility()`), false);
    await typeOnBar('doi sang google dich roi dich sang tieng Anh');
    await barSays('Đã bấm “Google Dịch”. Đã chọn “Tiếng Anh” trong “Dịch sang”.');
    await typeOnBar('Dịch sang tiếng Việt');
    await barSays('Đã chọn “Tiếng Việt” trong “Dịch sang”.');
    await cdp.evaluate(`document.querySelector('#model-picker-list [data-translator="${translator}"]').click()`);
    await typeOnBar('Kể tôi nghe trang này có gì');
    await waitFor(() => cdp.evaluate(`document.getElementById('agent-view-connect').checkVisibility() && document.getElementById('agent-status').textContent.includes('cần một model')`), 'the Agent panel asks for a model');
    await barSays('cần một model');
    await pressDive();
    await diveOn(false);
    await cdp.evaluate(`(() => {
      const provider = document.getElementById('agent-provider');
      provider.value = 'ollama';
      provider.dispatchEvent(new Event('change', { bubbles: true }));
      document.getElementById('agent-connect-primary').click();
    })()`);
    await waitFor(() => cdp.evaluate(`document.getElementById('agent-model').value === 'test'`), 'the model of the test');
    await cdp.evaluate(`document.getElementById('dock-layers').click()`);
    await pressDive();
    await diveOn(true);
    assert.deepEqual(await cdp.evaluate(`[document.querySelector('.lily-dive').dataset.mode, document.activeElement === document.querySelector('.lily-dive input'),
      document.querySelector('.lily-dive p').textContent.startsWith('Bạn muốn làm gì?'), document.getElementById('agent-command').disabled]`), ['idle', true, true, true]);
    // At the top over the canvas, clear of the button that turns it off, whatever the width.
    const orb = () => cdp.evaluate(`(async () => {
      for (let frame = 0; frame < 2; frame++) await new Promise(requestAnimationFrame);
      const box = selector => document.querySelector(selector).getBoundingClientRect();
      const flower = box('.lily-dive-orb'), bar = box('.lily-dive-bar'), button = box('#lily-dive-toggle'), canvas = box('.canvas-board');
      return { x: flower.left + flower.width / 2, y: flower.top + flower.height / 2, off: Math.round(flower.left + flower.width / 2 - canvas.left - canvas.width / 2),
        width: bar.width, inside: bar.left >= 0 && bar.top >= 0 && bar.right <= innerWidth && bar.bottom <= innerHeight, clear: flower.right <= button.left || flower.left >= button.right };
    })()`);
    const resize = width => cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 560, deviceScaleFactor: 1, mobile: false });
    for (const width of [900, 961, 1100, 1240, 1600, 780]) {
      await resize(width);
      const at = await waitFor(async () => { const now = await orb(); return now.inside && now.clear && (width === 780 || Math.abs(now.off) <= 1) && now; }, `the flower at ${width}`);
      assert.ok(at.width <= 380 && at.y < 40, JSON.stringify(at));
    }
    const point = (type, x, y) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
    const pressOrb = async () => { const { x, y } = await orb(); await point('mousePressed', x, y); await point('mouseReleased', x, y); };
    const unfolded = open => waitFor(() => cdp.evaluate(`document.querySelector('.lily-dive-orb').ariaExpanded === '${open}' && document.querySelector('.lily-dive input').checkVisibility() === ${open}`), `the row ${open ? 'unfolded' : 'folded'}`);
    await unfolded(true);
    // Typing works without a microphone, and a failed request leaves LilyDive open.
    await barSays('Không dùng được micro.');
    await cdp.evaluate(`appTest.plan = [{ action: 'finish', text: 'Đã quét' }, { error: 'timeout' }]`);
    await typeOnBar('Tìm thoại trên trang');
    await barSays('Đã quét');
    await typeOnBar('Bỏ chữ gốc');
    await barSays('Đã hết thời gian chờ');
    await diveMode('idle');
    assert.doesNotMatch(await cdp.evaluate(`appTest.screen`), /LilyDive|Agent/);
    await cdp.evaluate(`appTest.refused = false`);
    await clickBar('Bật micro');
    await waitFor(() => cdp.evaluate(`document.querySelector('.lily-dive-hears p')?.textContent.endsWith(' · Đang nghe…')`), 'the microphone is on');
    // Then only the flower and its pill are left. A press unfolds the row and folds it, unless there are words in it.
    await unfolded(false);
    assert.equal(await cdp.evaluate(`document.querySelector('.lily-dive-more').checkVisibility()`), false);
    assert.equal(await cdp.evaluate(`document.activeElement.className`), 'lily-dive-bar', 'the keys are still not for Studio');
    await pressOrb();
    await unfolded(true);
    assert.equal(await cdp.evaluate(`document.activeElement === document.querySelector('.lily-dive input')`), true);
    await cdp.send('Input.insertText', { text: 'dở' });
    await pressOrb();
    await unfolded(true);
    await cdp.evaluate(`document.querySelector('.lily-dive input').value = ''`);
    await pressOrb();
    await unfolded(false);
    // Typing goes on where it was folded away.
    await cdp.evaluate(`document.querySelector('.lily-dive-bar').focus()`);
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', text: 'a', windowsVirtualKeyCode: 65 });
    await unfolded(true);
    assert.equal(await cdp.evaluate(`document.querySelector('.lily-dive input').value`), 'a');
    await cdp.evaluate(`document.querySelector('.lily-dive input').value = ''`);
    await pressOrb();
    await unfolded(false);
    // Dragged, it stays inside the window and does not unfold.
    const { x, y } = await orb();
    await point('mousePressed', x, y);
    await point('mouseMoved', x + 60, y + 150);
    const dragged = await orb();
    assert.ok(Math.abs(dragged.x - x - 60) <= 1 && Math.abs(dragged.y - y - 150) <= 1, JSON.stringify([x, y, dragged]));
    await point('mouseMoved', -50, 900);
    await point('mouseReleased', -50, 900);
    assert.equal((await orb()).inside, true);
    assert.equal(await cdp.evaluate(`document.querySelector('.lily-dive-orb').ariaExpanded`), 'false');
    const corner = await orb();
    // The words show while the user may still go on, and stay while the model thinks.
    await cdp.evaluate(`appTest.saying = { text: 'Căn lại chữ', quiet: 0.3 }`);
    await barSays('“Căn lại chữ”');
    assert.deepEqual(await cdp.evaluate(`[document.querySelector('.lily-dive').dataset.mode, document.querySelector('.lily-dive').dataset.motion, appTest.goals.length]`), ['listening', 'speaking', 2]);
    await cdp.evaluate(`appTest.saying.quiet = 2`);
    await barSays('“Căn lại chữ” · Đang xem màn hình');
    assert.equal(await cdp.evaluate(`document.querySelector('.lily-dive').dataset.motion`), 'busy');
    // A spoken stop counts at once.
    await cdp.evaluate(`appTest.saying = { text: 'Dừng lại.', quiet: [0.3, 0.55] }; appTest.plan = [{ action: 'finish', text: 'Đã dàn' }]`);
    await barSays('Đã dừng. · Đang nghe…');
    await cdp.evaluate(`appTest.saying = { text: 'Căn chữ một lần nữa', quiet: 2 }`);
    await barSays('Đã dàn · Đang nghe…');
    // A spoken name of a tab needs no model.
    await cdp.evaluate(`appTest.saying = { text: 'Mở cấu hình.', quiet: 2 }`);
    await barSays('Đã bấm “Cấu hình”.');
    assert.deepEqual(await cdp.evaluate(`[document.getElementById('dock-settings').ariaSelected, appTest.goals.length]`), ['true', 4]);
    await pressOrb();
    await unfolded(true);
    await clickBar('Tắt micro');
    await barSays('Bật micro');
    // Another language is downloaded once, when the microphone goes on, and is the one heard from then on.
    const speak = code => cdp.evaluate(`(() => { const list = document.querySelector('.lily-dive select');
      const names = [...list.options].map(option => option.textContent);
      list.value = '${code}'; list.dispatchEvent(new Event('change', { bubbles: true })); return names; })()`);
    assert.deepEqual(await speak('ja'), ['Tiếng Việt hoặc Anh', 'Tiếng Anh', 'Tiếng Việt', 'Tiếng Nhật (tải 40 MB)']);
    assert.equal(await cdp.evaluate(`appTest.fetched === undefined`), true, 'nothing is downloaded while the microphone is off');
    await clickBar('Bật micro');
    await barSays('Đang tải tiếng Nhật: 0%');
    await cdp.evaluate(`appTest.japanese = 10_000_000`);
    await barSays('Đang tải tiếng Nhật: 25%');
    await cdp.evaluate(`appTest.fetched(false)`);
    await barSays('Không tải được ngôn ngữ này.');
    await clickBar('Bật micro');
    await barSays('Đang tải tiếng Nhật: 0%');
    await cdp.evaluate(`appTest.fetched(true)`);
    await waitFor(() => cdp.evaluate(`!!document.querySelector('.lily-dive-hears') && appTest.opened === '?only=ja'`), 'the microphone hears Japanese');
    await cdp.evaluate(`document.querySelector('.lily-dive-orb').click()`);
    assert.equal((await speak('')).at(-1), 'Tiếng Nhật');
    await waitFor(() => cdp.evaluate(`!!document.querySelector('.lily-dive-hears') && appTest.opened === ''`), 'the microphone hears Vietnamese and English again');
    await clickBar('Tắt micro');
    await barSays('Bật micro');
    assert.deepEqual(await cdp.evaluate(`[appTest.stream.getTracks()[0].readyState, document.querySelector('.lily-dive').dataset.mode]`), ['ended', 'idle']);
    // Stop breaks off the request, and closes LilyDive when there is none.
    await unfolded(true);
    await typeOnBar('Dịch cho tự nhiên');
    await waitFor(() => cdp.evaluate(`appTest.goals.length === 5`), 'the model is asked');
    await clickBar('Dừng');
    await barSays('Đã dừng.');
    await diveMode('idle');
    await clickBar('Dừng');
    await diveOn(false);
    assert.deepEqual(await cdp.evaluate(`[appTest.goals, [...document.querySelectorAll('.studio-agent-message p')].map(item => item.textContent)]`), [
      ['Tìm thoại trên trang', 'Bỏ chữ gốc', 'Căn lại chữ', 'Căn chữ một lần nữa', 'Dịch cho tự nhiên'],
      ['Tìm thoại trên trang', 'Đã quét', 'Bỏ chữ gốc', 'Đã hết thời gian chờ.', 'Căn lại chữ', 'Đã dừng.', 'Căn chữ một lần nữa', 'Đã dàn', 'Mở cấu hình.', 'Đã bấm “Cấu hình”.', 'Dịch cho tự nhiên', 'Đã dừng.']]);
    // The microphone is on from the start now, and a second press closes everything.
    await pressDive();
    await diveOn(true);
    await barSays('Đang nghe…');
    await unfolded(false);
    const again = await orb();
    assert.ok(Math.abs(again.y - corner.y) <= 1, `it opens where the user left it: ${JSON.stringify([corner, again])}`);
    await pressDive();
    await diveOn(false);
    await waitFor(() => cdp.evaluate(`appTest.stream.getTracks()[0].readyState === 'ended'`), 'the microphone is off');
    // ChatGPT: one press in the list of translators signs in, and Studio translates with it from then on.
    const chatGpt = () => cdp.evaluate(`(() => {
      const shown = id => document.getElementById(id).checkVisibility();
      document.getElementById('dock-settings').click();
      document.getElementById('settings-api-tab').click();
      return { name: document.getElementById('model-picker-name').textContent, tab: document.getElementById('settings-api-tab').textContent,
        key: shown('api-key'), signIn: shown('api-chatgpt-sign-in'), models: [...document.getElementById('api-model').options].map(option => option.value),
        choice: document.querySelector('#model-picker-list [aria-pressed="true"]')?.textContent };
    })()`);
    await cdp.evaluate(`document.getElementById('model-picker-toggle').click(); document.querySelector('#model-picker-list [data-translator="free"]').click()`);
    assert.equal(await cdp.evaluate(`document.querySelector('#model-picker-list button').textContent`), 'Tiếp tục với ChatGPTDùng gói ChatGPT của bạn, không cần key');
    await cdp.evaluate(`document.getElementById('model-picker-toggle').click(); document.querySelector('#model-picker-list [data-sign-in]').click()`);
    await waitFor(() => cdp.evaluate(`document.getElementById('model-picker-name').textContent === 'GPT Listed'`), 'ChatGPT is the translator');
    assert.deepEqual(await cdp.evaluate(`[appTest.connects, document.getElementById('dock-agent').ariaSelected, document.getElementById('agent-connection-state').textContent]`),
      [['login', 'models'], 'true', 'Đã kết nối: a@example.org']);
    assert.deepEqual(await chatGpt(), { name: 'GPT Listed', tab: 'ChatGPT', key: false, signIn: false, models: ['gpt-listed', 'gpt-small'], choice: 'GPT Listed' });
    await cdp.evaluate(`document.getElementById('model-picker-toggle').click(); document.querySelector('#model-picker-list [data-translator="gpt-small"]').click()`);
    assert.equal((await chatGpt()).name, 'GPT Small');
    // Signed out, the translator stays ChatGPT and says how to go on.
    await cdp.evaluate(`document.getElementById('dock-agent').click(); document.getElementById('agent-tab-connect').click(); document.getElementById('agent-connect-logout').click()`);
    await waitFor(() => cdp.evaluate(`document.getElementById('model-picker-name').textContent === 'ChatGPT'`), 'ChatGPT is signed out');
    assert.deepEqual(await chatGpt(), { name: 'ChatGPT', tab: 'ChatGPT', key: false, signIn: true, models: ['gpt-small'], choice: 'Tiếp tục với ChatGPTDùng gói ChatGPT của bạn, không cần key' });
    await cdp.evaluate(`document.getElementById('api-chatgpt-sign-in').click()`);
    await waitFor(() => cdp.evaluate(`document.getElementById('model-picker-name').textContent === 'GPT Small'`), 'the model of before is back');
    // Another provider brings its key back.
    await cdp.evaluate(`(() => { const provider = document.getElementById('api-provider'); provider.value = 'gemini'; provider.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    assert.deepEqual([(await chatGpt()).key, (await chatGpt()).tab], [true, 'API Key']);
    await cdp.evaluate(`document.querySelector('#model-picker-list [data-translator="${translator}"]').click()`);
    await cdp.evaluate(`localStorage.removeItem('lilyzono.agent.choice'); localStorage.removeItem('lilyzono.chatgpt.models')`);
    await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: appStub });
    // Without open pages the browser has nothing to ask before the next page loads.
    await cdp.evaluate(`sessionStorage.clear(); document.getElementById('confirm-clear-pages').click()`);
    await waitFor(() => cdp.evaluate(`!document.querySelector('#file-list .page-select')`), 'the pages closed');

    // The explicit Studio demo is an editable local project, not a screenshot.
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 588, deviceScaleFactor: 1, mobile: false });
    await cdp.send('Page.navigate', { url: `${baseUrl}/?e2e=studio#studio-demo` });
    await waitFor(() => cdp.evaluate(`document.querySelector('#dock-layers')?.getAttribute('aria-selected') === 'true' &&
      !document.querySelector('#local-typeset-results')?.hidden &&
      document.querySelector('#file-list .page-select[aria-current="page"] strong')?.textContent === 'Trang 03' &&
      document.querySelectorAll('#file-list .page-select').length === 4 &&
      document.querySelector('#local-typeset-results .qwen-page:not([hidden]) .lettering-frame img')?.naturalWidth === 1411 &&
      document.querySelector('#local-typeset-results .qwen-page:not([hidden]) .lettering-frame').offsetHeight <= document.querySelector('.canvas-surface').clientHeight &&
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
      const openWindow = window.open;
      let opened;
      window.open = (...args) => { opened = args; return null; };
      help.click();
      [...help.parentElement.querySelectorAll('button')].find(b => b.textContent === 'Tặng sao trên GitHub').click();
      window.open = openWindow;
      if (opened?.join(' ') !== 'https://github.com/lilyzono-world/lilyzono _blank noopener' || help.parentElement.open) {
        throw Error('GitHub menu command opened ' + JSON.stringify(opened));
      }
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
      const hasQueue = dialog.open && order === 'Chap 2,Chap 10' && formats === 'cbz,pdf,png,psd';
      document.querySelector('#studio-batch-close').click();
      return hasQueue && !dialog.open && document.querySelectorAll('#file-list .page-select').length === 4;
    })()`), 'Batch adds local chapters in natural order without replacing the Studio project');
    assert.deepEqual(await cdp.evaluate(`(async () => {
      // Stands in for the app's own reader (desktop/src/library.rs).
      const realFetch = window.fetch, asked = [], opened = [];
      const chapter = (name, pages, translated, added) => ({ name, path: 'Đêm trăng/' + name, pages, translated, added });
      const web = title => ({ title, author: '', cover: null, count: null, open: null, get: null, unsupported: false, path: null });
      let downloads = [];
      const moon = { id: 'a-1', title: 'Gió', original: '風', language: 'ja', authors: ['An'], genres: ['Drama'], status: 'ongoing', year: 2020, chapters: null };
      const answers = {
        '/list': () => ({ folder: 'D:\\\\Truyen', unreadable: 0, series: [
          { name: 'Đêm trăng', cover: null, chapters: [chapter('Chương 10', null, false, 9), chapter('Chương 2', 20, true, 1), chapter('Chương 3', 18, false, 1)] },
          { name: 'Bão', cover: null, chapters: [chapter('Chương 1', 9, false, 5)] },
        ] }),
        '/sources': () => [{ id: 'pepper', name: 'Pepper' }, { id: '1', name: 'Komga', url: 'http://nas:8080/opds' }],
        '/browse': query => query.get('source') === '1' ? { problem: 'login', detail: '' }
          : query.get('open') === 'p2' ? { title: '', next: null, total: null, entries: [{ ...web('Ch 3'), get: 'g3' }, { ...web('Ch 4'), unsupported: true }] }
          : query.get('open') ? { title: '', next: 'p2', total: 3, entries: [{ ...web('Ch 1'), get: 'g1', path: 'Gió/Ch 1' }, { ...web('Ch 2'), get: 'g2' }] }
          : { title: '', next: null, total: null, entries: [{ ...web('Gió'), open: 'gio', count: 3 }] },
        '/download': query => { downloads.push({ id: downloads.length + 1, source: 'pepper', get: query.get('get'), series: query.get('series'), chapter: query.get('chapter'),
          state: 'done', received: 1, total: 1, problem: null, path: 'Gió/' + query.get('chapter') }); return { id: 1 }; },
        '/downloads': () => downloads,
        '/titles': () => ({ titles: [moon] }),
        '/title': () => ({ title: moon, summary: { text: 'Gió là truyện.', url: 'https://vi.wikipedia.org/wiki/Gio' },
          places: [{ kind: 'read', language: 'ja', site: 'shonenjumpplus.com', url: 'https://shonenjumpplus.com/1' },
            { kind: 'volumes', language: 'ja', site: 'bookwalker.jp', url: 'https://bookwalker.jp/1' }],
          chapters: [['2', 'en'], ['2', 'vi'], ['1', 'vi'], ['3', 'ko']].map(([number, language]) => ({ number, title: 'T', language, site: 'mangaplus', url: 'https://mangaplus.shueisha.co.jp/' + number + language })) }),
      };
      window.fetch = async (address, options) => {
        const url = new URL(address, location.href);
        if (url.host === 'lilyzono-windows.localhost') {
          if (url.pathname === '/next') return new Promise(() => {});
          opened.push([...url.searchParams.values()].join(' '));
          return Response.json({});
        }
        if (url.host !== 'lilyzono-library.localhost') return realFetch(address, options);
        asked.push(url.pathname);
        return Response.json(answers[url.pathname]?.(url.searchParams) ?? null);
      };
      const settle = () => new Promise(resolve => setTimeout(resolve, 80));
      const one = selector => document.querySelector(selector);
      const names = selector => [...document.querySelectorAll(selector)].map(element => element.textContent).join();
      const search = words => { one('#studio-library-search').value = words; one('#studio-library-search').dispatchEvent(new Event('input')); };
      const choose = (selector, value) => { one(selector).value = value; one(selector).dispatchEvent(new Event('change')); };
      const pages = document.querySelectorAll('#file-list .page-select').length;
      try {
        one('#mode-library-tab').click();
        await settle();
        const tab = [one('#mode-library-tab').ariaSelected, one('#library').checkVisibility(), one('#workspace').checkVisibility()].join();
        const shelf = names('.studio-library-series strong');
        choose('#studio-library-sort', 'new');
        const newest = names('.studio-library-series strong');
        choose('#studio-library-filter', 'done');
        const done = names('.studio-library-series strong');
        choose('#studio-library-sort', 'name');
        choose('#studio-library-filter', 'all');
        search('dem chuong 3');
        const found = names('.studio-library-series strong');
        one('.studio-library-series').click();
        const chapters = names('#studio-library-chapters label span');
        search('');
        const all = names('#studio-library-chapters label span');
        const buttons = names('#studio-library-chapters li:first-child .btn');
        one('#studio-library-pick').click();
        const picked = one('#studio-library-batch').textContent;
        document.querySelectorAll('.studio-library-mark')[1].click();
        await settle();
        const marks = [...document.querySelectorAll('.studio-library-mark')].map(mark => mark.textContent).join();
        one('#studio-library-batch').click();
        const queued = names('#studio-batch-queue strong');
        const swapped = one('#studio-batch-dialog').open;
        window.confirm = () => true;
        one('#studio-batch-clear').click();
        one('#studio-batch-close').click();

        one('#studio-library-back').click();
        search('gio');
        one('#studio-library-find-online').click();
        await settle();
        const online = names('#studio-library-web h3, #studio-library-web section > p, #studio-library-web :is(strong, .studio-library-series small)');
        one('.studio-library-title').click();
        await settle();
        const about = names('#studio-library-web > p, #studio-library-web h3, #studio-library-web li span');
        const links = [...document.querySelectorAll('#studio-library-web a.btn')].map(link => link.target + ' ' + link.href).join();
        const quiet = one('.studio-library-foot').checkVisibility();
        const translated = names('#studio-library-web li button');
        one('#studio-library-read').click();
        await settle();
        choose('#studio-library-language', 'ko');
        one('#studio-library-web li button').click();
        await settle();
        one('#studio-library-back').click();
        one('#studio-library-web .studio-library-series').click();
        await settle();
        const rows = names('#studio-library-web li span, #studio-library-web li .btn');
        const count = one('#studio-library-note').textContent;
        one('#studio-library-pick').click();
        const missing = one('#studio-library-batch').textContent;
        one('#studio-library-batch').click();
        await settle();
        const sent = downloads.map(item => item.series + '/' + item.chapter).join();
        const after = names('#studio-library-web li .btn:nth-child(3)');
        one('#mode-edit-tab').click();
        const kept = one('#workspace').checkVisibility() && document.querySelectorAll('#file-list .page-select').length === pages;
        return { tab, shelf, newest, done, found, chapters, all, buttons, picked, marks, queued, swapped, online, rows, count, missing, sent, after, kept, about, links, quiet, translated, opened,
          asked: [...new Set(asked)].join() };
      } finally { window.fetch = realFetch; }
    })()`), {
      tab: 'true,true,false', shelf: 'Bão,Đêm trăng', newest: 'Đêm trăng,Bão', done: 'Đêm trăng', found: 'Đêm trăng', chapters: 'Chương 3',
      all: 'Chương 2,Chương 3,Chương 10', buttons: 'Đọc,Chỉnh sửa',
      picked: 'Đưa 2 chương vào Theo lô', marks: 'Đã dịch,Đã dịch,Chưa dịch', queued: 'Chap 2,Chap 10,Đêm trăng Chương 3,Đêm trăng Chương 10', swapped: true,
      online: 'Giới thiệu truyện,Gió,Pepper,Gió,3 chương,Komga,Máy chủ đòi đăng nhập, hoặc tên và mật khẩu chưa đúng.',
      rows: 'Ch 1,Đọc,Đã có trong tủ,Chỉnh sửa,Ch 2,Đọc,Tải về,Chỉnh sửa,Ch 3,Đọc,Tải về,Chỉnh sửa,Ch 4', count: '3 chương', missing: 'Tải 2 chương',
      sent: 'Gió/Ch 2,Gió/Ch 3', after: 'Đã có trong tủ,Đã có trong tủ,Đã có trong tủ', kept: true,
      about: '風 · An · Drama · 2020 · Đang ra,Gió là truyện. Wikipedia, CC BY-SA 4.0,Trang có chương để đọc,Trang không có chương: bookwalker.jp (Mua tập),2 chương trên trang chính thức,Chương 2: T,Chương 1: T,'
        + 'Link từ MangaDex và AniList, chỉ hiện trang chính thức. Có chương phải trả phí hoặc không mở được ở một số nước.',
      links: '_blank https://shonenjumpplus.com/1,_blank https://www.google.com/search?q=Gi%C3%B3+chapter,_blank https://www.google.com/search?q=%E9%A2%A8,_blank https://mangaplus.shueisha.co.jp/2vi,_blank https://mangaplus.shueisha.co.jp/1vi', quiet: false,
      // The dialogue is already Vietnamese in those chapters; the original and the Korean one are translated.
      translated: '', opened: ['https://shonenjumpplus.com/1 ja vi', 'https://mangaplus.shueisha.co.jp/3ko ko vi'],
      asked: '/list,/mark,/titles,/sources,/browse,/title,/download,/downloads',
    }, 'The bookshelf tab finds chapters, puts them in the Batch queue, and lists and downloads those of the web');
    await cdp.evaluate(`document.querySelector('#studio-quality-open').click(); document.querySelector('#studio-quality-scan').click()`);
    await waitFor(() => cdp.evaluate(`!document.querySelector('#studio-quality-panel')?.hidden &&
      document.querySelector('#studio-quality-panel .studio-quality-hint:nth-of-type(1)') &&
      document.querySelector('#studio-quality-panel').textContent.includes('4 trang')`), 'Studio quality review scans all pages, not just the current one');

    assert.ok(await cdp.evaluate(`(() => {
      const card = document.querySelector('#quick-guide');
      if (!card.hidden) return false;
      const help = [...document.querySelectorAll('#desk-menus details')].at(-1);
      help.querySelector('summary').click();
      [...help.querySelectorAll('button')].find(button => button.textContent === 'Hướng dẫn')?.click();
      return !card.hidden && document.querySelectorAll('#file-list .page-select').length === 4;
    })()`), 'Studio Help opens the guide without touching the active project');
    // The app answers at this address; here its two answers are played back.
    await cdp.evaluate(`(() => {
      const real = window.fetch;
      window.updateAnswers = [Response.json({ current: '0.1.0', latest: '0.1.0', newer: false }), new Response('no network', { status: 502 })];
      window.fetch = (url, options) => String(url) === 'https://lilyzono-update.localhost/check' ? Promise.resolve(window.updateAnswers.shift()) : real(url, options);
    })()`);
    for (const answer of ['Bạn đang dùng bản mới nhất (v0.1.0).', 'Không kiểm tra được bản mới: no network']) {
      await cdp.evaluate(`(() => {
        const help = [...document.querySelectorAll('#desk-menus details')].at(-1);
        help.querySelector('summary').click();
        [...help.querySelectorAll('button')].find(button => button.textContent === 'Kiểm tra cập nhật').click();
      })()`);
      await waitFor(() => cdp.evaluate(`!document.querySelector('#lilyzono-toast').hidden && document.querySelector('#lilyzono-toast').textContent === ${JSON.stringify(answer)}`), answer);
    }
    await require('./onboarding.browser.cts').practiceBesideProject(cdp, 4);

    // The same sample for someone who reads English, in a tab of its own: nothing
    // Vietnamese is left in its names or dialogue.
    await cdp.evaluate(`localStorage.setItem('lilyzono.ui.lang', 'en')`);
    const tab = await (await fetch(`http://127.0.0.1:${debugPort}/json/new?${encodeURIComponent(`${baseUrl}/?e2e=studio-en#studio-demo`)}`, { method: 'PUT' })).json();
    const english = new CdpClient(tab.webSocketDebuggerUrl);
    await english.connect();
    try {
      await waitFor(() => english.evaluate(`document.documentElement?.lang === 'en' &&
        document.querySelector('#file-list .page-select[aria-current="page"] strong')?.textContent === 'Page 03' &&
        document.querySelectorAll('.studio-layers-tree [data-layer-key]').length === 12`), 'English sample open at page 3');
      const sample = await english.evaluate(`(() => {
        const layers = document.querySelector('.studio-layers-tree').textContent;
        document.querySelector('.studio-layers-tree [data-layer-key="text-0"]').click();
        return { layers, title: document.querySelector('#desk-document-title').textContent.replace(/\\s+/g, ' ').trim(),
          translation: document.querySelector('#dock-edit-panel textarea[lang="en"]')?.value };
      })()`);
      assert.equal(sample.title, 'The last train / Page 03');
      assert.equal(sample.translation, 'Last train.\nStill time.');
      assert.doesNotMatch(sample.layers, /[ăâđêôơưàảãáạằẳẵắặầẩẫấậèẻẽéẹềểễếệìỉĩíịòỏõóọồổỗốộờởỡớợùủũúụừửữứựỳỷỹýỵ]/iu);
    } finally {
      english.close();
    }
    assertLocalRequests();
    assert.deepEqual(downloadAttempts, [], 'Tests must inspect exports in memory, never start actual file downloads');
    assert.deepEqual(runtimeErrors, [], `Unexpected Runtime exceptions: ${runtimeErrors.join(' | ')}`);
    assert.deepEqual(cspErrors, [], `Unexpected CSP violations: ${cspErrors.join(' | ')}`);
    assert.deepEqual(sameOriginErrors, [], `Unexpected same-origin console errors: ${sameOriginErrors.join(' | ')}`);
    console.log('✓ Real Chromium E2E smoke test passed: crossOriginIsolated=true, SW precache, Layer/UI EN↔VI, WASM typeset + PNG/LZP export, 390px mobile layout (0 errors).');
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
