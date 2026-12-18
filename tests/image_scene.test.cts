const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {buildSync}=require('esbuild');
const {runInNewContext}=require('node:vm');
const {webcrypto}=require('node:crypto');
const wasmModule=new WebAssembly.Module(readFileSync(join(__dirname,'../dist/site/assets/koharu-page.wasm')));
const bundle=buildSync({stdin:{contents:"export * from './frontend/local-typeset/image-scene.ts'; export * from './frontend/local-typeset/scene-project.ts'; export { setEditorCore } from './frontend/local-typeset/wasm.ts';",resolveDir:process.cwd()},bundle:true,write:false,format:'iife',globalName:'api'}).outputFiles[0].text;
const api=runInNewContext(bundle+';api',{crypto:webcrypto,Blob,TextEncoder,TextDecoder});
api.setEditorCore(new WebAssembly.Instance(wasmModule,{canvas:{measure:()=>0}}).exports);
const source={left:.1,top:.1,right:.3,bottom:.4};
const entry={ja:'原文',translation:'Chào',source,room:source,kind:'dialogue'};
const raster={box:{left:10,top:10,right:20,bottom:30},blob:new Blob(['mask'])};
const block=(e)=>({id:e.id,geometry:api.blockGeometry(e),mask:raster,status:'detected'});

test('block identity survives text, style and reading order edits; duplicates get new IDs',()=>{
  const [a,b]=api.identifyBlocks([entry,entry]);
  assert.notEqual(a.id,b.id);
  const reordered=api.identifyBlocks([b,{...a,translation:'Khác',style:{size:22}}]);
  assert.equal(reordered[1].id,a.id);
  assert.equal(api.blockGeometry(reordered[1]),api.blockGeometry(a));
  const copies=api.identifyBlocks([a,a]); assert.notEqual(copies[0].id,copies[1].id);
});
test('stage commit preserves locked and unrelated block rasters with bounded undo/redo',()=>{
  const [a,b]=api.identifyBlocks([entry,entry]);
  let scene=api.commitScene(api.emptyScene(100,100),[block(a),{...block(b),locked:true}],'detect');
  const locked=scene.blocks[1];
  scene=api.commitScene(scene,[{...scene.blocks[0],cleanup:raster,status:'cleaned'},{...locked,cleanup:raster}],'inpaint');
  assert.equal(scene.blocks[1],locked); assert.equal(scene.blocks[1].cleanup,undefined);
  assert.equal(api.writableEntries(scene,[a,b]).length,1);
  const undo=api.travelScene(scene,'undo'); assert.equal(undo.blocks[0].cleanup,undefined);
  assert.equal(api.travelScene(undo,'redo').blocks[0].cleanup,raster);
  const fork=api.commitScene(undo,[block(a)],'new mask'); assert.equal(fork.future.length,0);
  for(let i=0;i<15;i++) scene=api.commitScene(scene,[block(a)],'detect');
  assert.equal(scene.past.length,10);
});
test('render key ignores wording and font but invalidates changed source geometry',()=>{
  const [a]=api.identifyBlocks([entry]); const scene=api.emptyScene(100,100);
  const key=api.sceneRenderKey(scene,[a]);
  assert.equal(api.sceneRenderKey(scene,[{...a,translation:'Khác',room:{...source,left:.2},style:{font:'Arial'}}]),key);
  assert.notEqual(api.sceneRenderKey(scene,[{...a,source:{...source,left:.2}}]),key);
});
test('scene archive deduplicates immutable rasters and preserves undo plus manual retouch',async()=>{
  const [a]=api.identifyBlocks([entry]);
  let scene=api.commitScene(api.emptyScene(100,100),[block(a)],'detect');
  scene={...api.commitScene(scene,[{...block(a),cleanup:raster,status:'cleaned'}],'clean'),retouch:new Blob(['brush'])};
  const files=[], manifest=api.serializeScene(scene,'pages/0/',files);
  assert.equal(files.length,2);
  const loaded=api.deserializeScene(JSON.parse(JSON.stringify(manifest)),'pages/0/',name=>files.find(f=>f.filename===name).image);
  assert.equal(loaded.blocks[0].mask.blob,loaded.blocks[0].cleanup.blob);
  assert.equal(loaded.past.length,2); assert.equal(await loaded.retouch.text(),'brush');
  assert.equal(api.travelScene(loaded,'undo').retouch,undefined);
});
test('scene import rejects out-of-page rasters, foreign paths and duplicate identities',()=>{
  const [a]=api.identifyBlocks([entry]); const files=[];
  const manifest=api.serializeScene(api.commitScene(api.emptyScene(100,100),[block(a)],'detect'),'pages/0/',files);
  for(const corrupt of [
    data=>data.blocks[0].mask.box.right=101,
    data=>data.blocks[0].mask.file='pages/1/scene/0.png',
    data=>data.blocks.push(data.blocks[0]),
    data=>data.width=Infinity,
  ]) {
    const data=JSON.parse(JSON.stringify(manifest));corrupt(data);
    assert.throws(()=>api.deserializeScene(data,'pages/0/',()=>new Blob()));
  }
});

test('converting a legacy base into blocks remains reversible after saving',()=>{
  const [a]=api.identifyBlocks([entry]);
  const legacy=new Blob(['old flat overlay']);
  const old=api.commitScene(api.emptyScene(100,100,legacy),[block(a)],'detect');
  const migrated={...api.commitScene(old,[{...block(a),cleanup:raster,status:'cleaned'}],'convert'),base:undefined};
  const files=[];
  const saved=api.serializeScene(migrated,'pages/0/',files);
  const restored=api.deserializeScene(saved,'pages/0/',name=>files.find(f=>f.filename===name).image);
  assert.equal(restored.base,undefined);
  assert.equal(api.travelScene(restored,'undo').base,legacy);
});

test('geometry survives WASM key ordering and legacy saved masks but detects coordinate changes',()=>{
  const [a]=api.identifyBlocks([{...entry,balloon:source,panel:source,polygon:[{x:.1,y:.2},{x:.3,y:.4},{x:.5,y:.6}]}]);
  const reorder=value=>JSON.parse(JSON.stringify(value,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().reverse().map(k=>[k,v[k]])):v));
  const b=reorder(a);
  assert.equal(api.blockGeometry(a),api.blockGeometry(b));
  const legacy={...block(a),geometry:JSON.stringify([a.source,a.balloon,a.panel,a.polygon,a.kind])};
  assert.equal(api.hasBlockGeometry(legacy,b),true);
  for(const key of ['source','balloon','panel']) {
    assert.equal(api.hasBlockGeometry(legacy,{...b,[key]:{...b[key],left:.15}}),false);
  }
  assert.equal(api.hasBlockGeometry(legacy,{...b,polygon:[...b.polygon].reverse()}),false);
  assert.equal(api.hasBlockGeometry({...legacy,geometry:'invalid'},b),false);
});
