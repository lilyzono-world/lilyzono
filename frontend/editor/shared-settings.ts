import { localize, onUiLanguageChange, t, tf } from '../i18n.js';
import { defaultCleanupStrategy, processingMode } from '../local-typeset/cleanup-version.js';
import {
  API_PROVIDERS,
  defaultApiTimeoutSeconds,
  isLocalApiBaseUrl,
  isValidApiTimeoutSeconds,
  mergeApiModelOptions,
  migrateRetiredApiModel,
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
import { chatGptModels, hasNativeAgent, requestChatGptSignIn } from '../translation/native-agent.js';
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
import { readWebPrefs, updateTranslateButton, uploadTypeset } from './form.js';
import { editorState as state } from './state.js';

const API_STORAGE_KEY = 'lilyzono.api.config';
const API_SESSION_KEY = 'lilyzono.api.key';
const API_SESSION_PROFILES_KEY = 'lilyzono.api.session_profiles';
const CLEANUP_STRATEGY_KEY = 'lilyzono.cleanup.strategy';
const CUSTOM_MODEL_VALUE = '__custom__';

function savedCleanupStrategy(): CleanupStrategy | undefined {
  try {
    return processingMode(globalThis.localStorage?.getItem(CLEANUP_STRATEGY_KEY));
  } catch {}
}

export function readCleanupStrategyFromDom(): CleanupStrategy {
  const value = maybeById<HTMLSelectElement>('cleanup-strategy')?.value;
  return processingMode(value) ?? savedCleanupStrategy() ?? defaultCleanupStrategy();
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
  return parseSourceLanguage(maybeById<HTMLSelectElement>('source-lang')?.value);
}

function readApiTimeout(input: HTMLInputElement | null): number | undefined {
  // Number inputs also report an empty value while a number is incomplete.
  if (input?.validity?.badInput) return NaN;
  return input?.value ? Number(input.value) : undefined;
}

export function readApiKeyConfigFromDom(): ApiKeyConfig {
  const provider = parseApiKeyProvider(maybeById<HTMLSelectElement>('api-provider')?.value ?? 'gemini');
  const apiKey = maybeById<HTMLInputElement>('api-key')?.value ?? '';
  const model = readSelectedApiModelFromDom();
  const baseUrl = maybeById<HTMLInputElement>('api-base-url')?.value ?? '';
  return validateApiKeyConfig({
    provider,
    apiKey,
    model,
    baseUrl,
    timeoutSeconds: readApiTimeout(maybeById<HTMLInputElement>('api-timeout')),
  });
}

type JvrBrowserModel = 'jvr' | 'jvr-lite' | 'jvr-9-quality';

function isJvrModel(value?: string): value is JvrBrowserModel {
  return value === 'jvr' || value === 'jvr-lite' || value === 'jvr-9-quality';
}

export function readSelectedJvrModel(): JvrBrowserModel {
  const val = maybeById<HTMLSelectElement>('jvr-model')?.value ?? '';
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
  studioSfx?.addEventListener('change', () => {
    uploadTypeset.clearPending();
    state.translationJob = null;
    updateTranslateButton();
  });
  const studioSource = maybeById<HTMLSelectElement>('source-lang');
  studioSource?.addEventListener('change', () => {
    const next = parseSourceLanguage(studioSource.value);
    const orderSelect = maybeById<HTMLSelectElement>('reading-order');
    if (orderSelect && (next === 'ko' || next === 'zh' || next === 'ja')) {
      const preferredOrder = next === 'ja' ? 'rtl' : 'ltr';
      if (orderSelect.value !== preferredOrder) {
        orderSelect.value = preferredOrder;
        orderSelect.dispatchEvent(new Event('change'));
      }
    }
    uploadTypeset.clearPending();
    state.translationJob = null;
    updateTranslateButton();
    synchronizeMode();
  });
  const field = <T extends HTMLElement = HTMLElement>(id: string): T => byId<T>(id);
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
  const apiProviderEl = maybeById<HTMLSelectElement>('api-provider');
  const apiKeyEl = maybeById<HTMLInputElement>('api-key');
  const apiKeyToggle = maybeById<HTMLButtonElement>('api-key-toggle');
  const apiKeyClear = maybeById<HTMLButtonElement>('api-key-clear');
  const apiSessionOnlyEl = maybeById<HTMLInputElement>('api-key-session-only');
  const apiTestBtn = maybeById<HTMLButtonElement>('api-test-connection');
  const apiGetKeyEl = maybeById<HTMLAnchorElement>('api-get-key');
  const apiConnStatusEl = maybeById('api-connection-status');
  const apiModelEl = maybeById<HTMLSelectElement>('api-model');
  const apiModelCustomField = maybeById('api-model-custom-field');
  const apiModelCustomEl = maybeById<HTMLInputElement>('api-model-custom');
  const apiBaseUrlField = maybeById('api-base-url-field');
  const apiBaseUrlEl = maybeById<HTMLInputElement>('api-base-url');
  const apiTimeoutEl = maybeById<HTMLInputElement>('api-timeout');
  const apiTimeoutError = maybeById('api-timeout-error');
  const storageNote = maybeById('local-model-storage');
  const cancelBtn = maybeById<HTMLButtonElement>('cancel-browser-model');
  const clearBtn = maybeById<HTMLButtonElement>('clear-browser-models');
  const localModelEl = field<HTMLSelectElement>('local-model');

  let latestInfo: BrowserModelStorageInfo | undefined;
  let userPickedModel = false;
  let downloadingModel = false;
  let jvrStatusOverride = '';

  function syncLocalModelUi(): void {
    const model = parseLocalModel(localModelEl.value);
    const hy = model === 'hy-mt3';
    const hyVi = model === 'hy-mt3-vi';
    const jvr = isJvrModel(model);
    const locked = lockedTargetForModel(model);
    if (locked) {
      field<HTMLSelectElement>('local-target').value = locked;
    }
    field('hy-mt3-note').hidden = !hy;
    if (hyViNote) hyViNote.hidden = !hyVi;
    field('index-model-note').hidden = hy || hyVi || jvr;
    if (storageNote && latestInfo) {
      storageNote.textContent = formatStorageNote(latestInfo, model);
    }
  }

  function syncJvrUi(): void {
    const activeJvr = readSelectedJvrModel();
    const isLite = activeJvr === 'jvr-lite';
    const isJvr9Quality = activeJvr === 'jvr-9-quality';
    const installed = Boolean(latestInfo?.cachedModels.includes(activeJvr));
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
    if (jvrStorageNote) {
      if (jvrStatusOverride) {
        jvrStorageNote.textContent = localize(jvrStatusOverride);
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

  function synchronizeMode(): void {
    syncLocalModelUi();
    syncJvrUi();
    syncApiUi();
  }

  let connectionStatus: 'idle' | 'checking' | 'ok' | 'error' = 'idle';
  let connectionCheckSeq = 0;
  let autoTestTimer: ReturnType<typeof setTimeout> | undefined;
  let cachedLiveModelsKey = '';
  let cachedLiveModels: ApiModelOption[] = [];

  function currentApiModelValue(): string {
    return readSelectedApiModelFromDom().trim();
  }

  function apiModelLabel(providerKey: ApiKeyProvider, item: ApiModelOption): string {
    return item.id === API_PROVIDERS[providerKey].defaultModel
      ? `${item.label} (${t('dyn.api.recommended', 'khuyên dùng')})`
      : item.label;
  }

  function populateApiModelSelect(
    providerKey: ReturnType<typeof parseApiKeyProvider>,
    preferredModel: string,
    liveModels: readonly ApiModelOption[] = cachedLiveModels,
  ): void {
    if (!apiModelEl) return;
    const merged = mergeApiModelOptions(providerKey, liveModels);
    const desired = migrateRetiredApiModel(providerKey, preferredModel.trim()) || API_PROVIDERS[providerKey].defaultModel;
    if (providerKey === 'chatgpt') {
      // Only what the user's plan offers can be asked. Signed out, the last choice stays for the next time.
      const models = merged.length || !desired ? merged : [{ id: desired, label: desired }];
      apiModelEl.replaceChildren(...models.map(item => new Option(item.label, item.id)));
      apiModelEl.value = models.find(item => item.id === desired)?.id ?? models[0]?.id ?? '';
      if (apiModelCustomField) apiModelCustomField.hidden = true;
      return;
    }
    const optionEls = [
      ...merged.map(item => new Option(apiModelLabel(providerKey, item), item.id)),
      new Option(t('dyn.api.customOption', 'Nhập tên model khác…'), CUSTOM_MODEL_VALUE),
    ];
    apiModelEl.replaceChildren(...optionEls);

    const hasPreset = Boolean(desired) && merged.some(item => item.id === desired);
    if (hasPreset) {
      apiModelEl.value = desired;
      if (apiModelCustomField) apiModelCustomField.hidden = true;
    } else if (desired) {
      apiModelEl.value = CUSTOM_MODEL_VALUE;
      if (apiModelCustomEl) apiModelCustomEl.value = desired;
      if (apiModelCustomField) apiModelCustomField.hidden = false;
    } else if (merged.length > 0) {
      apiModelEl.value = merged[0].id;
      if (apiModelCustomField) apiModelCustomField.hidden = true;
    } else {
      apiModelEl.value = CUSTOM_MODEL_VALUE;
      if (apiModelCustomField) apiModelCustomField.hidden = false;
    }
  }

  function setApiTestDisabled(disabled: boolean): void {
    if (apiTestBtn) apiTestBtn.disabled = disabled;
  }

  function setApiConnectionStatus(
    status: typeof connectionStatus,
    text: string,
  ): void {
    connectionStatus = status;
    if (apiConnStatusEl) {
      apiConnStatusEl.hidden = status === 'idle';
      apiConnStatusEl.textContent = localize(text);
      if (apiConnStatusEl.dataset) apiConnStatusEl.dataset.status = status;
      else (apiConnStatusEl as HTMLElement).setAttribute?.('data-status', status);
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
        timeoutSeconds: readApiTimeout(apiTimeoutEl),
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
        );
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
    timeoutSeconds?: number;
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
            ...(typeof v.model === 'string' ? { model: migrateRetiredApiModel(pKey, v.model) } : {}),
            ...(typeof v.baseUrl === 'string' ? { baseUrl: v.baseUrl } : {}),
            timeoutSeconds: isValidApiTimeoutSeconds(v.timeoutSeconds) ? v.timeoutSeconds : undefined,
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
      const timeoutSeconds = isValidApiTimeoutSeconds(saved.timeoutSeconds) ? saved.timeoutSeconds : activeProfile.timeoutSeconds;
      providerProfiles[savedProvider] = {
        apiKey: resolvedKey,
        timeoutSeconds,
        model: migrateRetiredApiModel(savedProvider, resolvedModel),
        ...(savedProvider === 'custom' ? { baseUrl: resolvedBase } : {}),
      };
      if (apiKeyEl) apiKeyEl.value = resolvedKey;
      if (apiTimeoutEl) apiTimeoutEl.value = String(timeoutSeconds ?? '');
      savedModel = resolvedModel;
      if (apiBaseUrlEl) apiBaseUrlEl.value = resolvedBase;
    } catch {}
    const upgraded = migrateRetiredApiModel(savedProvider, savedModel);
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
      // Other controls can save while the user is still editing an invalid timeout.
      const timeout = readApiTimeout(apiTimeoutEl);
      const timeoutSeconds = timeout === undefined || isValidApiTimeoutSeconds(timeout)
        ? timeout : providerProfiles[providerValue]?.timeoutSeconds;
      providerProfiles[providerValue] = {
        apiKey: keyValue,
        timeoutSeconds,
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
            timeoutSeconds: prof.timeoutSeconds,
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
            timeoutSeconds,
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
          timeoutSeconds,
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
    const chatGpt = providerKey === 'chatgpt';
    for (const id of ['api-key-steps', 'api-key-field', 'api-key-privacy']) {
      const part = maybeById(id);
      if (part) part.hidden = chatGpt;
    }
    const chatGptPart = maybeById('api-chatgpt');
    if (chatGptPart) chatGptPart.hidden = !chatGpt;
    const signIn = maybeById('api-chatgpt-sign-in');
    if (signIn) signIn.hidden = chatGptModels().length > 0;
    if (apiModelCustomEl) {
      apiModelCustomEl.placeholder = spec.defaultModel || 'gpt-6-luna / deepseek-flash / qwen...';
    }
    if (apiModelCustomField) {
      apiModelCustomField.hidden = apiModelEl?.value !== CUSTOM_MODEL_VALUE;
    }
    if (apiBaseUrlField) apiBaseUrlField.hidden = providerKey !== 'custom';
    if (apiTimeoutEl) {
      apiTimeoutEl.placeholder = String(defaultApiTimeoutSeconds(providerKey, apiBaseUrlEl?.value));
      const timeout = readApiTimeout(apiTimeoutEl);
      const invalid = timeout !== undefined && !isValidApiTimeoutSeconds(timeout);
      apiTimeoutEl.ariaInvalid = String(invalid);
      if (apiTimeoutError) apiTimeoutError.hidden = !invalid;
    }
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
    if (apiKeyClear) apiKeyClear.hidden = !hasKey;
  }

  restoreApiConfig();

  document.addEventListener('translationmodechange', synchronizeMode);
  const chatGptOption = apiProviderEl?.querySelector?.<HTMLOptionElement>('option[value="chatgpt"]');
  if (chatGptOption) chatGptOption.hidden = !hasNativeAgent();
  maybeById('api-chatgpt-sign-in')?.addEventListener('click', requestChatGptSignIn);
  document.addEventListener('chatgptmodelschange', () => {
    if (apiProviderEl && parseApiKeyProvider(apiProviderEl.value) === 'chatgpt') {
      populateApiModelSelect('chatgpt', currentApiModelValue(), []);
      saveApiConfig();
      setApiConnectionStatus('idle', '');
    }
    syncApiUi();
  });

  for (const mode of ['local', 'free', 'api'] as const) {
    maybeById(`${mode}-target`)?.addEventListener('change', () => {
      if (state.translationMode !== mode || state.translationJob?.provider !== mode) return;
      state.translationJob = null;
      updateTranslateButton();
    });
  }
  apiProviderEl?.addEventListener('change', () => {
    invalidateConnectionCheck();
    cachedLiveModelsKey = '';
    cachedLiveModels = [];
    // Snapshot previous provider's credentials/model before switching.
    providerProfiles[activeApiProvider] = {
      apiKey: apiKeyEl?.value ?? '',
      model: currentApiModelValue(),
      timeoutSeconds: providerProfiles[activeApiProvider]?.timeoutSeconds,
      ...(activeApiProvider === 'custom' ? { baseUrl: apiBaseUrlEl?.value ?? '' } : {}),
    };
    const providerKey = parseApiKeyProvider(apiProviderEl.value);
    activeApiProvider = providerKey;
    const saved = providerProfiles[providerKey] ?? {};
    if (apiKeyEl) apiKeyEl.value = saved.apiKey ?? '';
    if (apiTimeoutEl) apiTimeoutEl.value = String(saved.timeoutSeconds ?? '');
    if (apiBaseUrlEl && providerKey === 'custom') apiBaseUrlEl.value = saved.baseUrl ?? '';
    if (apiModelCustomEl && providerKey === 'custom' && !saved.model) apiModelCustomEl.value = '';
    populateApiModelSelect(providerKey, saved.model ?? API_PROVIDERS[providerKey].defaultModel, []);
    saveApiConfig();
    state.translationJob = null;
    updateTranslateButton();
    setApiConnectionStatus('idle', '');
    scheduleAutoConnectionCheck(500);
  });
  apiTimeoutEl?.addEventListener('input', () => {
    syncApiUi();
    saveApiConfig();
  });
  apiModelEl?.addEventListener('change', () => {
    invalidateConnectionCheck();
    saveApiConfig();
    state.translationJob = null;
    updateTranslateButton();
    const shouldCheck = connectionStatus === 'ok' || (apiKeyEl?.value.trim().length ?? 0) >= 12;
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
    if (apiKeyToggle) apiKeyToggle.textContent = nextLabel;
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
  apiKeyClear?.addEventListener('click', clearActiveApiKey);
  apiSessionOnlyEl?.addEventListener('change', () => {
    saveApiConfig();
    syncApiUi();
  });
  jvrModelEl?.addEventListener('change', () => {
    jvrStatusOverride = '';
    state.translationJob = null;
    updateTranslateButton();
    synchronizeMode();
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
  localModelEl.addEventListener('change', () => {
    userPickedModel = true;
    state.translationJob = null;
    updateTranslateButton();
    synchronizeMode();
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
        if (jvrStorageNote) jvrStorageNote.textContent = localize(message);
      };
      if (files) await importJvr9Model(files, progress);
      else await installBrowserModel(chosenJvr, progress);
      jvrStatusOverride = '';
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
      // Both use the same small model; hy-mt3 stops at its English.
      localModelEl.value = field<HTMLSelectElement>('local-target').value === 'en' ? 'hy-mt3' : 'hy-mt3-vi';
      updateTranslateButton();
    }
    if (
      allowAutoSwitch &&
      !state.processing &&
      jvrModelEl?.value === 'jvr-9-quality' &&
      !readWebPrefs().jvrModel &&
      info.cachedModels.includes('jvr-lite') &&
      !info.cachedModels.includes('jvr-9-quality')
    ) {
      // JVR 7 Lite was the default, so using it never saved a choice. Keep it for whoever installed it.
      jvrModelEl.value = 'jvr-lite';
      jvrModelEl.dispatchEvent(new Event('change', { bubbles: true }));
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
        await refreshStorageInfo(false);
      } finally {
        btn.disabled = false;
      }
    });
  }

  onUiLanguageChange(() => {
    if (apiKeyToggle && apiKeyEl) {
      apiKeyToggle.textContent =
        apiKeyEl.type === 'text' ? t('dyn.api.hideKey', 'Ẩn') : t('dyn.api.showKey', 'Hiện');
    }
    const customOpt = apiModelEl?.querySelector?.(`option[value="${CUSTOM_MODEL_VALUE}"]`);
    if (customOpt) {
      customOpt.textContent = t('dyn.api.customOption', 'Nhập tên model khác…');
    }
    const recommended = API_PROVIDERS[activeApiProvider].models[0];
    const recommendedOpt = recommended && apiModelEl?.querySelector?.(`option[value="${recommended.id}"]`);
    if (recommendedOpt) recommendedOpt.textContent = apiModelLabel(activeApiProvider, recommended);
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
    });
  }
  refreshStorageInfo(true).catch(() => {});
  synchronizeMode();
}
