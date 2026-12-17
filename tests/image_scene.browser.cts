const { assert, spawn, mkdtempSync, rmSync, tmpdir, path, ROOT, DOCS_DIR, findBrowserExecutable, startStaticDocsServer, CdpClient } = require('./helpers/browser-support.cts');
const { buildSync } = require('esbuild');
const { randomUUID } = require('node:crypto');

(async () => {
  const bundle = `scene-test-${randomUUID()}.js`;
  const artifact = path.join(DOCS_DIR, 'assets', bundle);
  buildSync({ stdin: { contents: `export * from './local-typeset/image-scene.js'; export * from './local-typeset/cleanup-capture.js'; export * from './local-typeset/gai-bang.js'; export * from './local-typeset/project.js'; export * from './local-typeset/session.js'; export * from './local-typeset/lettering.js';`, resolveDir: path.join(ROOT, 'frontend') }, bundle: true, format: 'esm', outfile: artifact });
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
    const result = await cdp.evaluate(`(async () => {
      const api = await import('/assets/${bundle}');
      const check = (yes, message) => { if (!yes) throw new Error(message); };
      const worker = new Worker('/assets/ja-en-worker.js?scene-test', { type: 'module' });
      const run = (type, input) => new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(type + ' timeout')), 90000);
        worker.onmessage = ({data}) => { if (data.progress) return; clearTimeout(timer); data.error ? reject(new Error(data.error)) : resolve(data.result); };
        worker.postMessage({type, input});
      });
      try {
        const canvas = new OffscreenCanvas(400, 240), ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0,0,400,240); ctx.fillStyle = '#000';
        for (const x of [70, 260]) for (const y of [75, 105, 135]) { ctx.fillRect(x,y,6,14); ctx.fillRect(x+12,y,6,14); }
        // A panel rule is unselected art and must remain pixel-identical.
        ctx.fillRect(198,0,3,240);
        const image = new File([await canvas.convertToBlob()], 'scene.png', {type:'image/png'});
        const box = x => ({left:x/400,top:65/240,right:(x+40)/400,bottom:160/240});
        const entries = api.identifyBlocks([60,250].map(x => ({ja:'こんにちは',translation:'Chào',source:box(x),room:box(x),kind:'dialogue',balloon:{left:(x-20)/400,top:40/240,right:(x+60)/400,bottom:190/240}})));
        let scene = api.emptyScene(400,240);
        const detected = await run('scene-detect',{image,entries,scene});
        check(detected.length===2 && detected.every(b=>b.mask && !b.cleanup), 'detection must persist two ink masks without cleanup');
        scene = api.commitScene(scene,detected,'detect');
        const styledEntries = await api.applyGaiBang(image, entries);
        const nativeEntries = entries.map((e,i)=>({...e,layoutModel:'koharu-highres',layoutSource:e.source,layoutMask:detected[i].mask}));
        const nativeStyled = await api.applyGaiBang(image,nativeEntries);
        check(nativeStyled.every((e,i)=>e.layoutMask.blob===nativeEntries[i].layoutMask.blob && e.layoutModel==='koharu-highres'),'font profiling must retain binary HighRes masks');
        const painted = await run('scene-inpaint',{image,entries:styledEntries,scene,ids:entries.map(e=>e.id),keepScreentone:true});
        scene = api.commitScene(scene,painted,'inpaint');
        const composite = async scene => {
          const out = new OffscreenCanvas(400,240), p = out.getContext('2d'); p.drawImage(canvas,0,0);
          const bmp = await createImageBitmap(await api.composeScene(scene,entries)); p.drawImage(bmp,0,0); bmp.close(); return p.getImageData(0,0,400,240).data;
        };
        const clean = await composite(scene), at=(x,y)=>(y*400+x)*4;
        check(clean[at(71,77)]===255 && clean[at(261,77)]===255,'both glyph cores must be removed');
        const original = ctx.getImageData(0,0,400,240).data;
        let maskPage = new OffscreenCanvas(400,240), m=maskPage.getContext('2d');
        const bmp = await createImageBitmap(await api.composeScene(scene,entries,true)); m.drawImage(bmp,0,0); bmp.close();
        const mask=m.getImageData(0,0,400,240).data;
        for(let i=0;i<clean.length;i+=4) if(!mask[i+3]) for(let c=0;c<4;c++) check(clean[i+c]===original[i+c], 'pixels outside masks changed');
        const first=scene.blocks[0], second=scene.blocks[1];
        const uncertain={...scene,blocks:scene.blocks.map(block=>({...block,paper:undefined}))};
        const selectedRepair=await run('scene-inpaint',{image,entries,scene:uncertain,ids:[first.id],keepScreentone:true});
        check(selectedRepair.length===1 && selectedRepair[0].id===first.id,'inpainting must write only its target even with neighboring mask context');
        const savedMask=await run('scene-mask',{image,entries,scene,ids:[first.id],mask:await api.composeScene({...scene,blocks:[first]},entries,true)});
        check(savedMask.length===1 && savedMask[0].mask && !savedMask[0].cleanup && !savedMask[0].paper,'manual mask replacement must invalidate old repair and paper proof');
        let restored=api.commitScene(scene,[{...first,cleanup:undefined,status:'original'}],'restore');
        check((await composite(restored))[at(71,77)]===0,'restoring one block must reveal original');
        check(restored.blocks[1]===second,'other block must retain its raster');
        check((await composite(api.travelScene(restored,'undo')))[at(71,77)]===255,'undo must restore cleanup');
        check((await composite(api.travelScene(api.travelScene(restored,'undo'),'redo')))[at(71,77)]===0,'redo must restore original');
        const locked=api.replaceScene(scene,[{...first,locked:true},second],'lock');
        check((await run('scene-detect',{image,entries,scene:locked,ids:[first.id]})).length===0,'locked target must not be detected again');
        const overlapScene={...scene,blocks:[first,{...second,mask:first.mask,locked:true}]};
        const overlapRepair=await run('scene-inpaint',{image,entries,scene:overlapScene,ids:[first.id]});
        const overlapBitmap=await createImageBitmap(overlapRepair[0].cleanup.blob),overlapCanvas=new OffscreenCanvas(overlapBitmap.width,overlapBitmap.height),overlapCtx=overlapCanvas.getContext('2d');
        overlapCtx.drawImage(overlapBitmap,0,0);overlapBitmap.close();
        check(overlapCtx.getImageData(0,0,overlapCanvas.width,overlapCanvas.height).data.every((v,i)=>i%4!==3||v===0),'dilation must not repaint a locked overlapping mask');
        const page={image,entries,scene,clean:await api.composeScene(scene,entries),font:'Arial',language:'vi',keepScreentone:true,cleanupStrategy:'koharu',cleanupSkipped:[]};
        const project=await api.writeProject([page]);
        const [loaded]=await api.readProject(new File([project],'scene.lzp'));
        const after=await composite(loaded.scene);
        check(after.every((v,i)=>v===clean[i]),'LZP round-trip must preserve exact pixels');
        check(loaded.scene.past.length===scene.past.length,'LZP must preserve image undo history');
        const layered=await api.renderPage({...page,entries:entries.map(e=>({...e,translation:''}))},'Arial',true);
        check(layered.children.find(l=>l.name==='Xóa chữ theo khối').children.length===2,'PSD needs individual block patches');
        const psdComposite=new OffscreenCanvas(400,240),psdCtx=psdComposite.getContext('2d');
        const drawLayers=layers=>{for(const layer of layers){if(layer.children)drawLayers(layer.children);else if(layer.canvas)psdCtx.drawImage(layer.canvas,layer.offsetX||0,layer.offsetY||0);}};
        drawLayers(layered.children);
        const psdPixels=psdCtx.getImageData(0,0,400,240).data,previewPixels=layered.preview.getContext('2d').getImageData(0,0,400,240).data;
        check(psdPixels.every((v,i)=>v===previewPixels[i]),'PSD patch composition must match preview pixel-for-pixel');
        // The shared safe pipeline must split into exactly the same pixels,
        // including protected (locked/unselected) regions.
        const safe = await run('clean',{image,entries,captureBlocks:true,strategy:'safe',keepScreentone:true});
        check(safe.blocks.length===2,'safe cleanup must capture each dialogue independently');
        const captured = api.commitScene(api.emptyScene(400,240),safe.blocks.map(b=>({id:entries[b.index].id,geometry:api.blockGeometry(entries[b.index]),mask:b.mask,cleanup:b.cleanup,status:'cleaned'})),'safe');
        const raster = async blob=>{const c=new OffscreenCanvas(400,240),p=c.getContext('2d'),b=await createImageBitmap(blob);p.drawImage(b,0,0);b.close();return p.getImageData(0,0,400,240).data;};
        const expected = await raster(safe.overlay), split = await raster(await api.composeScene(captured,entries));
        check(expected.every((v,i)=>v===split[i]),'block composition must equal the complete safe overlay');
        const protectedResult=await run('clean',{image,entries,captureBlocks:true,strategy:'safe',protectedBoxes:[{left:0,top:0,right:198,bottom:240}]});
        const protectedPixels=await raster(protectedResult.overlay);
        check(protectedPixels[at(71,77)+3]===0 && protectedPixels[at(261,77)+3]>0,'protected block must not be repainted');
        // Accepted late repairs may extend an earlier mask and overlap another
        // block. Every final pixel belongs to exactly one saved block.
        const capture=new api.CleanupCapture(400,240),layer=new OffscreenCanvas(400,240),lp=layer.getContext('2d');
        for(const [index,box,color] of [[0,{left:20,top:20,right:50,bottom:50},'#fff'],[1,{left:40,top:40,right:70,bottom:70},'#aaa'],[0,{left:46,top:45,right:80,bottom:48},'#333']]) {
          const draw=p=>{p.fillStyle=color;p.fillRect(box.left,box.top,box.right-box.left,box.bottom-box.top);};draw(lp);capture.record(index,box,draw);
        }
        const late=await capture.finish(layer);
        const lateScene=api.commitScene(api.emptyScene(400,240),late.map(b=>({id:entries[b.index].id,geometry:api.blockGeometry(entries[b.index]),mask:b.mask,cleanup:b.cleanup,status:'cleaned'})),'review');
        const latePixels=await raster(await api.composeScene(lateScene,entries)),lateExpected=lp.getImageData(0,0,400,240).data;
        check(latePixels.every((v,i)=>v===lateExpected[i]),'accepted residual repairs and overlap ownership must survive capture');
        const beforeBytes=await scene.blocks[0].cleanup.blob.arrayBuffer();
        const session=api.createTypesetSession(), results=document.createElement('div'); document.body.append(results);
        await session.appendSaved(image,{...page,cleanKey:api.sceneRenderKey(scene,entries)},results,()=>{});
        check(results.textContent.includes('Xử lý từng khối'),'Studio must expose scene controls');
        check(results.querySelector('[data-ga-button="scene_save_mask"]'),'Studio must expose mask persistence');
        await session.lastPage().flush();
        check(new Uint8Array(await session.lastPage().scene.blocks[0].cleanup.blob.arrayBuffer()).every((v,i)=>v===new Uint8Array(beforeBytes)[i]),'render refresh must preserve block raster');
        const clickStage=async name=>{
          const button=results.querySelector('[data-ga-button="'+name+'"]');button.click();
          const start=Date.now();while(button.disabled && Date.now()-start<10000) await new Promise(r=>setTimeout(r,25));
          check(!button.disabled,'Studio operation timed out: '+name);
        };
        await clickStage('scene_restore');
        check(session.lastPage().scene.blocks[0].status==='original','Studio restore action must update only selected block');
        check(session.lastPage().scene.blocks[1].cleanup,'Studio restore must keep neighbor cleanup');
        await clickStage('scene_undo');
        check(session.lastPage().scene.blocks[0].cleanup,'Studio image undo must restore cleanup');
        await clickStage('scene_lock');
        check(session.lastPage().scene.blocks[0].locked,'Studio lock action must persist');
        const lockedRevision=session.lastPage().scene.revision;
        await clickStage('scene_detect');
        check(session.lastPage().scene.revision===lockedRevision,'Studio must refuse detection on a locked block');
        session.reset(); results.remove();
        let saved;
        const automatic=api.createTypesetSession();
        await automatic.append(image,{language:'vi',sfxMode:'keep',cleanupStrategy:'koharu',provider:async()=>({entries,ocr:true}),reportFeature(){},onSave:async value=>saved=value},null,()=>{});
        check(saved.scene.blocks.length===2 && saved.scene.blocks.every(block=>block.mask && block.cleanup),'automatic translation must save editable block masks and patches');
        check(saved.entries.every(entry=>saved.scene.blocks.some(block=>block.id===entry.id)),'font profiling must preserve block identity');
        automatic.reset();
        return {blocks:scene.blocks.length,maskPixels:Array.from(mask).filter((v,i)=>(i&3)===3&&v).length,projectBytes:project.size,unchangedOutsideMask:true,roundtrip:true,undoRedo:true,psdLayers:2,studioControls:true};
      } finally { worker.terminate(); }
    })()`);
    console.log('Scene pipeline Chromium regression passed', result);
    if (process.env.SCENE_FIXTURE) {
      const source = require('node:fs').readFileSync(process.env.SCENE_FIXTURE).toString('base64');
      cdp.on('Runtime.consoleAPICalled', event => console.log(...event.args.map(arg => arg.value).filter(Boolean)));
      const fixture = await cdp.evaluate(`(async () => {
        const api = await import('/assets/${bundle}');
        const worker = new Worker('/assets/ja-en-worker.js?scene-fixture&cpu=1', { type:'module' });
        const run = (type,input) => new Promise((resolve,reject) => {
          const timeout=setTimeout(()=>reject(new Error(type+' timeout')),180000);
          worker.onmessage=({data})=>{if(data.progress){console.log(data.progress);return;}clearTimeout(timeout);data.error?reject(new Error(data.error)):resolve(data.result);};worker.postMessage({type,input});
        });
        try {
          const raw = Uint8Array.from(atob('${source}'),c=>c.charCodeAt(0));
          const image = new Blob([raw],{type:'image/png'}), bmp = await createImageBitmap(image);
          const canvas=new OffscreenCanvas(bmp.width,bmp.height),ctx=canvas.getContext('2d');ctx.drawImage(bmp,0,0);bmp.close();
          const reports=[];
          for (const [name,blob] of [['PNG',image],['WebP',await canvas.convertToBlob({type:'image/webp',quality:.92})]]) {
            const layout=await run('layout',{image:blob,recognize:false,sfxMode:'keep',liveTab:true});
            const entries=api.identifyBlocks(layout.map(e=>({...e,translation:''})));
            let scene=api.emptyScene(canvas.width,canvas.height);
            const start=performance.now();
            scene=api.commitScene(scene,await run('scene-detect',{image:blob,entries,scene}),'detect');
            const ids=scene.blocks.filter(b=>b.mask).map(b=>b.id);
            scene=api.commitScene(scene,await run('scene-inpaint',{image:blob,entries,scene,ids,keepScreentone:true}),'clean');
            const out=new OffscreenCanvas(canvas.width,canvas.height),o=out.getContext('2d');
            const original=await createImageBitmap(blob);o.drawImage(original,0,0);original.close();
            const before=o.getImageData(0,0,out.width,out.height).data;
            const overlay=await createImageBitmap(await api.composeScene(scene,entries));o.drawImage(overlay,0,0);overlay.close();
            const after=o.getImageData(0,0,out.width,out.height).data;
            const masks=await createImageBitmap(await api.composeScene(scene,entries,true));ctx.clearRect(0,0,canvas.width,canvas.height);ctx.drawImage(masks,0,0);masks.close();const alpha=ctx.getImageData(0,0,canvas.width,canvas.height).data;
            let changedOutside=0, residual=0;
            for(let i=0;i<after.length;i+=4) if(!alpha[i+3] && [0,1,2,3].some(c=>before[i+c]!==after[i+c])) changedOutside++;
            for(let y=441;y<496;y++) for(let x=729;x<748;x++) if(after[(y*out.width+x)*4]<120) residual++;
            reports.push({name,regions:entries.length,masks:ids.length,changedOutside,residual,ms:Math.round(performance.now()-start)});
            if(changedOutside) throw new Error(name+' changed art outside mask');
          }
          if (${Boolean(process.env.SCENE_SFX)}) {
            const source={left:215/956,top:83/691,right:244/956,bottom:145/691};
            const entries=api.identifyBlocks([{source,room:source,kind:'free_text',ja:'待てよ',translation:''}]);
            let scene=api.emptyScene(canvas.width,canvas.height);
            scene=api.commitScene(scene,await run('scene-detect',{image,entries,scene}),'detect SFX');
            if(!scene.blocks[0].mask) throw new Error('real SFX mask missing');
            scene=api.commitScene(scene,await run('scene-inpaint',{image,entries,scene,keepScreentone:true}),'clean SFX');
            console.log('Real outlined SFX mask and patch',scene.blocks[0].mask.blob.size,scene.blocks[0].cleanup.blob.size);
          }
          return reports;
        } finally {worker.terminate();}
      })()`);
      console.log('User fixture', fixture);
      assert.ok(fixture.every(r=>r.masks>0 && r.residual===0),'the reported white dialogue must be clean in PNG and WebP');
    }
  } finally {
    if (cdp) { await cdp.send('Browser.close').catch(()=>{}); cdp.close(); }
    if (chrome && !chrome.killed) chrome.kill();
    server.close(); rmSync(artifact,{force:true});
    // Chrome may still be releasing files; only delete this exact mkdtemp directory.
    try { rmSync(profileDir,{recursive:true,force:true,maxRetries:5,retryDelay:200}); } catch {}
  }
})().catch(error => { console.error(error); process.exitCode=1; });

