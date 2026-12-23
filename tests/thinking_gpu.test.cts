const {test}=require('node:test');
const assert=require('node:assert/strict');
const {runInNewContext}=require('node:vm');
const {bundleFrontend}=require('./helpers/bundle-frontend.cts');
const source=bundleFrontend(`export * from './thinking-progress.js'; export * from './translation/gpu-device.js'; export { setUiLanguage } from './i18n.js';`)+'\nfrontend';
test('Thinking progress is monotonic, stage-based and never pretends inference has finished',()=>{
 const api=runInNewContext(source,{}),out=[];const p=api.thinkingProgress(s=>out.push(s));
 p('Đang nạp Koharu Layout HighRes');p('Koharu Layout HighRes · nhận diện chữ, SFX và mask trên GPU…');
 p('Koharu Layout HighRes đang xử lý trên GPU…');p('Đang chiếu và chỉnh mask HighRes theo nét ảnh gốc…');
 p('Đang đọc vùng chữ 4/8…');p('Google Dịch vùng 4/8…');p('Đang nạp LaMa');p('LaMa · đang vá vùng Mask 7/7…');p('Đang dựng trang');
 assert.deepEqual(out,['Thinking 2%','Thinking 10%','Thinking 10%','Thinking 45%','Thinking 58%','Thinking 71%','Thinking 80%','Thinking 96%','Thinking 98%']);
 const batch=[];const next=api.thinkingProgress(s=>batch.push(s),1,2);next('Đang dựng trang');next('Đang nạp model');assert.deepEqual(batch,['Thinking 99%','Thinking 99%']);
});
test('API wait time does not advance the percentage or reveal provider details', () => {
 const api = runInNewContext(source, {}), out = [];
 const report = api.thinkingProgress(message => out.push(message));
 report('API example đang dịch…');
 report('API 57s');
 report('API 58s private data');
 assert.deepEqual(out, ['Thinking 65%', 'Thinking 65% · Đang chờ AI: 57s', 'Thinking 65%']);
});
test('A model download is shown in both languages without advancing the percentage', () => {
 for (const [lang, shown] of [['vi', 'Đang tải mô hình lần đầu: 40/175 MB'], ['en', 'Downloading the model, only the first time: 40/175 MB']]) {
  const api = runInNewContext(source, { document: { getElementById: () => null } }), out = [];
  api.setUiLanguage(lang, { querySelectorAll: () => [] });
  const report = api.thinkingProgress(message => out.push(message));
  report('Đang tải mô hình lần đầu: 40/175 MB');
  report('GPU chưa chạy được Layout HighRes; đang dùng cùng model trên CPU…');
  assert.deepEqual(out, [`Thinking 2% · ${shown}`, 'Thinking 2%']);
 }
});
test('A slow graphics card is named without advancing the percentage', () => {
 const api = runInNewContext(source, {}), out = [];
 const report = api.thinkingProgress(message => out.push(message));
 report('Koharu Layout HighRes · nhận diện chữ, SFX và mask trên GPU…');
 report('Card đồ họa chạy chậm (20s), có thể chương trình khác đang dùng');
 assert.deepEqual(out, ['Thinking 10%', 'Thinking 10% · Card đồ họa chạy chậm (20s), có thể chương trình khác đang dùng']);
});
test('GPU inference binds the high-performance adapter with its actual compute limits',async()=>{
 let selected,descriptor;const device={marker:'gpu'};
 const limits=Object.fromEntries(['maxBufferSize','maxStorageBufferBindingSize','maxComputeWorkgroupStorageSize','maxComputeInvocationsPerWorkgroup','maxComputeWorkgroupsPerDimension','maxComputeWorkgroupSizeX','maxComputeWorkgroupSizeY','maxComputeWorkgroupSizeZ'].map(k=>[k,2048]));
 const api=runInNewContext(source,{navigator:{gpu:{requestAdapter:async options=>{selected=options;return {info:{vendor:'nvidia',isFallbackAdapter:false},limits,features:new Set(['subgroups']),requestDevice:async d=>{descriptor=d;return device;}};}}}});
 assert.equal(await api.inferenceGpuDevice(),device);assert.equal(selected.powerPreference,'high-performance');assert.deepEqual({...descriptor.requiredLimits},limits);assert.deepEqual(Array.from(descriptor.requiredFeatures),['subgroups']);
});
test('GPU inference rejects software fallback instead of calling it hardware acceleration',async()=>{
 const api=runInNewContext(source,{navigator:{gpu:{requestAdapter:async()=>({info:{isFallbackAdapter:true}})}}});
 await assert.rejects(api.inferenceGpuDevice(),/GPU/);
});

test('Intel UHD uses measured parallel CPU fallback without excluding discrete Intel Arc',()=>{
 const api=runInNewContext(source,{});
 assert.equal(api.preferParallelCpu({vendor:'intel',architecture:'gen-12lp'},8),true);
 for(const [vendor,architecture,threads] of [['intel','gen-12lp',2],['intel','xe-hpg',8],['nvidia','lovelace',8],['amd','rdna3',8]])assert.equal(api.preferParallelCpu({vendor,architecture},threads),false);
});

test('NVIDIA default adapter wins when high-performance hint exposes Intel',async()=>{
 const intel={info:{vendor:'intel'}},nvidia={info:{vendor:'nvidia'}};
 const api=runInNewContext(source,{navigator:{gpu:{requestAdapter:async options=>options?intel:nvidia}}});
 assert.equal(await api.preferredGpuAdapter(),nvidia);
});

test('adapter selection checks the remaining hardware hint for NVIDIA and skips software devices', async () => {
 const intel = {info:{vendor:'intel'}};
 const software = {info:{vendor:'nvidia',isFallbackAdapter:true}};
 const nvidia = {info:{vendor:'0x10de'}};
 const api = runInNewContext(source,{navigator:{gpu:{requestAdapter:async options =>
   options?.powerPreference==='low-power' ? nvidia : options ? software : intel,
 }}});
 assert.equal(await api.preferredGpuAdapter(),nvidia);
});
