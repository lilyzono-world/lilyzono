const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const {transformSync}=require('esbuild');
const {bundleFrontend}=require('../helpers/bundle-frontend.cts');

const probes=runInNewContext(bundleFrontend("export {setEditorCore} from './core/wasm.js'; export {insertInReadingOrder,keepOwnBoxes} from './cleanup/probes.js'; export {completedStages,matchesLayoutSettings} from './quality/quality-check.js';")+'\nfrontend',{TextEncoder,TextDecoder});
probes.setEditorCore(new WebAssembly.Instance(new WebAssembly.Module(readFileSync('dist/site/assets/koharu-page.wasm')),{canvas:{measure:()=>0}}).exports);

function sessionHarness(result={overlay:new Blob(),skipped:[],added:[],rejected:[]},maskless=[],others={}) {
  const calls=[],layoutCalls=[],stageCalls=[],readCalls=[],rendered=[],exports={};
  const cleanup=async(...args)=>{
    calls.push(args);
    const raster={box:{left:10,top:10,right:20,bottom:20},blob:new Blob()};
    return args[8] ? {...result,blocks:[...args[1],...result.added].flatMap((_,index)=>result.rejected.includes(index)?[]:[{index,mask:raster,cleanup:raster}])} : result;
  };
  const modules={
    '../core/geometry.js':{pixelBox:(box,w,h)=>({left:box.left*w,top:box.top*h,right:box.right*w,bottom:box.bottom*h})},
    '../core/wasm.js':{editorCore:async()=>({})},
    '../core/picture-blob.js':{pictureBlob:async()=>new Blob()},
    '../cleanup/probes.js':probes,
    '../quality/quality-check.js':probes,
    '../page-worker/japanese-page.js':{cleanJapanesePage:cleanup,recognizeImageScene:async({entries,ids})=>{readCalls.push([Array.from(ids),entries.length]);return entries.filter(e=>ids.includes(e.id)).map(e=>({id:e.id,text:'đọc '+e.id}));},detectLayout:async(...args)=>{layoutCalls.push(args);return [entry('dialogue','はい',''),entry('free_text','ゴ','')];}, runSceneStage:async(stage,input)=>{
      stageCalls.push({stage,input});
      return input.entries.filter(e=>input.ids.includes(e.id)).map(e=>maskless.includes(e.id)?{id:e.id,geometry:sceneModule.exports.blockGeometry(e),status:'needs-mask'}:({id:e.id,geometry:JSON.stringify([e.source,e.balloon,e.panel,e.polygon,e.kind]),mask:{box:bounds,blob:new Blob()},...(stage==='inpaint'?{cleanup:{box:bounds,blob:new Blob()}}:{}),status:stage==='inpaint'?'cleaned':'detected'}));
    }},
    '../i18n.js':{t:(_key,text)=>text},
    '../lettering/gai-bang.js':{applyGaiBang:async(_image,entries)=>entries,applyInk:async(_image,entries)=>entries.map(e=>({...e,inked:true}))},
    '../lettering/lettering.js':{renderPage:async({entries})=>(rendered.push(entries),{preview:{toBlob:cb=>cb(new Blob())},overflow:[]})},
    './page-paint.js':{readPagePaint:async()=>null},
    ...others,
  };
  const sceneModule={exports:{}};
  runInNewContext(transformSync(readFileSync('frontend/project/image-scene.ts','utf8'),{loader:'ts',format:'cjs'}).code,{module:sceneModule,exports:sceneModule.exports,require:()=>({}),crypto:require('node:crypto').webcrypto});
  modules['../project/image-scene.js']={...sceneModule.exports,composeScene:async()=>new Blob()};
  const cleanupVersion={exports:{}};
  runInNewContext(transformSync(readFileSync('frontend/cleanup/cleanup-version.ts','utf8'),{loader:'ts',format:'cjs'}).code,{module:cleanupVersion,exports:cleanupVersion.exports});
  modules['../cleanup/cleanup-version.js']=cleanupVersion.exports;
  const source=readFileSync('frontend/editor/session.ts','utf8')+'\nexport {updatePage};';
  const code=transformSync(source,{loader:'ts',format:'cjs',supported:{'dynamic-import':false}}).code;
  const module={exports};
  runInNewContext(code,{module,exports,require:name=>modules[name]||{},Blob,Date,createImageBitmap:async()=>({width:100,height:100,close(){}}),document:{addEventListener(){}},URL,console});
  return {...module.exports,calls,layoutCalls,stageCalls,readCalls,rendered,sceneApi:sceneModule.exports};
}
const bounds={left:.1,top:.1,right:.2,bottom:.2};
const entry=(kind,ja='',translation='',extra={})=>({kind,ja,translation,source:bounds,room:bounds,...extra});

// One automatic page, as the session exports it.
async function appended(session,options){
  await session.append(new Blob(),options,null,()=>{});
  return (await session.exportPages())[0];
}

test('automatic translation submits unread and untranslated SFX to verified cleanup',async()=>{
  const h=sessionHarness(),session=h.createTypesetSession();
  const entries=[entry('dialogue','はい','Vâng',{balloon:bounds}),entry('free_text'),entry('free_text','ゴ','ゴ'),entry('dialogue'),entry('free_text','','',{manual:true})];
  const saved=await appended(session,{language:'vi',provider:async()=>({entries,ocr:true})});
  assert.equal(h.calls.length,1);
  assert.deepEqual(Array.from(h.calls[0][1],r=>r.kind),['dialogue','free_text','free_text']);
  assert.ok(Number.isFinite(h.calls[0][4]),'unread SFX require verification, not unconditional erasure');
  assert.equal(h.calls[0][1][0].recognizedDialogue,true);
  assert.equal(h.calls[0][1][1].recognizedDialogue,undefined);
  assert.match(saved.cleanKey,/^scene:/);
  assert.equal(saved.scene.blocks.length,3);
});

test('automatic translation searches for missed SFX even when initial layout is empty',async()=>{
  const recovered=entry('free_text');
  const h=sessionHarness({overlay:new Blob(),added:[recovered],skipped:[],rejected:[]});
  const saved=await appended(h.createTypesetSession(),{language:'vi',cleanupStrategy:'safe',provider:async()=>({entries:[],ocr:true})});
  assert.equal(h.calls[0][1].length,0);assert.ok(Number.isFinite(h.calls[0][4]));
  assert.equal(saved.entries.length,1);assert.equal(saved.entries[0].translation,'');
});

test('script lettering leaves untranslated effects and dialogue untouched',async()=>{
  const h=sessionHarness();
  await h.createTypesetSession().append(new Blob(),{language:'vi',provider:async()=>({entries:[entry('dialogue','はい','Vâng'),entry('free_text'),entry('dialogue')],script:true})},null,()=>{});
  assert.equal(h.calls[0][1].length,1);assert.equal(h.calls[0][4],undefined);
});

test('saved automatic pages refresh old cleanup once, then reuse the verified overlay',async()=>{
  const h=sessionHarness(),entries=[entry('free_text')];
  const page={image:new Blob(),entries,ocr:true,font:'Arial',language:'vi',clean:null,cleanKey:'',cleanupSkipped:[],keepScreentone:true};
  await h.updatePage(page,entries,'Arial',()=>{});
  assert.equal(h.calls.length,1);
  await h.updatePage(page,page.entries,'Arial',()=>{});
  assert.equal(h.calls.length,1,'font/render refresh must not rerun cleanup');
});

test('verification rejection preserves source art without losing accepted translations',async()=>{
  const h=sessionHarness({overlay:new Blob(),added:[],rejected:[1],skipped:[2]});
  const entries=[entry('dialogue','はい','Vâng'),entry('free_text'),entry('free_text','ゴ','')];
  const saved=await appended(h.createTypesetSession(),{language:'vi',provider:async()=>({entries,ocr:true})});
  assert.equal(saved.entries.length,2);assert.equal(saved.entries[0].translation,'Vâng');
  assert.deepEqual(Array.from(saved.cleanupSkipped),[2]);
});

test('newly recovered effects follow the selected left-to-right reading order',async()=>{
  const at=left=>({...bounds,left,right:left+.05});
  const recovered=entry('free_text','','',{source:at(.5),room:at(.5)});
  const h=sessionHarness({overlay:new Blob(),added:[recovered],skipped:[],rejected:[]});
  const entries=[entry('dialogue','はい','Yes',{source:at(.2)}),entry('dialogue','いいえ','No',{source:at(.8)})];
  const saved=await appended(h.createTypesetSession(),{language:'en',readingOrder:'ltr',provider:async()=>({entries,ocr:true})});
  assert.deepEqual(Array.from(saved.entries,e=>e.source.left),[.2,.5,.8]);
  assert.equal(saved.readingOrder,'ltr');
});

test('keep-SFX translation cleans only dialogue without launching scene verification',async()=>{
  const h=sessionHarness();
  const saved=await appended(h.createTypesetSession(),{language:'vi',sfxMode:'keep',provider:async()=>({entries:[entry('dialogue','はい','Vâng'),entry('free_text','ゴ','Ầm'),entry('free_text')],ocr:true})});
  assert.equal(h.calls.length,1);assert.equal(h.calls[0][1].length,1);
  assert.equal(h.calls[0][1][0].kind,'dialogue');assert.equal(h.calls[0][4],undefined);
  assert.equal(saved.sfxMode,'keep');assert.equal(saved.entries.length,1);
  assert.match(saved.cleanKey,/^scene:/);
  assert.equal(saved.scene.blocks.length,1);
});

test('keep-SFX empty pages skip cleanup entirely',async()=>{
  const h=sessionHarness();
  await h.createTypesetSession().append(new Blob(),{language:'vi',sfxMode:'keep',provider:async()=>({entries:[entry('free_text')],ocr:true})},null,()=>{});
  assert.equal(h.calls.length,0);
});

test('cleanup-only honors keep-SFX in layout and cleanup, preserving manual dialogue',async()=>{
  const h=sessionHarness();
  await h.createTypesetSession().appendCleanup(new Blob(),{language:'vi',sfxMode:'keep',cleanupStrategy:'safe'},null,()=>{});
  assert.equal(h.layoutCalls[0][4],undefined);assert.equal(h.layoutCalls[0][5],'keep');
  assert.equal(h.layoutCalls[0][7].detector,'legacy');
  assert.equal(h.layoutCalls[0][7].prepareCleanup,false);
  assert.equal(h.calls[0][1].length,1);assert.equal(h.calls[0][4],undefined);
  // The mode does not suppress dialogue-like regions placed by the user.
  const page={image:new Blob(),entries:[entry('dialogue','はい','Vâng',{manual:true})],sfxMode:'keep',ocr:true,font:'Arial',language:'vi',clean:null,cleanKey:'',cleanupSkipped:[],keepScreentone:true};
  await h.updatePage(page,page.entries,'Arial',()=>{});
  assert.equal(page.entries.length,1);
});

test('changing SFX mode invalidates cleanup while font-only refresh reuses it',async()=>{
  const h=sessionHarness(),entries=[entry('dialogue','はい','Vâng'),entry('free_text')];
  const page={image:new Blob(),entries,ocr:true,font:'Arial',language:'vi',clean:null,cleanKey:'',cleanupSkipped:[],keepScreentone:true};
  await h.updatePage(page,entries,'Arial',()=>{});
  page.sfxMode='keep';await h.updatePage(page,page.entries,'Arial',()=>{});
  assert.equal(h.calls.length,2);assert.equal(h.calls[1][4],undefined);assert.equal(h.calls[1][1].length,1);
  await h.updatePage(page,page.entries,'Other Font',()=>{});assert.equal(h.calls.length,2);
  page.sfxMode='remove';await h.updatePage(page,page.entries,'Arial',()=>{});
  assert.equal(h.calls.length,3);assert.ok(Number.isFinite(h.calls[2][4]));
});

test('Korean and Chinese pages clean dialogue and SFX without Japanese-only OCR rejection',async()=>{
  const h=sessionHarness(),session=h.createTypesetSession();
  const koEntries=[entry('dialogue','뭐야 이건?!','Cái quái gì thế này?!',{balloon:bounds}),entry('free_text','콰앙','RẦM')];
  const saved=await appended(session,{language:'vi',sourceLang:'ko',readingOrder:'ltr',sfxMode:'remove',provider:async()=>({entries:koEntries,ocr:true})});
  assert.equal(h.calls.length,1);
  assert.deepEqual(Array.from(h.calls[0][1],r=>r.kind),['dialogue','free_text']);
  assert.equal(h.calls[0][1][0].recognizedDialogue,true);
  assert.equal(h.calls[0][4],undefined,'non-JA cleanup must skip Japanese MangaOCR verification');
  assert.equal(saved.sourceLang,'ko');
  assert.equal(saved.readingOrder,'ltr');

  await session.appendCleanup(new Blob(),{language:'vi',sourceLang:'zh',readingOrder:'ltr',sfxMode:'remove'},null,()=>{});
  assert.equal(h.layoutCalls[0][1],false,'Manhua ltr passes rtl=false');
  assert.equal(h.layoutCalls[0][4],undefined);
  assert.equal(h.layoutCalls[0][6],'zh');
  assert.equal(h.calls[1][4],undefined);
});

test('Extra High uses safe cleanup and stores block rasters in both SFX modes',async()=>{
  for (const sfxMode of ['keep','remove']) {
    const h=sessionHarness();
    const entries=[entry('dialogue','はい','Vâng',{balloon:bounds}),entry('free_text','ゴ','Ầm')];
    const saved=await appended(h.createTypesetSession(),{
      language:'vi',cleanupStrategy:'koharu',sfxMode,
      provider:async()=>({entries,ocr:true}),
    });
    assert.equal(h.stageCalls.length,0);
    assert.equal(h.calls.length,1);
    assert.equal(h.calls[0][5],'safe');
    assert.deepEqual(Array.from(h.calls[0][1],region=>region.kind),
      sfxMode==='keep'?['dialogue']:['dialogue','free_text']);
    assert.equal(saved.cleanupStrategy,'koharu');
    assert.equal(saved.scene.blocks.length,sfxMode==='keep'?1:2);
  }
});

test('Extra High cleans unread SFX, retains recovered blocks and does not rerun on typography edits',async()=>{
  const recovered=entry('free_text','ゴ','');
  const h=sessionHarness({overlay:new Blob(),added:[recovered],skipped:[],rejected:[]});
  const saved=await appended(h.createTypesetSession(),{
    language:'vi',cleanupStrategy:'koharu',sfxMode:'remove',provider:async()=>({entries:[entry('free_text')],ocr:true})});
  assert.equal(h.calls[0][1].length,1,'unread effect is sent for verification');
  assert.ok(Number.isFinite(h.calls[0][4]));
  assert.equal(saved.scene.blocks.length,2);
  assert.equal(saved.entries.length,2);
  assert.ok(saved.scene.blocks.every(b=>b.mask&&b.cleanup));
  const page={...saved,image:new Blob()};
  await h.updatePage(page,page.entries.map(e=>({...e,translation:'Sửa chữ'})),'Arial',()=>{});
  assert.equal(h.calls.length,1,'style/text edits must reuse stored cleanup');
});

test('scan-only scene refresh never erases untranslated SFX',async()=>{
  const h=sessionHarness(),api=h.sceneApi;
  const entries=api.identifyBlocks([entry('free_text','ゴ','')]);
  const raster={box:{left:10,top:10,right:20,bottom:20},blob:new Blob()};
  const scene=api.commitScene(api.emptyScene(100,100),[{id:entries[0].id,geometry:api.blockGeometry(entries[0]),mask:raster,status:'detected'}],'detect');
  const page={image:new Blob(),entries,scene,clean:null,cleanKey:api.sceneRenderKey(scene,entries),cleanupStrategy:'koharu',ocr:true,sfxMode:'remove',language:'vi',font:'Arial',keepScreentone:true,cleanupSkipped:[]};
  await h.updatePage(page,entries,'Arial',()=>{});
  assert.equal(h.calls.length,0);
  assert.equal(page.scene.blocks[0].cleanup,undefined);
});

test('Extra High protects locked blocks during complete safe cleanup',async()=>{
  const h=sessionHarness(),api=h.sceneApi;
  const entries=api.identifyBlocks([entry('dialogue','はい','Vâng'),entry('dialogue','次','Tiếp',{source:{left:.5,top:.5,right:.6,bottom:.6}})]);
  const raster={box:{left:9,top:9,right:21,bottom:21},blob:new Blob()};
  const locked={id:entries[0].id,geometry:api.blockGeometry(entries[0]),mask:raster,cleanup:raster,status:'cleaned',locked:true};
  const scene=api.commitScene(api.emptyScene(100,100),[locked],'lock');
  const page={image:new Blob(),entries,scene,clean:null,cleanupStrategy:'koharu',ocr:true,sfxMode:'keep',language:'vi',font:'Arial',keepScreentone:true,cleanupSkipped:[]};
  await h.updatePage(page,entries,'Arial',()=>{});
  assert.equal(h.calls[0][1].length,1);
  assert.equal(h.calls[0][1][0].source.left,.5);
  assert.equal(h.calls[0][8].length,2,'protect source and expanded saved mask');
  assert.equal(page.scene.blocks.find(b=>b.id===locked.id),locked);
});

test('HighRes stores native masks once and inpaints blocks without legacy re-detection',async()=>{
 const h=sessionHarness();
 const raster={box:{left:10,top:10,right:20,bottom:20},blob:new Blob(['mask'])};
 const entries=[entry('dialogue','はい','Vâng',{layoutModel:'koharu-highres',layoutSource:bounds,layoutMask:raster}),
   entry('free_text','','',{layoutModel:'koharu-highres',layoutSource:bounds,layoutMask:raster})];
 const saved=await appended(h.createTypesetSession(),{language:'vi',cleanupStrategy:'koharu',sfxMode:'remove',
  provider:async()=>({entries,ocr:true})});
 assert.equal(h.calls.length,0,'HighRes must not enter legacy Safe verification');
 assert.deepEqual(h.stageCalls.map(c=>c.stage),['inpaint']);
 assert.equal(h.stageCalls[0].input.scene.blocks[0].mask,raster);
 assert.equal(saved.scene.blocks.length,2);
 assert.ok(saved.entries.every(e=>!e.layoutMask),'transient blobs live only in scene');
 const page={...saved,image:new Blob()};
 await h.updatePage(page,page.entries.map(e=>({...e,translation:'Sửa chữ'})),'Another Font',()=>{});
 assert.equal(h.stageCalls.length,1);
});

test('HighRes keep-SFX and locked blocks constrain inpaint selection',async()=>{
 const h=sessionHarness(),api=h.sceneApi;
 const raster={box:{left:10,top:10,right:20,bottom:20},blob:new Blob(['mask'])};
 const entries=api.identifyBlocks([entry('dialogue','はい','Vâng',{layoutModel:'koharu-highres',layoutSource:bounds,layoutMask:raster}),
  entry('dialogue','次','Tiếp',{layoutModel:'koharu-highres',layoutSource:bounds,layoutMask:raster}),
  entry('free_text','ゴ','Ầm',{layoutModel:'koharu-highres',layoutSource:bounds,layoutMask:raster})]);
 const locked={id:entries[0].id,geometry:api.blockGeometry(entries[0]),mask:raster,cleanup:raster,status:'cleaned',locked:true};
 const page={image:new Blob(),entries,scene:api.commitScene(api.emptyScene(100,100),[locked],'lock'),cleanupStrategy:'koharu',ocr:true,
  sfxMode:'keep',language:'vi',font:'Arial',keepScreentone:true};
 await h.updatePage(page,entries,'Arial',()=>{});
 assert.equal(h.calls.length,0);
 assert.deepEqual(Array.from(h.stageCalls[0].input.ids),[entries[1].id]);
 assert.equal(page.scene.blocks.find(b=>b.id===locked.id),locked);
});

const scannedSettings={language:'vi',cleanupStrategy:'koharu'};
test('text removal after a scan keeps the scanned regions, text and translation',async()=>{
  const h=sessionHarness(),session=h.createTypesetSession(),image=new Blob();
  await session.appendCleanup(image,{...scannedSettings,draft:{
    entries:[entry('dialogue','はい','Vâng',{id:'a',balloon:bounds,layoutModel:'koharu-highres'}),entry('free_text','','',{id:'b',layoutModel:'koharu-highres'})],
    scene:h.sceneApi.emptyScene(100,100),ocr:true,language:'en',font:'Other',
  }},null,()=>{});
  const [page]=await session.exportPages();
  assert.equal(h.layoutCalls.length,0,'the page is not detected again');
  assert.deepEqual(Array.from(page.entries,e=>[e.id,e.ja,e.translation]),[['a','はい','Vâng'],['b','','']]);
  assert.equal(h.stageCalls.filter(call=>call.stage==='inpaint').length,1);
  assert.deepEqual(Array.from(page.scene.blocks,block=>block.status),['cleaned','cleaned']);
  assert.equal(page.language,'en');assert.equal(page.font,'Other');assert.equal(page.ocr,true);

  // Removing text again, and lettering, still find the text on the page.
  assert.equal((await session.prepareScans({})).get(image).entries[0].ja,'はい');
  assert.equal((await session.prepareLettering()).get(image).entries[0].ja,'はい');
  for (const changed of [{sfxMode:'keep'},{readingOrder:'ltr'},{sourceLang:'ko'}])
    assert.equal((await session.prepareScans(changed)).size,0,JSON.stringify(changed)+' needs a new detection');
});

test('translation after a scan keeps corrected text, removed boxes and the clean background',async()=>{
  const h=sessionHarness(),session=h.createTypesetSession(),image=new Blob(),settings={...scannedSettings,scanFirst:true,pageIndex:0};
  const scan=()=>session.prepareScans({}).then(drafts=>drafts.get(image));
  const at=(left,ja,extra)=>entry('dialogue',ja,'',{source:{...bounds,left,right:left+.05},layoutModel:'koharu-highres',...extra});
  // Of what the scan found, one line was corrected and one box removed; a box of the user's own has no source text.
  await session.appendCleanup(image,{...settings,draft:{entries:[at(.1,'直した',{id:'a'}),at(.7,'',{id:'own',manual:true,translation:'Của tôi'})],
    scene:h.sceneApi.emptyScene(100,100),ocr:true}},null,()=>{});
  const cleaned=h.stageCalls.length,asked=[];
  const provider=async(_image,_progress,known)=>{asked.push(Array.from(known,e=>e.ja));return {entries:known.map(e=>({...e,translation:'Đã dịch'})),unplaced:[],ocr:true};};
  await session.append(image,{...settings,provider,draft:await scan()},null,()=>{});
  const [page]=await session.exportPages();
  assert.equal(h.layoutCalls.length,0,'the page is not scanned again');
  assert.deepEqual(asked,[['直した']]);
  assert.deepEqual(Array.from(page.entries,e=>[e.id,e.translation]),[['own','Của tôi'],['a','Đã dịch']]);
  assert.equal(h.stageCalls.length,cleaned,'the finished background is used again');

  // Only scanned: the text is removed now, once.
  const fresh=sessionHarness(),other=fresh.createTypesetSession();
  await other.append(image,{...settings,provider,draft:{entries:[at(.1,'直した',{id:'a'})],scene:fresh.sceneApi.emptyScene(100,100),ocr:true}},null,()=>{});
  assert.equal(fresh.layoutCalls.length,0);
  assert.equal(fresh.stageCalls.filter(call=>call.stage==='inpaint').length,1);
});

test('text read or typed box by box after text removal does not stand for the whole page',async()=>{
  for (const step of ['appendDetect','append']) {
    const h=sessionHarness(),session=h.createTypesetSession(),image=new Blob(),settings={...scannedSettings,scanFirst:true,pageIndex:0};
    const region=(id,left,ja,translation='')=>entry('dialogue',ja,translation,{id,source:{...bounds,left,right:left+.05},layoutModel:'koharu-highres'});
    await session.appendCleanup(image,{...settings,draft:{entries:[region('b',.5,''),region('a',.1,'直した','Tự gõ')],scene:h.sceneApi.emptyScene(100,100)}},null,()=>{});
    const provider=async(_i,_p,known)=>({entries:known.map(e=>({...e,translation:'Dịch '+e.ja})),ocr:true});
    await session[step](image,{...settings,...(step==='append'?{provider}:{}),draft:(await session.prepareScans({})).get(image)},null,()=>{});
    const [page]=await session.exportPages();
    assert.deepEqual(h.readCalls,[[['b'],2]],step+' reads one, and is told of the other to blank it');
    assert.deepEqual(Array.from(page.entries,e=>[e.ja,e.translation]),
      step==='append'?[['đọc b','Dịch đọc b'],['直した','Dịch 直した']]:[['đọc b',''],['直した','Tự gõ']]);
  }
});

test('a page without detected boxes is not scanned again, so removed boxes stay removed',async()=>{
  for (const step of ['appendCleanup','append']) {
    const h=sessionHarness(),session=h.createTypesetSession(),image=new Blob(),settings={...scannedSettings,scanFirst:true,pageIndex:0};
    await session.appendDetect(image,{...settings,draft:{entries:[],scene:h.sceneApi.emptyScene(100,100)}},null,()=>{});
    const provider=async(_i,_p,known)=>({entries:known,ocr:true});
    await session[step](image,{...settings,...(step==='append'?{provider}:{}),draft:(await session.prepareScans({})).get(image)},null,()=>{});
    assert.equal(h.layoutCalls.length,0,step);
    assert.equal((await session.exportPages())[0].entries.length,0,step);
  }
});

test('a model that reads pictures translates the text of a scan, and reads a page that was not read',async()=>{
  // What the page holds after the scan, and how the model is asked.
  for (const [lines,ocr,blank,expected] of [
    [['고친 글'],true,false,['text',['고친 글']]],
    [['고친 글',''],true,false,['picture',['고친 글',''],'keep']],
    [[''],undefined,false,['picture',[''],'keep']],
    [[],true,true,['picture',[],'remove']],
    // Boxes were found and the user removed them, before another step maybe.
    [[],true,false,['text',[]]],
  ]) {
    const asked=[],answer=how=>async(...args)=>{
      const entries=how==='text'?args[0]:args[0].detectedRegions;
      asked.push([how,Array.from(entries,e=>e.ja),...(how==='picture'?[args[0].sfxMode]:[])]);
      return {entries:entries.map(e=>({...e,ja:e.ja||'그림',translation:'Đã dịch'}))};
    };
    const h=sessionHarness(undefined,[],{
      '../translation/pronoun-memory.js':{previousChapterPages:()=>[]},
      '../translation/api-providers.js':{isVisionCapableApiConfig:()=>true},
      '../translation/api-key.js':{encodeBlobForVision:async()=>new Blob(),translatePageWithVisionApi:answer('picture'),translateWithApiKey:answer('text'),VisionUnsupportedError:class extends Error{}},
    });
    const session=h.createTypesetSession(),image=new Blob();
    const entries=lines.map((ja,i)=>entry('dialogue',ja,'',{id:'line'+i,source:{...bounds,left:.1+i*.3,right:.2+i*.3},layoutModel:'koharu-highres'}));
    await session.append(image,{...scannedSettings,sourceLang:'ko',apiKeyConfig:{},pageIndex:0,draft:{entries,scene:h.sceneApi.emptyScene(100,100),ocr,blank}},null,()=>{});
    assert.deepEqual(asked,[expected]);
    assert.equal(h.layoutCalls.length+h.readCalls.length,0);
    assert.deepEqual(Array.from((await session.exportPages())[0].entries,e=>e.translation),lines.map(()=>'Đã dịch'));
  }
});

test('later steps remember whether a page without boxes had any',async()=>{
  for (const found of [[],[entry('dialogue','はい')]]) for (const first of ['appendDetect','appendCleanup']) {
    const pageWorker={detectLayout:async()=>found,cleanJapanesePage:async()=>({overlay:null,skipped:[],added:[],rejected:[]}),recognizeImageScene:async()=>[],runSceneStage:async()=>[]};
    const h=sessionHarness(undefined,[],{'../page-worker/japanese-page.js':pageWorker});
    const session=h.createTypesetSession(),image=new Blob(),settings={...scannedSettings,pageIndex:0};
    await session[first](image,settings,null,()=>{});
    // The user removes the boxes, and the other steps go on from there.
    for (const step of ['appendCleanup','appendDetect','appendCleanup']) {
      const [page]=await session.exportPages();
      await session[step](image,{...settings,draft:{entries:[],scene:h.sceneApi.emptyScene(100,100),ocr:page.ocr,blank:page.blank}},null,()=>{});
    }
    assert.equal((await session.exportPages())[0].blank,!found.length,first);
  }
});

test('a draft counts the pages it holds, not one that finishes meanwhile',async()=>{
  const packed=[],h=sessionHarness(undefined,[],{'../project/project.js':{writeProject:async pages=>{
    packed.push(pages.length);
    await session.append(new Blob(),{...scannedSettings,pageIndex:1,provider:async()=>({entries:[],ocr:true})},null,()=>{});
    return new Blob();
  }}}),session=h.createTypesetSession();
  await session.append(new Blob(),{...scannedSettings,pageIndex:0,provider:async()=>({entries:[],ocr:true})},null,()=>{});
  assert.equal((await session.snapshotProject()).pageCount,1);
  assert.deepEqual(packed,[1]);
  assert.equal((await session.exportPages()).length,2);
});

test('after text removal only the reading is missing, and a region left uncleaned is still told',async()=>{
  for (const step of ['appendDetect','append']) {
    // The models find no mask for the second region, so its text is still on the page.
    const h=sessionHarness(undefined,['b']),session=h.createTypesetSession(),image=new Blob(),settings={...scannedSettings,scanFirst:true,pageIndex:0};
    const raster={box:{left:10,top:10,right:20,bottom:20},blob:new Blob()},region=(id,left,extra)=>entry('dialogue','','',{id,...extra,source:{...bounds,left,right:left+.05},layoutModel:'koharu-highres'});
    const entries=[region('own',.8,{manual:true,translation:'Tự gõ'}),region('b',.5),region('a',.1)];
    const scene={...h.sceneApi.emptyScene(100,100),blocks:[{id:'a',geometry:h.sceneApi.blockGeometry(entries[2]),mask:raster,status:'detected'}]};
    await session.appendCleanup(image,{...settings,draft:{entries,scene}},null,()=>{});
    const drafts=await session.prepareScans({});
    assert.equal(drafts.get(image).ocr,undefined);assert.ok(drafts.get(image).clean);
    const cleaned=h.stageCalls.length,provider=async(_i,_p,known)=>({entries:known.map(e=>({...e,translation:'Dịch '+e.ja})),ocr:true});
    await session[step](image,{...settings,...(step==='append'?{provider}:{}),draft:drafts.get(image)},null,()=>{});
    const [page]=await session.exportPages();
    assert.equal(h.layoutCalls.length,0,step);assert.equal(h.stageCalls.length,cleaned,step+' keeps the background');
    assert.deepEqual(h.readCalls,[[['b','a'],2]],step);
    assert.deepEqual(Array.from(page.entries,e=>e.ja||e.translation),['Tự gõ','đọc b','đọc a']);
    assert.deepEqual(Array.from(page.cleanupSkipped),[2],step);
    assert.equal(page.scene.base,undefined,'the regions stay separate');
    for (const stage of ['cleanup',step==='append'?'full':'detect']) assert.ok(page.completedStages.includes(stage),stage);
  }
});

test('text removal without scanned text detects the page',async()=>{
  const h=sessionHarness(),session=h.createTypesetSession();
  await session.appendCleanup(new Blob(),scannedSettings,null,()=>{});
  assert.equal(h.layoutCalls.length,1);
  assert.equal((await session.prepareScans({})).size,0,'regions without HighRes masks are detected again');
});

test('lettering right after a scan keeps text that has no translation yet',async()=>{
  const h=sessionHarness(),session=h.createTypesetSession(),image=new Blob();
  await session.appendCleanup(image,{...scannedSettings,draft:{
    entries:[entry('dialogue','はい','',{id:'a',balloon:bounds,layoutModel:'koharu-highres'})],scene:h.sceneApi.emptyScene(100,100),ocr:true,
  }},null,()=>{});
  const drafts=await session.prepareLettering();
  assert.equal(drafts.get(image).entries[0].ja,'はい');assert.equal(drafts.get(image).ocr,true);
});

test('lettering reuses only matching cleanup and draft background', async()=>{
  const h=sessionHarness(),session=h.createTypesetSession(),image=new Blob();
  const settings={...scannedSettings,pageIndex:0};
  await session.appendCleanup(image,{...settings,draft:{
    entries:[entry('dialogue','はい','Vâng',{id:'a',balloon:bounds,layoutModel:'koharu-highres'})],
    scene:h.sceneApi.emptyScene(100,100),ocr:true,
  }},null,()=>{});
  const matched=(await session.prepareLettering({sfxMode:'remove'})).get(image);
  assert.ok(matched.scene);
  assert.equal(matched.ocr,true);
  const changed={sfxMode:'keep',sourceLang:'ko',readingOrder:'ltr'};
  const stale=(await session.prepareLettering(changed)).get(image);
  assert.equal(stale.entries[0].translation,'Vâng');
  for(const key of ['scene','clean','cleanupSkipped','ocr']) assert.equal(stale[key],undefined);

  const hints=[];
  const provider=async(_image,_progress,known)=>{ hints.push(known); return {entries:[]}; };
  await session.appendLettering(image,{...settings,...changed,draft:stale,provider},null,()=>{});
  assert.equal(session.completed,1);
  const [page]=await session.exportPages();
  assert.equal(hints[0],undefined);
  assert.equal(page.baseClean,null);
  assert.equal(page.sourceLang,'ko');
  assert.equal(page.sfxMode,'keep');
  assert.deepEqual([...page.completedStages],['typeset']);
  await session.appendLettering(image,{...settings,provider},null,()=>{});
  assert.equal(session.completed,1);
  assert.equal(hints[1][0].ja,'はい');
});

test('lines the user types get their ink after a scan, text removal and lettering',async()=>{
  // A detached session renders each stage without building a DOM card.
  const inked=async(run)=>{
    const h=sessionHarness(),session=h.createTypesetSession();
    await run(session);
    assert.equal(session.completed,1);
    return Array.from(h.rendered.at(-1),e=>e.inked===true);
  };
  const draft={entries:[entry('dialogue','はい','Vâng',{id:'a',balloon:bounds})],ocr:true};
  assert.deepEqual(await inked(s=>s.appendDetect(new Blob(),scannedSettings,null,()=>{})),[true,true]);
  assert.deepEqual(await inked(s=>s.appendCleanup(new Blob(),scannedSettings,null,()=>{})),[true,true]);
  assert.deepEqual(await inked(s=>s.appendLettering(new Blob(),{language:'vi',draft},null,()=>{})),[true]);
  const provider=async()=>draft;
  assert.deepEqual(await inked(s=>s.appendLettering(new Blob(),{language:'vi',provider},null,()=>{})),[false],'a translated page gets the whole font profile');
});

test('scanning a page again keeps the boxes the user put on it, unless the scan found text there',async()=>{
  const at=top=>({left:.1,top,right:.2,bottom:top+.05}),own=(id,top,ja,translation)=>entry('dialogue',ja,translation,{id,manual:true,source:at(top),room:at(top)});
  const image=new Blob(),draft={ocr:true,entries:[
    entry('dialogue','はい','Vâng',{id:'scanned'}),own('found',.12,'はい','Ừ'),own('typed',.4,'','Tự gõ'),own('source',.6,'行こう','Đi'),
  ]};
  const settings={language:'vi',pageIndex:0},ids=page=>Array.from(page.entries,e=>[e.manual?e.id:'',e.ja,e.translation]);
  const page=async(run)=>{
    const h=sessionHarness(),session=h.createTypesetSession();
    await session.appendLettering(image,{...settings,draft},null,()=>{});
    await run(session);
    assert.equal(session.completed,1);
    return (await session.exportPages())[0];
  };
  const kept=[['typed','','Tự gõ'],['source','行こう','Đi']];
  // The harness finds はい and ゴ at the top of the page.
  assert.deepEqual(ids(await page(s=>s.appendDetect(image,settings,null,()=>{}))),[['','はい',''],['','ゴ',''],...kept]);
  assert.deepEqual(ids(await page(s=>s.appendCleanup(image,settings,null,()=>{}))),[['','はい',''],['','ゴ',''],...kept]);
  // Google gets what the scan read, and with it the user's box that says what it translates.
  let known;
  const provider=async(_image,_progress,regions)=>{known=Array.from(regions,r=>r.ja);return {ocr:true,entries:regions.map(r=>({...r,translation:`${r.ja}!`}))};};
  assert.deepEqual(ids(await page(s=>s.append(image,{...settings,provider,scanFirst:true},null,()=>{}))),
    [['','はい','はい!'],['','ゴ','ゴ!'],['typed','','Tự gõ'],['source','行こう','行こう!']]);
  assert.deepEqual(known,['はい','ゴ','行こう']);
});
