const {test}=require('node:test'),assert=require('node:assert/strict'),{runInNewContext}=require('node:vm'),{bundleFrontend}=require('./helpers/bundle-frontend.cts');
const code=bundleFrontend(`export * from './translation/highres-readback.js';`)+'\nfrontend';
test('selected GPU mask readback copies exact FP32 bytes, deduplicates and frees staging',async()=>{
 let destroyed=false,copies=0;const source={size:48,bytes:new Float32Array([1,2,3,4,5,6,7,8,9,10,11,12]).buffer};let staging;
 const device={createBuffer:({size})=>staging={bytes:new ArrayBuffer(size),mapAsync:async()=>{},getMappedRange(){return this.bytes},unmap(){},destroy(){destroyed=true}},createCommandEncoder:()=>({copyBufferToBuffer(s,a,d,b,n){new Uint8Array(d.bytes,b,n).set(new Uint8Array(s.bytes,a,n));copies++},finish(){return {}}}),queue:{submit(){}}};
 const api=runInNewContext(code,{GPUBufferUsage:{COPY_DST:1,MAP_READ:2},GPUMapMode:{READ:1}});
 const result=await api.readSelectedMasks(device,source,[2,0,2],2);
 assert.deepEqual([...result.get(2)],[9,10,11,12]);assert.deepEqual([...result.get(0)],[1,2,3,4]);assert.equal(copies,2);assert.ok(destroyed);assert.equal(staging.bytes.byteLength,32);
 await assert.rejects(api.readSelectedMasks(device,source,[3],2),/Invalid/);
});
