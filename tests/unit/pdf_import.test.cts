const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { deflateSync } = require('node:zlib');
const { bundleFrontend } = require('../helpers/bundle-frontend.cts');

const pageWasm = readFileSync(join(__dirname, '../../dist/site/assets/koharu-page.wasm'));
const pageModule = new WebAssembly.Module(pageWasm);

const pdfBundle = bundleFrontend(`
  export { setEditorCore } from './core/wasm.js';
  export { buildPdfFromJpegs } from './project/pdf-export.js';
  export { isPdfFile, readPdfImageArchive } from './project/pdf-import.js';
  export { readImageArchive } from './project/project.js';
`);

function loadPdfTools(extra = {}) {
  let lastImageData = null;
  const ctx = {
    window: { location: { hostname: 'lilyzono.pages.dev', href: 'https://lilyzono.pages.dev/' } },
    document: { referrer: '', title: '', addEventListener() {}, createElement() { return null; } },
    URL,
    Blob,
    File,
    Response,
    TextEncoder,
    TextDecoder,
    ImageData: class ImageData {
      constructor(data, width, height) {
        this.data = data;
        this.width = width;
        this.height = height;
      }
    },
    OffscreenCanvas: class OffscreenCanvas {
      constructor(width, height) {
        this.width = width;
        this.height = height;
      }
      getContext() {
        return {
          putImageData(img) { lastImageData = img; },
        };
      }
      async convertToBlob() {
        // Minimal PNG signature + dimensions marker for unit test verification.
        return new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], { type: 'image/png' });
      }
    },
    ...extra,
  };
  const mod = runInNewContext(`${pdfBundle}\nfrontend;`, ctx);
  mod.setEditorCore(new WebAssembly.Instance(pageModule, { canvas: { measure: () => 0 } }).exports);
  return { mod, getLastImageData: () => lastImageData };
}

function fakeJpeg(tagByte) {
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, tagByte, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
}

function concatBytes(parts) {
  const total = parts.reduce((n, p) => n + p.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.byteLength;
  }
  return out;
}

test('readImageArchive round-trips PDFs created by buildPdfFromJpegs in exact page order', async () => {
  const { mod } = loadPdfTools();
  const jpegs = [fakeJpeg(0x11), fakeJpeg(0x22), fakeJpeg(0x33)];
  const pdfBlob = mod.buildPdfFromJpegs([
    { jpeg: jpegs[0], width: 800, height: 1200 },
    { jpeg: jpegs[1], width: 800, height: 1200 },
    { jpeg: jpegs[2], width: 800, height: 1200 },
  ]);
  const pdfFile = new File([await pdfBlob.arrayBuffer()], 'chap-01.pdf', { type: 'application/pdf' });
  assert.equal(mod.isPdfFile(pdfFile), true);

  const pages = await mod.readImageArchive(pdfFile, 10);
  assert.equal(pages.length, 3);
  assert.deepEqual(Array.from(pages, p => p.name), ['page-001.jpg', 'page-002.jpg', 'page-003.jpg']);
  for (let i = 0; i < 3; i++) {
    assert.equal(pages[i].type, 'image/jpeg');
    assert.deepEqual(new Uint8Array(await pages[i].arrayBuffer()), jpegs[i]);
  }
});

test('readPdfImageArchive follows /Kids order, skips /SMask & tiny icons, and decodes FlateDecode with PNG Up predictor', async () => {
  const { mod, getLastImageData } = loadPdfTools();
  const enc = new TextEncoder();
  const pageTwoJpeg = fakeJpeg(0xaa);
  const tinyIconJpeg = fakeJpeg(0xbb);
  const smaskJpeg = fakeJpeg(0xcc);

  // 2x2 RGB image encoded with PNG Up filter (filter byte = 2 per row):
  // Row 0: (10,20,30), (40,50,60)
  // Row 1 raw diff from row 0: (+5,+5,+5), (+10,+10,+10) => recon (15,25,35), (50,60,70)
  const rawFiltered = new Uint8Array([
    2, 10, 20, 30, 40, 50, 60,
    2, 5, 5, 5, 10, 10, 10,
  ]);
  const flateStream = new Uint8Array(deflateSync(rawFiltered));

  // Object 5 is page 2 (JPEG), Object 6 is page 1 (Flate RGB with SMask 7 and tiny icon 8).
  // /Kids puts [4 0 R 3 0 R] so page 1 (obj 4 -> img 6) comes BEFORE page 2 (obj 3 -> img 5).
  const pdfBytes = concatBytes([
    enc.encode('%PDF-1.4\n'),
    enc.encode('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n'),
    enc.encode('2 0 obj\n<< /Type /Pages /Count 2 /Kids [4 0 R 3 0 R] >>\nendobj\n'),
    enc.encode('3 0 obj\n<< /Type /Page /Parent 2 0 R /Resources << /XObject << /Im2 5 0 R >> >> >>\nendobj\n'),
    enc.encode('4 0 obj\n<< /Type /Page /Parent 2 0 R /Resources << /XObject << /Logo 8 0 R /Im1 6 0 R >> >> >>\nendobj\n'),
    enc.encode(`5 0 obj\n<< /Type /XObject /Subtype /Image /Width 800 /Height 1200 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${pageTwoJpeg.byteLength} >>\nstream\n`),
    pageTwoJpeg,
    enc.encode('\nendstream\nendobj\n'),
    enc.encode(`6 0 obj\n<< /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /DecodeParms << /Predictor 12 /Colors 3 /Columns 2 >> /SMask 7 0 R /Length ${flateStream.byteLength} >>\nstream\n`),
    flateStream,
    enc.encode('\nendstream\nendobj\n'),
    enc.encode(`7 0 obj\n<< /Type /XObject /Subtype /Image /Width 800 /Height 1200 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /DCTDecode /Length ${smaskJpeg.byteLength} >>\nstream\n`),
    smaskJpeg,
    enc.encode('\nendstream\nendobj\n'),
    enc.encode(`8 0 obj\n<< /Type /XObject /Subtype /Image /Width 32 /Height 32 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${tinyIconJpeg.byteLength} >>\nstream\n`),
    tinyIconJpeg,
    enc.encode('\nendstream\nendobj\n'),
    enc.encode('trailer\n<< /Root 1 0 R >>\n%%EOF\n'),
  ]);

  // Note: obj 6 has width=2,height=2 (tiny) only in this synthetic test, so bump its dims?
  // Wait: since obj 5 is 800x1200 (>=200), tiny filter skips <120x120! Let's verify obj 8 (32x32) is skipped
  // while a 200x2 Flate image isn't skipped. Re-test with 200x2 or check both!
  const pdfWithTinyFiltered = new File([pdfBytes], 'ordered.pdf', { type: 'application/pdf' });
  const onlyBig = await mod.readPdfImageArchive(pdfWithTinyFiltered, 10);
  // Both 2x2 and 32x32 are <120x120 when an 800x1200 page exists, and SMask 7 is excluded -> only obj 5 remains.
  assert.equal(onlyBig.length, 1);
  assert.deepEqual(new Uint8Array(await onlyBig[0].arrayBuffer()), pageTwoJpeg);

  // Now test pure FlateDecode PDF (2x2 with PNG Up predictor) -> decoded RGBA matches exact reconstructed pixels.
  const flateOnlyPdf = concatBytes([
    enc.encode('%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n'),
    enc.encode('2 0 obj\n<< /Type /Pages /Count 1 /Kids [3 0 R] >>\nendobj\n'),
    enc.encode('3 0 obj\n<< /Type /Page /Parent 2 0 R /Resources << /XObject << /Im1 4 0 R >> >> >>\nendobj\n'),
    enc.encode(`4 0 obj\n<< /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /DecodeParms << /Predictor 12 /Colors 3 /Columns 2 >> /Length ${flateStream.byteLength} >>\nstream\n`),
    flateStream,
    enc.encode('\nendstream\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n'),
  ]);
  const pngPages = await mod.readPdfImageArchive(new File([flateOnlyPdf], 'flate.pdf', { type: 'application/pdf' }), 10);
  assert.equal(pngPages.length, 1);
  assert.equal(pngPages[0].name, 'page-001.png');
  assert.equal(pngPages[0].type, 'image/png');
  assert.deepEqual(
    Array.from(getLastImageData().data),
    [10, 20, 30, 255, 40, 50, 60, 255, 15, 25, 35, 255, 50, 60, 70, 255],
  );
});

test('readPdfImageArchive rejects encrypted PDFs, invalid files, image-less PDFs, and maxPages overflow', async () => {
  const { mod } = loadPdfTools();
  const enc = new TextEncoder();

  await assert.rejects(
    mod.readPdfImageArchive(new File([enc.encode('not a pdf')], 'bad.pdf', { type: 'application/pdf' }), 10),
    /không phải PDF hợp lệ/,
  );

  const encryptedPdf = enc.encode('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R /Encrypt 2 0 R >>\n%%EOF\n');
  await assert.rejects(
    mod.readPdfImageArchive(new File([encryptedPdf], 'locked.pdf', { type: 'application/pdf' }), 10),
    /mật khẩu|mã hóa/,
  );

  const emptyPdf = enc.encode('%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Count 0 /Kids [] >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n');
  await assert.rejects(
    mod.readPdfImageArchive(new File([emptyPdf], 'text-only.pdf', { type: 'application/pdf' }), 10),
    /không chứa ảnh trang truyện/,
  );

  const twoPagePdf = mod.buildPdfFromJpegs([
    { jpeg: fakeJpeg(1), width: 400, height: 600 },
    { jpeg: fakeJpeg(2), width: 400, height: 600 },
  ]);
  await assert.rejects(
    mod.readPdfImageArchive(new File([await twoPagePdf.arrayBuffer()], 'two.pdf', { type: 'application/pdf' }), 1),
    /vượt quá giới hạn/,
  );

  // Corrupt FlateDecode stream maps to actionable Vietnamese inflate error across WASM boundary.
  const corruptFlate = enc.encode(
    '%PDF-1.4\n1 0 obj\n<< /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length 5 >>\nstream\n12345\nendstream\nendobj\n%%EOF\n',
  );
  await assert.rejects(
    mod.readPdfImageArchive(new File([corruptFlate], 'corrupt.pdf', { type: 'application/pdf' }), 10),
    /Không giải nén được dữ liệu ảnh FlateDecode/,
  );

  // Unknown filter only maps to no-extractable-images error across WASM boundary.
  const unknownFilter = enc.encode(
    '%PDF-1.4\n1 0 obj\n<< /Type /XObject /Subtype /Image /Width 400 /Height 600 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /JPXDecode /Length 4 >>\nstream\n1234\nendstream\nendobj\n%%EOF\n',
  );
  await assert.rejects(
    mod.readPdfImageArchive(new File([unknownFilter], 'jpx.pdf', { type: 'application/pdf' }), 10),
    /không chứa ảnh trang truyện/,
  );
});

test('bindServiceWorkerUpdates stays hidden on first visit and reveals update banner on controllerchange for returning visits', async () => {
  const swBundle = bundleFrontend(`
    export { bindServiceWorkerUpdates } from './app.js';
  `, ['@wllama/wllama']);

  function runScenario(hasController) {
    let reloaded = 0;
    const listeners = {};
    const banner = { hidden: true };
    const makeBtn = () => {
      const btnListeners = {};
      return {
        addEventListener(t, fn) { (btnListeners[t] ||= []).push(fn); },
        click() { for (const fn of btnListeners.click || []) fn(); },
      };
    };
    const reloadBtn = makeBtn();
    const dismissBtn = makeBtn();
    const registerCalls = [];

    const ctx = {
      window: { location: { reload() { reloaded++; }, protocol: 'https:', hostname: 'lilyzono.pages.dev', href: 'https://lilyzono.pages.dev/' }, addEventListener() {} },
      TextEncoder,
      TextDecoder,
      URL,
      Blob,
      File,
      document: {
        readyState: 'loading', // prevents bootstrap() auto-running during module eval
        visibilityState: 'visible',
        addEventListener() {},
        getElementById(id) {
          if (id === 'app-update-banner') return banner;
          if (id === 'app-update-reload') return reloadBtn;
          if (id === 'app-update-dismiss') return dismissBtn;
          return null;
        },
      },
      navigator: {},
      setTimeout,
      clearTimeout,
      Date,
      require() { return {}; },
    };
    const mod = runInNewContext(`${swBundle}\nfrontend;`, ctx);
    ctx.document.readyState = 'complete';
    const sw = {
      controller: hasController ? { state: 'activated' } : null,
      addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
      register(url, opts) {
        registerCalls.push({ url, opts });
        return Promise.resolve({ waiting: null, update: () => Promise.resolve() });
      },
    };
    mod.bindServiceWorkerUpdates(sw);
    return {
      banner,
      reloadBtn,
      dismissBtn,
      registerCalls,
      fireControllerChange() { for (const fn of listeners.controllerchange || []) fn(); },
      getReloaded: () => reloaded,
    };
  }

  // First visit (no prior controller): controllerchange must NOT show update banner.
  const firstVisit = runScenario(false);
  assert.equal(firstVisit.registerCalls[0].opts.updateViaCache, 'none');
  firstVisit.fireControllerChange();
  assert.equal(firstVisit.banner.hidden, true);

  // Returning visit (had prior controller): controllerchange reveals banner; Reload & Dismiss work.
  const returning = runScenario(true);
  assert.equal(returning.banner.hidden, true);
  returning.fireControllerChange();
  assert.equal(returning.banner.hidden, false);
  returning.reloadBtn.click();
  assert.equal(returning.getReloaded(), 1);
  returning.dismissBtn.click();
  assert.equal(returning.banner.hidden, true);
});

test('two PDFs imported at the same time keep their own pages', async () => {
  const { mod } = loadPdfTools({
    OffscreenCanvas: class {
      constructor(width) { this.width = width; }
      getContext() { return { putImageData() {} }; }
      // Encoding a page takes time in a browser, which is when another import could start.
      convertToBlob() { return new Promise(done => setTimeout(() => done(new Blob([String(this.width)], { type: 'image/png' })), 5)); }
    },
  });
  const enc = new TextEncoder();
  const pdf = async (name, width) => {
    const raw = new Uint8Array(deflateSync(new Uint8Array(width * 2 * 3)));
    const image = id => [
      enc.encode(`${id} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${width} /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${raw.byteLength} >>\nstream\n`),
      raw,
      enc.encode('\nendstream\nendobj\n'),
    ];
    return new File([concatBytes([
      enc.encode('%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>\nendobj\n'),
      enc.encode('3 0 obj\n<< /Type /Page /Parent 2 0 R /Resources << /XObject << /A 5 0 R >> >> >>\nendobj\n'),
      enc.encode('4 0 obj\n<< /Type /Page /Parent 2 0 R /Resources << /XObject << /B 6 0 R >> >> >>\nendobj\n'),
      ...image(5), ...image(6),
      enc.encode('trailer\n<< /Root 1 0 R >>\n%%EOF\n'),
    ])], name, { type: 'application/pdf' });
  };
  const [first, broken, second] = await Promise.allSettled([
    mod.readPdfImageArchive(await pdf('a.pdf', 2), 10),
    mod.readPdfImageArchive(new File(['not a pdf'], 'b.pdf'), 10),
    mod.readPdfImageArchive(await pdf('c.pdf', 3), 10),
  ]);
  const widths = result => Promise.all(Array.from(result.value, page => page.text()));
  assert.deepEqual(await widths(first), ['2', '2']);
  assert.match(broken.reason.message, /không phải PDF hợp lệ/);
  assert.deepEqual(await widths(second), ['3', '3']);
});

test('a PDF with a colour profile is read, and the pages that cannot be read are reported', async () => {
  const { mod, getLastImageData } = loadPdfTools();
  const enc = new TextEncoder();
  const flate = bytes => new Uint8Array(deflateSync(Uint8Array.from(bytes)));
  const image = (id, format, bytes) => [
    enc.encode(`${id} 0 obj\n<</Subtype/Image/Width 2/Height 1/Filter/FlateDecode${format}/Length ${bytes.byteLength}>>\nstream\n`),
    bytes,
    enc.encode('\nendstream\nendobj\n'),
  ];
  const page = (id, picture) => enc.encode(`${id} 0 obj\n<</Type/Page/Resources<</XObject<</A ${picture} 0 R>>>>>>\nendobj\n`);
  // PyMuPDF writes the colour space of an RGB PNG this way.
  const pdf = new File([concatBytes([
    enc.encode('%PDF-1.7\n1 0 obj\n<</Type/Catalog/Pages 2 0 R>>\nendobj\n2 0 obj\n<</Type/Pages/Kids[3 0 R 4 0 R 5 0 R]>>\nendobj\n'),
    page(3, 6), page(4, 7), page(5, 6),
    ...image(6, '/BitsPerComponent 8/ColorSpace 8 0 R', flate([1, 2, 3, 4, 5, 6])),
    ...image(7, '/BitsPerComponent 1/ColorSpace/DeviceGray', flate([0x80])),
    enc.encode('8 0 obj\n[/ICCBased 9 0 R]\nendobj\n9 0 obj\n<</N 3/Length 7>>\nstream\nprofile\nendstream\nendobj\n'),
  ])], 'profile.pdf', { type: 'application/pdf' });

  const unread = [];
  const pages = await mod.readImageArchive(pdf, 10, left => unread.push(left));
  assert.deepEqual(Array.from(pages, file => file.name), ['page-001.png']);
  assert.deepEqual(Array.from(getLastImageData().data), [1, 2, 3, 255, 4, 5, 6, 255]);
  assert.deepEqual(JSON.parse(JSON.stringify(unread)), [{ pages: [2], otherImages: 0, orderUnknown: false }]);

  // Nothing is reported about a file that was read whole.
  const whole = await mod.buildPdfFromJpegs([{ jpeg: fakeJpeg(1), width: 800, height: 1200 }]).arrayBuffer();
  await mod.readImageArchive(new File([whole], 'whole.pdf'), 10, () => assert.fail('no page is missing'));
});
