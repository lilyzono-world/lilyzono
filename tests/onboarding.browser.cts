const { assert, waitFor } = require('./helpers/browser-support.cts');

const visible = `document.querySelector('#quick-guide')?.hidden === false`;
const hidden = `document.querySelector('#quick-guide')?.hidden === true`;
const press = label => `(() => {
  const button = [...document.querySelectorAll('#quick-guide .guide-actions button')].find(item => item.textContent === '${label}');
  if (!button) throw Error('Missing ${label}');
  button.click();
})()`;

// Called by the Chromium smoke test before any navigation or Reader input.
async function onboarding(cdp) {
  await waitFor(() => cdp.evaluate(visible), 'First visit shows the guide card');
  const checkCard = async () => {
    const state = await cdp.evaluate(`(() => {
      const card = document.querySelector('#quick-guide');
      const inside = el => { const r = el.getBoundingClientRect(); return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; };
      const buttons = [...card.querySelectorAll('button')];
      return { fits: inside(card) && card.scrollWidth <= card.clientWidth + 1,
        tappable: buttons.length === 3 && buttons.every(button => {
          const r = button.getBoundingClientRect();
          return button.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
        }) };
    })()`);
    assert.deepEqual(state, { fits: true, tappable: true });
  };
  await checkCard();
  // Reload the first visit without answering the card.
  assert.equal(await cdp.evaluate(`localStorage.getItem('lilyzono.guide.seen')`), '1');
  const reloaded = new Promise(resolve => cdp.on('Page.loadEventFired', resolve));
  await cdp.send('Page.reload');
  await reloaded;
  await waitFor(() => cdp.evaluate(hidden), 'Reload does not repeat the guide');
  await cdp.evaluate(`document.querySelector('#open-guide').click()`);
  await waitFor(() => cdp.evaluate(visible), 'Manual reopening remains available');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 500, deviceScaleFactor: 1, mobile: true });
  await new Promise(resolve => setTimeout(resolve, 300));
  await checkCard();
  await cdp.evaluate(press('Để sau'));
  assert.ok(await cdp.evaluate(hidden), 'Later closes the card');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });

  await cdp.evaluate(`document.querySelector('#open-guide').click(); ${press('Bắt đầu')}`);
  await waitFor(() => cdp.evaluate(`document.body.dataset.appMode === 'edit' &&
    document.querySelectorAll('#file-list .page-select').length === 1 &&
    document.querySelector('#quick-guide .guide-count').textContent === 'Bước 1/7'`), 'Practice opens its page in the real Studio');
  // The browser layout has Detect only in the menu bar; the ring goes from the menu to its entry.
  const ringOn = element => `(() => {
    const target = ${element}, ring = document.querySelector('#guide-ring');
    if (!target || ring.hidden) return false;
    const a = target.getBoundingClientRect(), b = ring.getBoundingClientRect();
    return a.width > 0 && Math.abs(a.left - 4 - b.left) < 1 && Math.abs(a.top - 4 - b.top) < 1;
  })()`;
  const menu = `[...document.querySelectorAll('#desk-menus details')][1]`;
  await waitFor(() => cdp.evaluate(ringOn(`${menu}.querySelector('summary')`)), 'The ring marks the menu that holds the command');
  await cdp.evaluate(`${menu}.querySelector('summary').click()`);
  await waitFor(() => cdp.evaluate(ringOn(`[...${menu}.querySelectorAll('button')].find(item => item.textContent === 'Quét thoại')`)), 'Then the command itself');
  await cdp.evaluate(`${menu}.querySelector('summary').click()`);
  await cdp.evaluate(`document.querySelector('#quick-guide h2').focus()`);
  for (const type of ['keyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await waitFor(() => cdp.evaluate(hidden), 'Escape closes the guide');

  await cdp.evaluate(`document.querySelector('#file-list .page-close').click()`);
  await waitFor(() => cdp.evaluate(`!document.querySelector('#file-list .page-select')`), 'The practice page can be closed');
  await cdp.evaluate(`document.querySelector('#brand-home').click()`);
  await cdp.send('Emulation.clearDeviceMetricsOverride');
  console.log('✓ Guide: first visit, small screen, practice page in Studio, ring on the real control and keyboard dismissal.');
}

/** With a project open, practice adds its page and ends when that page is closed. */
async function practiceBesideProject(cdp, count) {
  await cdp.evaluate(press('Bắt đầu'));
  await waitFor(() => cdp.evaluate(`document.querySelectorAll('#file-list .page-select').length === ${count + 1} &&
    document.querySelectorAll('#file-list .page-select')[${count}].getAttribute('aria-current') === 'page' &&
    document.querySelector('#quick-guide .guide-count').textContent === 'Bước 1/7'`), 'The practice page joins the open project');
  await cdp.evaluate(`document.querySelectorAll('#file-list .page-close')[${count}].click()`);
  await waitFor(() => cdp.evaluate(`${hidden} && document.querySelectorAll('#file-list .page-select').length === ${count}`),
    'Closing the practice page ends the guide and leaves the project');
}

module.exports = { onboarding, practiceBesideProject };
