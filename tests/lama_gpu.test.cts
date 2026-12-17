const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { transformSync } = require('esbuild');
const { runInNewContext } = require('node:vm');
const compile = source => transformSync(source, { loader: 'ts', format: 'cjs' }).code;

const backend = compile(readFileSync('frontend/local-typeset/cleanup.ts','utf8')+'\nexport {canUseLamaGpu,runLaMaOnGpu};');
async function choose({ query='', gpu=true, fallback=false, fails=false }={}) {
  let requests=0;const module={exports:{}};
  runInNewContext(backend,{
    module, location:{search:query}, Worker:class{},
    navigator:{gpu:gpu?{requestAdapter:async options=>{requests++;assert.equal(options.powerPreference,'high-performance');if(fails)throw Error('unsupported');return {info:{isFallbackAdapter:fallback}};}}:undefined},
    require:()=>({preferParallelCpu:()=>false,preferredGpuAdapter:async()=>{requests++;if(fails)throw Error('unsupported');return gpu?{info:{isFallbackAdapter:fallback}}:null;}}),
  });
  return {selected:await module.exports.canUseLamaGpu(),requests};
}
test('LaMa automatically selects a supported high-performance GPU',async()=>{
  assert.deepEqual(await choose(),{selected:true,requests:1});
});
test('LaMa honors CPU overrides and rejects unavailable or fallback adapters',async()=>{
  for(const options of [{query:'?cpu=1'},{query:'?lamaGpu=0'},{gpu:false},{fallback:true},{fails:true}]) {
    assert.equal((await choose(options)).selected,false);
  }
});

const workerCode=compile(readFileSync('frontend/local-typeset/lama-gpu-worker.ts','utf8'));
async function run({ invalid=false, wrongSize=false, fails=false, prepare=false, failedPreparation=false }={}) {
  let disposed=0,response,loads=0;
  const running = [];
  const self={location:{origin:'https://example.test'},postMessage:r=>{
    if (r.phase === 'running') running.push(r.warm);
    response=r;
  }};
  const data=new Float32Array(wrongSize?4:12*12*3).fill(.5);
  if(invalid)data[1]=NaN; // Outside the former sparse validation samples.
  const output={data,dispose(){disposed++;}};
  runInNewContext(workerCode,{
    self,URL,Error,performance,
    require(name){
      if(name==='onnxruntime-web/webgpu')return {
        env:{wasm:{},webgpu:{},versions:{web:'fixture'}},Tensor:class{dispose(){disposed++;}},
        InferenceSession:{create:async()=>{loads++;if(failedPreparation&&loads===1)throw Error('preparation failed');return {run:async()=>{if(fails)throw Error('device lost');return {output};}};}},
      };
      if(name.endsWith('vision-runtime.js'))return {visionThreads:4};
      if(name.endsWith('gpu-device.js'))return {inferenceGpuDevice:async()=>({})};
      if(name.endsWith('inference-weights.js'))return {inferenceWeights:async()=>new ArrayBuffer(0)};
      if(name.endsWith('lama-shape.js'))return {allowLamaWindows:x=>x};
      throw Error(name);
    },
  });
  const request={data:{url:'fixture',rgb:new Float32Array(432),mask:new Float32Array(144),width:12,height:12,fixedWindows:false}};
  if (prepare) {
    await self.onmessage({data:{prepare:true,url:'fixture',fixedWindows:false}});
    assert.equal(response,undefined,'background preparation must not resolve the redraw');
  }
  await self.onmessage(request);await self.onmessage(request);
  return {response,disposed,loads,running};
}
test('LaMa GPU reuses its model and releases every inference tensor',async()=>{
  const {response,disposed,loads}=await run();assert.equal(response.output.length,432);assert.equal(disposed,6);assert.equal(loads,1);
});
test('LaMa preparation shares one session and keeps the longer first-inference deadline', async () => {
  const { response, disposed, loads, running } = await run({prepare:true});
  assert.equal(response.output.length, 432);
  assert.equal(disposed, 6);
  assert.equal(loads, 1);
  assert.deepEqual(running, [false, true]);
});

test('a failed background LaMa preparation retries when actual pixels need repainting', async () => {
  const { response, loads } = await run({prepare:true,failedPreparation:true});
  assert.equal(response.output.length, 432);
  assert.equal(loads, 2);
});

test('LaMa GPU rejects even one invalid output pixel and mismatched output sizes',async()=>{
  for(const options of [{invalid:true},{wrongSize:true}]) {
    const {response,disposed}=await run(options);assert.ok(response.error);assert.equal(response.output,undefined);assert.equal(disposed,6);
  }
});
test('LaMa GPU failures release inputs and report errors for CPU retry',async()=>{
  const {response,disposed}=await run({fails:true});assert.equal(response.error,'device lost');assert.equal(disposed,4);
});

test('LaMa separates loading and warm inference deadlines and clears heartbeat after completion',async()=>{
 const module={exports:{}},timers=new Map(),intervals=new Map();let seq=0,active;
 runInNewContext(backend,{module,location:{search:''},require:()=>({}),
  Worker:class{constructor(){active=this;}postMessage(){}},
  setTimeout:(fn,ms)=>{const id=++seq;timers.set(id,{fn,ms});return id;},clearTimeout:id=>timers.delete(id),
  setInterval:(fn,ms)=>{const id=++seq;intervals.set(id,{fn,ms});return id;},clearInterval:id=>intervals.delete(id),
 });
 const progress=[];const pending=module.exports.runLaMaOnGpu(new Float32Array(3),new Float32Array(1),1,1,false,s=>progress.push(s));
 assert.ok([...timers.values()].some(t=>t.ms===120000));
 active.onmessage({data:{phase:'running',warm:true}});
 assert.ok([...timers.values()].some(t=>t.ms===45000));
 [...intervals.values()][0].fn();assert.equal(progress.length,1);
 active.onmessage({data:{output:new Float32Array(3),warm:true,duration:1}});
 assert.equal((await pending).length,3);assert.equal(timers.size,0);assert.equal(intervals.size,0);
});
