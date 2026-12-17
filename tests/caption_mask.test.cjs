const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');
const { bundleFrontend } = require('./helpers/bundle-frontend.cjs');
const pageModule = new WebAssembly.Module(readFileSync(join(__dirname, '../dist/site/assets/koharu-page.wasm')));
const initWasm = target => target.setEditorCore(new WebAssembly.Instance(pageModule, { canvas: { measure: () => 0 } }).exports);
const context = {};
runInNewContext(bundleFrontend("export { setEditorCore } from './local-typeset/wasm.js'; export { supportedCaptionAlpha } from './local-typeset/caption-mask.js';"), context);
initWasm(context.frontend);

test('caption mask preserves artwork between letters and never claims new pixels', () => {
  const scene = new Uint8ClampedArray(400), glyph = new Uint8ClampedArray(400);
  for (let i = 0; i < 100; i++) {
    if (i < 80) scene[i * 4 + 3] = 255;
    if (i % 2 === 0) glyph[i * 4 + 3] = 255;
  }
  const result = context.frontend.supportedCaptionAlpha(scene, glyph);
  assert.ok(result);
  for (let i = 0; i < 100; i++) assert.equal(result[i * 4 + 3], i < 80 && i % 2 === 0 ? 255 : 0);
});

test('weak glyph agreement cannot silently remove most confirmed lettering', () => {
  const scene = new Uint8ClampedArray(400), glyph = new Uint8ClampedArray(400);
  for (let i = 0; i < 100; i++) scene[i * 4 + 3] = 255;
  for (let i = 0; i < 30; i++) glyph[i * 4 + 3] = 255;
  assert.equal(context.frontend.supportedCaptionAlpha(scene, glyph), null);
});

test('ellipsis recovery requires a group and stays inside the confirmed caption', () => {
  const ctx = {};
  runInNewContext(bundleFrontend("export { setEditorCore } from './local-typeset/wasm.js'; export { includeCaptionEllipses } from './local-typeset/caption-mask.js';"), ctx);
  initWasm(ctx.frontend);
  const width=60,height=60,pixels=new Uint8ClampedArray(width*height*4).fill(255);
  const mask=new Uint8ClampedArray(pixels.length),selected=mask.slice();
  const black=(x,y)=>{const i=(y*width+x)*4;pixels[i]=pixels[i+1]=pixels[i+2]=0;};
  for(let y=11;y<=15;y++)for(let x=19;x<=23;x++) {
    const i=(y*width+x)*4;pixels[i]=pixels[i+1]=pixels[i+2]=145;
  }
  for(const y of [12,22,32])for(let dy=0;dy<3;dy++)for(let dx=0;dx<3;dx++)black(20+dx,y+dy);
  for(let dy=0;dy<3;dy++)for(let dx=0;dx<3;dx++)black(45+dx,45+dy);
  for(let y=5;y<52;y++)for(let x=15;x<52;x++)mask[(y*width+x)*4+3]=255;
  ctx.frontend.includeCaptionEllipses(selected,pixels,width,height,{left:15,top:5,right:52,bottom:52});
  for(const y of [12,22,32])assert.equal(selected[(y*width+20)*4+3],255);
  assert.equal(selected[(45*width+45)*4+3],0);
  for(let i=3;i<mask.length;i+=4)assert(selected[i]<=mask[i]);
});
