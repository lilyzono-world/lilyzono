import { t } from '../i18n.js';
import { type ApiKeyConfig, type ApiKeyProvider } from '../types/domain.js';

export type ApiModelOption = { id: string; label: string };
export type ApiConnectionResult =
  | { ok: true; model: string; models: ApiModelOption[] }
  | { ok: false; error: string; models: ApiModelOption[] };

export const API_PROVIDERS: Record<
  ApiKeyProvider,
  { label: string; defaultModel: string; baseUrl?: string; keyUrl?: string; models: readonly ApiModelOption[] }
> = {
  gemini: {
    label: 'Gemini (AI Studio / Vertex AI)',
    defaultModel: 'gemini-3.5-flash-lite',
    keyUrl: 'https://aistudio.google.com/apikey',
    models: [
      { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash Lite (khuyên dùng)' },
      { id: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash Lite' },
      { id: 'gemini-3-flash-preview', label: 'Gemini 3 Flash Preview' },
      { id: 'gemini-3.5-flash', label: 'Gemini 3.5 Flash' },
      { id: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro Preview' },
      { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' },
    ],
  },
  openai: {
    label: 'OpenAI',
    defaultModel: 'gpt-4o-mini',
    baseUrl: 'https://api.openai.com/v1',
    keyUrl: 'https://platform.openai.com/api-keys',
    models: [
      { id: 'gpt-4o-mini', label: 'GPT-4o mini (khuyên dùng)' },
      { id: 'gpt-4.1-mini', label: 'GPT-4.1 mini' },
      { id: 'gpt-4.1-nano', label: 'GPT-4.1 nano' },
      { id: 'gpt-4o', label: 'GPT-4o' },
      { id: 'gpt-4.1', label: 'GPT-4.1' },
    ],
  },
  openrouter: {
    label: 'OpenRouter',
    defaultModel: 'google/gemini-2.5-flash',
    baseUrl: 'https://openrouter.ai/api/v1',
    keyUrl: 'https://openrouter.ai/keys',
    models: [
      { id: 'google/gemini-2.5-flash', label: 'Gemini 2.5 Flash (khuyên dùng)' },
      { id: 'google/gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash Lite' },
      { id: 'openai/gpt-4o-mini', label: 'OpenAI GPT-4o mini' },
      { id: 'deepseek/deepseek-chat-v3-0324', label: 'DeepSeek V3' },
      { id: 'anthropic/claude-sonnet-4', label: 'Claude Sonnet 4' },
      { id: 'meta/muse-glimmer-1.5', label: 'Muse Glimmer 1.5 30B' },
    ],
  },
  deepseek: {
    label: 'DeepSeek',
    defaultModel: 'deepseek-chat',
    baseUrl: 'https://api.deepseek.com',
    keyUrl: 'https://platform.deepseek.com/api_keys',
    models: [
      { id: 'deepseek-chat', label: 'DeepSeek Chat (V3)' },
      { id: 'deepseek-reasoner', label: 'DeepSeek Reasoner (R1)' },
    ],
  },
  groq: {
    label: 'Groq',
    defaultModel: 'llama-3.3-70b-versatile',
    baseUrl: 'https://api.groq.com/openai/v1',
    keyUrl: 'https://console.groq.com/keys',
    models: [
      { id: 'llama-3.3-70b-versatile', label: 'Llama 3.3 70B Versatile' },
      { id: 'llama-3.1-8b-instant', label: 'Llama 3.1 8B Instant' },
      { id: 'qwen/qwen3-32b', label: 'Qwen 3 32B' },
    ],
  },
  claude: {
    label: 'Anthropic Claude',
    defaultModel: 'claude-sonnet-4-20250514',
    keyUrl: 'https://console.anthropic.com/settings/keys',
    models: [
      { id: 'claude-sonnet-4-20250514', label: 'Claude Sonnet 4' },
      { id: 'claude-3-7-sonnet-latest', label: 'Claude 3.7 Sonnet' },
      { id: 'claude-3-5-haiku-latest', label: 'Claude 3.5 Haiku' },
    ],
  },
  custom: {
    label: 'VPS / Tùy chỉnh (OpenAI-compatible)',
    defaultModel: '',
    models: [],
  },
};

export const DEPRECATED_GEMINI_DEFAULT_MODELS = new Set(['gemini-2.5-flash', 'gemini-2.5-flash-lite']);

/** Merge curated provider options with live models discovered from the API. */
export function mergeApiModelOptions(
  provider: ApiKeyProvider,
  liveModels: readonly ApiModelOption[],
): ApiModelOption[] {
  const curated = API_PROVIDERS[provider].models;
  if (!liveModels.length) return [...curated];

  const liveById = new Map<string, ApiModelOption>();
  for (const item of liveModels) {
    const id = item.id.trim();
    if (id && !liveById.has(id)) {
      liveById.set(id, { id, label: item.label.trim() || id });
    }
  }

  const ordered: ApiModelOption[] = [];
  const seen = new Set<string>();
  for (const item of curated) {
    if (liveById.has(item.id)) {
      ordered.push(item);
      seen.add(item.id);
    }
  }
  for (const [id, item] of liveById) {
    if (!seen.has(id)) ordered.push(item);
  }
  return ordered;
}

/** Upgrade deprecated Gemini default models stored in saved configs to the active default. */
export function migrateDeprecatedApiModel(provider: ApiKeyProvider, model: string): string {
  if (provider === 'gemini' && DEPRECATED_GEMINI_DEFAULT_MODELS.has(model.trim())) {
    return API_PROVIDERS.gemini.defaultModel;
  }
  return model;
}

export function parseApiKeyProvider(value: string): ApiKeyProvider {
  return value in API_PROVIDERS ? (value as ApiKeyProvider) : 'gemini';
}

export function isLocalApiBaseUrl(raw?: string): boolean {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
  } catch {
    return false;
  }
}

/** Muse Glimmer 1.5 always reasons. The lowest effort keeps a page within the request's time and token limits. */
export function reasoningField(provider: ApiKeyProvider, model: string): { reasoning?: { effort: 'low' } } {
  return provider === 'openrouter' && model.trim().startsWith('meta/muse-glimmer-1.5') ? { reasoning: { effort: 'low' } } : {};
}

export function validateApiBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error('Hãy nhập Base URL cho API tùy chỉnh.');
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Base URL API không hợp lệ.');
  }
  const localHttp = parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
  if (parsed.protocol !== 'https:' && !localHttp) {
    throw new Error('Base URL API phải dùng https:// (hoặc http://127.0.0.1 / localhost).');
  }
  return parsed.toString().replace(/\/+$/u, '');
}

export function defaultApiTimeoutSeconds(provider: ApiKeyProvider, baseUrl?: string): number {
  if (provider === 'gemini') return 180;
  if (provider !== 'custom') return 90;
  return isLocalApiBaseUrl(baseUrl) ? 600 : 180;
}

export function isValidApiTimeoutSeconds(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 30 && value <= 1800;
}

export function validateApiKeyConfig(config: ApiKeyConfig): ApiKeyConfig {
  const provider = parseApiKeyProvider(config.provider);
  const spec = API_PROVIDERS[provider];
  const baseUrl = provider === 'custom'
    ? validateApiBaseUrl(config.baseUrl ?? '')
    : spec.baseUrl;
  const { timeoutSeconds } = config;
  if (timeoutSeconds !== undefined && !isValidApiTimeoutSeconds(timeoutSeconds)) {
    throw new Error(t('dyn.api.invalidTimeout', 'Thời gian chờ dịch phải là số nguyên từ 30 đến 1800 giây.'));
  }
  const apiKey = config.apiKey.trim();
  if (!apiKey && !(provider === 'custom' && isLocalApiBaseUrl(baseUrl))) {
    throw new Error('Chưa nhập API Key. Hãy dán API Key vào mục Bản dịch → API Key.');
  }
  const model = config.model.trim() || spec.defaultModel;
  if (!model) {
    throw new Error('Hãy nhập tên model cho API tùy chỉnh.');
  }
  return {
    provider,
    apiKey,
    model,
    ...(baseUrl ? { baseUrl } : {}),
    ...(timeoutSeconds !== undefined ? { timeoutSeconds } : {}),
  };
}

/** Determine whether an API Key provider + model pair accepts multimodal image inputs directly. */
export function isVisionCapableApiConfig(config: Pick<ApiKeyConfig, 'provider' | 'model'>): boolean {
  const provider = parseApiKeyProvider(config.provider);
  const model = (config.model || API_PROVIDERS[provider].defaultModel).trim();
  if (provider === 'gemini' || provider === 'claude' || provider === 'custom') return true;
  if (provider === 'deepseek') return false;
  if (provider === 'groq') return /vision|llava|maverick|scout/iu.test(model);
  if (provider === 'openai') return !/^(?:gpt-3\.5|babbage|davinci|text-)/iu.test(model);
  if (provider === 'openrouter') {
    return !/deepseek-(?:chat|reasoner|r1|v3)|llama-3\.[13]-(?:8b|70b)(?!.*vision)|qwen3-\d+b(?!.*vl)/iu.test(model);
  }
  return false;
}
