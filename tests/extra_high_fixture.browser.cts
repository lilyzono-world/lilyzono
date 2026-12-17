const { assert, spawn, mkdtempSync, rmSync, tmpdir, path, ROOT, DOCS_DIR, findBrowserExecutable, startStaticDocsServer, CdpClient } = require('./helpers/browser-support.cts');
const { buildSync } = require('esbuild');
const { randomUUID } = require('node:crypto');

(async () => {
  assert.ok(process.env.SCENE_FIXTURE, 'Set SCENE_FIXTURE to a local manga image path.');
  require('node:fs').mkdirSync(path.join(ROOT, 'output'), { recursive: true });
  const bundle = `scene-test-${randomUUID()}.js`;
  const artifact = path.join(DOCS_DIR, 'assets', bundle);
  buildSync({ stdin: { contents: `export * from './local-typeset/image-scene.js'; export * from './local-typeset/gai-bang.js'; export * from './local-typeset/project.js'; export * from './local-typeset/session.js'; export * from './local-typeset/lettering.js';`, resolveDir: path.join(ROOT, 'frontend') }, bundle: true, format: 'esm', outfile: artifact });
  const server = await startStaticDocsServer();
  const profileDir = mkdtempSync(path.join(tmpdir(), 'lilyzono-scene-'));
  let chrome, cdp;
  try {
    chrome = spawn(findBrowserExecutable(), ['--headless=new', '--disable-gpu', '--no-first-run', '--remote-debugging-port=0', `--user-data-dir=${profileDir}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
    const port = await new Promise((resolve, reject) => {
      let output = '';
      const timer = setTimeout(() => reject(new Error('Chromium startup timeout')), 15000);
      chrome.stderr.on('data', data => { output += data; const match = /DevTools listening on ws:\/\/[^:]+:(\d+)/.exec(output); if (match) { clearTimeout(timer); resolve(Number(match[1])); } });
    });
    const target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t => t.type === 'page');
    cdp = new CdpClient(target.webSocketDebuggerUrl); await cdp.connect();
    await cdp.send('Page.enable'); await cdp.send('Runtime.enable');
    const ready = new Promise(resolve => cdp.on('Page.loadEventFired', resolve));
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` }); await ready;
    const source = require('node:fs').readFileSync(process.env.SCENE_FIXTURE).toString('base64');
    cdp.on('Runtime.consoleAPICalled', event => console.log(...event.args.map(arg => arg.value).filter(Boolean)));
    const result = await cdp.evaluate(`(async()=>{
      const api=await import('/assets/${bundle}');
      const worker=new Worker('/assets/ja-en-worker.js?extra-high-regression&cpu=1',{type:'module'});
      const run=(type,input)=>new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(Error(type+' timed out')),1200000);
        worker.onmessage=({data})=>{if(data.progress){console.log(data.progress);return;}clearTimeout(timer);data.error?reject(Error(data.error)):resolve(data.result);};worker.postMessage({type,input});
      });
      const encode=blob=>new Promise(resolve=>{const r=new FileReader();r.onload=()=>resolve(r.result.split(',')[1]);r.readAsDataURL(blob);});
      try{
        const image=new Blob([Uint8Array.from(atob('${source}'),c=>c.charCodeAt(0))],{type:'image/png'});
        const bitmap=await createImageBitmap(image),w=bitmap.width,h=bitmap.height;
        const original=new OffscreenCanvas(w,h),ctx=original.getContext('2d');ctx.drawImage(bitmap,0,0);bitmap.close();
        const began=performance.now();
        const layout=await run('layout',{image,recognize:true,sfxMode:'remove',rtl:true,detector:'legacy'});
        console.log('Detected',layout.length,'regions',JSON.stringify(layout.map(e=>({kind:e.kind,ja:e.ja,source:e.source}))));
        const entries=api.identifyBlocks(layout.map(e=>({...e,translation:''})));
        const regions=entries.map(e=>({...e,recognizedDialogue:e.kind==='dialogue'&&!!e.balloon&&!!e.ja.trim()}));
        const safe=await run('clean',{image,entries:regions,strategy:'safe',keepScreentone:true,reviewStartedAt:Date.now(),captureBlocks:true});
        const targets=[...entries,...api.identifyBlocks(safe.added)];
        let scene=api.emptyScene(w,h);
        scene=api.commitScene(scene,safe.blocks.map(b=>({id:targets[b.index].id,geometry:api.blockGeometry(targets[b.index]),mask:b.mask,cleanup:b.cleanup,status:'cleaned'})),'safe cleanup');
        const compose=async overlay=>{const out=new OffscreenCanvas(w,h),c=out.getContext('2d');c.drawImage(original,0,0);const b=await createImageBitmap(overlay);c.drawImage(b,0,0);b.close();return out;};
        const safePage=await compose(safe.overlay),extraPage=await compose(await api.composeScene(scene,targets));
        const expected=safePage.getContext('2d').getImageData(0,0,w,h).data,actual=extraPage.getContext('2d').getImageData(0,0,w,h).data;
        let mismatch=0;for(let i=0;i<actual.length;i++) if(actual[i]!==expected[i]) mismatch++;
        if(mismatch) throw Error('Extra High differs from safe by '+mismatch+' channels');
        const maskBlob=await api.composeScene(scene,targets,true),m=await createImageBitmap(maskBlob);ctx.clearRect(0,0,w,h);ctx.drawImage(m,0,0);m.close();const mask=ctx.getImageData(0,0,w,h).data;
        let outside=0;const raw=await createImageBitmap(image);ctx.clearRect(0,0,w,h);ctx.drawImage(raw,0,0);raw.close();const before=ctx.getImageData(0,0,w,h).data;
        for(let i=0;i<actual.length;i+=4)if(!mask[i+3]&&[0,1,2,3].some(c=>actual[i+c]!==before[i+c]))outside++;
        if(outside)throw Error('Pixels changed outside saved masks: '+outside);
        return {width:w,height:h,regions:entries.length,recovered:safe.added.length,blocks:scene.blocks.length,skipped:safe.skipped,rejected:safe.rejected,pixelMismatch:mismatch,changedOutsideMask:outside,ms:Math.round(performance.now()-began),safe:await encode(await safePage.convertToBlob()),extra:await encode(await extraPage.convertToBlob()),mask:await encode(maskBlob)};
      }finally{worker.terminate();}
    })()`);
    const fs=require('node:fs');
    for(const name of ['safe','extra','mask']){fs.writeFileSync(path.join(ROOT,'output/extra-high-'+name+'.png'),Buffer.from(result[name],'base64'));delete result[name];}
    fs.writeFileSync(path.join(ROOT,'output/extra-high-fixture.json'),JSON.stringify(result,null,2));
    console.log(JSON.stringify(result,null,2));

  } finally {
    if (cdp) { await cdp.send('Browser.close').catch(()=>{}); cdp.close(); }
    if (chrome && !chrome.killed) chrome.kill();
    server.close(); rmSync(artifact,{force:true});
    // Chrome may still be releasing files; only delete this exact mkdtemp directory.
    try { rmSync(profileDir,{recursive:true,force:true,maxRetries:5,retryDelay:200}); } catch {}
  }
})().catch(error => { console.error(error); process.exitCode=1; });

