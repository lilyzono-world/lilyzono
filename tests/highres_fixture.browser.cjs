const { assert, spawn, mkdtempSync, rmSync, tmpdir, path, ROOT, DOCS_DIR, findBrowserExecutable, startStaticDocsServer, CdpClient } = require('./helpers/browser-support.cjs');
const { buildSync } = require('esbuild');
const { randomUUID } = require('node:crypto');

(async () => {
  const prefix = process.env.SCENE_NATIVE === '1' ? 'native-highres' : 'highres';
  if (process.env.SCENE_NATIVE === '1') {
    const health = await (await fetch('http://127.0.0.1:16344/health')).json();
    assert.equal(health.server, 'lilyzono-native');
  }
  assert.ok(process.env.SCENE_FIXTURE, 'Set SCENE_FIXTURE to a local manga image path.');
  require('node:fs').mkdirSync(path.join(ROOT, 'output'), { recursive: true });
  const bundle = `scene-test-${randomUUID()}.js`;
  const artifact = path.join(DOCS_DIR, 'assets', bundle);
  buildSync({ stdin: { contents: `export * from './local-typeset/image-scene.js'; export * from './local-typeset/gai-bang.js'; export * from './local-typeset/project.js'; export * from './local-typeset/session.js'; export * from './local-typeset/lettering.js';`, resolveDir: path.join(ROOT, 'frontend') }, bundle: true, format: 'esm', outfile: artifact });
  const server = await startStaticDocsServer();
  const profileDir = mkdtempSync(path.join(tmpdir(), 'lilyzono-scene-'));
  let chrome, cdp;
  try {
    chrome = spawn(findBrowserExecutable(), ['--headless=new', ...(process.env.SCENE_CPU === '1' ? ['--disable-gpu'] : []), ...(process.env.SCENE_DISCRETE === '1' ? ['--force_high_performance_gpu'] : []), '--no-first-run', '--remote-debugging-port=0', `--user-data-dir=${profileDir}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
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
    const cpu = process.env.SCENE_CPU === '1';
    const source = require('node:fs').readFileSync(process.env.SCENE_FIXTURE).toString('base64');
    cdp.on('Runtime.consoleAPICalled', event => console.log(...event.args.map(arg => arg.value).filter(Boolean)));
    const result = await cdp.evaluate(`(async()=>{
      const api=await import('/assets/${bundle}');
      let worker=new Worker('/assets/ja-en-worker.js?highres-fixture${cpu ? '&cpu=1' : ''}',{type:'module'});
      const run=(type,input)=>new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(Error(type+' timed out')),1200000);
        worker.onmessage=({data})=>{if(data.progress){console.log(data.progress);return;}clearTimeout(timer);data.error?reject(Error(data.error)):resolve(data.result);};worker.postMessage({type,input});
      });
      const encode=blob=>new Promise(resolve=>{const r=new FileReader();r.onload=()=>resolve(r.result.split(',')[1]);r.readAsDataURL(blob);});
      try{
        const bytes=Uint8Array.from(atob('${source}'),c=>c.charCodeAt(0));
        const image=new Blob([bytes],{type:bytes[0]===255 && bytes[1]===216?'image/jpeg':'image/png'});
        const bitmap=await createImageBitmap(image),w=bitmap.width,h=bitmap.height;
        const original=new OffscreenCanvas(w,h),ctx=original.getContext('2d');ctx.drawImage(bitmap,0,0);bitmap.close();
        const began=performance.now();
        const layout=await run('layout',{image,recognize:${process.env.SCENE_SKIP_OCR !== '1'},sfxMode:'remove',rtl:true,detector:'highres'});
        const detectionMs=performance.now()-began;
        console.log('Detected',layout.length,'regions',JSON.stringify(layout.map(e=>({kind:e.kind,ja:e.ja,source:e.source,score:e.score,needsReview:!e.layoutMask}))));
        const entries=api.identifyBlocks(layout.map(e=>({...e,translation:''})));
        let scene=api.emptyScene(w,h);
        const masks=await run('scene-detect',{image,entries,scene});
        if(masks.length!==entries.length||masks.some((b,i)=>Boolean(b.mask)!==Boolean(layout[i].layoutMask)))throw Error('Studio masks differ from HighRes');
        scene=api.commitScene(scene,masks,'HighRes masks');
        const inpaintAt=performance.now();
        const ids=masks.filter(block=>block.mask).map(block=>block.id);
        const cleaned=await run('scene-inpaint',{image,entries,scene,ids,keepScreentone:true});
        scene=api.commitScene(scene,cleaned,'HighRes cleanup');
        const inpaintMs=performance.now()-inpaintAt;
        const targets=entries;
        const layer=new OffscreenCanvas(w,h),lc=layer.getContext('2d');
        for(const block of cleaned){const bmp=await createImageBitmap(block.cleanup.blob);lc.drawImage(bmp,block.cleanup.box.left,block.cleanup.box.top);bmp.close();}
        const reference={overlay:await layer.convertToBlob(),added:[],skipped:[],rejected:[]};
        const compose=async overlay=>{const out=new OffscreenCanvas(w,h),c=out.getContext('2d');c.drawImage(original,0,0);const b=await createImageBitmap(overlay);c.drawImage(b,0,0);b.close();return out;};
        const referencePage=await compose(reference.overlay),extraPage=await compose(await api.composeScene(scene,targets));
        const expected=referencePage.getContext('2d').getImageData(0,0,w,h).data,actual=extraPage.getContext('2d').getImageData(0,0,w,h).data;
        let mismatch=0;for(let i=0;i<actual.length;i++) if(actual[i]!==expected[i]) mismatch++;
        if(mismatch) throw Error('Extra High differs from independent patch composition by '+mismatch+' channels');
        const maskBlob=await api.composeScene(scene,targets,true),m=await createImageBitmap(maskBlob);ctx.clearRect(0,0,w,h);ctx.drawImage(m,0,0);m.close();const mask=ctx.getImageData(0,0,w,h).data;
        let outside=0;const raw=await createImageBitmap(image);ctx.clearRect(0,0,w,h);ctx.drawImage(raw,0,0);raw.close();const before=ctx.getImageData(0,0,w,h).data;
        for(let i=0;i<actual.length;i+=4)if(!mask[i+3]&&[0,1,2,3].some(c=>actual[i+c]!==before[i+c]))outside++;
        if(outside)throw Error('Pixels changed outside saved masks: '+outside);
        const ms=Math.round(performance.now()-began);
        if (${process.env.SCENE_NATIVE === '1' || process.env.SCENE_VERIFY_BLOCKS === '1'}) {
          const target=entries.find(entry=>entry.kind==='free_text' && ids.includes(entry.id))||entries.find(entry=>ids.includes(entry.id));
          const selected=await run('scene-inpaint',{image,entries,scene,ids:[target.id],keepScreentone:true});
          if(selected.length!==1||selected[0].id!==target.id)throw Error('Native edit changed unselected blocks');
          const locked={...scene,blocks:scene.blocks.map(block=>block.id===target.id?{...block,locked:true}:block)};
          if((await run('scene-inpaint',{image,entries,scene:locked,ids:[target.id]})).length)throw Error('Native edit changed a locked block');
        }
        let keptSfx;
        if (${process.env.SCENE_VERIFY_KEEP_SFX === '1'}) {
          const keep=await run('layout',{image,recognize:false,sfxMode:'keep',rtl:true});
          if(keep.some(entry=>entry.kind==='free_text'))throw Error('Keep SFX selected an effect');
          const keepEntries=api.identifyBlocks(keep.map(entry=>({...entry,translation:''})));
          let keepScene=api.emptyScene(w,h);
          const keepMasks=await run('scene-detect',{image,entries:keepEntries,scene:keepScene});
          keepScene=api.commitScene(keepScene,keepMasks,'Dialogue masks');
          const keepPatches=await run('scene-inpaint',{image,entries:keepEntries,scene:keepScene,ids:keepMasks.filter(block=>block.mask).map(block=>block.id),keepScreentone:true});
          keepScene=api.commitScene(keepScene,keepPatches,'Dialogue cleanup');
          keptSfx=await encode(await (await compose(await api.composeScene(keepScene,keepEntries))).convertToBlob());
        }
        worker.terminate();
        worker=new Worker('/assets/ja-en-worker.js?highres-fixture${cpu ? '&cpu=1' : ''}',{type:'module'});
        const cacheAt=performance.now();
        const cached=await run('layout',{image,recognize:false,sfxMode:'remove',rtl:true,detector:'highres'});
        const cachedLayoutMs=Math.round(performance.now()-cacheAt);
        if(cached.length!==layout.length)throw Error('Cached layout lost blocks');
        for(let i=0;i<layout.length;i++) {
          const a=cached[i].layoutMask,b=layout[i].layoutMask;
          if(Boolean(a)!==Boolean(b)||(a&&await encode(a.blob)!==await encode(b.blob)))throw Error('Cached mask changed');
        }
        return {width:w,height:h,regions:entries.length,recovered:reference.added.length,blocks:scene.blocks.length,cleaned:cleaned.length,needsReview:entries.flatMap((entry,index)=>ids.includes(entry.id)?[]:[index+1]),skipped:reference.skipped,rejected:reference.rejected,pixelMismatch:mismatch,changedOutsideMask:outside,detectionMs:Math.round(detectionMs),inpaintMs:Math.round(inpaintMs),ms,cachedLayoutMs,reference:await encode(await referencePage.convertToBlob()),extra:await encode(await extraPage.convertToBlob()),mask:await encode(maskBlob),keptSfx};
      }finally{worker.terminate();}
    })()`);
    const fs=require('node:fs');
    for(const name of ['reference','extra','mask']){fs.writeFileSync(path.join(ROOT,'output/'+prefix+'-'+name+'.png'),Buffer.from(result[name],'base64'));delete result[name];}
    if(result.keptSfx){fs.writeFileSync(path.join(ROOT,'output/'+prefix+'-keep-sfx.png'),Buffer.from(result.keptSfx,'base64'));delete result.keptSfx;}
    if (process.env.SCENE_NATIVE === '1') result.native = await (await fetch('http://127.0.0.1:16344/health')).json();
    fs.writeFileSync(path.join(ROOT,'output/'+prefix+'-fixture.json'),JSON.stringify(result,null,2));
    console.log(JSON.stringify(result,null,2));

  } finally {
    if (cdp) { await cdp.send('Browser.close').catch(()=>{}); cdp.close(); }
    if (chrome && !chrome.killed) chrome.kill();
    server.close(); rmSync(artifact,{force:true});
    // Chrome may still be releasing files; only delete this exact mkdtemp directory.
    try { rmSync(profileDir,{recursive:true,force:true,maxRetries:5,retryDelay:200}); } catch {}
  }
})().catch(error => { console.error(error); process.exitCode=1; });
