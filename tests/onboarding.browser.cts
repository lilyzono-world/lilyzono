const { assert, waitFor } = require('./helpers/browser-support.cts');

// Called by the Chromium smoke test before any navigation or Reader input.
module.exports = async function onboarding(cdp) {
  await waitFor(() => cdp.evaluate(`document.querySelector('#quick-guide')?.open &&
    document.querySelector('#quick-guide .guide-hero img')?.naturalWidth > 0`), 'First visit shows the illustrated quick guide');
  const checkSkip = async () => {
    const state = await cdp.evaluate(`(() => {
      const guide = document.querySelector('#quick-guide');
      const skip = guide.querySelector('#guide-skip');
      const scroll = guide.querySelector('.guide-scroll');
      const before = skip.getBoundingClientRect();
      scroll.scrollTop = scroll.scrollHeight;
      const r = skip.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      return { label: skip.textContent, height: r.height, width: r.width, x, y,
        pinned: before.top === r.top && r.top >= 0 && r.bottom <= innerHeight,
        tappable: skip.contains(document.elementFromPoint(x,y)), color: getComputedStyle(skip).backgroundColor,
        fits: scroll.scrollWidth <= scroll.clientWidth + 1 && guide.scrollWidth <= guide.clientWidth + 1 };
    })()`);
    assert.equal(state.label, 'Bỏ qua');
    assert.equal(state.color, 'rgb(255, 202, 85)');
    assert.ok(state.height >= 44 && state.width >= 100 && state.pinned && state.tappable && state.fits, JSON.stringify(state));
    return state;
  };
  await checkSkip();
  // Reload the first visit without ever pressing Skip or completing a lesson.
  assert.equal(await cdp.evaluate(`localStorage.getItem('lilyzono.guide.seen')`), '1');
  const reloaded = new Promise(resolve => cdp.on('Page.loadEventFired', resolve));
  await cdp.send('Page.reload');
  await reloaded;
  await waitFor(() => cdp.evaluate(`document.querySelector('#quick-guide')?.open === false`), 'Reload does not repeat the welcome dialog');
  await cdp.evaluate(`document.querySelector('#open-guide').click()`);
  await waitFor(() => cdp.evaluate(`document.querySelector('#quick-guide')?.open`), 'Manual reopening remains available');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 500, deviceScaleFactor: 1, mobile: true });
  const {x,y} = await checkSkip();
  for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', {type, x, y, button:'left', clickCount:1});
  await waitFor(() => cdp.evaluate(`!document.querySelector('#quick-guide').open && localStorage.getItem('lilyzono.guide.seen') === '1'`), 'A single tap skips the entire guide');
  const practice = await cdp.evaluate(`(() => {
    const dialog = document.querySelector('#quick-guide');
    const item = selector => dialog.querySelector(selector);
    const result = [];
    const open = () => document.querySelector('#open-guide').click();
    const click = selector => item(selector).click();
    const before = document.querySelector('[data-home-tab][aria-selected=true]')?.id;
    open();
    for (const [topic, count] of [['read',4],['studio',5],['find',4]]) {
      click('[data-topic=' + topic + ']');
      for (let i = 0; i < count; ++i) {
        const scroll = item('.guide-scroll');
        if (scroll.scrollWidth > scroll.clientWidth + 1) throw Error('Horizontal overflow in ' + topic + ' ' + i);
        if (item('#guide-skip').textContent !== 'Bỏ qua') throw Error('Missing Skip in '+topic);
        if (topic === 'find') {
          const actions = ['Tủ truyện', '☆ Yêu thích', 'Yêu thích', 'Đọc tiếp'];
          if (item('.guide-target').textContent.trim() !== actions[i]) throw Error('Unexpected local Library action at step ' + i);
        }
        if (topic === 'studio' && i === 3) {
          const edit = item('#guide-dialogue');
          edit.value = ' ';
          edit.dispatchEvent(new Event('input'));
          if (!item('.guide-primary').disabled) throw Error('Empty dialogue accepted');
          edit.value = '<strong>Đi!</strong>';
          edit.dispatchEvent(new Event('input'));
          if (item('.guide-bubble').textContent !== edit.value || item('.guide-bubble strong')) throw Error('Invalid practice text');
          click('.guide-primary');
        } else click('.guide-target');
      }
      if (topic === 'read') {
        click('#guide-compare');
        if (item('.guide-bubble').lang !== 'ja') throw Error('Original not shown');
        click('#guide-compare');
        if (!item('.guide-bubble').textContent.includes('Vẫn còn kịp')) throw Error('Translation not shown');
      }
      result.push(item('#guide-skip').textContent);
      click('footer .guide-link');
    }
    if (before !== document.querySelector('[data-home-tab][aria-selected=true]')?.id || document.body.dataset.appMode !== 'read') throw Error('Practice changed the active workspace');
    return result;
  })()`);
  assert.deepEqual(practice, ['Đóng','Đóng','Đóng']);
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await waitFor(() => cdp.evaluate(`!document.querySelector('#quick-guide').open`), 'Escape dismisses the guide');
  await cdp.send('Emulation.clearDeviceMetricsOverride');
  console.log('✓ Guide: first visit, pinned one-tap Skip, all 13 practice steps and keyboard dismissal.');
};
