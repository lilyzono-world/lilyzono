const fs=require('node:fs'),path=require('node:path');
const {buildSync}=require('esbuild');
const root=path.resolve(__dirname,'..'),front=path.join(root,'frontend');
const dest=path.join(root,'build','accelerator');
fs.mkdirSync(dest,{recursive:true});
// Isolate the pure geometry part from the web worker transport, requiring the pinned source markers.
const read=p=>fs.readFileSync(path.join(front,p),'utf8');
function extract(s,a,b){const start=s.indexOf(a),end=s.indexOf(b,start+1);if(start<0||end<0)throw Error('Unexpected source section '+a);return s.slice(start,end)}
const det=read('translation/koharu-layout-worker.ts');
const entry=`${extract(det,'import { editorCore','export const HIGHRES_MODEL_URL')}
export { editorCore }; export {setEditorCore} from '../local-typeset/wasm.js';
export { identifyBlocks,emptyScene,commitScene,blockGeometry,composeScene } from '../local-typeset/image-scene.js';
export { inpaintSceneBlocks } from '../local-typeset/scene-worker.js';
export async function prepare(ctx,width,height,bridge){const data={rtl:true}; const rgba=ctx.getImageData(0,0,width,height).data;const core=await editorCore();const progress=()=>{};
const {tensor}=prepareHighResInput(core,rgba,width,height); return async function infer(){ const {boxes,logits}=await bridge.layout(tensor);
${extract(det,'const square = Math.max(width, height);','const selectedMasks = device')}
const logitsFor=await bridge.masks(maskQueries); return async function fit(){try{
${extract(det,"progress('Đang chiếu",'const info = device?.adapterInfo;')}
return entries;}finally{core.highres_release()}}}}
`;
// Bundle a local-only copy, changing only the provider of LaMa's float tensors.
const cleanup=read('local-typeset/cleanup.ts');const dir=fs.mkdtempSync(path.join(dest,'accel-src-'));
fs.cpSync(front,dir,{recursive:true,filter:p=>fs.statSync(p).isDirectory()||p.endsWith('.ts')});
fs.writeFileSync(path.join(dir,'local-typeset/cleanup.ts'),cleanup.replace(extract(cleanup,'async function canUseLamaGpu','async function redraw('),`async function canUseLamaGpu(){return true} export function prepareLaMaForCleanup(){} async function runLaMaOnGpu(rgb,mask,w,h){return globalThis.accelerator.paint(rgb,mask,w,h)}\n`));
try {
const js=buildSync({stdin:{contents:entry,resolveDir:path.join(dir,'translation'),loader:'ts'},bundle:true,format:'cjs',platform:'node',write:false,nodePaths:[path.join(root,'node_modules')],external:['onnxruntime-web','onnxruntime-web/webgpu','@huggingface/transformers'],minify:true}).outputFiles[0].text;

const bundle=`'use strict';
module.exports=function createPipeline(){
 const module={exports:{}};
 const require=n=>{if(n.startsWith('onnxruntime-web'))return {env:{wasm:{}}};if(n==='@huggingface/transformers')return {};throw Error('Unexpected dependency: '+n)};
${js}
 return module.exports;
};
`;
fs.writeFileSync(path.join(dest,'pipeline.cjs'),bundle);
fs.copyFileSync(path.join(root,'dist/site/assets/koharu-page.wasm'),path.join(dest,'koharu-page.wasm'));
} finally {fs.rmSync(dir,{recursive:true,force:true})}
