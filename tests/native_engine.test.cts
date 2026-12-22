const {test}=require('node:test'),assert=require('node:assert/strict'),{runInNewContext}=require('node:vm'),{bundleFrontend}=require('./helpers/bundle-frontend.cts');
const code=bundleFrontend(`export * from './translation/native-engine.js';`)+'\nfrontend';

function context(search:string,routes:Record<string,(init:any)=>any>){
  const calls:string[]=[];
  const fetch=async(url:string,init:any={})=>{
    calls.push(`${init.method||'GET'} ${url}`);
    const path=url.replace('https://lilyzono-engine.localhost','').split('?')[0];
    const reply=routes[path];
    if(!reply)throw new TypeError('Failed to fetch');
    const {status=200,body,headers={}}=reply(init);
    return {ok:status<300,status,json:async()=>body,text:async()=>String(body),arrayBuffer:async()=>body.buffer,headers:{get:(k:string)=>headers[k]??null}};
  };
  const api=runInNewContext(code,{location:{search},fetch,performance,AbortSignal,Blob,Float32Array,Uint32Array,Uint8Array,ArrayBuffer,console:{warn(){}}});
  return {api,calls};
}
const ready={engine:'0.1.0',state:{phase:'ready'},highres:'cuda',lama:'cuda'};

test('outside the app the engine is never contacted',async()=>{
  const {api,calls}=context('?v=1',{'/status':()=>({body:ready})});
  assert.equal(api.engineRequested(),false);
  assert.equal(api.withEngineFlag('/assets/w.js?v=1'),'/assets/w.js?v=1');
  assert.equal(await api.engineReady('highres'),false);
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

test('speech goes to its own routes, and only in an app that has them',async()=>{
  const parts={listen:{state:'absent',bytes:566758675},say:{state:'ready',bytes:398644995}};
  const sent:any={};
  const keep=(name:string,reply:any)=>(init:any)=>{sent[name]=init.body;return reply;};
  const {api,calls}=context('?engine=1',{
    '/status':()=>({body:{...ready,speech:true}}),
    '/speech':()=>({body:parts}),
    '/speech/listen/install':()=>({body:{...parts,listen:{state:'downloading',bytes:566758675,done:0}}}),
    '/speech/listen/open':()=>({body:parts}),
    '/speech/heard':keep('heard',{body:{speech:true,quiet:0.5}}),
    '/speech/listen':keep('listen',{body:{text:'Mở cài đặt'}}),
    '/speech/say':keep('say',{body:new Float32Array([0.5,-0.5])}),
  });
  assert.deepEqual(await api.engineSpeech(),parts);
  assert.equal((await api.engineInstallSpeech('listen')).listen.state,'downloading');
  await api.engineOpenListening();
  const samples=new Float32Array([0.25,1]);
  assert.deepEqual(await api.engineHeard(samples),{speech:true,quiet:0.5});
  assert.equal(await api.engineListen(samples),'Mở cài đặt');
  assert.deepEqual([[...sent.heard],[...sent.listen]],[[0.25,1],[0.25,1]]);
  assert.deepEqual([...await api.engineSay('Xong rồi','vi')],[0.5,-0.5]);
  assert.equal(sent.say,'Xong rồi');
  assert.deepEqual(calls.map(call=>call.replace('https://lilyzono-engine.localhost','')),['GET /status','GET /speech','POST /speech/listen/install',
    'POST /speech/listen/open','POST /speech/heard','POST /speech/listen','POST /speech/say?lang=vi']);
});

test('speech is not asked for without its routes or before the engine has started, and errors reach the caller',async()=>{
  for(const status of [ready,{...ready,speech:true,state:{phase:'loading'}}]){
    const {api,calls}=context('?engine=1',{'/status':()=>({body:status}),'/speech':()=>({body:{}})});
    assert.equal(await api.engineSpeech(),undefined);
    assert.equal(calls.length,1);
  }
  // Without a usable page model the engine still has the small speech model.
  const slow=context('?engine=1',{'/status':()=>({body:{...ready,speech:true,state:{phase:'failed'}}}),'/speech':()=>({body:'parts'})});
  assert.equal(await slow.api.engineSpeech(),'parts');
  const fail=()=>({status:500,body:'The speech model is not downloaded'});
  const {api}=context('?engine=1',{'/speech/listen':fail,'/speech/listen/open':fail,'/speech/heard':fail,'/speech/say':fail,'/speech/say/install':fail});
  const samples=new Float32Array(1);
  for(const call of [()=>api.engineListen(samples),()=>api.engineOpenListening(),()=>api.engineHeard(samples),()=>api.engineSay('a','en'),()=>api.engineInstallSpeech('say')])
    await assert.rejects(call(),/not downloaded/);
});
