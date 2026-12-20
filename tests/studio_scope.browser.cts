const { assert, waitFor } = require('./helpers/browser-support.cts');

// Stub model inference only: exercise real form submission, page selection,
// queueing, rendering, and preservation of other pages in Chromium.
module.exports = async function verifyStudioScope(cdp, baseUrl) {
  const actions = ['translate-submit-btn', 'detect-submit-btn', 'clean-submit-btn', 'submit-btn'];
  const checkLabels = async expected => {
    const labels = await cdp.evaluate(`({
      toolbar: ${JSON.stringify(actions)}.map(id => document.getElementById(id).textContent),
      menu: Array.from(document.querySelectorAll('#desk-menus button'), b => b.textContent)
    })`);
    assert.deepEqual(labels.toolbar, expected);
    for (const label of expected.slice(1)) assert.ok(labels.menu.includes(label), 'Edit menu: ' + label);
  };
  for (const id of actions) {
    // Discard only this test's unsaved fixture when resetting the page.
    await cdp.evaluate(`document.getElementById('confirm-clear-pages')?.click()`);
    const loaded = new Promise(resolve => cdp.on('Page.loadEventFired', resolve));
    await cdp.send('Page.navigate', { url: baseUrl + '/?studio-scope-test' });
    await loaded;
    await waitFor(() => cdp.evaluate(`Boolean(document.getElementById('process-all-pages'))`), 'scope control');
    await cdp.evaluate(`(async () => {
      window.__scopeCalls = [];
      window.__scopeThinking = [];
      window.Worker = class {
        postMessage({type,input}) {
          window.__scopeCalls.push({type,name:input?.image?.name ?? input?.name,cpuOnly:input?.cpuOnly});
          setTimeout(() => {
            this.onmessage?.({data:{progress:'Koharu Layout HighRes đang xử lý trên GPU…'}});
            window.__scopeThinking.push(document.getElementById('status-banner').textContent);
            this.onmessage?.({data:{result:type==='clean' ? {overlay:null,added:[],rejected:[],skipped:[]} : []}});
          }, 20);
        }
        terminate() {}
      };
      document.getElementById('mode-edit-tab').click();
      document.getElementById('model-picker-toggle').click();
      document.querySelector('#model-picker-list button').click();
      const c = new OffscreenCanvas(100,100); const ctx=c.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,100,100);
      const image=await c.convertToBlob(); const dt=new DataTransfer();
      for(const name of ['01-first.png','02-middle.png','03-last.png']) dt.items.add(new File([image],name,{type:'image/png'}));
      const input=document.getElementById('file-input');input.files=dt.files;input.dispatchEvent(new Event('change',{bubbles:true}));
    })()`);
    await waitFor(() => cdp.evaluate(`document.querySelectorAll('#file-list .page-thumbnail').length===3 || document.getElementById('canvas-page-label').textContent.includes('/3')`), 'three uploaded pages');
    await cdp.evaluate(`document.getElementById('canvas-next-page').click()`);
    if (id === 'clean-submit-btn') {
      await cdp.evaluate(`(() => {
        const select = document.getElementById('cleanup-strategy');
        select.value = 'medium';
        select.dispatchEvent(new Event('change', {bubbles:true}));
      })()`);
    }
    assert.equal(await cdp.evaluate(`document.getElementById('process-all-pages').getAttribute('aria-pressed')`), 'true', 'All pages by default');
    await cdp.evaluate(`document.getElementById('process-all-pages').click()`);
    assert.equal(await cdp.evaluate(`document.getElementById('process-all-pages').getAttribute('aria-pressed')`), 'false');
    const run = async (count) => {
      await cdp.evaluate(`document.getElementById(${JSON.stringify(id)}).click()`);
      await waitFor(() => cdp.evaluate(`!document.getElementById(${JSON.stringify(id)}).disabled && document.getElementById('status-banner').textContent.includes('${count} trang')`), id + ' completed ' + count + ' pages');
      return cdp.evaluate(`Array.from(document.querySelectorAll('#local-typeset-results .qwen-page h2'),h=>h.textContent)`);
    };
    const one = await run(1);
    assert.equal(one.length,1,id); assert.match(one[0], /2.*middle.png/,id);
    assert.equal(await cdp.evaluate(`window.__scopeCalls.some(call=>call.name && call.name!=='02-middle.png')`),false,id);
    assert.equal(await cdp.evaluate(`window.__scopeThinking.every(text=>/^Thinking \\d+%$/.test(text))`),true,'processing status must hide technical model messages');
    await cdp.evaluate(`document.getElementById('process-all-pages').click()`);
    assert.equal(await cdp.evaluate(`document.getElementById('process-all-pages').getAttribute('aria-pressed')`),'true');
    await checkLabels(['Dịch tiếp', 'Quét tiếp', 'Xóa chữ tiếp', 'Dàn chữ tiếp']);
    await cdp.evaluate(`document.getElementById('ui-lang-toggle').click()`);
    await checkLabels(['Resume translation', 'Resume detection', 'Resume cleaning', 'Resume typesetting']);
    await cdp.evaluate(`document.getElementById('ui-lang-toggle').click()`);
    await checkLabels(['Dịch tiếp', 'Quét tiếp', 'Xóa chữ tiếp', 'Dàn chữ tiếp']);
    await cdp.evaluate('window.__scopeCalls = []');
    const all = await run(3);
    assert.equal(await cdp.evaluate(`window.__scopeCalls.some(call=>call.name==='02-middle.png')`), false, 'skip the completed middle page');
    assert.equal(all.length,3,id);
    if (id === 'clean-submit-btn') {
      assert.equal(await cdp.evaluate(`window.__scopeCalls.filter(call=>call.type==='layout').every(call=>call.cpuOnly===true)`),
        true, 'Medium must scan every selected page with CPU inference');
    }
    for(let i=0;i<3;i++) assert.match(all[i],new RegExp((i+1)+'.*'+['first','middle','last'][i]),id);
    await cdp.evaluate(`document.getElementById('process-all-pages').click();document.getElementById('canvas-prev-page').click();window.__scopeCalls=[]`);
    const retained = await run(1);
    assert.deepEqual(retained,all,id+' must preserve other results');
    assert.equal(await cdp.evaluate(`window.__scopeCalls.length`),0,'a completed page needs no worker calls');
  }
  console.log('✓ Studio: all four actions respect current/all scope and retain other pages.');
};
