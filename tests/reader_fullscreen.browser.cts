const { assert, waitFor } = require('./helpers/browser-support.cts');

// npm run test:e2e-browser -- --reader-fullscreen
// Only synthetic local files. No external tab, model, or OS fullscreen permission needed.
module.exports = async function testReaderFullscreen(cdp) {
  const resize = (width, height) => cdp.send('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: 1, mobile: width < 760,
  });
  await resize(1440, 900);
  await cdp.evaluate(`(async () => {
    document.getElementById('home-tab-local').click();
    const files = new DataTransfer();
    for (const width of [1440, 420, 1440]) {
      const canvas = new OffscreenCanvas(width, 600);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#0d0d0d';
      ctx.fillRect(0, 0, width, 600);
      ctx.fillStyle = '#fff';
      ctx.fillRect((width - 420) / 2, 0, 420, 600);
      ctx.strokeRect((width - 360) / 2, 24, 360, 552);
      if (!files.items.length) {
        // Viewer chrome on all four sides of the first page, including arrows.
        ctx.fillRect(0, 0, width, 24);
        ctx.fillRect(0, 552, width, 48);
        for (const x of [110, width - 110]) ctx.fillRect(x, 280, 12, 32);
        // A black panel touches the dark viewer for most of the left edge.
        ctx.fillStyle = '#000';
        ctx.fillRect((width - 420) / 2, 24, 68, 370);
        ctx.fillStyle = '#2c2c2c';
        ctx.fillRect(0, 552, width, 48);
        ctx.fillStyle = '#aaa';
        ctx.fillRect(20, 566, width - 60, 18);
      }
      files.items.add(new File([await canvas.convertToBlob()], 'p' + files.items.length + '.png', { type: 'image/png' }));
    }
    const input = document.getElementById('reader-file-input');
    input.files = files.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await waitFor(() => cdp.evaluate(`!document.querySelector('#raw-read').disabled`), 'chapter ready');
  await cdp.evaluate(`document.querySelector('#raw-read').click()`);
  await waitFor(() => cdp.evaluate(`document.querySelectorAll('.chapter-page-view > img').length === 3 &&
    [...document.querySelectorAll('.chapter-page-view > img')].every(img => img.naturalWidth)`), 'three page dimensions');
  try {
    await waitFor(() => cdp.evaluate(`document.querySelector('.chapter-page-view')?.dataset.cropped === 'true'`), 'normal view cropped');
  } catch (error) {
    console.error('Reader crop state', await cdp.evaluate(`({
      layout: document.querySelector('#chapter-reader-pages').dataset.layout,
      selected: document.querySelector('#chapter-reader-jump').value,
      crop: document.querySelector('#chapter-reader-crop').getAttribute('aria-pressed'),
      pages: [...document.querySelectorAll('.chapter-page-view > img')].map(img => [img.naturalWidth, img.naturalHeight,
        img.complete, img.closest('figure').hidden, img.parentElement.dataset.cropped, img.parentElement.style.cssText])
    })`));
    throw error;
  }
  assert.ok(await cdp.evaluate(`(async () => {
    const view = document.querySelector('.chapter-page-view');
    const crop = document.querySelector('#chapter-reader-crop');
    const src = view.querySelector('img').src;
    crop.click();
    await new Promise(resolve => requestAnimationFrame(resolve));
    const restored = !view.dataset.cropped && crop.getAttribute('aria-pressed') === 'false';
    crop.click();
    await new Promise(resolve => requestAnimationFrame(resolve));
    return restored && view.dataset.cropped === 'true' && view.querySelector('img').src === src;
  })()`), 'crop can be undone without replacing the source');
  await cdp.evaluate(`document.getElementById('chapter-reader-advanced-toggle').click()`);
  await cdp.evaluate(`document.getElementById('reader-preset-fonts').open = true`);
  await waitFor(() => cdp.evaluate(`document.querySelector('#reader-preset-fonts [role="status"]').textContent.includes('000 WildWords2 TB')`), 'Studio font profile loaded in Reader');
  const fonts = await cdp.evaluate(`(() => {
    const panel = document.getElementById('reader-preset-fonts');
    const text = panel.querySelector('[role="status"]').textContent;
    panel.open = false;
    return text;
  })()`);
  for (const family of ['000 AnimeAce3 [TeddyBear]', '00 CE Scriptorama Markdown JF', 'MTO augie']) assert.ok(fonts.includes(family), fonts);
  console.log('✓ Reader uses Studio role fonts:', fonts);
  assert.ok(await cdp.evaluate(`['chapter-reader-extras','chapter-series-memory','reader-save-original',
    'reader-review','reader-enhance-open'].every(key => document.getElementById(key)?.getClientRects().length)`), 'advanced tools reachable');
  await cdp.evaluate(`document.getElementById('reader-enhance-open').click()`);
  const ready = `document.querySelector('#reader-enhance-dialog[open] [data-ga-button="enhance_run"]:enabled') != null`;
  await waitFor(() => cdp.evaluate(ready), 'local recovery is ready');
  for (const scale of [2, 4]) {
    await cdp.evaluate(`(() => {
      const el = document.querySelector('#reader-enhance-dialog select');
      el.value = '${scale}';
      el.dispatchEvent(new Event('change', { bubbles: true }));
      document.querySelector('[data-ga-button="enhance_run"]').click();
    })()`);
    await waitFor(() => cdp.evaluate(`document.querySelector('[data-ga-button="enhance_copy"]:enabled') != null &&
      document.querySelectorAll('#reader-enhance-dialog img')[1].naturalWidth === ${1440 * scale}`), 'on-device ' + scale + 'x PNG');
    assert.equal(await cdp.evaluate(`document.querySelectorAll('#reader-enhance-dialog img')[1].naturalHeight`), 600 * scale);
  }
  await cdp.evaluate(`document.querySelector('[data-ga-button="enhance_close"]').click()`);
  assert.equal(await cdp.evaluate(`document.querySelector('.chapter-page-view > img').naturalWidth`), 1440);
  console.log('✓ Advanced Reader: embedded 2× and 4× recovery preserves the original');
  const models = await cdp.evaluate(`(() => {
    const el = id => document.getElementById(id);
    const model = el('chapter-reader-provider');
    const api = el('chapter-reader-api-model');
    const original = model.value;
    const change = (control, value) => {
      control.value = value;
      control.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const imageModel = el('chapter-reader-cleanup-strategy');
    const initialStudio = el('cleanup-strategy').value;
    change(imageModel, 'koharu');
    const cleanup = [imageModel.selectedOptions[0]?.textContent, el('scan-cleanup-strategy').value,
      el('raw-cleanup-strategy').value, el('cleanup-strategy').value === initialStudio,
      !!imageModel.getClientRects().length, model.value === original];
    const results = ['free', 'index-translate-9b', 'hy-mt3-vi', 'hy-mt3', 'jvr', 'api'].map(value => {
      change(model, value);
      const mode = el('raw-translation-provider').value;
      return [model.value, mode, mode === 'local' ? el('local-model').value : '', Boolean(api.getClientRects().length)];
    });
    const choice = Array.from(api.options).find(option => option.value !== api.value);
    if (choice) change(api, choice.value);
    const synced = !!choice && el('api-model').value === choice.value && el('reader-api-model').value === choice.value;
    change(model, original);
    return { results, synced, cleanup, selected: imageModel.value, busy: el('chapter-reader').dataset.translationBusy,
      translated: el('chapter-reader').dataset.translationState, standard: !!el('chapter-reader-bar').getClientRects().length };
  })()`);
  assert.deepEqual(models.results, [
    ['free', 'free', '', false], ['index-translate-9b', 'local', 'index-translate-9b', false],
    ['hy-mt3-vi', 'local', 'hy-mt3-vi', false], ['hy-mt3', 'local', 'hy-mt3', false],
    ['jvr', 'jvr', '', false], ['api', 'api', '', true],
  ]);
  assert.deepEqual(models.cleanup, ['Lilyzono x NVIDIA', 'koharu', 'koharu', true, true, true]);
  assert.equal(models.selected, 'koharu');
  assert.ok(models.synced && models.standard);
  assert.equal(models.busy, 'false');
  assert.equal(models.translated, 'none');
  console.log('✓ Reader model picker: local, Google, JVR and API settings synced without processing');
  await cdp.evaluate(`(() => {
    Object.defineProperty(document.documentElement, 'requestFullscreen', { value: undefined, configurable: true });
    document.querySelector('#chapter-reader-fullscreen').click();
  })()`);
  const measure = () => cdp.evaluate(`(async () => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const list = document.querySelector('#chapter-reader-pages');
    const img = list.querySelector('.chapter-page:not([hidden]) .chapter-page-view > img');
    const rect = img.getBoundingClientRect();
    const view = img.parentElement.getBoundingClientRect();
    return { index: img.closest('figure').dataset.pageIndex, layout: list.dataset.layout,
      windowWidth: view.width, windowHeight: view.height, width: rect.width, height: rect.height,
      dx: view.left + view.width / 2 - innerWidth / 2, dy: view.top + view.height / 2 - innerHeight / 2,
      toolbar: Boolean(document.querySelector('.chapter-reader-heading').getClientRects().length) };
  })()`);
  const check = (info, index, toolbar = false) => {
    console.log(info);
    assert.equal(info.layout, 'horizontal-rtl');
    assert.equal(info.index, String(index));
    assert.equal(info.toolbar, toolbar);
    assert.ok(Math.abs(info.dx) < 1 && Math.abs(info.dy) < 1, 'centered');
    assert.ok(Math.abs(info.width / info.height - (index === 1 ? .7 : 2.4)) < .01, 'original ratio');
    assert.ok(info.windowWidth >= info.height * .7 - 1 && info.windowWidth <= info.height * .85, 'full page, no large gutters');
  };
  const wide = await measure();
  check(wide, 0);
  assert.ok(Math.abs(wide.windowHeight - 900) < 1 && Math.abs(wide.height * 528 / 600 - 900) < 1, 'no header or footer');
  await cdp.evaluate(`document.querySelector('#chapter-reader-pages').dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: innerWidth / 2 }))`);
  check(await measure(), 0, true);
  await cdp.evaluate(`document.querySelector('#chapter-reader-next').click()`);
  const portrait = await measure();
  check(portrait, 1);
  assert.ok(Math.abs(portrait.height - 900) < 1);
  await resize(390, 844);
  const mobile = await measure();
  check(mobile, 1);
  assert.ok(Math.abs(mobile.width - 390) < 1);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  const tap = async x => {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: 420 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  await tap(28); check(await measure(), 0);
  await tap(362); check(await measure(), 1);
  await tap(362); check(await measure(), 2);
  await tap(195); check(await measure(), 2, true);
  await cdp.evaluate(`document.querySelector('#reader-next-left').click()`);
  await tap(362); check(await measure(), 1);
  await tap(28); check(await measure(), 2);
  await cdp.evaluate(`document.querySelector('#reader-next-right').click()`);
  await tap(28); check(await measure(), 1);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
  console.log('✓ Touch edges match the next-page key in both directions, including consecutive taps; center toggles tools');
  await cdp.evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', {key:'ArrowRight'}))`);
  const narrowScan = await measure();
  check(narrowScan, 2);
  assert.ok(Math.abs(narrowScan.windowWidth - 390) < 1);
  assert.ok(await cdp.evaluate(`!!document.getElementById('chapter-reader-end').getClientRects().length`), 'end notice visible in fullscreen');
  await cdp.evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape'}))`);
  assert.ok(await cdp.evaluate(`!document.querySelector('#chapter-reader').hidden &&
    !document.querySelector('#reader-view').classList.contains('is-immersive') &&
    document.querySelector('#chapter-reader-jump').value === '2'`));
  console.log('✓ Fullscreen reader: scan and portrait fit, toolbar overlay, mobile resize, navigation and exit');

  // Reopen the synthetic chapter with scan metadata in this test profile only.
  await resize(1440, 900);
  const move = (x, y) => cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await move(700, 600);
  await cdp.evaluate(`(async () => {
    document.querySelector('#chapter-reader-back').click();
    await new Promise((resolve, reject) => {
      const open = indexedDB.open('lilyzono-reading');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction('chapters', 'readwrite');
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onabort = () => reject(tx.error);
        const store = tx.objectStore('chapters');
        const records = store.getAll();
        records.onsuccess = () => {
          const record = records.result.find(item => item.total === 3);
          if (!record) return reject(new Error('Missing synthetic reader chapter'));
          store.put({ ...record, scanned: true });
        };
      };
    });
    document.querySelector('#raw-read').click();
  })()`);
  const controlsVisible = () => cdp.evaluate(`!!document.querySelector('#chapter-reader-bar').getClientRects().length`);
  await waitFor(() => cdp.evaluate(`!!document.querySelector('#chapter-reader[data-scan-reader] #chapter-reader-edge')?.getClientRects().length`), 'scan reveal edge');
  assert.equal(await controlsVisible(), false);
  await move(700, 6);
  await waitFor(controlsVisible, 'scan hover reveals the toolbar');
  assert.ok(await cdp.evaluate(`document.querySelector('#chapter-reader-cleanup-strategy').value === 'koharu' &&
    !!document.querySelector('#chapter-reader-cleanup-strategy').getClientRects().length`));
  await move(700, 600);
  await waitFor(async () => !await controlsVisible(), 'leaving hides the scan toolbar');
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', windowsVirtualKeyCode: 9 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', windowsVirtualKeyCode: 9 });
  assert.ok(await controlsVisible());
  assert.equal(await cdp.evaluate(`document.activeElement.id`), 'chapter-reader-back');
  console.log('✓ Scanned reader toolbar: starts hidden, reveals at top, hides on leave and supports keyboard');
  await waitFor(() => cdp.evaluate(`!document.querySelector('#chapter-reader-rename').disabled`), 'ready to rename scan');
  assert.ok(await cdp.evaluate(`(() => {
    document.querySelector('#chapter-reader-rename').click();
    const form = document.getElementById('scan-rename-form');
    const open = form.closest('dialog').open;
    document.querySelector('#scan-rename-name').value = '  Tập 2 / Ảnh HD  ';
    form.requestSubmit();
    return open;
  })()`));
  await waitFor(() => cdp.evaluate(`!document.querySelector('#scan-rename-dialog').open &&
    document.querySelector('#chapter-reader-heading').textContent === 'Tập 2 / Ảnh HD'`), 'renamed scan');
  await cdp.evaluate(`document.querySelector('#chapter-reader-back').click()`);
  await waitFor(() => cdp.evaluate(`document.querySelector('#raw-history-list .reader-history-rename')?.getAttribute('aria-label')?.includes('Tập 2 / Ảnh HD')`), 'saved name in history');
  console.log('✓ Scan name updated in the open reader and stored history');
  await cdp.evaluate(`document.getElementById('home-tab-library').click()`);
  await waitFor(() => cdp.evaluate(`!!document.querySelector('#personal-library [data-ga-button="personal_edit"]')?.getClientRects().length`), 'personal scan in library');
  await cdp.evaluate(`(() => {
    document.querySelector('[data-ga-button="personal_edit"]').click();
    document.getElementById('personal-edit-series').value = 'Hoa nắng';
    document.getElementById('personal-edit-number').value = '9';
    document.querySelector('[data-ga-button="personal_save"]').click();
    document.querySelector('[data-ga-button="personal_favorite"]').click();
    document.querySelector('[data-ga-button="personal_queue"]').click();
  })()`);
  await waitFor(() => cdp.evaluate(`document.querySelector('#reader-queue ol li') && document.querySelector('#personal-library [data-ga-button="personal_favorite"]').getAttribute('aria-pressed') === 'true'`), 'queued and favorited');
  assert.ok(await cdp.evaluate(`document.querySelector('#chapter-reader').hidden && document.querySelector('#personal-library').textContent.includes('Hoa nắng')`));
  await cdp.evaluate(`(() => {
    const el = document.getElementById('scan-series');
    el.value = 'Hoa nắng'; el.dispatchEvent(new Event('input'));
  })()`);
  assert.equal(await cdp.evaluate(`document.getElementById('scan-chapter-number').value`), '10');
  console.log('✓ Personal library: grouping, next chapter suggestion, favorite and queue without execution');
  // Keep the latest chapter in the continue banner in sync with local Library history.
  await cdp.evaluate(`(async () => {
    await new Promise((resolve, reject) => {
      const open = indexedDB.open('lilyzono-reading');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction('chapters', 'readwrite');
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onabort = () => reject(tx.error);
        const now = Date.now();
        for (const chapter of ['1', '2']) {
          const manga = 'local:resume-test';
          tx.objectStore('chapters').put({ id: JSON.stringify([manga, chapter]), manga, chapter,
            title: 'Resume test ' + chapter, position: 0, total: 4, time: now + Number(chapter) });
        }
      };
    });
    document.getElementById('dock-raw').click();
    document.getElementById('home-tab-library').click();
  })()`);
  const removeSelector = '#raw-history-list .reader-history-remove[aria-label*="Resume test 2"]';
  await waitFor(() => cdp.evaluate(`!!document.querySelector('${removeSelector}')?.getClientRects().length &&
    !document.querySelector('#reader-continue-bar').hidden && document.querySelector('#reader-continue-title').textContent.includes('Resume test 2')`),
    'Newest chapter appears in the Library and continue banner');
  await cdp.evaluate(`document.querySelector('${removeSelector}').click()`);
  await waitFor(() => cdp.evaluate(`!document.querySelector('${removeSelector}') &&
    !document.querySelector('#raw-history-list').textContent.includes('Resume test 2') &&
    document.querySelector('#raw-history-list').textContent.includes('Resume test 1') &&
    document.querySelector('#reader-continue-title').textContent.includes('Resume test 1') &&
    document.getElementById('chapter-reader').hidden`), 'Removing one chapter keeps its neighbor and updates the banner');
  console.log('✓ Continue reading: remove the latest saved chapter without opening the reader');
  await cdp.evaluate(`document.getElementById('home-tab-local').click()`);
  await cdp.evaluate(`location.hash = '#scan'`);
  await waitFor(() => cdp.evaluate(`!!document.querySelector('#chapter-scan[open] #scan-zoom')?.getClientRects().length`), 'HD scroll preset');
  const profile = await cdp.evaluate(`(() => {
    const el = id => document.getElementById('scan-' + id);
    el('profiles').open = true;
    el('profile').value = 'Test fixture';
    el('zoom').click();
    el('profile-save').click();
    el('mode').value = 'page';
    el('hd').checked = false;
    el('profile-load').click();
    const controls = [el('mode').value, el('hd').checked, !!el('share').getClientRects().length,
      el('preview-img').hidden, el('profile-list').options.length];
    el('profile-delete').click();
    el('close').click();
    return controls;
  })()`);
  assert.deepEqual(profile, ['scroll', true, true, true, 1]);
  assert.ok(await cdp.evaluate(`!document.getElementById('chapter-scan').open`));
  console.log('✓ Scan: HD scroll and site profile work before sharing a tab');

  await resize(360, 780);
  await waitFor(() => cdp.evaluate(`location.hash !== '#scan'`), 'scan route closed');
  await cdp.evaluate(`(() => {
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {} });
    document.querySelector('.scan-launch').click();
  })()`);
  await waitFor(() => cdp.evaluate(`document.getElementById('chapter-scan').open`), 'phone scan');
  const controls = await cdp.evaluate(`(() => {
    const visible = id => Boolean(document.getElementById(id).getClientRects().length);
    const nav = document.querySelector('.reader-local-heading');
    return [!!document.querySelector('.scan-mobile-label').getClientRects().length,
      visible('scan-phone'), visible('scan-pick-images'), visible('scan-share'), visible('scan-zoom'),
      nav.scrollWidth <= nav.clientWidth + 1];
  })()`);
  assert.deepEqual(controls, [true, true, true, false, false, true]);
  await cdp.evaluate(`(async () => {
    const transfer = new DataTransfer();
    for (const type of ['image/png', 'image/webp']) {
      const img = new OffscreenCanvas(540, 1080), ctx = img.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 540, 1080); ctx.strokeRect(32, 35, 480, 960);
      transfer.items.add(new File([await img.convertToBlob({type})], 'tab.' + type.split('/')[1], {type}));
    }
    const input = document.getElementById('scan-images');
    input.click = () => {};
    if (!document.getElementById('scan-pick-images').disabled) throw Error('Image picker enabled before confirmation');
    document.getElementById('scan-rights').click();
    document.getElementById('scan-pick-images').click();
    input.files = transfer.files; input.dispatchEvent(new Event('change', {bubbles:true}));
  })()`);
  await waitFor(() => cdp.evaluate(`document.querySelectorAll('#scan-pages img').length === 2 &&
    document.querySelector('#scan-pages img').naturalHeight === 1080`), 'phone screenshot review');
  const review = await cdp.evaluate(`(() => {
    const el = id => document.getElementById('scan-' + id);
    const panel = el('content');
    if (el('rights').checked || !el('more-images').disabled) throw Error('Adding images requires fresh confirmation');
    const result = [el('rescan').hidden, !el('translate').hidden, document.getElementById('chapter-reader').hidden,
      panel.scrollWidth <= panel.clientWidth + 1, el('translate').getBoundingClientRect().bottom <= innerHeight + 1];
    el('read').click(); return result;
  })()`);
  assert.deepEqual(review, [true, true, true, true, true]);
  await waitFor(() => cdp.evaluate(`!document.getElementById('chapter-reader').hidden &&
    document.querySelectorAll('.chapter-page-view > img').length === 2 &&
    document.getElementById('chapter-reader').dataset.translationState === 'none'`), 'untranslated mobile originals');
  console.log('✓ Phone: no display capture, PNG and WebP screenshots, touch controls and original-only review');

  // Simulate the multipart navigation dispatched by an installed share target.
  // Only a synthetic fixture on the local test origin; never use OS screen sharing.
  // An installed app is launched after registration. The initial test document
  // may still be uncontrolled even though the worker has already activated.
  const needsLaunch = await cdp.evaluate(`(async () => {
    await navigator.serviceWorker.ready;
    return !navigator.serviceWorker.controller;
  })()`);
  if (needsLaunch) {
    const launched = new Promise(resolve => cdp.on('Page.loadEventFired', resolve));
    await cdp.send('Page.reload', {});
    await launched;
  }
  try {
    await waitFor(() => cdp.evaluate(`navigator.serviceWorker.controller?.state === 'activated'`), 'active share handler');
  } catch (err) {
    console.error('Share handler state', await cdp.evaluate(`(async () => {
      const reg = await navigator.serviceWorker.getRegistration();
      return [reg?.installing?.state, reg?.waiting?.state, reg?.active?.state, navigator.serviceWorker.controller?.state];
    })()`));
    throw err;
  }
  const loaded = new Promise(resolve => cdp.on('Page.loadEventFired', resolve));
  await cdp.evaluate(`(async () => {
    const canvas = new OffscreenCanvas(640, 1040);
    canvas.getContext('2d').fillRect(32, 30, 400, 890);
    const files = new DataTransfer();
    files.items.add(new File([await canvas.convertToBlob()], 'shared.png', { type: 'image/png' }));
    const form = document.createElement('form');
    form.action = '/share-scan'; form.method = 'post'; form.enctype = 'multipart/form-data';
    const input = document.createElement('input'); input.type = 'file'; input.name = 'screenshots'; input.files = files.files;
    form.append(input); document.body.append(form); form.submit();
  })()`);
  await loaded;
  await waitFor(() => cdp.evaluate(`!!document.querySelector('#chapter-scan[open] #scan-import-shared:not([hidden])')`), 'pending shared screenshots');
  assert.ok(await cdp.evaluate(`location.hash === '#scan' && !location.search &&
    !document.getElementById('scan-rights').checked && document.getElementById('scan-import-shared').disabled &&
    !document.querySelector('#scan-pages img')`), 'The ticket is removed from the URL but not imported without confirmation');
  await cdp.evaluate(`document.getElementById('scan-rights').click(); document.getElementById('scan-import-shared').click()`);
  await waitFor(() => cdp.evaluate(`document.querySelector('#chapter-scan[open][data-phase="review"] #scan-pages img')?.naturalHeight === 1040`), 'share target screenshot');
  assert.ok(await cdp.evaluate(`location.hash === '#scan' && !location.search && document.getElementById('chapter-reader').hidden &&
    document.getElementById('scan-import-shared').hidden && !document.getElementById('scan-rights').checked &&
    document.getElementById('scan-add').disabled && document.getElementById('scan-rescan').disabled`),
    'The one-use ticket is consumed; add and rescan require fresh confirmation');
  console.log('✓ Installed share target: multipart image reaches review without a translation or a persistent URL');
  await require('./scan_sources.browser.cts')(cdp);
};
