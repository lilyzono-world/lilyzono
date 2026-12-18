const { assert, mkdtempSync, rmSync, tmpdir, path, startStaticDocsServer, CdpClient, launchBrowser } = require('./helpers/browser-support.cts');
const { bundleFrontend } = require('./helpers/bundle-frontend.cts');
// Run with: node tests/masked_patch.browser.cts (needs Chrome and a built site).
(async()=>{
 const server=await startStaticDocsServer(),profile=mkdtempSync(path.join(tmpdir(),'lilyzono-patch-'));
 let chrome,cdp;
 try {
  let port;
  ({proc:chrome,port}=await launchBrowser(profile));
  const target=(await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t=>t.type==='page');
  cdp=new CdpClient(target.webSocketDebuggerUrl);await cdp.connect();
  await cdp.send('Page.enable');await cdp.send('Runtime.enable');
  const ready=new Promise(resolve=>cdp.on('Page.loadEventFired',resolve));
  await cdp.send('Page.navigate',{url:`http://127.0.0.1:${server.address().port}/`});await ready;
  const result=await cdp.evaluate(`(async()=>{
   ${bundleFrontend("export { maskedPatch } from './local-typeset/masked-patch.js'; export { editorCore } from './local-typeset/wasm.js';")}
   await frontend.editorCore();
   const size=160,ctx=new OffscreenCanvas(size,size).getContext('2d');
   const data=ctx.createImageData(size,size);
   for(let i=0;i<size*size;i++){data.data[i*4]=(i*17)%256;data.data[i*4+1]=(i*31)%256;data.data[i*4+2]=(i*7)%256;data.data[i*4+3]=255;}
   ctx.putImageData(data,0,0);
   const draw=target=>{target.fillRect(43,53,3,24);target.fillRect(55,53,3,24);target.fillRect(43,63,15,3);};
   // Simulate a model repainting its entire large context window.
   frontend.maskedPatch({left:40,top:50,right:62,bottom:80},draw,target=>{target.fillStyle='#ff00ff';target.fillRect(0,0,size,size);})(ctx);
   const after=ctx.getImageData(0,0,size,size).data;
   let changed=0,outside=0;
   for(let y=0;y<size;y++)for(let x=0;x<size;x++){
    const i=(y*size+x)*4;
    const selected=((x>=43&&x<46)||(x>=55&&x<58))&&y>=53&&y<77||x>=43&&x<58&&y>=63&&y<66;
    const diff=after[i]!==data.data[i]||after[i+1]!==data.data[i+1]||after[i+2]!==data.data[i+2]||after[i+3]!==data.data[i+3];
    if(diff){changed++;if(!selected)outside++;}
   }
   return {changed,outside};
  })()`);
  assert.equal(result.changed,171);assert.equal(result.outside,0);
  console.log(result);
 }finally{
  cdp?.close();chrome?.kill();server.close();
  await new Promise(resolve=>setTimeout(resolve,500));
  try{rmSync(profile,{recursive:true,force:true});}catch{}
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
