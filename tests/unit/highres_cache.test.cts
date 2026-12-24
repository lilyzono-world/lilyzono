const {test}=require('node:test');const assert=require('node:assert/strict');const {runInNewContext}=require('node:vm');const {bundleFrontend}=require('../helpers/bundle-frontend.cts');
const code=bundleFrontend(`export * from './detection/highres-cache.js';`)+'\nfrontend';
const storage=new Map();const cache={match:async k=>storage.get(k)?.clone(),put:async(k,v)=>{storage.set(k,v);},delete:async k=>storage.delete(k),keys:async()=>[...storage.keys()]};
const fresh=()=>runInNewContext(code,{location:{origin:'https://test.local'},caches:{open:async()=>cache},structuredClone,Blob,Response,FormData});
const entry=()=>[{kind:'dialogue',ja:'',source:{left:0,top:0,right:1,bottom:1},room:{left:0,top:0,right:1,bottom:1},layoutModel:'koharu-highres',layoutMask:{box:{left:0,top:0,right:2,bottom:2},blob:new Blob([Uint8Array.of(1,2,3)],{type:'image/png'})}}];
test('HighRes masks survive worker restart and edits cannot mutate cached originals',async()=>{
 const a=fresh();await a.writeHighresCache('page-a',entry());const one=await a.readHighresCache('page-a');one[0].source.left=.5;
 assert.equal((await a.readHighresCache('page-a'))[0].source.left,0);
 const b=fresh(),two=await b.readHighresCache('page-a');assert.equal(two[0].layoutModel,'koharu-highres');assert.deepEqual([...new Uint8Array(await two[0].layoutMask.blob.arrayBuffer())],[1,2,3]);
 assert.equal(await b.readHighresCache('new-model-version'),undefined);
});
test('HighRes ignores masks cached before the miniature artwork guard', async () => {
  storage.clear();
  await fresh().writeHighresCache('miniature', entry());
  const [current] = storage.keys();
  const saved = storage.get(current);
  storage.clear();
  storage.set('https://test.local/__highres_mask_cache__/4/miniature', saved);
  assert.equal(await fresh().readHighresCache('miniature'), undefined);
});
test('HighRes cache is bounded and ignores corrupt records',async()=>{
 storage.clear();const a=fresh();for(let i=0;i<122;i++)await a.writeHighresCache('page-'+i,entry());assert.equal(storage.size,120);assert.equal(await fresh().readHighresCache('page-1'),undefined);
 // A second pass over a long chapter finds every page.
 const b=fresh();for(let i=2;i<122;i++)assert.ok(await b.readHighresCache('page-'+i));
 storage.set('https://test.local/__highres_mask_cache__/5/bad',new Response('broken'));assert.equal(await fresh().readHighresCache('bad'),undefined);
});

test('a page without detections is not cached',async()=>{
 storage.clear();const a=fresh();await a.writeHighresCache('empty',[]);assert.equal(storage.size,0);assert.equal(await a.readHighresCache('empty'),undefined);
});

test('HighRes skips oversized masks before snapshotting or serializing', async () => {
  let clones = 0, opens = 0;
  const api = runInNewContext(code, {
    structuredClone(value) { clones++; return structuredClone(value); },
    caches: { open: async () => { opens++; return cache; } },
  });
  const large = entry();
  large[0].layoutMask.blob = new Blob([new Uint8Array(8 * 1024 * 1024 + 1)]);
  await api.writeHighresCache('large', large);
  await api.writeHighresCache('too-many', Array(161).fill(entry()[0]));
  assert.equal(clones, 0);
  assert.equal(opens, 0);
});
