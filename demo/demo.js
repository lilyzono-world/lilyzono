import { detect, makeMask, restore } from './assets/lilyzono.js';

const el = id => document.getElementById(id);
const status = text => { el('status').textContent = text; };
let image, mask, originalURL, maskURL, resultURL;
function reset() {
  URL.revokeObjectURL(maskURL);
  URL.revokeObjectURL(resultURL);
  mask = null;
  el('overlay').removeAttribute('src');
  el('mask').hidden = el('save').hidden = el('restore').disabled = true;
  el('detect').disabled = !image;
  if (image) el('preview').src = originalURL;
  else el('preview').removeAttribute('src');
  status(image ? 'Ready to detect text.' : 'Choose an image.');
}
el('page').onchange = () => {
  URL.revokeObjectURL(originalURL);
  image = el('page').files[0];
  if (image) originalURL = URL.createObjectURL(image);
  reset();
};
el('sfx').onchange = el('cpu').onchange = reset;
async function run(job) {
  el('settings').disabled = true;
  const start = performance.now();
  try {
    const message = await job({ cpuOnly: el('cpu').checked, onProgress: status });
    status(`${message} · ${((performance.now() - start) / 1000).toFixed(1)} s`);
  } catch (error) {
    status(error.message || String(error));
  } finally { el('settings').disabled = false; }
}
el('detect').onclick = () => run(async options => {
  reset();
  status('Detecting text…');
  const blocks = await detect(image, options);
  const selected = blocks.filter(entry => entry.layoutMask && (el('sfx').checked || entry.label !== 1));
  if (!selected.length) return 'No matching text masks';
  mask = await makeMask(image, selected);
  maskURL = URL.createObjectURL(mask);
  el('mask').href = el('overlay').src = maskURL;
  el('overlay').hidden = el('mask').hidden = el('restore').disabled = false;
  return `${selected.length} masks selected. Review the highlighted regions before restoring`;
});
el('restore').onclick = () => run(async options => {
  status('Restoring…');
  const result = await restore(image, mask, options);
  URL.revokeObjectURL(resultURL);
  resultURL = URL.createObjectURL(result);
  el('overlay').hidden = true;
  el('save').href = el('preview').src = resultURL;
  el('save').hidden = false;
  return 'Restored PNG ready';
});
