import { trackFeatureUse } from '../analytics.js';
import { setAppMode } from '../app-mode.js';
import { onUiLanguageChange, t, tf } from '../i18n.js';
import { defaultCleanupStrategy } from '../local-typeset/cleanup-version.js';
import {
  API_PROVIDERS,
  isLocalApiBaseUrl,
  isVisionCapableApiConfig,
  mergeApiModelOptions,
  migrateDeprecatedApiModel,
  parseApiKeyProvider,
  validateApiKeyConfig,
  type ApiModelOption,
} from '../translation/api-providers.js';
import {
  abortBrowserModelDownload,
  clearBrowserModelCache,
  importJvr9Model,
  inspectBrowserModels,
  installBrowserModel,
  onBrowserModelDownloadState,
  type BrowserModelStorageInfo,
} from '../translation/browser-llm.js';
import { byId, maybeById } from '../types/dom.js';
import {
  type ApiKeyConfig,
  type ApiKeyProvider,
  type CleanupStrategy,
  type LocalTranslationMode,
  type SfxMode,
  type SourceLanguage,
  type TargetLanguage,
} from '../types/domain.js';
import { clearUploadTypeset, updateTranslateButton } from './form.js';
import { editorState as state, type TranslationMode } from './state.js';

const API_STORAGE_KEY = 'lilyzono.api.config';
const API_SESSION_KEY = 'lilyzono.api.key';
const API_SESSION_PROFILES_KEY = 'lilyzono.api.session_profiles';
const CLEANUP_STRATEGY_KEY = 'lilyzono.cleanup.strategy';
const CUSTOM_MODEL_VALUE = '__custom__';

function isCleanupStrategy(value: unknown): value is CleanupStrategy {
  return value === 'safe' || value === 'medium' || value === 'koharu';
}

function savedCleanupStrategy(): CleanupStrategy | undefined {
  try {
    const saved = globalThis.localStorage?.getItem(CLEANUP_STRATEGY_KEY);
    if (isCleanupStrategy(saved)) return saved;
  } catch {}
}

export function readCleanupStrategyFromDom(): CleanupStrategy {
  const value = maybeById<HTMLSelectElement>('cleanup-strategy')?.value;
  return isCleanupStrategy(value) ? value : savedCleanupStrategy() ?? defaultCleanupStrategy();
}

function readSelectedApiModelFromDom(): string {
  const selected = maybeById<HTMLSelectElement | HTMLInputElement>('api-model')?.value ?? '';
  if (selected === CUSTOM_MODEL_VALUE) {
    return maybeById<HTMLInputElement>('api-model-custom')?.value ?? '';
  }
  return selected;
}

export function readSfxModeFromDom(): SfxMode {
  return maybeById<HTMLSelectElement>('sfx-mode')?.value === 'remove' ? 'remove' : 'keep';
}

export function parseSourceLanguage(value: string | null | undefined): SourceLanguage {
  return value === 'ko' || value === 'zh' || value === 'auto' ? value : 'ja';
}

export function readSourceLangFromDom(): SourceLanguage {
  return parseSourceLanguage(
    maybeById<HTMLSelectElement>('source-lang')?.value ??
      maybeById<HTMLSelectElement>('raw-source-lang')?.value,
  );
}

export function readApiKeyConfigFromDom(): ApiKeyConfig {
  const provider = parseApiKeyProvider(maybeById<HTMLSelectElement>('api-provider')?.value ?? 'gemini');
  const apiKey = maybeById<HTMLInputElement>('api-key')?.value ?? '';
  const model = readSelectedApiModelFromDom();
  const baseUrl = maybeById<HTMLInputElement>('api-base-url')?.value ?? '';
  const sendImageEl = maybeById<HTMLInputElement>('api-send-image');
  const chapterPrepassEl = maybeById<HTMLInputElement>('api-chapter-prepass');
  return validateApiKeyConfig({
    provider,
    apiKey,
    model,
    baseUrl,
    sendImage: sendImageEl ? sendImageEl.checked : true,
    chapterPrepass: Boolean(chapterPrepassEl?.checked),
  });
}

export type JvrBrowserModel = 'jvr' | 'jvr-lite' | 'jvr-9-quality';

export function isJvrModel(value?: string): value is JvrBrowserModel {
  return value === 'jvr' || value === 'jvr-lite' || value === 'jvr-9-quality';
}

export function readSelectedJvrModel(): JvrBrowserModel {
  const val =
    maybeById<HTMLSelectElement>('jvr-model')?.value ??
    maybeById<HTMLSelectElement>('raw-jvr-model')?.value ??
    '';
  return isJvrModel(val) ? val : 'jvr';
}

export function parseLocalModel(value: string): LocalTranslationMode {
  return value === 'hy-mt3' || value === 'hy-mt3-vi' || value === 'jvr' || value === 'jvr-lite' || value === 'jvr-9-quality'
    ? value
    : 'index-translate-9b';
}

export function lockedTargetForModel(model: LocalTranslationMode): TargetLanguage | null {
  return model === 'hy-mt3' ? 'en' : model === 'hy-mt3-vi' || model === 'jvr' || model === 'jvr-lite' || model === 'jvr-9-quality' ? 'vi' : null;
}

export function localTranslationFeature(model?: LocalTranslationMode): string {
  return model === 'hy-mt3'
    ? 'translate_hymt3'
    : model === 'hy-mt3-vi'
      ? 'translate_hymt3_vi'
      : model === 'jvr' || model === 'jvr-lite' || model === 'jvr-9-quality'
        ? 'translate_jvr'
        : 'translate_index';
}

function formatStorageNote(info: BrowserModelStorageInfo, selected: LocalTranslationMode): string {
  const parts: string[] = [];
  if (info.deviceMemoryGb !== null) parts.push(`RAM ~${info.deviceMemoryGb} GB`);
  parts.push(info.hasWebGpu ? t('dyn.storage.webgpuReady', 'WebGPU sẵn sàng') : 'CPU / WASM');
  if (info.freeBytes !== null) {
    parts.push(tf('dyn.storage.free', 'Trống {gb} GB', { gb: (info.freeBytes / 1e9).toFixed(1) }));
  }
  if (info.totalBytes > 0) {
    parts.push(tf('dyn.storage.cached', 'Đã lưu {gb} GB', { gb: (info.totalBytes / 1e9).toFixed(2) }));
  }
  if (selected === 'index-translate-9b' && info.recommended === 'hy-mt3-vi' && !info.cachedModels.includes('index-translate-9b')) {
    parts.push(t('dyn.storage.recommendHy', 'Khuyên dùng Hy-MT3 1.8B (nhẹ ~1,4 GB) cho máy này'));
  }
  return parts.join(' · ');
}

export function setupSharedTranslationSettings(): void {
  const studioSfx = maybeById<HTMLSelectElement>('sfx-mode');
  const rawSfx = maybeById<HTMLSelectElement>('raw-sfx-mode');
  if (studioSfx && rawSfx) {
    rawSfx.value = studioSfx.value === 'remove' ? 'remove' : 'keep';
  }
  studioSfx?.addEventListener('change', () => {
    if (rawSfx && rawSfx.value !== studioSfx.value) {
      rawSfx.value = studioSfx.value === 'remove' ? 'remove' : 'keep';
    }
    clearUploadTypeset();
    state.translationJob = null;
    updateTranslateButton();
    trackFeatureUse('sfx_mode');
  });
  rawSfx?.addEventListener('change', () => {
    const next = rawSfx.value === 'remove' ? 'remove' : 'keep';
    if (studioSfx && studioSfx.value !== next) {
      studioSfx.value = next;
      studioSfx.dispatchEvent(new Event('change'));
    } else if (!studioSfx) {
      trackFeatureUse('sfx_mode');
    }
  });
  const studioSource = maybeById<HTMLSelectElement>('source-lang');
  const rawSource = maybeById<HTMLSelectElement>('raw-source-lang');
  if (studioSource && rawSource) {
    rawSource.value = parseSourceLanguage(studioSource.value);
  }
  studioSource?.addEventListener('change', () => {
    const next = parseSourceLanguage(studioSource.value);
    if (rawSource && rawSource.value !== next) {
      rawSource.value = next;
    }
    const orderSelect = maybeById<HTMLSelectElement>('reading-order');
    if (orderSelect && (next === 'ko' || next === 'zh' || next === 'ja')) {
      const preferredOrder = next === 'ja' ? 'rtl' : 'ltr';
      if (orderSelect.value !== preferredOrder) {
        orderSelect.value = preferredOrder;
        orderSelect.dispatchEvent(new Event('change'));
      }
    }
    clearUploadTypeset();
    state.translationJob = null;
    updateTranslateButton();
    synchronizeMode();
    trackFeatureUse('source_lang');
  });
  rawSource?.addEventListener('change', () => {
    const next = parseSourceLanguage(rawSource.value);
    if (studioSource && studioSource.value !== next) {
      studioSource.value = next;
      studioSource.dispatchEvent(new Event('change'));
    } else if (!studioSource) {
      trackFeatureUse('source_lang');
    }
  });
  const field = <T extends HTMLElement = HTMLElement>(id: string): T => byId<T>(id);
  const provider = field<HTMLSelectElement>('raw-translation-provider');
  const rawModel = maybeById<HTMLSelectElement>('raw-local-model');
  const rawLocalModelField = maybeById('raw-local-model-field');
  const rawNote = maybeById('raw-local-note');
  const rawJvrNote = maybeById('raw-jvr-note');
  const rawJvrModel = maybeById<HTMLSelectElement>('raw-jvr-model');
  const rawJvrModelField = maybeById('raw-jvr-model-field');
  const hyViNote = maybeById('hy-mt3-vi-note');
  const jvrModelEl = maybeById<HTMLSelectElement>('jvr-model');
  const jvrModelNote = maybeById('jvr-model-note');
  const jvrInstallBtn = maybeById<HTMLButtonElement>('jvr-install-model');
  const jvrImportBtn = maybeById<HTMLButtonElement>('jvr-import-model');
  const jvrImportFiles = maybeById<HTMLInputElement>('jvr-import-files');
  const jvrImportNote = maybeById('jvr-import-note');
  const jvrStorageNote = maybeById('jvr-model-storage');
  const jvrCancelBtn = maybeById<HTMLButtonElement>('jvr-cancel-model');
  const jvrClearBtn = maybeById<HTMLButtonElement>('jvr-clear-models');
  const jvrGuide = maybeById<HTMLInputElement | HTMLTextAreaElement>('jvr-guide');
  const apiProviderEl = maybeById<HTMLSelectElement>('api-provider');
  const apiKeyEl = maybeById<HTMLInputElement>('api-key');
  const apiKeyToggle = maybeById<HTMLButtonElement>('api-key-toggle');
  const apiKeyClear = maybeById<HTMLButtonElement>('api-key-clear');
  const apiSessionOnlyEl = maybeById<HTMLInputElement>('api-key-session-only');
  const apiSendImageEl = maybeById<HTMLInputElement>('api-send-image');
  const apiChapterPrepassEl = maybeById<HTMLInputElement>('api-chapter-prepass');
  const apiTestBtn = maybeById<HTMLButtonElement>('api-test-connection');
  const apiGetKeyEl = maybeById<HTMLAnchorElement>('api-get-key');
  const apiConnStatusEl = maybeById('api-connection-status');
  const apiModelEl = maybeById<HTMLSelectElement>('api-model');
  const apiModelCustomField = maybeById('api-model-custom-field');
  const apiModelCustomEl = maybeById<HTMLInputElement>('api-model-custom');
  const apiBaseUrlField = maybeById('api-base-url-field');
  const apiBaseUrlEl = maybeById<HTMLInputElement>('api-base-url');
  const rawApiNote = maybeById('raw-api-note');
  const readerModePill = maybeById<HTMLButtonElement>('reader-mode-pill');
  const openTranslatorConfigBtn = maybeById<HTMLButtonElement>('open-translator-config');
  const chapterConfigBtn = maybeById<HTMLButtonElement>('chapter-reader-config-btn');
  const translatorConfigDialog = maybeById<HTMLDialogElement>('translator-config-dialog');
  const translatorConfigSlot = maybeById('translator-config-slot');
  const closeTranslatorConfigBtn = maybeById<HTMLButtonElement>('close-translator-config');
  const readerProviderBlock = maybeById('reader-provider-block');
  const readerApiProvider = maybeById<HTMLSelectElement>('reader-api-provider');
  const readerApiKey = maybeById<HTMLInputElement>('reader-api-key');
  const readerApiKeyToggle = maybeById<HTMLButtonElement>('reader-api-key-toggle');
  const readerApiKeyClear = maybeById<HTMLButtonElement>('reader-api-key-clear');
  const readerApiSessionOnly = maybeById<HTMLInputElement>('reader-api-session-only');
  const readerApiSendImage = maybeById<HTMLInputElement>('reader-api-send-image');
  const readerApiModel = maybeById<HTMLSelectElement>('reader-api-model');
  const readerApiCustomGrid = maybeById('reader-api-custom-grid');
  const readerApiModelCustomField = maybeById('reader-api-model-custom-field');
  const readerApiModelCustomEl = maybeById<HTMLInputElement>('reader-api-model-custom');
  const readerApiBaseUrlField = maybeById('reader-api-base-url-field');
  const readerApiBaseUrlEl = maybeById<HTMLInputElement>('reader-api-base-url');
  const readerApiTestBtn = maybeById<HTMLButtonElement>('reader-api-test');
  const readerApiConnStatusEl = maybeById('reader-api-connection-status');
  const chapterApiModel = maybeById<HTMLSelectElement>('chapter-reader-api-model');
  const chapterProvider = maybeById<HTMLSelectElement>('chapter-reader-provider');
  const readerApiGetKey = maybeById<HTMLAnchorElement>('reader-api-get-key');
  const readerApiAdvanced = maybeById<HTMLButtonElement>('reader-api-advanced');
  const readerGotoFileTab = maybeById<HTMLButtonElement>('raw-goto-file-tab');
  const storageNote = maybeById('local-model-storage');
  const cancelBtn = maybeById<HTMLButtonElement>('cancel-browser-model');
  const clearBtn = maybeById<HTMLButtonElement>('clear-browser-models');
  const localModelEl = field<HTMLSelectElement>('local-model');
  const tabs = [...document.querySelectorAll('.source-tabs [role="tab"]')];
  const options = tabs.map(tab => {
    const mode = tab.id.slice('script-'.length, -'-tab'.length);
    return new Option(tab.textContent ?? mode, mode);
  });
  provider.replaceChildren(...options);

  let latestInfo: BrowserModelStorageInfo | undefined;
  let userPickedModel = false;
  let downloadingModel = false;
  let jvrStatusOverride = '';

  function syncLocalModelUi(): void {
    const model = parseLocalModel(localModelEl.value);
    const hy = model === 'hy-mt3';
    const hyVi = model === 'hy-mt3-vi';
    const jvrLite = model === 'jvr-lite';
    const jvr9Quality = model === 'jvr-9-quality';
    const jvr = isJvrModel(model);
    const locked = lockedTargetForModel(model);
    if (locked) {
      field<HTMLSelectElement>('local-target').value = locked;
    }
    field('hy-mt3-note').hidden = !hy;
    if (hyViNote) hyViNote.hidden = !hyVi;
    field('index-model-note').hidden = hy || hyVi || jvr;
    if (rawModel) rawModel.value = model;
    if (chapterProvider && state.translationMode === 'local') chapterProvider.value = model;
    if (rawNote) {
      const sourceLang = readSourceLangFromDom();
      const nonJaWarn =
        (hy || hyVi) && (sourceLang === 'ko' || sourceLang === 'zh')
          ? t('dyn.local.nonJaWarn', ' (Hy-MT3 chỉ hỗ trợ Nhật; hãy chọn Index 9B, Google Dịch hoặc API Key cho truyện Hàn/Trung.)')
          : '';
      rawNote.textContent = (hy
        ? t('dyn.local.hyNote', 'Hy-MT3 1.8B · Nhật → English chạy ngay trong trình duyệt (lần đầu tải ~1,35 GB lưu trên máy, nên có ≥ 8 GB RAM).')
        : hyVi
          ? t('dyn.local.hyViNote', 'Hy-MT3 1.8B → Bergamot EN→VI · Nhật → Việt chạy ngay trong trình duyệt (lần đầu tải ~1,4 GB, nhẹ cho máy 8 GB RAM).')
          : jvr9Quality
            ? t('dyn.local.jvr9QualityNote', 'JVR 9 Quality · Gemma 4 12B QAT chuyên dịch manga Nhật → Việt chất lượng cao ngay trong trình duyệt (lần đầu tải ~6,7 GB lưu trên máy, nên có ≥ 12 GB RAM).')
            : jvrLite
              ? t('dyn.local.jvrLiteNote', 'JVR 7 Lite · Gemma 4 E4B QAT chuyên dịch manga Nhật → Việt ngay trong trình duyệt (lần đầu tải ~4,2 GB lưu trên máy, nên có ≥ 8 GB RAM).')
              : jvr
                ? t('dyn.local.jvrNote', 'JVR 7 · Model chuyên dịch manga Nhật → Việt chạy ngay trong trình duyệt (lần đầu tải ~15,8 GB lưu trên máy, nên có ≥ 24 GB RAM).')
                : t('dyn.local.indexNote', 'Index-Translate 9B chạy ngay trong trình duyệt (lần đầu tải ~5,8 GB lưu trên máy, nên có ≥ 16 GB RAM).')) + nonJaWarn;
    }
    if (storageNote && latestInfo) {
      storageNote.textContent = formatStorageNote(latestInfo, model);
    }
  }

  function syncJvrUi(): void {
    const activeJvr = readSelectedJvrModel();
    const isLite = activeJvr === 'jvr-lite';
    const isJvr9Quality = activeJvr === 'jvr-9-quality';
    const installed = Boolean(latestInfo?.cachedModels.includes(activeJvr));
    if (rawJvrModel) rawJvrModel.value = activeJvr;
    if (chapterProvider && state.translationMode === 'jvr') chapterProvider.value = activeJvr;
    if (jvrModelNote) {
      jvrModelNote.textContent = isJvr9Quality
        ? t('dyn.jvr.jvr9QualityPanelNote', 'JVR 9 Quality · Gemma 4 12B QAT (~6,7 GB · ≥ 12 GB RAM)')
        : isLite
          ? t('dyn.jvr.litePanelNote', 'JVR 7 Lite · Manga Nhật → Việt (~4,2 GB · ≥ 8 GB RAM)')
          : t('dyn.jvr.fullPanelNote', 'JVR 7 · Manga Nhật → Việt (~15,8 GB · ≥ 24 GB RAM)');
    }
    if (jvrInstallBtn) {
      jvrInstallBtn.hidden = installed || downloadingModel;
      jvrInstallBtn.disabled = state.processing || downloadingModel;
    }
    const showImport = isJvr9Quality && !installed && !downloadingModel;
    if (jvrImportBtn) {
      jvrImportBtn.hidden = !showImport;
      jvrImportBtn.disabled = state.processing || !showImport;
    }
    if (jvrImportNote) jvrImportNote.hidden = !showImport;
    if (jvrCancelBtn) jvrCancelBtn.hidden = !downloadingModel;
    if (jvrClearBtn) jvrClearBtn.hidden = !installed || downloadingModel;
    if (rawJvrNote) {
      const sourceLang = readSourceLangFromDom();
      rawJvrNote.textContent =
        sourceLang === 'ko' || sourceLang === 'zh'
          ? (isJvr9Quality
              ? t('dyn.jvr.jvr9QualityNonJaWarn', 'JVR 9 Quality chỉ hỗ trợ tiếng Nhật (Manga). Với truyện Hàn/Trung, hãy chọn Google Dịch hoặc API Key.')
              : isLite
                ? t('dyn.jvr.liteNonJaWarn', 'JVR 7 Lite chỉ hỗ trợ tiếng Nhật (Manga). Với truyện Hàn/Trung, hãy chọn Google Dịch hoặc API Key.')
                : t('dyn.jvr.nonJaWarn', 'JVR 7 chỉ hỗ trợ tiếng Nhật (Manga). Với truyện Hàn/Trung, hãy chọn Google Dịch hoặc API Key.'))
          : (isJvr9Quality
              ? t('dyn.local.jvr9QualityNote', 'JVR 9 Quality · Gemma 4 12B QAT chuyên dịch manga Nhật → Việt chất lượng cao ngay trong trình duyệt (lần đầu tải ~6,7 GB lưu trên máy, nên có ≥ 12 GB RAM).')
              : isLite
                ? t('dyn.local.jvrLiteNote', 'JVR 7 Lite · Gemma 4 E4B QAT chuyên dịch manga Nhật → Việt ngay trong trình duyệt (lần đầu tải ~4,2 GB lưu trên máy, nên có ≥ 8 GB RAM).')
                : t('dyn.local.jvrNote', 'JVR 7 · Model chuyên dịch manga Nhật → Việt chạy ngay trong trình duyệt (lần đầu tải ~15,8 GB lưu trên máy, nên có ≥ 24 GB RAM).'));
    }
    if (jvrStorageNote) {
      if (jvrStatusOverride) {
        jvrStorageNote.textContent = jvrStatusOverride;
      } else if (latestInfo) {
        const prefix = installed
          ? t('dyn.jvr.installed', 'Đã cài sẵn')
          : isJvr9Quality
            ? t('dyn.jvr.notInstalledJvr9Quality', 'Chưa cài (~6,7 GB)')
            : isLite
              ? t('dyn.jvr.notInstalledLite', 'Chưa cài (~4,2 GB)')
              : t('dyn.jvr.notInstalled', 'Chưa cài (~15,8 GB)');
        jvrStorageNote.textContent = `${prefix} · ${formatStorageNote(latestInfo, activeJvr)}`;
      }
    }
  }

  function updateHeaderModePill(): void {
    if (!readerModePill) return;
    const mode = state.translationMode;
    if (mode === 'free') {
      readerModePill.textContent = t('dyn.mode.free', 'Google Dịch');
      return;
    }
    if (mode === 'api') {
      const providerKey = parseApiKeyProvider(apiProviderEl?.value ?? 'gemini');
      const model = currentApiModelValue() || API_PROVIDERS[providerKey].defaultModel;
      const ready = Boolean(apiKeyEl?.value.trim()) || (providerKey === 'custom' && isLocalApiBaseUrl(apiBaseUrlEl?.value));
      readerModePill.textContent = ready
        ? `API · ${model || t('dyn.api.customModel', 'tùy chỉnh')}`
        : t('dyn.mode.api', 'API Key');
      return;
    }
    if (mode === 'jvr') {
      const selected = readSelectedJvrModel();
      readerModePill.textContent = selected === 'jvr-9-quality'
        ? t('dyn.mode.jvr9Quality', 'JVR 9 Quality')
        : selected === 'jvr-lite'
          ? t('dyn.mode.jvrLite', 'JVR 7 Lite')
          : t('dyn.mode.jvr', 'JVR 7');
      return;
    }
    if (mode === 'file') {
      readerModePill.textContent = t('dyn.mode.file', 'Có sẵn');
      return;
    }
    const local = parseLocalModel(localModelEl.value);
    readerModePill.textContent =
      local === 'hy-mt3-vi'
        ? 'Hy-MT3 1.8B'
        : local === 'hy-mt3'
          ? 'Hy-MT3 EN'
          : 'Index 9B';
  }

  function synchronizeMode(): void {
    const mode = state.translationMode;
    syncLocalModelUi();
    syncJvrUi();
    if (rawLocalModelField) rawLocalModelField.hidden = mode !== 'local';
    if (rawJvrModelField) rawJvrModelField.hidden = mode !== 'jvr';
    const locked = mode === 'jvr'
      ? 'vi'
      : mode === 'local'
        ? lockedTargetForModel(parseLocalModel(localModelEl.value))
        : null;
    field<HTMLSelectElement>('raw-target').disabled = Boolean(locked);
    if (provider.value !== mode) {
      provider.value = mode;
      provider.dispatchEvent(new Event('change'));
    }
    if (mode === 'jvr') {
      field<HTMLSelectElement>('raw-target').value = 'vi';
      if (jvrGuide) {
        field<HTMLInputElement | HTMLTextAreaElement>('raw-translation-guide').value = jvrGuide.value;
      }
    } else if (mode === 'api') {
      const apiTarget = maybeById<HTMLSelectElement>('api-target');
      const apiGuide = maybeById<HTMLInputElement | HTMLTextAreaElement>('api-guide');
      if (apiTarget) field<HTMLSelectElement>('raw-target').value = apiTarget.value;
      if (apiGuide) field<HTMLInputElement | HTMLTextAreaElement>('raw-translation-guide').value = apiGuide.value;
    } else if (mode !== 'file') {
      field<HTMLSelectElement>('raw-target').value = field<HTMLSelectElement>(`${mode}-target`).value;
      field<HTMLInputElement | HTMLTextAreaElement>('raw-translation-guide').value =
        field<HTMLInputElement | HTMLTextAreaElement>(`${mode}-guide`).value;
    }
    syncApiUi();
    updateHeaderModePill();
  }

  let connectionState: {
    status: 'idle' | 'checking' | 'ok' | 'error';
    text: string;
    verifiedModel: string;
  } = { status: 'idle', text: '', verifiedModel: '' };
  let connectionCheckSeq = 0;
  let autoTestTimer: ReturnType<typeof setTimeout> | undefined;
  let cachedLiveModelsKey = '';
  let cachedLiveModels: ApiModelOption[] = [];

  function currentApiModelValue(): string {
    return readSelectedApiModelFromDom().trim();
  }

  function populateApiModelSelect(
    providerKey: ReturnType<typeof parseApiKeyProvider>,
    preferredModel: string,
    liveModels: readonly ApiModelOption[] = cachedLiveModels,
  ): void {
    if (!apiModelEl) return;
    const merged = mergeApiModelOptions(providerKey, liveModels);
    const desired = migrateDeprecatedApiModel(providerKey, preferredModel.trim()) || API_PROVIDERS[providerKey].defaultModel;
    const optionEls = [
      ...merged.map(item => new Option(item.label, item.id)),
      new Option(t('dyn.api.customOption', 'Nhập tên model khác…'), CUSTOM_MODEL_VALUE),
    ];
    apiModelEl.replaceChildren(...optionEls);
    if (readerApiModel) {
      readerApiModel.replaceChildren(
        ...merged.map(item => new Option(item.label, item.id)),
        new Option(t('dyn.api.customOption', 'Nhập tên model khác…'), CUSTOM_MODEL_VALUE),
      );
    }
    if (chapterApiModel) {
      const choices = merged.map(item => new Option(item.label, item.id));
      if (desired && !merged.some(item => item.id === desired)) choices.unshift(new Option(desired, CUSTOM_MODEL_VALUE));
      chapterApiModel.replaceChildren(...choices);
    }

    const hasPreset = Boolean(desired) && merged.some(item => item.id === desired);
    if (hasPreset) {
      apiModelEl.value = desired;
      if (readerApiModel) readerApiModel.value = desired;
      if (apiModelCustomField) apiModelCustomField.hidden = true;
    } else if (desired) {
      apiModelEl.value = CUSTOM_MODEL_VALUE;
      if (apiModelCustomEl) apiModelCustomEl.value = desired;
      if (apiModelCustomField) apiModelCustomField.hidden = false;
    } else if (merged.length > 0) {
      apiModelEl.value = merged[0].id;
      if (readerApiModel) readerApiModel.value = merged[0].id;
      if (apiModelCustomField) apiModelCustomField.hidden = true;
    } else {
      apiModelEl.value = CUSTOM_MODEL_VALUE;
      if (apiModelCustomField) apiModelCustomField.hidden = false;
    }
    if (readerApiModel) readerApiModel.value = apiModelEl.value;
    if (chapterApiModel) chapterApiModel.value = apiModelEl.value;
  }

  function setApiTestDisabled(disabled: boolean): void {
    if (apiTestBtn) apiTestBtn.disabled = disabled;
    if (readerApiTestBtn) readerApiTestBtn.disabled = disabled;
  }

  function setApiConnectionStatus(
    status: 'idle' | 'checking' | 'ok' | 'error',
    text: string,
    verifiedModel = '',
  ): void {
    connectionState = { status, text, verifiedModel };
    for (const statusEl of [apiConnStatusEl, readerApiConnStatusEl]) {
      if (!statusEl) continue;
      statusEl.hidden = status === 'idle';
      statusEl.textContent = text;
      const domEl = statusEl as HTMLElement & { dataset?: Record<string, string>; setAttribute?: (k: string, v: string) => void };
      if (domEl.dataset) {
        domEl.dataset.status = status;
      } else {
        domEl.setAttribute?.('data-status', status);
      }
    }
    syncApiUi();
  }

  function cancelPendingConnectionCheck(): void {
    if (autoTestTimer !== undefined) {
      clearTimeout(autoTestTimer);
      autoTestTimer = undefined;
    }
  }

  function invalidateConnectionCheck(): void {
    connectionCheckSeq++;
    cancelPendingConnectionCheck();
    setApiTestDisabled(state.processing);
  }

  async function runConnectionCheck(): Promise<void> {
    if (!apiProviderEl) return;
    cancelPendingConnectionCheck();
    const providerKey = parseApiKeyProvider(apiProviderEl.value);
    const apiKey = apiKeyEl?.value.trim() ?? '';
    const baseUrl = apiBaseUrlEl?.value ?? '';
    const requestedModel = currentApiModelValue();
    const cacheKey = `${providerKey}\0${apiKey}\0${baseUrl.trim()}`;
    const seq = ++connectionCheckSeq;

    setApiTestDisabled(true);
    setApiConnectionStatus('checking', t('dyn.api.checking', 'Đang kiểm tra kết nối và tải danh sách model…'));

    try {
      const { testApiKeyConnection } = await import('../translation/api-key.js');
      const result = await testApiKeyConnection({
        provider: providerKey,
        apiKey,
        model: requestedModel,
        baseUrl,
      });
      if (seq !== connectionCheckSeq) return;

      if (result.models.length > 0) {
        cachedLiveModelsKey = cacheKey;
        cachedLiveModels = result.models;
      }
      if (result.models.length > 0 || result.ok) {
        const nextModel = result.ok ? result.model : requestedModel;
        populateApiModelSelect(
          providerKey,
          nextModel,
          cachedLiveModelsKey === cacheKey ? cachedLiveModels : result.models,
        );
        saveApiConfig();
      }

      if (result.ok) {
        const countNote = result.models.length > 0 ? ` (${result.models.length} model)` : '';
        setApiConnectionStatus(
          'ok',
          tf('dyn.api.connOk', 'Kết nối OK · {model}{countNote}', { model: result.model, countNote }),
          result.model,
        );
        trackFeatureUse('api_connection_ok');
      } else {
        setApiConnectionStatus('error', tf('dyn.api.connError', 'Lỗi kết nối: {error}', { error: result.error }));
      }
    } catch (error) {
      if (seq !== connectionCheckSeq) return;
      setApiConnectionStatus(
        'error',
        tf('dyn.api.connError', 'Lỗi kết nối: {error}', {
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    } finally {
      if (seq === connectionCheckSeq) {
        setApiTestDisabled(state.processing);
      }
    }
  }

  type StoredProviderProfile = {
    apiKey?: string;
    model?: string;
    baseUrl?: string;
  };
  let activeApiProvider: ApiKeyProvider = parseApiKeyProvider(apiProviderEl?.value ?? 'gemini');
  let providerProfiles: Partial<Record<ApiKeyProvider, StoredProviderProfile>> = {};

  function readSessionKeys(fallbackProvider: ApiKeyProvider): Partial<Record<ApiKeyProvider, string>> {
    const map: Partial<Record<ApiKeyProvider, string>> = {};
    const rawMap = globalThis.sessionStorage?.getItem(API_SESSION_PROFILES_KEY) ?? '';
    if (rawMap) {
      try {
        const parsed = JSON.parse(rawMap) as Record<string, unknown>;
        for (const [k, v] of Object.entries(parsed)) {
          if (k in API_PROVIDERS && typeof v === 'string') map[k as ApiKeyProvider] = v;
        }
      } catch {}
    }
    const rawSingle = globalThis.sessionStorage?.getItem(API_SESSION_KEY) ?? '';
    if (rawSingle && !map[fallbackProvider]) map[fallbackProvider] = rawSingle;
    return map;
  }

  function scheduleAutoConnectionCheck(delayMs: number): void {
    cancelPendingConnectionCheck();
    if (!apiProviderEl || typeof globalThis.fetch !== 'function') return;
    const providerKey = parseApiKeyProvider(apiProviderEl.value);
    const apiKey = apiKeyEl?.value.trim() ?? '';
    const baseUrl = apiBaseUrlEl?.value.trim() ?? '';
    const localCustom = providerKey === 'custom' && isLocalApiBaseUrl(baseUrl);
    if (!localCustom && apiKey.length < 12) return;
    if (providerKey === 'custom' && !baseUrl) return;
    autoTestTimer = setTimeout(() => {
      autoTestTimer = undefined;
      runConnectionCheck().catch(() => {});
    }, delayMs);
  }

  function restoreApiConfig(): void {
    if (!apiProviderEl) return;
    let savedProvider = parseApiKeyProvider(apiProviderEl.value);
    let savedModel = '';
    let migrated = false;
    providerProfiles = {};
    try {
      const raw = globalThis.localStorage?.getItem(API_STORAGE_KEY);
      const saved = raw
        ? (JSON.parse(raw) as Partial<ApiKeyConfig> & {
            sessionOnly?: boolean;
            profiles?: Record<string, StoredProviderProfile>;
          })
        : {};
      if (typeof saved.provider === 'string') {
        savedProvider = parseApiKeyProvider(saved.provider);
        apiProviderEl.value = savedProvider;
      }
      activeApiProvider = savedProvider;
      const sessionOnly = saved.sessionOnly === true;
      if (apiSessionOnlyEl) apiSessionOnlyEl.checked = sessionOnly;
      if (saved.profiles && typeof saved.profiles === 'object') {
        for (const [k, v] of Object.entries(saved.profiles)) {
          if (!(k in API_PROVIDERS) || !v || typeof v !== 'object') continue;
          const pKey = k as ApiKeyProvider;
          providerProfiles[pKey] = {
            ...(typeof v.apiKey === 'string' && !sessionOnly ? { apiKey: v.apiKey } : {}),
            ...(typeof v.model === 'string' ? { model: migrateDeprecatedApiModel(pKey, v.model) } : {}),
            ...(typeof v.baseUrl === 'string' ? { baseUrl: v.baseUrl } : {}),
          };
        }
      }
      if (sessionOnly) {
        for (const [k, keyVal] of Object.entries(readSessionKeys(savedProvider))) {
          if (typeof keyVal !== 'string') continue;
          const pKey = k as ApiKeyProvider;
          providerProfiles[pKey] = { ...providerProfiles[pKey], apiKey: keyVal };
        }
      }
      const activeProfile = providerProfiles[savedProvider] ?? {};
      const resolvedKey = sessionOnly
        ? (activeProfile.apiKey || (typeof saved.apiKey === 'string' ? saved.apiKey : ''))
        : (typeof saved.apiKey === 'string' ? saved.apiKey : (activeProfile.apiKey ?? ''));
      const resolvedModel = typeof saved.model === 'string' ? saved.model : (activeProfile.model ?? '');
      const resolvedBase = typeof saved.baseUrl === 'string' ? saved.baseUrl : (activeProfile.baseUrl ?? '');
      providerProfiles[savedProvider] = {
        apiKey: resolvedKey,
        model: migrateDeprecatedApiModel(savedProvider, resolvedModel),
        ...(savedProvider === 'custom' ? { baseUrl: resolvedBase } : {}),
      };
      if (apiKeyEl) apiKeyEl.value = resolvedKey;
      savedModel = resolvedModel;
      if (apiBaseUrlEl) apiBaseUrlEl.value = resolvedBase;
      if (apiSendImageEl) apiSendImageEl.checked = saved.sendImage !== false;
      if (apiChapterPrepassEl) apiChapterPrepassEl.checked = saved.chapterPrepass === true;
    } catch {}
    const upgraded = migrateDeprecatedApiModel(savedProvider, savedModel);
    if (upgraded !== savedModel) migrated = true;
    populateApiModelSelect(savedProvider, upgraded, []);
    if (migrated) saveApiConfig();
  }

  function saveApiConfig(): void {
    if (!apiProviderEl) return;
    try {
      const providerValue = parseApiKeyProvider(apiProviderEl.value);
      activeApiProvider = providerValue;
      const keyValue = apiKeyEl?.value ?? '';
      const modelValue = currentApiModelValue();
      const baseValue = apiBaseUrlEl?.value ?? '';
      const sessionOnly = Boolean(apiSessionOnlyEl?.checked);
      const sendImage = apiSendImageEl ? apiSendImageEl.checked : true;
      const chapterPrepass = Boolean(apiChapterPrepassEl?.checked);
      providerProfiles[providerValue] = {
        apiKey: keyValue,
        model: modelValue,
        ...(providerValue === 'custom' ? { baseUrl: baseValue } : {}),
      };
      if (sessionOnly) {
        const sessionKeys: Partial<Record<ApiKeyProvider, string>> = {};
        const sanitizedProfiles: Partial<Record<ApiKeyProvider, Omit<StoredProviderProfile, 'apiKey'>>> = {};
        for (const [k, prof] of Object.entries(providerProfiles)) {
          if (!prof) continue;
          const pKey = k as ApiKeyProvider;
          if (prof.apiKey) sessionKeys[pKey] = prof.apiKey;
          sanitizedProfiles[pKey] = {
            ...(prof.model ? { model: prof.model } : {}),
            ...(prof.baseUrl ? { baseUrl: prof.baseUrl } : {}),
          };
        }
        globalThis.sessionStorage?.setItem(API_SESSION_KEY, keyValue);
        if (Object.keys(sessionKeys).length > 0) {
          globalThis.sessionStorage?.setItem(API_SESSION_PROFILES_KEY, JSON.stringify(sessionKeys));
        } else {
          globalThis.sessionStorage?.removeItem(API_SESSION_PROFILES_KEY);
        }
        globalThis.localStorage?.setItem(
          API_STORAGE_KEY,
          JSON.stringify({
            provider: providerValue,
            model: modelValue,
            baseUrl: baseValue,
            sendImage,
            chapterPrepass,
            sessionOnly: true,
            profiles: sanitizedProfiles,
          }),
        );
      } else {
        globalThis.sessionStorage?.removeItem(API_SESSION_KEY);
        globalThis.sessionStorage?.removeItem(API_SESSION_PROFILES_KEY);
        const payload: ApiKeyConfig & { profiles: Partial<Record<ApiKeyProvider, StoredProviderProfile>> } = {
          provider: providerValue,
          apiKey: keyValue,
          model: modelValue,
          baseUrl: baseValue,
          sendImage,
          chapterPrepass,
          profiles: providerProfiles,
        };
        globalThis.localStorage?.setItem(API_STORAGE_KEY, JSON.stringify(payload));
      }
    } catch {}
  }

  function syncApiUi(): void {
    if (!apiProviderEl) return;
    const providerKey = parseApiKeyProvider(apiProviderEl.value);
    const spec = API_PROVIDERS[providerKey];
    if (apiModelCustomEl) {
      apiModelCustomEl.placeholder = spec.defaultModel || 'gpt-4o-mini / deepseek-chat / qwen...';
    }
    if (apiModelCustomField) {
      apiModelCustomField.hidden = apiModelEl?.value !== CUSTOM_MODEL_VALUE;
    }
    if (apiBaseUrlField) apiBaseUrlField.hidden = providerKey !== 'custom';
    if (apiGetKeyEl) {
      if (spec.keyUrl) {
        apiGetKeyEl.href = spec.keyUrl;
        apiGetKeyEl.hidden = false;
        apiGetKeyEl.title = tf('dyn.api.getKeyTitle', 'Mở trang lấy API Key của {label}', { label: spec.label });
      } else {
        apiGetKeyEl.hidden = true;
      }
    }
    const hasKey = Boolean(apiKeyEl?.value.trim());
    const localReady = providerKey === 'custom' && isLocalApiBaseUrl(apiBaseUrlEl?.value);
    const hasAuth = hasKey || localReady;
    if (apiKeyClear) apiKeyClear.hidden = !hasKey;
    if (readerApiKeyClear) readerApiKeyClear.hidden = !hasKey;
    if (readerApiSessionOnly && apiSessionOnlyEl) {
      readerApiSessionOnly.checked = Boolean(apiSessionOnlyEl.checked);
    }
    if (readerApiSendImage && apiSendImageEl) {
      readerApiSendImage.checked = Boolean(apiSendImageEl.checked);
    }
    if (rawApiNote) {
      const modelName = currentApiModelValue() || spec.defaultModel || t('dyn.api.customModel', 'model tùy chỉnh');
      const okBadge = connectionState.status === 'ok' ? ` · ${t('dyn.api.connected', 'Kết nối OK')}` : '';
      const sourceLang = readSourceLangFromDom();
      const modeTag =
        sourceLang !== 'ja' && hasAuth
          ? isVisionCapableApiConfig({ provider: providerKey, model: modelName })
            ? ` · ${t('dyn.api.directTag', 'Vision trực tiếp')}`
            : ` · ${t('dyn.api.ocrTag', 'OCR + API')}`
          : '';
      rawApiNote.textContent = hasAuth
        ? tf('dyn.api.summaryReady', 'API Key · {label} ({model}){modeTag}{okBadge}. Gọi trực tiếp từ trình duyệt.', {
            label: spec.label,
            model: modelName,
            modeTag,
            okBadge,
          })
        : t('dyn.api.noKey', 'API Key · Chưa nhập key. Dán API Key trong mục Bản dịch → API Key.');
    }
    if (readerApiProvider && apiProviderEl.options?.length && !readerApiProvider.options?.length) {
      readerApiProvider.replaceChildren(
        ...Array.from(apiProviderEl.options, opt => new Option(opt.textContent ?? opt.value, opt.value)),
      );
    }
    if (readerApiProvider) readerApiProvider.value = providerKey;
    if (readerApiKey && readerApiKey.value !== (apiKeyEl?.value ?? '')) {
      readerApiKey.value = apiKeyEl?.value ?? '';
    }
    if (chapterApiModel && apiModelEl) {
      if (apiModelEl.value === CUSTOM_MODEL_VALUE && apiModelCustomEl?.value) {
        const custom = chapterApiModel.querySelector?.<HTMLOptionElement>(`option[value="${CUSTOM_MODEL_VALUE}"]`);
        if (custom) custom.textContent = apiModelCustomEl.value;
        else chapterApiModel.append?.(new Option(apiModelCustomEl.value, CUSTOM_MODEL_VALUE));
      }
      chapterApiModel.value = apiModelEl.value;
      chapterApiModel.title = spec.label;
    }
    if (readerApiModel && apiModelEl) {
      readerApiModel.value = apiModelEl.value;
    }
    const showCustomModel = apiModelEl?.value === CUSTOM_MODEL_VALUE;
    const showBaseUrl = providerKey === 'custom';
    if (readerApiModelCustomField) readerApiModelCustomField.hidden = !showCustomModel;
    if (readerApiModelCustomEl) {
      readerApiModelCustomEl.placeholder = spec.defaultModel || 'gpt-4o-mini / deepseek-chat / qwen...';
      if (readerApiModelCustomEl.value !== (apiModelCustomEl?.value ?? '')) {
        readerApiModelCustomEl.value = apiModelCustomEl?.value ?? '';
      }
    }
    if (readerApiBaseUrlField) readerApiBaseUrlField.hidden = !showBaseUrl;
    if (readerApiBaseUrlEl && readerApiBaseUrlEl.value !== (apiBaseUrlEl?.value ?? '')) {
      readerApiBaseUrlEl.value = apiBaseUrlEl?.value ?? '';
    }
    if (readerApiCustomGrid) readerApiCustomGrid.hidden = !showCustomModel && !showBaseUrl;
    if (readerApiGetKey) {
      if (spec.keyUrl) {
        readerApiGetKey.href = spec.keyUrl;
        readerApiGetKey.hidden = false;
      } else {
        readerApiGetKey.hidden = true;
      }
    }
    updateHeaderModePill();
  }

  restoreApiConfig();

  provider.addEventListener('change', () => {
    const mode = provider.value as TranslationMode;
    if (state.translationMode !== mode) field(`script-${mode}-tab`).click();
  });
  document.addEventListener('translationmodechange', synchronizeMode);

  function mirror(editorId: string, rawId: string, event: 'change' | 'input', mode: TranslationMode): void {
    const editor = maybeById<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(editorId);
    const raw = field<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(rawId);
    if (!editor) return;
    editor.addEventListener(event, () => {
      if (state.translationMode !== mode) return;
      raw.value = editor.value;
      if ((mode === 'local' || mode === 'jvr') && state.resultMode === mode) clearUploadTypeset();
      if (state.translationJob?.provider === mode) {
        state.translationJob = null;
        updateTranslateButton();
      }
    });
    raw.addEventListener(event, () => {
      if (state.translationMode !== mode) return;
      const locked = rawId === 'raw-target'
        ? (mode === 'jvr' ? 'vi' : mode === 'local' ? lockedTargetForModel(parseLocalModel(localModelEl.value)) : null)
        : null;
      if (locked) raw.value = locked;
      editor.value = raw.value;
      editor.dispatchEvent(new Event(event));
    });
  }
  for (const mode of ['local', 'free', 'api'] as const) {
    mirror(`${mode}-target`, 'raw-target', 'change', mode);
    mirror(`${mode}-guide`, 'raw-translation-guide', 'input', mode);
  }
  mirror('jvr-guide', 'raw-translation-guide', 'input', 'jvr');
  apiProviderEl?.addEventListener('change', () => {
    invalidateConnectionCheck();
    cachedLiveModelsKey = '';
    cachedLiveModels = [];
    // Snapshot previous provider's credentials/model before switching.
    providerProfiles[activeApiProvider] = {
      apiKey: apiKeyEl?.value ?? '',
      model: currentApiModelValue(),
      ...(activeApiProvider === 'custom' ? { baseUrl: apiBaseUrlEl?.value ?? '' } : {}),
    };
    const providerKey = parseApiKeyProvider(apiProviderEl.value);
    activeApiProvider = providerKey;
    const saved = providerProfiles[providerKey] ?? {};
    if (apiKeyEl) apiKeyEl.value = saved.apiKey ?? '';
    if (apiBaseUrlEl && providerKey === 'custom') apiBaseUrlEl.value = saved.baseUrl ?? '';
    if (apiModelCustomEl && providerKey === 'custom' && !saved.model) apiModelCustomEl.value = '';
    populateApiModelSelect(providerKey, saved.model ?? API_PROVIDERS[providerKey].defaultModel, []);
    saveApiConfig();
    state.translationJob = null;
    updateTranslateButton();
    setApiConnectionStatus('idle', '');
    scheduleAutoConnectionCheck(500);
  });
  apiModelEl?.addEventListener('change', () => {
    invalidateConnectionCheck();
    saveApiConfig();
    state.translationJob = null;
    updateTranslateButton();
    const shouldCheck = connectionState.status === 'ok' || (apiKeyEl?.value.trim().length ?? 0) >= 12;
    setApiConnectionStatus('idle', '');
    if (apiModelEl.value !== CUSTOM_MODEL_VALUE && shouldCheck) scheduleAutoConnectionCheck(400);
  });
  apiModelCustomEl?.addEventListener('input', () => {
    invalidateConnectionCheck();
    saveApiConfig();
    state.translationJob = null;
    updateTranslateButton();
    setApiConnectionStatus('idle', '');
  });
  for (const el of [apiKeyEl, apiBaseUrlEl]) {
    el?.addEventListener('input', () => {
      invalidateConnectionCheck();
      cachedLiveModelsKey = '';
      cachedLiveModels = [];
      saveApiConfig();
      state.translationJob = null;
      updateTranslateButton();
      setApiConnectionStatus('idle', '');
      scheduleAutoConnectionCheck(700);
    });
  }
  apiTestBtn?.addEventListener('click', () => {
    if (state.processing) return;
    runConnectionCheck().catch(() => {});
  });
  function toggleApiKeyVisibility(): void {
    if (!apiKeyEl) return;
    const show = apiKeyEl.type === 'password';
    const nextType = show ? 'text' : 'password';
    const nextLabel = show ? t('dyn.api.hideKey', 'Ẩn') : t('dyn.api.showKey', 'Hiện');
    apiKeyEl.type = nextType;
    if (readerApiKey) readerApiKey.type = nextType;
    if (apiKeyToggle) apiKeyToggle.textContent = nextLabel;
    if (readerApiKeyToggle) readerApiKeyToggle.textContent = nextLabel;
  }
  function clearActiveApiKey(): void {
    invalidateConnectionCheck();
    cachedLiveModelsKey = '';
    cachedLiveModels = [];
    if (apiKeyEl) apiKeyEl.value = '';
    if (providerProfiles[activeApiProvider]) {
      providerProfiles[activeApiProvider] = { ...providerProfiles[activeApiProvider], apiKey: '' };
    }
    saveApiConfig();
    state.translationJob = null;
    updateTranslateButton();
    setApiConnectionStatus('idle', '');
  }
  apiKeyToggle?.addEventListener('click', toggleApiKeyVisibility);
  readerApiKeyToggle?.addEventListener('click', toggleApiKeyVisibility);
  apiKeyClear?.addEventListener('click', clearActiveApiKey);
  readerApiKeyClear?.addEventListener('click', clearActiveApiKey);
  apiSessionOnlyEl?.addEventListener('change', () => {
    saveApiConfig();
    syncApiUi();
    trackFeatureUse('api_key_session');
  });
  readerApiSessionOnly?.addEventListener('change', () => {
    if (!apiSessionOnlyEl) return;
    apiSessionOnlyEl.checked = readerApiSessionOnly.checked;
    apiSessionOnlyEl.dispatchEvent(new Event('change'));
  });
  readerApiSendImage?.addEventListener('change', () => {
    if (!apiSendImageEl) return;
    apiSendImageEl.checked = readerApiSendImage.checked;
    apiSendImageEl.dispatchEvent(new Event('change'));
  });
  for (const el of [apiSendImageEl, apiChapterPrepassEl]) {
    el?.addEventListener('change', () => {
      saveApiConfig();
      syncApiUi();
      state.translationJob = null;
      updateTranslateButton();
    });
  }
  rawModel?.addEventListener('change', () => {
    userPickedModel = true;
    localModelEl.value = rawModel.value;
    localModelEl.dispatchEvent(new Event('change'));
  });
  jvrModelEl?.addEventListener('change', () => {
    jvrStatusOverride = '';
    clearUploadTypeset();
    state.translationJob = null;
    updateTranslateButton();
    synchronizeMode();
    trackFeatureUse('jvr_model');
  });
  rawJvrModel?.addEventListener('change', () => {
    if (!jvrModelEl) return;
    jvrModelEl.value = rawJvrModel.value;
    jvrModelEl.dispatchEvent(new Event('change'));
  });
  readerApiProvider?.addEventListener('change', () => {
    if (!apiProviderEl) return;
    apiProviderEl.value = readerApiProvider.value;
    apiProviderEl.dispatchEvent(new Event('change'));
  });
  readerApiKey?.addEventListener('input', () => {
    if (!apiKeyEl) return;
    apiKeyEl.value = readerApiKey.value;
    apiKeyEl.dispatchEvent(new Event('input'));
  });
  let providerBlockHome: { parent: Node; nextSibling: ChildNode | null } | null = null;
  function restoreProviderBlock(): void {
    if (!readerProviderBlock || !providerBlockHome) return;
    const { parent, nextSibling } = providerBlockHome;
    providerBlockHome = null;
    if (nextSibling && nextSibling.parentNode === parent) {
      parent.insertBefore(readerProviderBlock, nextSibling);
    } else {
      parent.appendChild(readerProviderBlock);
    }
  }
  function closeTranslatorConfig(): void {
    if (translatorConfigDialog?.open) {
      translatorConfigDialog.close();
    } else {
      restoreProviderBlock();
    }
  }
  function openTranslatorConfig(): void {
    if (
      translatorConfigDialog &&
      translatorConfigSlot &&
      readerProviderBlock &&
      typeof translatorConfigDialog.showModal === 'function'
    ) {
      if (!providerBlockHome && readerProviderBlock.parentNode) {
        providerBlockHome = {
          parent: readerProviderBlock.parentNode,
          nextSibling: readerProviderBlock.nextSibling,
        };
      }
      if (readerProviderBlock.parentNode !== translatorConfigSlot) {
        translatorConfigSlot.appendChild(readerProviderBlock);
      }
      if (!translatorConfigDialog.open) translatorConfigDialog.showModal();
      return;
    }
    maybeById('reader-view')?.classList.toggle('is-reading', false);
    const reader = maybeById('chapter-reader');
    if (reader) reader.hidden = true;
    maybeById<HTMLButtonElement>('home-tab-local')?.click?.();
    maybeById('reader-provider-pills')?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
  }
  readerApiModel?.addEventListener('change', () => {
    if (!apiModelEl) return;
    apiModelEl.value = readerApiModel.value;
    apiModelEl.dispatchEvent(new Event('change'));
  });
  readerApiModelCustomEl?.addEventListener('input', () => {
    if (!apiModelCustomEl) return;
    apiModelCustomEl.value = readerApiModelCustomEl.value;
    apiModelCustomEl.dispatchEvent(new Event('input'));
  });
  readerApiBaseUrlEl?.addEventListener('input', () => {
    if (!apiBaseUrlEl) return;
    apiBaseUrlEl.value = readerApiBaseUrlEl.value;
    apiBaseUrlEl.dispatchEvent(new Event('input'));
  });
  readerApiTestBtn?.addEventListener('click', () => {
    if (state.processing) return;
    runConnectionCheck().catch(() => {});
  });
  readerApiAdvanced?.addEventListener('click', () => {
    closeTranslatorConfig();
    setAppMode('edit', { track: true });
    maybeById('dock-settings')?.click();
    maybeById('script-api-tab')?.click();
  });
  readerGotoFileTab?.addEventListener('click', () => {
    closeTranslatorConfig();
    setAppMode('edit', { track: true });
    maybeById('dock-settings')?.click();
    maybeById('script-file-tab')?.click();
  });
  openTranslatorConfigBtn?.addEventListener('click', openTranslatorConfig);
  chapterConfigBtn?.addEventListener('click', openTranslatorConfig);
  closeTranslatorConfigBtn?.addEventListener('click', closeTranslatorConfig);
  translatorConfigDialog?.addEventListener('close', restoreProviderBlock);
  translatorConfigDialog?.addEventListener('click', event => {
    if (event.target === translatorConfigDialog) closeTranslatorConfig();
  });

  const corsOrigin = globalThis.location?.origin?.startsWith('http')
    ? globalThis.location.origin
    : 'https://lilyzono.pages.dev';
  const corsSnippets: Record<'nginx' | 'caddy', string> = {
    nginx: [
      'location ~ ^/v1/(models|chat/completions)$ {',
      '    proxy_hide_header Access-Control-Allow-Origin;',
      '    proxy_hide_header Access-Control-Allow-Methods;',
      '    proxy_hide_header Access-Control-Allow-Headers;',
      `    add_header Access-Control-Allow-Origin "${corsOrigin}" always;`,
      '    add_header Access-Control-Allow-Methods "GET, POST, OPTIONS" always;',
      '    add_header Access-Control-Allow-Headers "Authorization, Content-Type" always;',
      '    if ($request_method = OPTIONS) { return 204; }',
      '    proxy_pass http://127.0.0.1:20128;',
      '}',
    ].join('\n'),
    caddy: [
      'your-domain.com {',
      '    header {',
      `        Access-Control-Allow-Origin "${corsOrigin}"`,
      '        Access-Control-Allow-Methods "GET, POST, OPTIONS"',
      '        Access-Control-Allow-Headers "Authorization, Content-Type"',
      '    }',
      '    @preflight method OPTIONS',
      '    respond @preflight 204',
      '    reverse_proxy 127.0.0.1:20128',
      '}',
    ].join('\n'),
  };
  for (const guide of [...(document.querySelectorAll?.('.api-cors-guide') ?? [])]) {
    if (typeof guide?.querySelector !== 'function') continue;
    const codeEl = guide.querySelector<HTMLElement>('.api-cors-code code');
    const copyBtn = guide.querySelector<HTMLButtonElement>('.api-cors-copy');
    const serverTabs = [...guide.querySelectorAll<HTMLButtonElement>('.api-cors-tab')];
    if (!codeEl) continue;
    let activeServer: 'nginx' | 'caddy' = 'nginx';
    const renderSnippet = (): void => {
      codeEl.textContent = corsSnippets[activeServer];
      for (const tab of serverTabs) {
        tab.setAttribute('aria-pressed', String(tab.dataset.corsServer === activeServer));
      }
    };
    renderSnippet();
    for (const tab of serverTabs) {
      tab.addEventListener('click', () => {
        activeServer = tab.dataset.corsServer === 'caddy' ? 'caddy' : 'nginx';
        renderSnippet();
      });
    }
    copyBtn?.addEventListener('click', async () => {
      try {
        await globalThis.navigator?.clipboard?.writeText?.(corsSnippets[activeServer]);
        const prev = copyBtn.textContent;
        copyBtn.textContent = t('dyn.copied', 'Đã sao chép');
        setTimeout(() => {
          copyBtn.textContent = prev || t('dialog.copyUrl', 'Sao chép');
        }, 1800);
      } catch {}
    });
  }
  readerModePill?.addEventListener('click', () => {
    maybeById('reader-view')?.classList.toggle('is-reading', false);
    const reader = maybeById('chapter-reader');
    if (reader) reader.hidden = true;
    maybeById<HTMLButtonElement>('home-tab-local')?.click?.();
    maybeById('reader-provider-pills')?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
  });
  localModelEl.addEventListener('change', () => {
    userPickedModel = true;
    clearUploadTypeset();
    state.translationJob = null;
    updateTranslateButton();
    synchronizeMode();
    trackFeatureUse('local_model');
  });
  async function installSelectedJvr(files?: File[]): Promise<void> {
    if (state.processing || downloadingModel) return;
    const chosenJvr = readSelectedJvrModel();
    if (files && (!files.length || chosenJvr !== 'jvr-9-quality')) return;
    jvrStatusOverride = t('dyn.jvr.preparing', 'Đang chuẩn bị JVR trên thiết bị này…');
    syncJvrUi();
    try {
      const progress = (message: string): void => {
        jvrStatusOverride = message;
        if (jvrStorageNote) jvrStorageNote.textContent = message;
      };
      if (files) await importJvr9Model(files, progress);
      else await installBrowserModel(chosenJvr, progress);
      jvrStatusOverride = '';
      trackFeatureUse(files ? 'import_jvr' : 'install_jvr');
      await refreshStorageInfo(false);
    } catch (error) {
      jvrStatusOverride = error instanceof Error ? error.message : String(error);
      syncJvrUi();
    }
  }
  jvrInstallBtn?.addEventListener('click', () => installSelectedJvr());
  jvrImportBtn?.addEventListener('click', () => {
    if (state.processing || downloadingModel || readSelectedJvrModel() !== 'jvr-9-quality') return;
    jvrImportFiles?.click();
  });
  jvrImportFiles?.addEventListener('change', () => {
    const files = Array.from(jvrImportFiles.files ?? []);
    jvrImportFiles.value = '';
    return installSelectedJvr(files);
  });

  async function refreshStorageInfo(allowAutoSwitch = false): Promise<void> {
    const info = await inspectBrowserModels().catch(() => null);
    if (!info) return;
    latestInfo = info;
    if (
      allowAutoSwitch &&
      !userPickedModel &&
      info.recommended === 'hy-mt3-vi' &&
      !info.cachedModels.includes('index-translate-9b') &&
      parseLocalModel(localModelEl.value) === 'index-translate-9b' &&
      localModelEl.querySelector?.('option[value="hy-mt3-vi"]')
    ) {
      localModelEl.value = 'hy-mt3-vi';
      updateTranslateButton();
    }
    if (clearBtn) clearBtn.hidden = info.totalBytes <= 0;
    synchronizeMode();
  }

  onBrowserModelDownloadState(downloading => {
    downloadingModel = downloading;
    if (cancelBtn) cancelBtn.hidden = !downloading;
    syncJvrUi();
    if (!downloading) refreshStorageInfo(false).catch(() => {});
  });
  cancelBtn?.addEventListener('click', () => {
    abortBrowserModelDownload();
  });
  jvrCancelBtn?.addEventListener('click', () => {
    abortBrowserModelDownload();
  });
  for (const btn of [clearBtn, jvrClearBtn]) {
    btn?.addEventListener('click', async () => {
      if (state.processing) return;
      btn.disabled = true;
      jvrStatusOverride = '';
      try {
        await clearBrowserModelCache();
        trackFeatureUse('clear_model_cache');
        await refreshStorageInfo(false);
      } finally {
        btn.disabled = false;
      }
    });
  }

  onUiLanguageChange(() => {
    for (const opt of Array.from(provider.options ?? [])) {
      const tab = maybeById(`script-${opt.value}-tab`);
      if (tab?.textContent) opt.textContent = tab.textContent;
    }
    if (apiKeyToggle && apiKeyEl) {
      apiKeyToggle.textContent =
        apiKeyEl.type === 'text' ? t('dyn.api.hideKey', 'Ẩn') : t('dyn.api.showKey', 'Hiện');
    }
    const customOpt = apiModelEl?.querySelector?.(`option[value="${CUSTOM_MODEL_VALUE}"]`);
    if (customOpt) {
      customOpt.textContent = t('dyn.api.customOption', 'Nhập tên model khác…');
    }
    synchronizeMode();
    updateTranslateButton();
  });

  const cleanupStrategyEl = maybeById<HTMLSelectElement>('cleanup-strategy');
  if (cleanupStrategyEl) {
    cleanupStrategyEl.value = savedCleanupStrategy() ?? defaultCleanupStrategy();
    cleanupStrategyEl.addEventListener('change', () => {
      const value = readCleanupStrategyFromDom();
      try {
        globalThis.localStorage?.setItem(CLEANUP_STRATEGY_KEY, value);
      } catch {}
      trackFeatureUse('cleanup_strategy');
    });
  }
  refreshStorageInfo(true).catch(() => {});
  synchronizeMode();
}
