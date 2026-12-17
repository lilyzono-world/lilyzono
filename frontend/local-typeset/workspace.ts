import { createFeatureRun, trackFeatureUse } from '../analytics.js';
import { lockedTargetForModel, parseLocalModel, readCleanupStrategyFromDom } from '../editor/shared-settings.js';
import { clearBrowserModelCache, inspectBrowserModels } from '../translation/browser-llm.js';
import { byId, maybeById } from '../types/dom.js';
import { type TargetLanguage } from '../types/domain.js';
import { setupPresetFonts } from './preset-fonts.js';
import { createTypesetSession, status } from './session.js';

setupPresetFonts();

const get = <T extends HTMLElement>(id: string): T => byId<T>(`local-typeset-${id}`);
const files = get<HTMLInputElement>('files');
const results = get<HTMLElement>('results');
const runButton = get<HTMLButtonElement>('run');
const settingsFieldset = get<HTMLFieldSetElement>('settings');
const modelSelect = maybeById<HTMLSelectElement>('local-typeset-model');
const sfxSelect = maybeById<HTMLSelectElement>('local-typeset-sfx-mode');
const modelNote = maybeById('local-typeset-model-note');
const storageLabel = maybeById('local-typeset-storage');
const clearModelsButton = maybeById<HTMLButtonElement>('local-typeset-clear-models');
const languageSelect = get<HTMLSelectElement>('language');
const instructionsInput = get<HTMLInputElement | HTMLTextAreaElement>('instructions');
const notice = get<HTMLElement>('status');
const order = new Intl.Collator('vi', { numeric: true, sensitivity: 'base' });
const session = createTypesetSession();
let busy = false;
let userPickedModel = false;

function syncModelState(): void {
  const model = parseLocalModel(modelSelect?.value ?? '');
  const hy = model === 'hy-mt3';
  const hyVi = model === 'hy-mt3-vi';
  const jvrLite = model === 'jvr-lite';
  const jvr9Quality = model === 'jvr-9-quality';
  const jvr = model === 'jvr';
  const locked = lockedTargetForModel(model);
  if (locked) languageSelect.value = locked;
  languageSelect.disabled = busy || Boolean(locked);
  if (modelNote) {
    modelNote.textContent = hy
      ? 'Hy-MT3 1.8B · Nhật → English. Lần đầu tải khoảng 1,35 GB và lưu trên thiết bị. Dịch ngay trong trình duyệt, không cần llama-server. Nên dùng máy có ít nhất 8 GB RAM.'
      : hyVi
        ? 'Hy-MT3 1.8B → Bergamot EN→VI · Nhật → Việt. Lần đầu tải khoảng 1,4 GB và lưu trên thiết bị. Nhẹ, chạy ổn trên laptop 8 GB RAM và thiết bị yếu hơn 16 GB RAM.'
        : jvr9Quality
          ? 'JVR 9 Quality · Gemma 4 12B QAT chuyên dịch manga Nhật → Việt chất lượng cao. Lần đầu tải khoảng 6,7 GB và lưu trên thiết bị, dịch ngay trong trình duyệt. Nên dùng máy có ít nhất 12 GB RAM.'
          : jvrLite
          ? 'JVR 7 Lite · Gemma 4 E4B QAT chuyên dịch manga Nhật → Việt. Lần đầu tải khoảng 4,2 GB và lưu trên thiết bị, dịch ngay trong trình duyệt. Nên dùng máy có ít nhất 8 GB RAM.'
          : jvr
            ? 'JVR 7 · Model chuyên dịch manga Nhật → Việt (Gemma 4 26B A4B). Lần đầu tải khoảng 15,8 GB và lưu trên thiết bị, dịch ngay trong trình duyệt. Nên dùng máy có ít nhất 24 GB RAM.'
            : 'Index-Translate 9B · Nhật → Việt / Anh. Lần đầu tải khoảng 5,8 GB và lưu trên thiết bị. Dịch ngay trong trình duyệt, không cần llama-server. Nên dùng máy tính có ít nhất 16 GB RAM.';
  }
}

async function refreshStorage(allowAutoSwitch = false): Promise<void> {
  const info = await inspectBrowserModels().catch(() => null);
  if (!info) return;
  if (
    allowAutoSwitch &&
    !userPickedModel &&
    modelSelect &&
    info.recommended === 'hy-mt3-vi' &&
    !info.cachedModels.includes('index-translate-9b') &&
    parseLocalModel(modelSelect.value) === 'index-translate-9b'
  ) {
    modelSelect.value = 'hy-mt3-vi';
    syncModelState();
  }
  if (clearModelsButton) clearModelsButton.hidden = info.totalBytes <= 0;
  if (storageLabel) {
    const parts: string[] = [];
    if (info.deviceMemoryGb !== null) parts.push(`RAM ~${info.deviceMemoryGb} GB`);
    parts.push(info.hasWebGpu ? 'WebGPU sẵn sàng' : 'CPU / WASM');
    if (info.freeBytes !== null) parts.push(`Trống ${(info.freeBytes / 1e9).toFixed(1)} GB`);
    if (info.totalBytes > 0) parts.push(`Đã lưu ${(info.totalBytes / 1e9).toFixed(2)} GB`);
    storageLabel.textContent = parts.join(' · ');
  }
}

function reset(): void {
  session.reset();
  results.replaceChildren();
  results.hidden = true;
  runButton.textContent = 'Dịch và dàn chữ';
  runButton.disabled = false;
  status(notice, '');
}

for (const el of [files, languageSelect, instructionsInput, ...(modelSelect ? [modelSelect] : []), ...(sfxSelect ? [sfxSelect] : [])]) {
  el.addEventListener('change', reset);
}
modelSelect?.addEventListener('change', () => {
  userPickedModel = true;
  syncModelState();
  trackFeatureUse('local_model');
});
sfxSelect?.addEventListener('change', () => trackFeatureUse('sfx_mode'));
clearModelsButton?.addEventListener('click', async () => {
  if (busy) return;
  clearModelsButton.disabled = true;
  try {
    await clearBrowserModelCache();
    trackFeatureUse('clear_model_cache');
    await refreshStorage(false);
  } finally {
    clearModelsButton.disabled = false;
  }
});
syncModelState();
refreshStorage(true).catch(() => {});
files.addEventListener('change', () => {
  if (files.files?.length) trackFeatureUse('import_images');
});
get<HTMLFormElement>('form').addEventListener('submit', async event => {
  event.preventDefault();
  if (busy) return;
  const images = [...(files.files ?? [])].sort((a, b) => order.compare(a.name, b.name));
  if (!images.length) return;
  const translationModel = parseLocalModel(modelSelect?.value ?? '');
  const locked = lockedTargetForModel(translationModel);
  const settings = {
    translationModel,
    cleanupStrategy: readCleanupStrategyFromDom(),
    sfxMode: sfxSelect?.value === 'remove' ? 'remove' as const : 'keep' as const,
    language: (locked ?? languageSelect.value) as TargetLanguage,
    instructions: instructionsInput.value.trim(),
    reportFeature: createFeatureRun(),
  };
  busy = settingsFieldset.disabled = runButton.disabled = true;
  syncModelState();
  try {
    while (session.completed < images.length) {
      await session.append(images[session.completed], settings, results, text =>
        status(notice, `Trang ${session.completed + 1}/${images.length} · ${text}`),
      );
    }
    status(notice, `Đã xử lý ${session.completed}/${images.length} trang.`);
    runButton.textContent = 'Đã xử lý xong';
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    status(notice, `Trang ${session.completed + 1}/${images.length} · ${message}`, true);
    runButton.textContent = 'Thử lại từ trang này';
  } finally {
    busy = settingsFieldset.disabled = false;
    syncModelState();
    await refreshStorage(false).catch(() => {});
    runButton.disabled = session.completed === images.length;
  }
});
