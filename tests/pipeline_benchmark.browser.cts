// Times each stage of automatic cleanup and lettering on local pages.
// BENCH_PAGES: a folder of page images or a comma-separated list of files.
// BENCH_APP_PORT: attach to a running Lilyzono Desktop WebView2 CDP port (e.g. 9222) instead of launching Chrome.
// BENCH_TAG: optional suffix appended to the output mode directory (output/bench-<mode>-<tag>/).
// BENCH_LIMIT: max number of pages to run from BENCH_PAGES.
// BENCH_ORIGINAL_GRAPH=1 skips the HighRes MatMul rewrite. BENCH_VERBOSE=1 prints progress and stage metrics.
// BENCH_DETECTOR=legacy uses the light detector instead of HighRes. BENCH_CPU=1 disables the GPU; BENCH_DISCRETE=1 asks Chrome for the high-performance GPU.
// The Chrome profile in output/bench-profile is kept so model downloads and
// shader compilation only count on the first page. Results: output/bench-<mode>/.
const { assert, spawn, path, ROOT, DOCS_DIR, findBrowserExecutable, startStaticDocsServer, CdpClient } = require('./helpers/browser-support.cts');
const fs = require('node:fs');
const { buildSync } = require('esbuild');
const { randomUUID } = require('node:crypto');

const SAMPLE = [
  'Cậu có thấy ngôi sao kia không?',
  'Đừng đùa nữa, mau chạy đi!',
  'Tôi sẽ không để các người cản trở người ấy đâu.',
  'Hả...?',
  'Nếu cậu muốn đánh thì cứ việc, tôi không ngại đâu.',
  'Được lắm.',
];

function pageFiles(spec: string): string[] {
  if (fs.statSync(spec, { throwIfNoEntry: false })?.isDirectory()) {
    return fs.readdirSync(spec).filter((name: string) => /\.(png|jpe?g|webp)$/i.test(name)).sort().map((name: string) => path.join(spec, name));
  }
  return spec.split(',').map(item => item.trim()).filter(Boolean);
}

(async () => {
  assert.ok(process.env.BENCH_PAGES, 'Set BENCH_PAGES to a folder or a comma-separated list of page images.');
  const appPort = process.env.BENCH_APP_PORT ? Number(process.env.BENCH_APP_PORT) : 0;
  const cpu = process.env.BENCH_CPU === '1';
  const limit = Number(process.env.BENCH_LIMIT || 0);
  const files = pageFiles(process.env.BENCH_PAGES).slice(0, limit > 0 ? limit : undefined);
  assert.ok(files.length, 'No page images found.');
  const detector = process.env.BENCH_DETECTOR === 'legacy' ? 'legacy' : 'highres';
  const tag = process.env.BENCH_TAG ? `-${process.env.BENCH_TAG.replace(/[^a-zA-Z0-9._-]+/g, '-')}` : '';
  const mode = (appPort ? 'app-' : '') + (cpu ? 'cpu' : process.env.BENCH_DISCRETE === '1' ? 'discrete' : 'default') + (detector === 'legacy' ? '-legacy' : '') + tag;
  const outDir = path.join(ROOT, 'output', `bench-${mode}`);
  fs.mkdirSync(outDir, { recursive: true });
  const entry = `export * from './local-typeset/image-scene.js'; export { typeset } from './core/typeset.js'; export { preferredGpuAdapter } from './translation/gpu-device.js';`;
  let bundle = '';
  let artifact = '';
  let apiScript = '';
  let server: any;
  if (appPort) {
    const built = buildSync({ stdin: { contents: entry, resolveDir: path.join(ROOT, 'frontend') }, bundle: true, format: 'iife', globalName: '__lilyBench', write: false });
    apiScript = built.outputFiles[0].text;
  } else {
    bundle = `bench-${randomUUID()}.js`;
    artifact = path.join(DOCS_DIR, 'assets', bundle);
    buildSync({ stdin: { contents: entry, resolveDir: path.join(ROOT, 'frontend') }, bundle: true, format: 'esm', outfile: artifact });
    server = await startStaticDocsServer();
  }
  const profileDir = path.join(ROOT, 'output', 'bench-profile');
  let chrome: any, cdp: any;
  try {
    let port = appPort;
    if (!appPort) {
      chrome = spawn(findBrowserExecutable(), ['--headless=new', ...(cpu ? ['--disable-gpu'] : []), ...(process.env.BENCH_DISCRETE === '1' ? ['--force_high_performance_gpu'] : []),
        '--enable-unsafe-webgpu', '--no-first-run', '--remote-debugging-port=0', `--user-data-dir=${profileDir}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
      port = await new Promise((resolve, reject) => {
        let output = '';
        const timer = setTimeout(() => reject(new Error('Chromium startup timeout')), 15000);
        chrome.stderr.on('data', (data: Buffer) => { output += data; const match = /DevTools listening on ws:\/\/[^:]+:(\d+)/.exec(output); if (match) { clearTimeout(timer); resolve(Number(match[1])); } });
      });
    }
    const targets = appPort
      ? await fetch(`http://127.0.0.1:${port}/json/list`).catch(() => fetch(`http://[::1]:${port}/json/list`)).then(r => r.json())
      : await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const target = appPort
      ? targets.find((t: any) => t.type === 'page' && typeof t.url === 'string' && t.url.startsWith('https://lilyzono.pages.dev/'))
      : targets.find((t: any) => t.type === 'page');
    assert.ok(target, appPort ? `No Studio page target found on port ${port}.` : `No page target found on port ${port}.`);
    cdp = new CdpClient(target.webSocketDebuggerUrl); await cdp.connect();
    await cdp.send('Page.enable'); await cdp.send('Runtime.enable');
    if (!appPort) {
      const ready = new Promise(resolve => cdp.on('Page.loadEventFired', resolve));
      await cdp.send('Page.navigate', { url: `http://127.0.0.1:${(server.address() as any).port}/` }); await ready;
    }
    if (process.env.BENCH_VERBOSE === '1') cdp.on('Runtime.consoleAPICalled', (event: any) => console.log(...event.args.map((arg: any) => arg.value).filter(Boolean)));
    if (appPort) {
      await cdp.evaluate(`${apiScript}\nwindow.api = __lilyBench; void 0;`);
    }
    const setup = await cdp.evaluate(`(async()=>{
      await caches.delete('lilyzono-highres-masks-v1');
      ${appPort ? '' : `window.api=await import('/assets/${bundle}');`}
      window.worker=new Worker('/assets/ja-en-worker.js?bench${appPort ? '&engine=1' : ''}${process.env.BENCH_ORIGINAL_GRAPH === '1' ? '&highresOriginal=1' : ''}',{type:'module'});
      window.run=(type,input)=>new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(Error(type+' timed out')),1200000);
        worker.onmessage=({data})=>{if(data.progress){(window.progressLog??=[]).push([Math.round(performance.now()),data.progress]);return;}clearTimeout(timer);data.error?reject(Error(data.error)):resolve(data.result);};worker.postMessage({type,input});
      });
      const adapter=await api.preferredGpuAdapter().catch(()=>null);
      return {adapter:adapter?{vendor:adapter.info.vendor,architecture:adapter.info.architecture,description:adapter.info.description}:null,threads:navigator.hardwareConcurrency,isolated:crossOriginIsolated,userAgent:navigator.userAgent};
    })()`);
    console.log('Setup', JSON.stringify(setup));
    const results = [];
    for (const file of files) {
      const name = path.basename(file).replace(/\.[^.]+$/, '');
      const source = fs.readFileSync(file).toString('base64');
      const type = /\.webp$/i.test(file) ? 'image/webp' : /\.jpe?g$/i.test(file) ? 'image/jpeg' : 'image/png';
      const result = await cdp.evaluate(`(async()=>{
        const encode=blob=>new Promise(resolve=>{const r=new FileReader();r.onload=()=>resolve(r.result.split(',')[1]);r.readAsDataURL(blob);});
        const sample=${JSON.stringify(SAMPLE)};
        const image=new Blob([Uint8Array.from(atob('${source}'),c=>c.charCodeAt(0))],{type:'${type}'});
        const bitmap=await createImageBitmap(image),w=bitmap.width,h=bitmap.height;bitmap.close();
        window.progressLog=[];
        const t0=performance.now();
        const layout=await run('layout',{image,recognize:false,sfxMode:'remove',rtl:true,detector:'${detector}'${cpu ? ',cpuOnly:true' : ''}});
        const t1=performance.now();
        const texts=layout.length?await run('ocr-regions',{image,regions:layout}):[];
        const t2=performance.now();
        const entries=api.identifyBlocks(layout.map((e,i)=>({...e,ja:texts[i]??'',translation:e.kind==='dialogue'?sample[i%sample.length]:''})));
        let scene=api.emptyScene(w,h);
        const masks=await run('scene-detect',{image,entries,scene${cpu ? ',cpuOnly:true' : ''}});
        scene=api.commitScene(scene,masks,'masks');
        const t3=performance.now();
        const ids=masks.filter(block=>block.mask).map(block=>block.id);
        const cleaned=ids.length?await run('scene-inpaint',{image,entries,scene,ids,keepScreentone:true${cpu ? ',cpuOnly:true' : ''}}):[];
        scene=api.commitScene(scene,cleaned,'cleanup');
        const t4=performance.now();
        const overlay=await api.composeScene(scene,entries);
        const page=new OffscreenCanvas(w,h),ctx=page.getContext('2d');
        for(const blob of [image,overlay]){const b=await createImageBitmap(blob);ctx.drawImage(b,0,0);b.close();}
        const clean=await page.convertToBlob({type:'image/png'});
        const t5=performance.now();
        const lettered=await api.typeset(image,entries,{background:clean,language:'vi'});
        const t6=performance.now();
        return {width:w,height:h,regions:layout.length,dialogue:layout.filter(e=>e.kind==='dialogue').length,cleaned:cleaned.length,overflow:lettered.overflow,
          detectMs:Math.round(t1-t0),ocrMs:Math.round(t2-t1),maskMs:Math.round(t3-t2),inpaintMs:Math.round(t4-t3),composeMs:Math.round(t5-t4),typesetMs:Math.round(t6-t5),totalMs:Math.round(t6-t0),
          ocr:texts,boxes:layout.map(e=>e.source),progress:window.progressLog.map(([t,m])=>[t-Math.round(t0),m]),clean:await encode(clean),lettered:await encode(lettered.png)};
      })()`);
      fs.writeFileSync(path.join(outDir, `${name}-clean.png`), Buffer.from(result.clean, 'base64'));
      fs.writeFileSync(path.join(outDir, `${name}-lettered.png`), Buffer.from(result.lettered, 'base64'));
      delete result.clean; delete result.lettered;
      results.push({ page: name, ...result });
      console.log(name, JSON.stringify({ ...result, ocr: undefined, boxes: undefined, progress: undefined }));
      if (process.env.BENCH_VERBOSE === '1') for (const [at, message] of result.progress) console.log(`  ${at} ms  ${message}`);
    }
    const warm = results.slice(1);
    const median = (key: string) => {
      const values = warm.map((r: any) => r[key]).sort((a: number, b: number) => a - b);
      return values.length ? values[Math.floor(values.length / 2)] : null;
    };
    const summary = { mode, setup, pages: results.length, firstPageMs: results[0]?.totalMs,
      warmMedianMs: Object.fromEntries(['detectMs', 'ocrMs', 'maskMs', 'inpaintMs', 'composeMs', 'typesetMs', 'totalMs'].map(key => [key, median(key)])), results };
    fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify(summary, null, 2));
    console.log(JSON.stringify({ ...summary, results: undefined }, null, 2));
  } finally {
    if (cdp) {
      if (!appPort) await cdp.send('Browser.close').catch(() => {});
      cdp.close();
    }
    if (chrome && !chrome.killed) chrome.kill();
    if (server) server.close();
    if (artifact) fs.rmSync(artifact, { force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
