import { detect, makeMask, restore, typeset, loadLetteringFont } from './assets/lilyzono.js';

const el = id => document.getElementById(id);
const sampleText = {
  vi: ['Cậu có thấy ngôi sao kia không?', 'Có! Nó vừa nháy mắt với tớ!'],
  en: ['See that star over there?', 'Yes! It just winked at me!'],
};
const urls = {};
let image, mask, background, face;
let sample = false, regions = [], fields = [];

function status(message, error = false) {
  el('status').textContent = message;
  el('status').classList.toggle('error', error);
}

// Only one job can update the page at a time, including file and font changes.
async function run(message, job, timed = false) {
  if (el('settings').disabled) return;
  el('settings').disabled = true;
  status(message);
  const start = performance.now();
  try {
    const result = await job({ cpuOnly: el('cpu').checked, onProgress: status });
    status(timed ? `${result} · ${((performance.now() - start) / 1000).toFixed(1)} s` : result);
  } catch (error) {
    status(error.message || String(error), true);
  } finally {
    el('settings').disabled = false;
  }
}

function setBlob(id, blob) {
  if (urls[id]) URL.revokeObjectURL(urls[id]);
  urls[id] = blob ? URL.createObjectURL(blob) : undefined;
  if (id === 'original') return;
  el(id).hidden = !blob;
  if (blob) el(id).href = urls[id];
  else el(id).removeAttribute('href');
}

function updateRenderButton() {
  el('render').disabled = (!sample && !background) || !fields.some(field => field.value.trim());
}

function refresh() {
  const preview = urls.lettered || urls.save || urls.original;
  if (!preview) el('preview').removeAttribute('src');
  else if (el('preview').src !== preview) el('preview').src = preview;
  el('overlay').hidden = !mask || !!background;
  if (mask) el('overlay').src = urls.mask;
  else el('overlay').removeAttribute('src');
  el('stage').textContent = urls.lettered ? 'Lettered' : background ? 'Restored' : mask ? 'Mask' : sample ? 'Sample page' : 'Original';
  el('showNumbers').disabled = !regions.length;
  el('numbers').hidden = !el('showNumbers').checked;
  el('inspector').hidden = sample;
  el('detect').disabled = !image || sample;
  el('restore').disabled = !mask;
  el('downloads').hidden = !mask;
  el('editor').hidden = !regions.length;
  el('count').textContent = `${regions.length} region${regions.length === 1 ? '' : 's'}`;
  el('hint').textContent = sample ? 'Edit the sample dialogue, then render it in the balloons. No model download needed.'
    : background ? 'Enter your own text in reading order. Leave a field empty to skip it.'
    : 'Restore the background before rendering. You can enter text now.';
  updateRenderButton();
}

function clearLettering() {
  setBlob('lettered');
  el('warning').hidden = true;
  el('warning').textContent = '';
  for (const field of fields) field.classList.remove('overflow');
  refresh();
}

function editLettering() {
  if (urls.lettered) {
    clearLettering();
    status('Lettering changed. Render again to update the PNG.');
  } else updateRenderButton();
}

function setRegions(entries) {
  regions = entries;
  el('entries').replaceChildren();
  el('numbers').replaceChildren();
  fields = regions.map((entry, i) => {
    const label = document.createElement('label');
    label.className = 'entry';
    const title = document.createElement('span');
    title.className = 'row';
    const number = document.createElement('span');
    number.className = 'number';
    number.textContent = i + 1;
    title.append(number, entry.label === 1 ? 'Sound effect' : entry.kind === 'dialogue' ? 'Dialogue' : 'Text');
    const field = document.createElement('textarea');
    field.rows = 2;
    field.placeholder = 'Enter text…';
    field.lang = el('language').value;
    field.defaultValue = sample ? sampleText[field.lang][i] : '';
    field.oninput = editLettering;
    label.append(title, field);
    el('entries').append(label);

    // Markers live outside the image, so they never appear in exported files.
    const marker = document.createElement('button');
    marker.className = 'number';
    marker.textContent = i + 1;
    marker.title = `Edit region ${i + 1}`;
    marker.setAttribute('aria-label', marker.title);
    const box = sample ? entry.balloon : entry.source;
    const offset = sample ? 0.14 : 0;
    marker.style.left = `clamp(14px, ${(box.left + offset * (box.right - box.left)) * 100}%, 100% - 14px)`;
    marker.style.top = `clamp(14px, ${(box.top + offset * (box.bottom - box.top)) * 100}%, 100% - 14px)`;
    marker.onclick = () => field.focus();
    field.onfocus = () => marker.classList.add('active');
    field.onblur = () => marker.classList.remove('active');
    el('numbers').append(marker);
    return field;
  });
  el('entries').scrollTop = 0;
}

function resetDetection(entries = []) {
  mask = background = undefined;
  setBlob('mask');
  setBlob('save');
  setRegions(entries);
  clearLettering();
}

function setPage(blob, sampleEntries) {
  image = blob;
  sample = !!sampleEntries;
  setBlob('original', image);
  resetDetection(sampleEntries);
}

el('choosePage').onclick = () => el('page').click();
el('page').onchange = () => {
  const file = el('page').files[0];
  if (!file) return;
  el('page').value = '';
  run('Opening page…', async () => {
    setPage(file);
    try { await el('preview').decode(); }
    catch {
      setPage(undefined);
      throw new Error('Could not open the page. Choose a PNG, JPEG or WebP image.');
    }
    return 'Ready to detect text.';
  });
};
el('sfx').onchange = el('cpu').onchange = () => {
  resetDetection();
  status(image ? 'Ready to detect text.' : 'Choose a page.');
};
el('showNumbers').onchange = () => { el('numbers').hidden = !el('showNumbers').checked; };

el('detect').onclick = () => run('Detecting text…', async options => {
  resetDetection();
  const blocks = await detect(image, options);
  const selected = blocks.filter(entry => entry.layoutMask && (el('sfx').checked || entry.label !== 1));
  if (!selected.length) return 'No matching text masks';
  mask = await makeMask(image, selected);
  setBlob('mask', mask);
  setRegions(selected);
  refresh();
  return 'Check the highlighted regions before restoring';
}, true);

el('restore').onclick = () => run('Restoring background…', async options => {
  background = undefined;
  setBlob('save');
  clearLettering();
  background = await restore(image, mask, options);
  setBlob('save', background);
  refresh();
  return 'Restored PNG ready';
}, true);

el('language').onchange = () => {
  fields.forEach((field, i) => {
    field.lang = el('language').value;
    // Switch only untouched examples; never translate or overwrite user edits.
    if (sample && field.value === field.defaultValue) {
      field.value = field.defaultValue = sampleText[field.lang][i];
    }
  });
  editLettering();
};

function resetFont() {
  if (face) document.fonts.delete(face);
  face = undefined;
  el('chooseFont').textContent = 'Choose font';
  el('clearFont').hidden = true;
  editLettering();
}
el('clearFont').onclick = () => {
  resetFont();
  status('Using the default font.');
};
el('chooseFont').onclick = () => el('font').click();
el('font').onchange = () => {
  const file = el('font').files[0];
  if (!file) return;
  el('font').value = '';
  run('Loading font…', async () => {
    resetFont();
    face = await loadLetteringFont(file);
    el('chooseFont').textContent = file.name;
    el('clearFont').hidden = false;
    return `Local font loaded: ${file.name}`;
  });
};

el('render').onclick = () => run('Rendering lettering…', async () => {
  clearLettering();
  // Keep blank entries in the array so the fitter's 1-based warnings match the UI.
  const entries = regions.map((region, i) => ({ ...region, translation: fields[i].value.trim() }));
  const { png, positions, overflow } = await typeset(image, entries, {
    background, language: el('language').value, font: face?.family,
  });
  setBlob('lettered', png);
  if (overflow.length) {
    el('warning').textContent = `Text did not fit and was skipped in region${overflow.length === 1 ? '' : 's'} ${overflow.join(', ')}. Shorten the text and render again.`;
    el('warning').hidden = false;
    for (const number of overflow) fields[number - 1].classList.add('overflow');
  }
  refresh();
  return `Rendered ${positions.length} region${positions.length === 1 ? '' : 's'}`;
}, true);

// A blank comic plus known regions: no detector, restoration model or artwork files.
async function makeSample() {
  const canvas = new OffscreenCanvas(1080, 1068);
  const ctx = canvas.getContext('2d');
  const ink = '#142b38', cream = '#fff5d8', gold = '#ffcf60', coral = '#fa785c', mint = '#83e3cb';
  ctx.lineJoin = ctx.lineCap = 'round';
  function draw(path, fill, stroke = ink, width = 9) {
    const p = typeof path === 'string' ? new Path2D(path) : path;
    if (fill) { ctx.fillStyle = fill; ctx.fill(p); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = width; ctx.stroke(p); }
  }
  function oval(x, y, rx, ry, color, stroke = null) {
    const path = new Path2D();
    path.ellipse(x, y, rx, ry, 0, 0, 2 * Math.PI);
    draw(path, color, stroke);
  }
  function star(x, y, radius, color) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(radius, radius);
    draw('M0 -1 Q.08 -.08 .8 0 Q.08 .08 0 1 Q-.08 .08 -.8 0 Q-.08 -.08 0 -1', color, null);
    ctx.restore();
  }
  function panel(y, sky, paint) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(30, y, 1020, 492);
    ctx.clip();
    ctx.fillStyle = sky;
    ctx.fillRect(30, y, 1020, 492);
    for (let i = 0; i < 86; i++) oval(30 + i * 233 % 1020, y + i * i * 37 % 492, 3, 3, cream);
    paint();
    ctx.restore();
    ctx.strokeStyle = ink;
    ctx.lineWidth = 10;
    ctx.strokeRect(30, y, 1020, 492);
  }
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // A tabby peering through a space helmet.
  panel(30, '#15556a', () => {
    draw('M30 162L261 41L30 138 M392 137L622 37L426 133 M685 524L1050 348V402Z', '#27778a', null);
    star(87, 111, 48, gold);
    star(459, 96, 29, cream);
    star(93, 206, 16, cream);
    star(933, 446, 39, gold);
    draw('M111 530 Q125 413 292 413 Q445 410 480 530', coral);
    oval(276, 316, 211, 210, cream, ink);
    oval(276, 316, 189, 189, '#367d8c', ink);
    draw('M138 274 Q121 127 166 178 L233 229 Q272 217 316 222 L385 165 Q414 150 405 280 C499 493 72 510 138 274Z', gold);
    draw('M156 257L154 196L207 236 M347 231L388 192L386 255', coral, null);
    draw('M234 231L250 261 M269 227L276 257 M303 230L302 251', null, '#cf6538', 13);
    oval(287, 393, 95, 48, cream);
    for (const x of [225, 355]) {
      oval(x, 319, 18, 26, ink);
      oval(x + 5, 310, 6, 8, 'white');
      oval(x - 21, 359, 21, 10, coral);
    }
    draw('M280 354 L302 354 L291 364Z', ink);
    draw('M263 370 Q277 389 291 365 Q305 387 320 368 M122 337L175 350 M122 381L174 371 M387 350L429 331 M389 369L434 376', null, ink, 7);
    draw('M100 263 Q128 165 233 136', null, 'white', 15);
    draw('M153 464 Q265 528 398 463 L412 501 Q284 575 142 503Z', mint);
    oval(278, 506, 21, 21, coral, ink);
  });

  // A little radio robot winking back across the hills.
  panel(546, '#ffb567', () => {
    oval(891, 752, 177, 177, gold);
    draw('M30 986L321 873L461 933L742 807L1050 896V1040H30Z', '#ed7a57', null);
    draw('M30 935L289 995L570 941L830 991L1050 899V1040H30Z', '#23616b');
    star(558, 643, 55, cream);
    star(625, 692, 25, cream);
    star(979, 618, 29, ink);
    draw('M719 1050L756 923H900L941 1050 M815 731L774 636', mint);
    oval(769, 626, 35, 35, coral, ink);
    oval(758, 615, 10, 10, cream);
    draw('M716 620L690 613 M730 578L713 555 M818 597L841 580', null, ink, 8);
    ctx.translate(817, 831);
    ctx.rotate(-0.12);
    for (const x of [-179, 179]) oval(x, 1, 35, 56, coral, ink);
    const shell = new Path2D();
    shell.roundRect(-179, -126, 358, 252, 78);
    draw(shell, cream);
    const screen = new Path2D();
    screen.roundRect(-151, -93, 302, 180, 57);
    draw(screen, ink);
    oval(-79, -17, 15, 29, mint);
    draw('M51 -30L89 -14L51 -2 M-37 20Q-12 55 15 20', null, mint, 14);
    draw('M-109 26H-83 M64 29H90', null, coral, 11);
    star(122, -63, 21, cream);
  });

  // Use the same centers and radii for the painted outlines and normalized rooms.
  function balloon(x, y, direction) {
    const rx = 244, ry = 171;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(direction, 1);
    const path = new Path2D();
    path.ellipse(0, 0, rx, ry, 0, 2.42, 2.1);
    path.quadraticCurveTo(-164, 184, -272, 191);
    path.quadraticCurveTo(-220, 162, -183, 113);
    path.closePath();
    draw(path, 'white');
    ctx.restore();
    const box = scale => ({
      left: (x - rx * scale) / canvas.width, top: (y - ry * scale) / canvas.height,
      right: (x + rx * scale) / canvas.width, bottom: (y + ry * scale) / canvas.height,
    });
    const room = box(0.97);
    return { kind: 'dialogue', ja: '', source: box(0.6), room, balloon: room };
  }
  const entries = [balloon(765, 239, 1), balloon(314, 757, -1)];
  return { blob: await canvas.convertToBlob({ type: 'image/png' }), entries };
}

function trySample() {
  return run('Preparing the sample page…', async () => {
    const { blob, entries } = await makeSample();
    setPage(blob, entries);
    return 'Select a number to edit its dialogue, or render the sample as written.';
  });
}
el('sample').onclick = trySample;
trySample();
