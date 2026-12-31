const {test}=require('node:test'),assert=require('node:assert/strict'),{runInNewContext}=require('node:vm'),{bundleFrontend}=require('../helpers/bundle-frontend.cts');
const code=bundleFrontend(`export * from './models/native-engine.js';`)+'\nfrontend';

function context(search:string,routes:Record<string,(init:any)=>any>,clock?:{now:number}){
  const calls:string[]=[];
  const fetch=async(url:string,init:any={})=>{
    calls.push(`${init.method||'GET'} ${url}`);
    const path=url.replace('https://lilyzono-engine.localhost','').split('?')[0];
    const reply=routes[path];
    if(!reply)throw new TypeError('Failed to fetch');
    const {status=200,body,headers={}}=reply(init);
    return {ok:status<300,status,json:async()=>body,text:async()=>String(body),arrayBuffer:async()=>body.buffer,headers:{get:(k:string)=>headers[k]??null}};
  };
  const api=runInNewContext(code,{location:{search},fetch,performance:clock?{now:()=>clock.now}:performance,setTimeout:clock?(fn:()=>void,ms:number)=>{clock.now+=ms;setImmediate(fn);}:setTimeout,AbortSignal,Blob,Float32Array,Uint32Array,Uint8Array,Uint8ClampedArray,ArrayBuffer,console:{warn(){}}});
  return {api,calls};
}
const ready={engine:'0.1.0',state:{phase:'ready'},highres:'cuda',lama:'cuda'};

test('outside the app the engine is never contacted',async()=>{
  const {api,calls}=context('?v=1',{'/status':()=>({body:ready})});
  assert.equal(api.engineRequested(),false);
  assert.equal(api.withEngineFlag('/assets/w.js?v=1'),'/assets/w.js?v=1');
  assert.equal(await api.engineReady('highres'),false);
  assert.equal(await api.engineLamaIsReady(),false);
  assert.deepEqual(calls,[]);
});

test('workers started from the app pass the flag on and use a ready engine',async()=>{
  const {api,calls}=context('?v=1&engine=1',{
    '/status':()=>({body:ready}),
    '/highres/page':(init:any)=>({body:new Float32Array(2700).fill(init.body.length),headers:{'X-Engine-Id':'5','X-Engine-Provider':'directml'}}),
    '/highres/masks':(init:any)=>({body:new Float32Array(init.body.length*4).map((_,i)=>init.body[Math.floor(i/4)])}),
  });
  assert.equal(api.withEngineFlag('/assets/w.js?v=1'),'/assets/w.js?v=1&engine=1');
  assert.equal(await api.engineReady('highres'),true);
  const masks=await api.engineHighResMasks('4',[7,2,7],2);
  assert.deepEqual([...masks.keys()],[7,2]);assert.deepEqual([...masks.get(2)],[2,2,2,2]);
  assert.equal(calls.filter(c=>c.endsWith('/status')).length,1,'a ready engine is not asked again');
  const page=await api.engineHighResPage(new Uint8Array(2*3*3),2,3,true);
  assert.equal(page.id,'5');assert.equal(page.provider,'directml');assert.equal(page.labels.length,1500);assert.equal(page.boxes.length,1200);assert.equal(page.labels[0],18,'the RGB bytes are sent as they are');
  assert.ok(calls.includes('POST https://lilyzono-engine.localhost/highres/page?width=2&height=3&device=cpu'));
});

test('in the app, work waits until the service worker takes the requests of Studio',async()=>{
  const wait=async(shell:string|undefined,register:(sw:any,tries:number)=>any,controller:unknown=null)=>{
    const clock={now:0};let tries=0;
    const sw:any={controller,register:async(url:string)=>{assert.equal(url,'./sw.js');return register(sw,++tries);}};
    const api=runInNewContext(code,{location:{search:''},document:{documentElement:{dataset:{shell}}},navigator:{serviceWorker:sw},performance:{now:()=>clock.now},setTimeout:(fn:()=>void,ms:number)=>{clock.now+=ms;setImmediate(fn);}});
    await api.nestedWorkersReady();
    return {tries,now:clock.now,controlled:Boolean(sw.controller)};
  };
  const never=()=>({active:null});
  assert.equal((await wait(undefined,never)).tries,0,'a browser needs none');
  assert.equal((await wait('desktop',never,{})).tries,0);
  // The first registration is lost, the next is still installing, and then the page has to ask.
  const late=await wait('desktop',(sw,tries)=>{
    if(tries===1)throw new Error('aborted');
    return {active:tries<4?null:{postMessage:(message:string)=>{assert.equal(message,'claim');sw.controller={};}}};
  });
  assert.deepEqual([late.tries,late.controlled],[4,true]);
  const without=await wait('desktop',never);
  assert.ok(!without.controlled&&without.now>=15_000&&without.now<15_100,String(without.now));
});

test('work waits for the models the app is still preparing instead of downloading them again',async()=>{
  const loading={engine:'0.1.0',state:{phase:'loading'},highres:null,lama:null};
  const states=[loading,{...loading,state:{phase:'downloading',file:'koharu-layout-highres.onnx',received:50e6,total:175e6}},null,loading,{...loading,highres:'directml'}];
  const {api}=context('?engine=1',{'/status':()=>{const body=states.shift();if(!body&&states.length)throw new TypeError('timeout');return {body:body??ready};}},{now:0});
  const said:string[]=[];
  assert.equal(await api.engineReady('highres',(message:string)=>said.push(message)),true);
  assert.deepEqual(said,['Đang nạp mô hình…','Đang tải mô hình lần đầu: 50/175 MB','Đang tải mô hình lần đầu: 50/175 MB','Đang nạp mô hình…']);
  assert.equal(states.length,0,'HighRes is used while LaMa is still loading');
  assert.equal(await api.engineReady('lama'),true);
});

test('the browser takes over when the app cannot prepare a model, or stops trying',async()=>{
  const at=(state:any,clock={now:0})=>({api:context('?engine=1',{'/status':()=>({body:{engine:'0.1.0',state,highres:null,lama:null}})},clock).api,clock});
  assert.equal(await at({phase:'failed',error:'no connection'}).api.engineReady('highres'),false);
  assert.equal(await at({phase:'ready'}).api.engineReady('lama'),false,'no graphics card takes LaMa');
  const stuck=at({phase:'downloading',file:'x',received:1,total:2});
  assert.equal(await stuck.api.engineReady('highres'),false);
  assert.ok(stuck.clock.now>=120_000&&stuck.clock.now<125_000,String(stuck.clock.now));
});

test('LaMa that could not be downloaded is asked for again after half a minute',async()=>{
  const clock={now:0},without={...ready,lama:null,state:{phase:'ready',retry:true}},states=[without,ready];
  const {api,calls}=context('?engine=1',{'/status':()=>({body:states.shift()})},clock);
  assert.equal(await api.engineReady('lama'),false,'the browser takes over meanwhile');
  assert.equal(await api.engineReady('highres'),true);
  assert.equal(calls.length,1);
  clock.now+=30_000;
  assert.equal(await api.engineReady('lama'),true);
  assert.equal(calls.length,2);
});

test('an optional LaMa readiness check neither prepares nor caches an idle engine',async()=>{
  const idle={engine:'0.1.0',state:{phase:'idle'},highres:null,lama:null};
  const {api,calls}=context('?engine=1',{'/status':()=>({body:calls.at(-1)?.endsWith('?prepare=0')?idle:ready})});
  assert.equal(await api.engineLamaIsReady(),false);
  assert.equal(await api.engineReady('lama'),true);
  assert.equal(await api.engineLamaIsReady(),true);
  assert.deepEqual(calls.map(call=>call.replace('https://lilyzono-engine.localhost','')),['GET /status?prepare=0','GET /status']);
});

test('an optional review can see LaMa prepared by another worker',async()=>{
  const {api,calls}=context('?engine=1',{'/status':()=>({body:ready})});
  assert.equal(await api.engineLamaIsReady(),true);
  assert.deepEqual(calls,['GET https://lilyzono-engine.localhost/status?prepare=0']);
});

test('pack installs go through the engine',async()=>{
  let cuda:any={driver:true,state:'absent',bytes:2204171584};
  const {api,calls}=context('?engine=1',{
    '/status':()=>({body:{...ready,cuda}}),
    '/cuda/install':()=>{cuda={...cuda,state:'downloading',done:0,total:2204171584};return {body:cuda};},
  });
  assert.equal((await api.engineInstallCuda()).state,'downloading');
  assert.ok(calls.includes('POST https://lilyzono-engine.localhost/cuda/install'));
  let openvino:any={state:'absent',bytes:79166192};
  const ov=context('?engine=1',{
    '/status':()=>({body:{...ready,highres:'cpu',openvino}}),
    '/openvino/install':()=>{openvino={...openvino,state:'downloading',done:0,total:79166192};return {body:openvino};},
  });
  assert.equal((await ov.api.engineInstallOpenVino()).state,'downloading');
  assert.ok(ov.calls.includes('POST https://lilyzono-engine.localhost/openvino/install'));
});

test('an app without the engine, or a failing engine, falls back to the browser',async()=>{
  const missing=context('?engine=1',{});
  assert.equal(await missing.api.engineReady('lama'),false);
  assert.equal(await missing.api.engineReady('lama'),false);
  assert.equal(missing.calls.length,1,'a missing engine is asked once');
  const failing=context('?engine=1',{'/status':()=>({body:ready}),'/lama':()=>({status:500,body:'out of memory'})});
  assert.equal(await failing.api.engineReady('lama'),true);
  await assert.rejects(failing.api.engineLama(new Float32Array(12),new Float32Array(4),2,2,true),/out of memory/);
  failing.api.disableEngine('test');
  assert.equal(await failing.api.engineReady('lama'),false);
});

test('speech goes to its own routes, whatever became of the page models',async()=>{
  const sent:any={};
  const keep=(name:string,reply:any)=>(init:any)=>{sent[name]=init.body;return reply;};
  const {api,calls}=context('?engine=1',{
    '/status':()=>({body:{...ready,speech:true,highres:null,state:{phase:'loading'}}}),
    '/speech/open':()=>({body:{}}),
    '/speech/heard':keep('heard',{body:{speech:true,quiet:0.5}}),
    '/speech/listen':keep('listen',{body:{text:'Open settings'}}),
    '/speech/close':()=>({body:{}}),
  });
  assert.equal(await api.engineHasSpeech(),true);
  await api.engineOpenListening();
  const samples=new Float32Array([0.25,1]);
  assert.deepEqual(await api.engineHeard(samples),{speech:true,quiet:0.5});
  assert.equal(await api.engineListen(samples,'en'),'Open settings');
  await api.engineCloseListening();
  assert.deepEqual([[...sent.heard],[...sent.listen]],[[0.25,1],[0.25,1]]);
  assert.deepEqual(calls.map(call=>call.replace('https://lilyzono-engine.localhost','')),['GET /status',
    'POST /speech/open','POST /speech/heard','POST /speech/listen?language=en','POST /speech/close']);
});

test('the languages of speech are asked for only where the app has them',async()=>{
  const languages=[{code:'vi',ready:true,bytes:36794068,received:null},{code:'ja',ready:false,bytes:38764152,received:null}];
  const {api,calls}=context('?engine=1',{
    '/status':()=>({body:{...ready,speech:true,speechLanguages:true}}),
    '/speech/languages':()=>({body:languages}),
    '/speech/fetch':()=>({body:{}}),
  });
  assert.deepEqual(await api.engineSpeechLanguages(),languages);
  await api.engineFetchSpeech('ja');
  assert.deepEqual(calls.map(call=>call.replace('https://lilyzono-engine.localhost','')),['GET /status','GET /speech/languages','POST /speech/fetch?only=ja']);
  const older=context('?engine=1',{'/status':()=>({body:{...ready,speech:true}})});
  assert.equal((await older.api.engineSpeechLanguages()).length,0);
  assert.equal(older.calls.length,1);
});

test('an app without the speech models says so, and errors reach the caller',async()=>{
  for(const status of [ready,{...ready,speech:false}])
    assert.equal(await context('?engine=1',{'/status':()=>({body:status})}).api.engineHasSpeech(),false);
  const fail=()=>({status:500,body:'The model is damaged'});
  const {api}=context('?engine=1',{'/speech/listen':fail,'/speech/open':fail,'/speech/heard':fail});
  const samples=new Float32Array(1);
  for(const call of [()=>api.engineListen(samples,'vi'),()=>api.engineOpenListening(),()=>api.engineHeard(samples)])
    await assert.rejects(call(),/damaged/);
});

test('the app reads text when its reader is ready, and the browser when it cannot',async()=>{
  const clock={now:0};let reader:any={phase:'idle'},opened=0,asked=NaN,rows=new Float64Array(2*300*6).map((_,i)=>i);
  const routes={
    '/status':()=>{if(++asked===3)reader={phase:'ready',provider:'directml'};return {body:{...ready,reader}};},
    '/read/open':()=>{opened++;reader={phase:'loading'};return {body:{}};},
    '/read/views':()=>({body:rows}),
    '/read/crops':(init:any)=>({body:init.body.size===24?[{text:'あ',confidence:.9},{text:'い',confidence:.8}]:[]}),
  };
  const {api,calls}=context('?engine=1',routes,clock);
  const progress:string[]=[];
  // The browser has its own copy: no page waits for the app to get ready.
  assert.equal(await api.engineReads(async()=>true),false);
  assert.equal(opened,1);
  // Without one this waits, so that nothing is downloaded twice.
  clock.now+=1000;
  asked=0;
  assert.equal(await api.engineReads(async()=>false,(note:string)=>progress.push(note)),true);
  assert.ok(progress.length);
  const views=[{left:0,top:0,width:4,height:2},{left:1,top:0,width:2,height:2}];
  const found=await api.engineReadViews(new Uint8ClampedArray(32),4,2,views,false);
  assert.deepEqual([found.length,found[1][0]],[2,1800]);
  assert.ok(calls.includes('POST https://lilyzono-engine.localhost/read/views?width=4&height=2&views=0,0,4,2;1,0,2,2&device=gpu'));
  // A picture the app has itself is only named; one it let go of is no error.
  assert.equal((await api.engineReadHeld('1-7',4,2,views,false))[1][0],1800);
  assert.ok(calls.at(-1)!.endsWith('/read/views?width=4&height=2&views=0,0,4,2;1,0,2,2&device=gpu&picture=1-7'));
  rows=rows.slice(1);
  assert.equal(await api.engineReadHeld('1-7',4,2,views,false),undefined);
  await assert.rejects(api.engineReadViews(new Uint8ClampedArray(32),4,2,views,false),/wrong size/);
  const crop={data:new Uint8ClampedArray(12),width:3,height:1};
  assert.deepEqual(Array.from(await api.engineReadCrops([crop,crop],true),(read:any)=>read.text+read.confidence),['あ0.9','い0.8']);
  await assert.rejects(api.engineReadCrops([crop],true),/do not match/);
  api.stopEngineReads('lost');
  assert.equal(await api.engineReads(async()=>true),false);

  const older=context('?engine=1',{'/status':()=>({body:ready})});
  assert.equal(await older.api.engineReads(async()=>false),false,'an app without the reader');
  assert.ok(!older.calls.some(call=>call.includes('/read/')));
});
