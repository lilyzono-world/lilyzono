const {test}=require('node:test');
const assert=require('node:assert/strict');
const {runInNewContext}=require('node:vm');
const {bundleFrontend}=require('./helpers/bundle-frontend.cts');
const api=runInNewContext(bundleFrontend(`export * from './translation/highres-processing.js'; export * from './translation/highres-input.js';`)+'\nfrontend', {Uint8Array,Float32Array,Uint8ClampedArray,console});
const box=(left,top,right,bottom)=>({left,top,right,bottom});
const mask=(b,values)=>({box:b,pixels:Uint8Array.from(values)});

test('HighRes prefers text over SFX for one query and uses per-class thresholds',()=>{
 const logits=new Float32Array(1500).fill(-20);
 logits[0]=1;logits[1]=2;logits[7]=0;logits[13]=-.3;
 const found=api.selectedQueries(logits);
 assert.equal(found.filter(d=>d.query===0).length,1);
 assert.equal(found.find(d=>d.query===0).label,0);
 assert.equal(found.some(d=>d.query===1),false,'bubble score at threshold is excluded');
 assert.equal(found.find(d=>d.query===2).label,3);
});
test('HighRes recovers compact weak lettering with independent overlapping evidence', () => {
  const logits = new Float32Array(25).fill(-20);
  const score = (query, label, value) => { logits[query * 5 + label] = Math.log(value / (1 - value)); };
  score(0, 0, .24);
  score(1, 0, .17);
  score(2, 1, .23);
  score(3, 1, .22);
  score(4, 1, .21);
  const boxes = Float32Array.from([
    .17, .72, .10, .20,
    .18, .72, .12, .22,
    .60, .07, .08, .08,
    .37, .49, .60, .45,
    .38, .49, .60, .45,
  ]);
  const found = api.corroboratedLettering(logits, boxes, 1411, 2000, new Set());
  assert.deepEqual(Array.from(found, item => [item.query, item.label, Array.from(item.support)]), [[0, 0, [1]]]);
});

test('HighRes projects logits before thresholding and crops top-left letterbox',()=>{
 const m=api.projectMask(Float32Array.from([-1,3,-1,3]),2,4,2);
 // The page occupies the left half of a 4px square. Its second column is 0,
 // not positive; thresholding first and scaling binary masks would include it.
 assert.equal(m.pixels.length,0);
 const positive=api.projectMask(Float32Array.from([3,-1,3,-1]),2,4,2);
 assert.equal(positive.pixels.filter(v=>v).length,8);
});
test('clipped HighRes projection matches full bilinear sampling near the image and letterbox edges', () => {
  const orientations = [[27, 42], [42, 27], [4, 3], [3, 4]];
  const side = 8;
  for (const [width, height] of orientations) {
    const scale = side / Math.max(width, height);
    for (const seeds of [[0], [side-1], [side*(side-1)], [side*side-1], [9, 21, 30]]) {
      const logits = new Float32Array(side * side).fill(-1);
      for (const seed of seeds) logits[seed] = 3;
      const actual = api.projectMask(logits, width, height, side);
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const fx = Math.max(0, (x + .5) * scale - .5), fy = Math.max(0, (y + .5) * scale - .5);
        const x0 = Math.floor(fx), y0 = Math.floor(fy);
        const x1 = Math.min(side-1,x0+1), y1 = Math.min(side-1,y0+1);
        const wx = fx-x0, wy = fy-y0;
        const value = (1-wy)*((1-wx)*logits[y0*side+x0]+wx*logits[y0*side+x1]) +
          wy*((1-wx)*logits[y1*side+x0]+wx*logits[y1*side+x1]);
        assert.equal(Boolean(api.maskAt(actual, x, y)), value>0);
      }
    }
  }
});

test('HighRes white top-left padding and ImageNet channel normalization match input contract',()=>{
 const rgba=new Uint8ClampedArray([255,0,0,255,255,0,0,255]);
 const input=api.highResInput(rgba,1,2,2);
 assert.ok(Math.abs(input[0]-(1-.485)/.229)<1e-6);
 assert.ok(Math.abs(input[4]-(-.456)/.224)<1e-6);
 assert.ok(Math.abs(input[5]-(1-.456)/.224)<1e-6,'right padding is white');
});
test('HighRes dilation is a square kernel in original pixels and clips at page edges',()=>{
 const grown=api.growMask(mask(box(1,1,2,2),[255]),box(1,1,2,2),8,8,2);
 assert.deepEqual({...grown.box},box(0,0,4,4));
 assert.equal(grown.pixels.filter(v=>v).length,16,'includes diagonal corners unlike disk dilation');
 const clipped=api.growMask(mask(box(1,1,3,2),[255,255]),box(1,1,2,2),8,8,0);
 assert.deepEqual(Array.from(clipped.pixels),[255,0]);
});
test('HighRes keeps separate nested SFX but merges shared duplicate glyphs',()=>{
 const a={query:0,label:1,score:.9,box:box(0,0,2,2),mask:mask(box(0,0,2,2),[255,0,0,0])};
 const b={query:1,label:1,score:.8,box:box(0,0,2,2),mask:mask(box(0,0,2,2),[0,0,0,255])};
 assert.equal(api.mergeEffects([a,b]).length,2);
 const duplicate={...b,mask:mask(box(0,0,2,2),[255,0,0,0])};
 assert.equal(api.mergeEffects([a,duplicate]).length,1);
});
test('HighRes shared pixels go to the nearer box then the smaller box',()=>{
 const large={query:0,label:0,score:.9,box:box(0,0,5,5),mask:mask(box(1,1,3,2),[255,255])};
 const small={query:1,label:0,score:.8,box:box(1,1,2,2),mask:mask(box(1,1,3,2),[255,255])};
 api.disjointMasks([large,small]);
 assert.deepEqual(Array.from(small.mask.pixels),[255,0]);
 assert.deepEqual(Array.from(large.mask.pixels),[0,255]);
});
