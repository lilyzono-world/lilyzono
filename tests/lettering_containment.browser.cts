const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { spawn } = require('node:child_process');
const { readFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { CdpClient, findBrowserExecutable } = require('./helpers/browser-support.cts');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');

// Real Chromium Canvas + the freshly built Rust/WASM. No OCR/model mocks:
// compare every changed pixel with independently drawn balloon interiors.
const root = path.resolve(__dirname, '..');
const screenshot = path.join(root, 'build', 'lettering-containment.png');
const bundle = bundleFrontend("export { renderPage } from './local-typeset/lettering.js';");
const browser = findBrowserExecutable();
assert.ok(browser, 'Set CHROME_PATH to a Chromium executable');

const html = `<!doctype html><meta charset="utf-8"><style>
body{font:15px Arial;background:#e9edf3;margin:20px;color:#172238}h1{font-size:23px}
main{display:grid;grid-template-columns:repeat(3,340px);gap:14px}article{background:white;padding:10px;border-radius:8px}
canvas{width:320px;height:304px}h2{font-size:15px;margin:5px}pre{white-space:pre-wrap;font-size:11px}
</style><h1>Kiểm tra dàn chữ trong bóng thoại — Canvas + Rust/WASM</h1><main></main><pre id="result">running</pre>
<script src="/bundle.js"></script><script>
const box=(left,top,right,bottom)=>({left:left/400,top:top/380,right:right/400,bottom:bottom/380});
const create=()=>Object.assign(document.createElement('canvas'),{width:400,height:380});
const fixtures=[
 {name:'Thoại manga · bóng cao',language:'vi',text:'Người nặng hơn lúc nãy… đi lại khó khăn quá…',kind:'narrow',manga:true},
 {name:'English · narrow balloon',language:'en',text:'Please wait for me. We will all find our way back home together!',kind:'narrow'},
 {name:'Bóng lệch · căn phải, chữ nghiêng',language:'vi',text:'Ấy, đừng vội! Chờ tớ đi cùng với nhé!',kind:'polygon',style:{italic:true,align:'right',stroke:2}},
 {name:'Chữ trắng · nền đen',language:'vi',text:'Đêm nay, mọi chuyện sẽ được giải quyết. Đừng rời khỏi nơi này!',kind:'dark',style:{fill:'#ffffff'}},
 {name:'Hai câu · chung bóng thoại',language:'en',text:'Do you think everyone will be fine?',kind:'shared'},
 {name:'Cỡ chữ không vừa · giữ nguyên ảnh',language:'vi',text:'KHÔNG ĐƯỢC TRÀN KHỎI BÓNG',kind:'ellipse',style:{size:150,stroke:20},overflow:true},
 {name:'Dấu tiếng Việt · lớp PSD',language:'vi',text:'Ấy, chờ tớ!',kind:'ellipse',style:{size:45,leading:1,italic:true}},
];
window.renderDone = (async()=>{
 const results=[];
 for(const fixture of fixtures){
  const raw=create(),ctx=raw.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,400,380);
  const shape=new Path2D();let bounds;
  if(fixture.kind==='polygon'){
   shape.moveTo(60,30);shape.lineTo(330,70);shape.lineTo(350,250);shape.lineTo(250,320);shape.lineTo(100,290);shape.lineTo(25,150);shape.closePath();bounds=box(25,30,350,320);
  }else if(fixture.kind==='dark'){
   shape.roundRect(40,35,320,310,20);bounds=box(40,35,360,345);
  }else if(fixture.kind==='narrow'){
   shape.ellipse(200,190,75,165,0,0,Math.PI*2);bounds=box(125,25,275,355);
  }else{
   shape.ellipse(200,190,165,160,0,0,Math.PI*2);bounds=box(35,30,365,350);
  }
  ctx.fillStyle=fixture.kind==='dark'?'#000':'#fff';ctx.fill(shape);ctx.strokeStyle='#000';ctx.lineWidth=4;ctx.stroke(shape);
  const allowed=create(),guard=allowed.getContext('2d');guard.fill(shape);guard.globalCompositeOperation='destination-out';guard.lineWidth=6;guard.stroke(shape);
  const image=await new Promise(resolve=>raw.toBlob(resolve,'image/png'));
  const entry={kind:'dialogue',ja:'みんなで帰ろう',translation:fixture.text,source:box(155,140,245,240),room:bounds,balloon:bounds,style:fixture.style};
  const entries=fixture.kind==='shared'?[{...entry,source:box(95,140,145,240),room:{...bounds,right:.5}},{...entry,source:box(255,140,305,240),room:{...bounds,left:.5},translation:'Yes, everyone will be fine!'}]:[entry];
  const input={image,entries,language:fixture.language};
  const png=await frontend.renderPage(input,'Arial');
  const psd=await frontend.renderPage(input,'Arial',true);
  const before=ctx.getImageData(0,0,400,380).data;
  const after=png.preview.getContext('2d').getImageData(0,0,400,380).data;
  const layered=psd.preview.getContext('2d').getImageData(0,0,400,380).data;
  if(fixture.manga){
   const layer=psd.children.find(layer=>layer.name==='Thoại Lilyzono')?.children?.[0];
   const info=layer?.text;
   const family=info?.style.font.name;
   if(family==='ShantellSans-SemiBold'){
    if(![...document.fonts].some(face=>face.family.replace(/\x22/g,'')==='Shantell Sans'&&face.status==='loaded'))throw new Error('Shantell Sans did not load');
    assertText(info.text,fixture.text.toLocaleUpperCase('vi'));
   }else if(family==='000WildWords2TB-Roman'){
    assertText(info.text,fixture.text);
   }else throw new Error('Unexpected Vietnamese manga font: '+family);
   if(Math.abs(info.style.leading/info.style.fontSize-1.28)>0.001)throw new Error('Unexpected manga line spacing');
   if(entry.style||entry.translation!==fixture.text)throw new Error('Rendering changed the editable dialogue');
  }
  const composite=create(),compositeContext=composite.getContext('2d');
  const drawLayers=layers=>{for(const layer of layers){if(layer.visible===false)continue;if(layer.children)drawLayers(layer.children);else if(layer.canvas)compositeContext.drawImage(layer.canvas,layer.offsetX||0,layer.offsetY||0);}};
  drawLayers(psd.children);
  const layerPixels=compositeContext.getImageData(0,0,400,380).data;
  const interior=guard.getImageData(0,0,400,380).data;
  let changed=0,outside=0,previewMismatch=0,layerMismatch=0;
  for(let i=0;i<after.length;i+=4){
   if(after[i]!==before[i]||after[i+1]!==before[i+1]||after[i+2]!==before[i+2]){changed++;if(interior[i+3]!==255)outside++;}
   if(after[i]!==layered[i]||after[i+1]!==layered[i+1]||after[i+2]!==layered[i+2])previewMismatch++;
   if(Math.max(Math.abs(after[i]-layerPixels[i]),Math.abs(after[i+1]-layerPixels[i+1]),Math.abs(after[i+2]-layerPixels[i+2]))>2)layerMismatch++;
  }
  const result={name:fixture.name,changed,outside,previewMismatch,layerMismatch,overflow:png.overflow};
  if(outside||previewMismatch||layerMismatch||(!fixture.overflow&&(!changed||png.overflow.length))||(fixture.overflow&&(changed||png.overflow.join()!=='1'))){throw new Error(JSON.stringify(result));}
  const article=document.createElement('article'),title=document.createElement('h2');title.textContent=fixture.name;article.append(title,png.preview);document.querySelector('main').append(article);
  results.push(result);
 }
 document.querySelector('#result').textContent=JSON.stringify({ok:true,results});
})().catch(error=>document.querySelector('#result').textContent=JSON.stringify({ok:false,error:String(error),stack:error.stack}));
function assertText(actual,expected){
 if(actual.replace(/\\s+/g,' ')!==expected)throw new Error('Unexpected text in PSD layer: '+actual);
}
</script>`;

(async () => {
  const server = createServer((request, response) => {
    const name = request.url.split('?')[0];
    const assets = { '/assets/koharu-page.wasm': 'application/wasm', '/assets/ShantellSans-SemiBold.ttf': 'font/ttf' };
    const body = name === '/bundle.js' ? bundle : assets[name] ? readFileSync(path.join(root, 'dist', 'site', name)) : html;
    response.setHeader('Content-Type', name === '/bundle.js' ? 'text/javascript' : assets[name] || 'text/html; charset=utf-8');
    response.end(body);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  mkdirSync(path.dirname(screenshot), { recursive: true });
  const profilePrefix = path.join(tmpdir(), 'lilyzono-typeset-');
  const profile = mkdtempSync(profilePrefix);
  let child, cdp, timer;
  try {
    // A virtual-time DOM dump can race real WASM compilation and canvas.toBlob().
    // Wait for this fixture's render promise instead, with a real wall-clock deadline.
    child = spawn(browser, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
      '--user-data-dir=' + profile, '--window-size=1100,1500', '--remote-debugging-port=0', 'about:blank'],
      { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Chromium test timed out')), 60000);
      child.once('error', reject);
      child.once('exit', code => reject(new Error(`Chromium exited before completion: ${code}`)));
    });
    const run = async () => {
      const port = await new Promise(resolve => {
        let stderr = '';
        child.stderr.on('data', data => {
          stderr += data;
          const match = /DevTools listening on ws:\/\/[^:]+:(\d+)/.exec(stderr);
          if (match) resolve(Number(match[1]));
        });
      });
      const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      cdp = new CdpClient(pages.find(target => target.type === 'page').webSocketDebuggerUrl);
      await cdp.connect();
      await cdp.send('Page.enable');
      const loaded = new Promise(resolve => cdp.on('Page.loadEventFired', resolve));
      await cdp.send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` });
      await loaded;
      const result = await cdp.evaluate(`window.renderDone.then(() => JSON.parse(document.querySelector('#result').textContent))`);
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
      writeFileSync(screenshot, Buffer.from(data, 'base64'));
      return result;
    };
    const result = await Promise.race([run(), deadline]);
    console.log(JSON.stringify(result, null, 2));
    assert.equal(result.ok, true, result.error);
    console.log('Screenshot: ' + screenshot);
  } finally {
    clearTimeout(timer);
    cdp?.close();
    child?.kill();
    server.close();
    // The profile was created by this test, strictly under its temp prefix.
    const resolved = path.resolve(profile);
    if (resolved.startsWith(path.resolve(profilePrefix)) && path.dirname(resolved) === path.resolve(tmpdir())) {
      rmSync(resolved, { recursive: true, force: true, maxRetries: 3 });
    }
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
