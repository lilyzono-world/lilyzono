const {test}=require('node:test');
const assert=require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cjs');
const pageModule = new WebAssembly.Module(readFileSync(join(__dirname, '../dist/site/assets/koharu-page.wasm')));

class RasterCanvas {
  constructor(width,height){this.width=width;this.height=height;this.data=new Uint8ClampedArray(width*height*4);}
  getContext(){
    const canvas=this;let tx=0,ty=0;
    return {
      canvas,translate(x,y){tx+=x;ty+=y;},
      getImageData(x,y,w,h){const data=new Uint8ClampedArray(w*h*4);for(let r=0;r<h;r++)data.set(canvas.data.subarray(((y+r)*canvas.width+x)*4,((y+r)*canvas.width+x+w)*4),r*w*4);return {data,width:w,height:h};},
      putImageData(image){canvas.data.set(image.data);},
      fillRect(x,y,w,h){for(let r=Math.max(0,y+ty);r<Math.min(canvas.height,y+h+ty);r++)for(let c=Math.max(0,x+tx);c<Math.min(canvas.width,x+w+tx);c++)canvas.data[(r*canvas.width+c)*4+3]=255;},
      drawImage(image,x,y){for(let r=0;r<image.height;r++)for(let c=0;c<image.width;c++){const xx=x+tx+c,yy=y+ty+r;if(xx>=0&&xx<canvas.width&&yy>=0&&yy<canvas.height&&image.data[(r*image.width+c)*4+3])canvas.data[(yy*canvas.width+xx)*4+3]=255;}},
    };
  }
}
const app=runInNewContext(bundleFrontend("export { setEditorCore } from './local-typeset/wasm.js'; export {completeVerifiedEffect, completeWhiteEffectTail} from './local-typeset/scene-strokes.ts';")+'\nfrontend;',{
  OffscreenCanvas:RasterCanvas,ImageData:class{constructor(data,width,height){Object.assign(this,{data,width,height});}},
});
app.setEditorCore(new WebAssembly.Instance(pageModule, { canvas: { measure: () => 0 } }).exports);
function fixture(inverse=false,square=false,detached=false,whiteOnly=false){
  const page=new RasterCanvas(120,160);page.data.fill(inverse?255:0);for(let i=3;i<page.data.length;i+=4)page.data[i]=255;
  const rect=(x,y,w,h)=>{for(let r=y;r<y+h;r++)for(let c=x;c<x+w;c++)for(let k=0;k<3;k++)page.data[(r*120+c)*4+k]=inverse?0:255;};
  const mainX=detached?75:45,mainWidth=detached?12:24;
  rect(mainX,28,mainWidth,71);rect(46,105,detached?6:4,12);rect(54,105,detached?6:4,12);rect(detached?70:62,101,4,22);
  rect(80,123,3,4); // A distant highlight must not be chained into the mask.
  rect(80,104,8,8); // Nearby round/square highlights are not kana strokes.
  rect(32,0,2,160); // A continuous drawing/panel line must not be selected.
  const drawMask=ctx=>ctx.fillRect(mainX,28,mainWidth,71);
  const source={left:30,top:square?52:20,right:90,bottom:112};
  const region={source,box:source,drawMask,readMask:drawMask};
  const result=(whiteOnly?app.completeWhiteEffectTail:app.completeVerifiedEffect)(page.getContext(),region);
  const output=new RasterCanvas(120,160);result.drawMask(output.getContext());
  return {result,region,page,output,at:(x,y)=>output.data[(y*120+x)*4+3]};
}
test('verified vertical SFX includes small white tail strokes cut by the detector',()=>{
  const f=fixture();assert.equal(f.at(47,115),255);assert.equal(f.at(55,115),255);assert.equal(f.at(63,121),255);
  assert.equal(f.at(50,50),255,'the original effect mask is retained');
  assert.ok(f.result.box.bottom>=125);
});
test('tail recovery leaves unrelated highlights and continuous artwork untouched',()=>{
  const f=fixture();assert.equal(f.at(81,125),0);assert.equal(f.at(83,107),0);assert.equal(f.at(32,110),0);
});
test('white kana siblings require direct support from an originally anchored stroke',()=>{
  const f=fixture(false,false,true);assert.equal(f.at(47,115),255);assert.equal(f.at(55,115),255);assert.equal(f.at(71,121),255);
  assert.equal(f.at(81,125),0);assert.equal(f.at(32,110),0);
});
test('light tail recovery does not reinterpret dark strokes on white paper',()=>{
  const f=fixture(true);assert.equal(f.at(47,115),0);assert.equal(f.at(63,121),0);
});
test('tail extension is limited to elongated verified effects',()=>{
  const f=fixture(false,true);assert.equal(f.at(47,115),0);assert.equal(f.at(63,121),0);
});
test('inverse SFX detections recover isolated tails without dark-stroke expansion',()=>{
  const f=fixture(false,false,true,true);
  assert.equal(f.at(47,115),255);assert.equal(f.at(55,115),255);assert.equal(f.at(71,121),255);
  assert.equal(f.at(32,110),0);assert.equal(f.at(81,125),0);
});
