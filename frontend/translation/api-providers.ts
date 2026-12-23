import { t } from '../i18n.js';
import { type ApiKeyConfig, type ApiKeyProvider } from '../types/domain.js';
import { chatGptModels, chatGptProblems } from '../agent/native-agent.js';

export type ApiModelOption = { id: string; label: string };
export type ApiConnectionResult =
  | { ok: true; model: string; models: ApiModelOption[] }
  | { ok: false; error: string; models: ApiModelOption[] };

type CuratedModel = ApiModelOption & {
  /** Request fields for a model that thinks before it answers. Light thinking keeps a page within the time limit. */
  request?: Record<string, unknown>;
};

/** Model names checked against each provider's own model and deprecation pages on 2026-12-21. */
export const API_PROVIDERS: Record<
  ApiKeyProvider,
  { label: string; defaultModel: string; baseUrl?: string; keyUrl?: string; models: readonly CuratedModel[] }
> = {
  // Which models there are depends on the plan, so ChatGPT is asked for them.
  chatgpt: { label: 'ChatGPT', defaultModel: '', models: [] },
  gemini: {
    label: 'Gemini (AI Studio / Vertex AI)',
    defaultModel: 'gemini-3.5-flash-lite',
    keyUrl: 'https://aistudio.google.com/apikey',
    models: [
      { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash Lite' },
      { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash' },
      { id: 'gemini-3.6-flash', label: 'Gemini 3.6 Flash' },
      { id: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro Preview' },
      { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen' },
    ],
  },
  openai: {
    label: 'OpenAI',
    defaultModel: 'gpt-6-luna',
    baseUrl: 'https://api.openai.com/v1',
    keyUrl: 'https://platform.openai.com/api-keys',
    models: [
      { id: 'gpt-6-luna', label: 'GPT-6 Luna', request: { reasoning_effort: 'low' } },
      { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra', request: { reasoning_effort: 'low' } },
      { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', request: { reasoning_effort: 'low' } },
    ],
  },
  openrouter: {
    label: 'OpenRouter',
    defaultModel: 'google/gemini-3.5-flash-lite',
    baseUrl: 'https://openrouter.ai/api/v1',
    keyUrl: 'https://openrouter.ai/keys',
    models: [
      { id: 'google/gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash Lite' },
      { id: 'google/gemini-3.8-flash', label: 'Gemini 3.8 Flash', request: { reasoning: { effort: 'low' } } },
      { id: 'openai/gpt-6-luna', label: 'OpenAI GPT-6 Luna', request: { reasoning: { effort: 'low' } } },
      { id: 'deepseek/deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash', request: { reasoning: { effort: 'low' } } },
      { id: 'anthropic/claude-sonnet-5.6', label: 'Claude Sonnet 5.6', request: { reasoning: { effort: 'low' } } },
      { id: 'meta/muse-glimmer-1.5', label: 'Muse Glimmer 1.5 30B', request: { reasoning: { effort: 'low' } } },
    ],
  },
  deepseek: {
    label: 'DeepSeek',
    defaultModel: 'deepseek-flash',
    baseUrl: 'https://api.deepseek.com',
    keyUrl: 'https://platform.deepseek.com/api_keys',
    models: [
      // `deepseek-chat`, which this replaces, answered without thinking too.
      { id: 'deepseek-flash', label: 'DeepSeek Flash', request: { thinking: { type: 'disabled' } } },
      { id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro', request: { reasoning_effort: 'low' } },
    ],
  },
  groq: {
    label: 'Groq',
    defaultModel: 'openai/gpt-oss-120b',
    baseUrl: 'https://api.groq.com/openai/v1',
    keyUrl: 'https://console.groq.com/keys',
    models: [
      { id: 'openai/gpt-oss-120b', label: 'GPT-OSS 120B', request: { reasoning_effort: 'low' } },
      { id: 'openai/gpt-oss-20b', label: 'GPT-OSS 20B', request: { reasoning_effort: 'low' } },
      { id: 'qwen/qwen3.8-27b', label: 'Qwen 3.8 27B' },
    ],
  },
  claude: {
    label: 'Anthropic Claude',
    defaultModel: 'claude-sonnet-5-6',
    keyUrl: 'https://platform.claude.com/settings/keys',
    models: [
      { id: 'claude-sonnet-5-6', label: 'Claude Sonnet 5.6', request: { output_config: { effort: 'low' } } },
      { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', request: { output_config: { effort: 'low' } } },
      { id: 'claude-opus-5-6', label: 'Claude Opus 5.6', request: { output_config: { effort: 'low' } } },
    ],
  },
  custom: {
    label: 'VPS / Tùy chỉnh (OpenAI-compatible)',
    defaultModel: '',
    models: [],
  },
};

/**
 * Models this app offered that their provider has shut down, or shuts down by January 2027,
 * and what a saved choice becomes. Replacements are the provider's own, or its cheaper one.
 */
const RETIRED_MODELS: Partial<Record<ApiKeyProvider, Readonly<Record<string, string>>>> = {
  gemini: {
    'gemini-2.5-flash': 'gemini-3.5-flash-lite',
    'gemini-2.5-flash-lite': 'gemini-3.5-flash-lite',
    'gemini-2.5-pro': 'gemini-3.8-flash',
    'gemini-3.5-flash': 'gemini-3.6-flash',
  },
  openai: {
    'gpt-4o-mini': 'gpt-6-luna',
    'gpt-4o': 'gpt-6-luna',
    'gpt-4.1': 'gpt-6-luna',
    'gpt-4.1-mini': 'gpt-6-luna',
    'gpt-4.1-nano': 'gpt-6-luna',
  },
  openrouter: {
    'google/gemini-2.5-flash': 'google/gemini-3.5-flash-lite',
    'openai/gpt-4o-mini': 'openai/gpt-6-luna',
    'anthropic/claude-sonnet-4': 'anthropic/claude-sonnet-5.6',
  },
  deepseek: {
    'deepseek-chat': 'deepseek-flash',
    'deepseek-reasoner': 'deepseek-flash',
  },
  groq: {
    'llama-3.3-70b-versatile': 'openai/gpt-oss-120b',
    'llama-3.1-8b-instant': 'openai/gpt-oss-20b',
    'qwen/qwen3-32b': 'qwen/qwen3.8-27b',
  },
  claude: {
    'claude-sonnet-4-20250514': 'claude-sonnet-5-6',
    'claude-3-7-sonnet-latest': 'claude-sonnet-5-6',
    'claude-3-5-haiku-latest': 'claude-haiku-5-5',
  },
};

/** Merge curated provider options with live models discovered from the API. */
export function mergeApiModelOptions(
  provider: ApiKeyProvider,
  liveModels: readonly ApiModelOption[],
): ApiModelOption[] {
  if (provider === 'chatgpt') return liveModels.length ? [...liveModels] : chatGptModels();
  const curated = API_PROVIDERS[provider].models;
  if (!liveModels.length) return [...curated];

  const liveById = new Map<string, ApiModelOption>();
  for (const item of liveModels) {
    const id = item.id.trim();
    if (id && !liveById.has(id) && migrateRetiredApiModel(provider, id) === id) {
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

/** The model to use for a saved choice: its replacement when the provider retired it, otherwise the choice itself. */
export function migrateRetiredApiModel(provider: ApiKeyProvider, model: string): string {
  const retired = RETIRED_MODELS[provider];
  const id = model.trim();
  return retired && Object.hasOwn(retired, id) ? retired[id] : model;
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

/** Request fields a listed model needs. A model typed by hand runs with its provider's defaults. */
export function modelRequestFields(provider: ApiKeyProvider, model: string): Record<string, unknown> {
  // OpenRouter adds variants after a colon, such as `:free`.
  const id = provider === 'openrouter' ? model.trim().split(':')[0] : model.trim();
  return API_PROVIDERS[provider].models.find(item => item.id === id)?.request ?? {};
}

/** OpenAI models from GPT-5 on, and the o-series, reject a temperature and count thinking in their token limit. */
export function isOpenAiReasoningModel(model: string): boolean {
  return /(?:^|\/)(?:o[1-9]|gpt-(?:[5-9]|[1-9]\d+)(?:\.\d+)?)(?:$|[-_])/iu.test(model.trim());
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
  if (provider === 'gemini' || provider === 'chatgpt') return 180;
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
  const apiKey = provider === 'chatgpt' ? '' : config.apiKey.trim();
  if (!apiKey && provider !== 'chatgpt' && !(provider === 'custom' && isLocalApiBaseUrl(baseUrl))) {
    throw new Error('Chưa nhập API Key. Hãy dán API Key vào mục Bản dịch → API Key.');
  }
  const model = config.model.trim() || spec.defaultModel;
  if (!model && provider === 'chatgpt') throw new Error(t('dyn.agent.error.login', chatGptProblems.login));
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
  if (provider === 'chatgpt' || provider === 'gemini' || provider === 'claude' || provider === 'custom') return true;
  // DeepSeek Flash reads images, but people chose this provider when it received only text.
  if (provider === 'deepseek') return false;
  if (provider === 'groq') return /vision|llava|maverick|scout/iu.test(model);
  if (provider === 'openai') return !/^(?:gpt-3\.5|babbage|davinci|text-)/iu.test(model);
  if (provider === 'openrouter') {
    return !/deepseek-(?:chat|reasoner|r1|v3|v4-(?!flash-vision))|llama-3\.[13]-(?:8b|70b)(?!.*vision)|qwen3-\d+b(?!.*vl)/iu.test(model);
  }
  return false;
}
