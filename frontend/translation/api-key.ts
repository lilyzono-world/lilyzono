import {
  asNormalizedBox,
  type ApiKeyConfig,
  type ApiKeyProvider,
  type DetectedLayoutEntry,
  type DialogueEntry,
  type NormalizedBox,
  type PageState,
  type ProgressCallback,
  type SfxMode,
  type SourceLanguage,
  type TargetLanguage,
} from '../types/domain.js';
import {
  API_PROVIDERS,
  type ApiConnectionResult,
  type ApiModelOption,
  DEPRECATED_GEMINI_DEFAULT_MODELS,
  isLocalApiBaseUrl,
  isVisionCapableApiConfig,
  mergeApiModelOptions,
  migrateDeprecatedApiModel,
  parseApiKeyProvider,
  prefersCompletionTokensField,
  validateApiBaseUrl,
  validateApiKeyConfig,
} from './api-providers.js';
import {
  bubbleId,
  checkedLines,
  extractChapterGlossary,
  HANGUL_RE,
  numbered,
  panelGroupSummary,
  previousTurns,
} from './index-page.js';
import {
  buildJvrSystemPrompt,
  cleanJvrTranslationText,
  detectJvrJaPronounCues,
  detectJvrPronounDrift,
  lookupJvrSfxHints,
  summarizeJvrPronounLock,
} from './jvr-manga.js';
import {
  type ChapterPronounMemory,
  createChapterMemory,
  encodeAnnotatedPageForVision,
  extractStructuredApiLines,
  extractStructuredMemory,
  formatChapterMemoryPrompt,
  mergeChapterMemory,
  type StructuredApiExtraction,
  type StructuredMemoryUpdate,
} from './pronoun-memory.js';
import { editorCore } from '../local-typeset/wasm.js';
import { beginSeriesTranslation } from './memory-store.js';

export {
  API_PROVIDERS,
  type ApiConnectionResult,
  type ApiModelOption,
  type ChapterPronounMemory,
  createChapterMemory,
  DEPRECATED_GEMINI_DEFAULT_MODELS,
  encodeAnnotatedPageForVision,
  extractStructuredApiLines,
  isLocalApiBaseUrl,
  isVisionCapableApiConfig,
  mergeApiModelOptions,
  migrateDeprecatedApiModel,
  parseApiKeyProvider,
  prefersCompletionTokensField,
  validateApiBaseUrl,
  validateApiKeyConfig,
};

export function extractJsonObject(raw: string): unknown {
  const stripped = raw
    .trim()
    .replace(/^```(?:json)?\s*/iu, '')
    .replace(/\s*```$/u, '')
    .trim();
  try {
    return JSON.parse(stripped) as unknown;
  } catch {
    const start = stripped.indexOf('{');
    const end = stripped.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(stripped.slice(start, end + 1)) as unknown;
      } catch {
        return null;
      }
    }
    return null;
  }
}

/** Extract a concise error message from an API response body. */
function extractApiErrorDetail(bodyText: string): string {
  if (!bodyText) return '';
  try {
    const parsed = JSON.parse(bodyText) as { error?: { message?: unknown }; message?: unknown };
    const msg = parsed?.error?.message ?? parsed?.message;
    if (typeof msg === 'string' && msg.trim()) return msg.trim().slice(0, 240);
  } catch {}
  return '';
}

/** Build a user-facing error while always preserving the provider's error detail. */
function formatApiError(status: number, bodyText: string, model: string): Error {
  const detail = extractApiErrorDetail(bodyText);
  if (status === 401 || status === 403) {
    return new Error(`API Key không hợp lệ hoặc không có quyền dùng model này (HTTP ${status})${detail ? `: ${detail}` : ''}.`);
  }
  if (status === 429) {
    return new Error(`API Key vượt giới hạn tốc độ hoặc hết quota (HTTP 429). Chờ một lát rồi bấm Dịch tiếp${detail ? ` (${detail})` : ''}.`);
  }
  if (status === 404) {
    return new Error(`Không tìm thấy model "${model}" (HTTP 404). Hãy kiểm tra lại tên model${detail ? ` (${detail})` : ''}.`);
  }
  if (status === 503 || status === 529) {
    return new Error(`Máy chủ API đang quá tải tạm thời (HTTP ${status}). Bấm Dịch tiếp để thử lại${detail ? ` (${detail})` : ''}.`);
  }
  return new Error(`API trả lỗi HTTP ${status}${detail ? `: ${detail}` : ''}.`);
}

async function readApiError(response: Response, model: string): Promise<Error> {
  const bodyText = await response.text().catch(() => '');
  return formatApiError(response.status, bodyText, model);
}

type Turn = { input: string; output: string };
type GeminiEndpoint = 'aistudio' | 'vertex';

const geminiEndpointCache = new Map<string, GeminiEndpoint>();
const geminiModelCache = new Map<string, string>();

function geminiRoute(config: ApiKeyConfig): { endpoint: GeminiEndpoint; model: string } {
  return {
    endpoint: config.apiKey.startsWith('AQ.') && geminiEndpointCache.get(config.apiKey) === 'vertex' ? 'vertex' : 'aistudio',
    model: geminiModelCache.get(`${config.apiKey}\0${config.model}`) ?? config.model,
  };
}

function geminiUrl(endpoint: GeminiEndpoint, model: string): string {
  return endpoint === 'vertex'
    ? `https://aiplatform.googleapis.com/v1/publishers/google/models/${encodeURIComponent(model)}:generateContent`
    : `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
}

/** Pick the replacement model suggested by Google when a model is deprecated for new keys. */
function deprecatedGeminiReplacement(bodyText: string, currentModel: string): string | null {
  if (!/no longer available/i.test(bodyText)) return null;
  const rawSuggested = /use\s+models\/([a-z0-9._-]+)/i.exec(bodyText)?.[1]?.replace(/[._-]+$/u, '') ?? '';
  const suggested = rawSuggested
    || (DEPRECATED_GEMINI_DEFAULT_MODELS.has(currentModel) ? API_PROVIDERS.gemini.defaultModel : '');
  return suggested && suggested !== currentModel ? suggested : null;
}

const RETRYABLE_API_STATUSES = new Set([429, 502, 503, 504, 529]);
const MAX_RETRY_AFTER_MS = 8_000;

/** Parse an HTTP Retry-After header (seconds or HTTP-date), capped cleanly. */
function parseRetryAfterMs(header: string | null): number | null {
  if (!header) return null;
  const trimmed = header.trim();
  if (!trimmed) return null;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    return Math.min(MAX_RETRY_AFTER_MS, Math.max(0, Math.round(Number(trimmed) * 1000)));
  }
  const timestamp = Date.parse(trimmed);
  if (Number.isFinite(timestamp)) {
    return Math.min(MAX_RETRY_AFTER_MS, Math.max(0, timestamp - Date.now()));
  }
  return null;
}

/** Send an API request with bounded retries and Retry-After handling for transient failures. */
async function fetchApiWithRetry(
  url: string,
  init: RequestInit,
  timeoutMs = 45_000,
  maxRetries = 2,
): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, {
      ...init,
      credentials: 'omit',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (RETRYABLE_API_STATUSES.has(response.status) && attempt < maxRetries) {
      response.body?.cancel?.().catch(() => {});
      const delay = parseRetryAfterMs(response.headers?.get?.('Retry-After') ?? null) ?? 500 * (attempt + 1);
      if (delay > 0) await new Promise<void>(resolve => setTimeout(resolve, delay));
      continue;
    }
    return response;
  }
}

/** Send a Gemini generateContent request with retries on transient HTTP failures. */
async function postGemini(endpoint: GeminiEndpoint, model: string, apiKey: string, payload: string): Promise<Response> {
  return fetchApiWithRetry(geminiUrl(endpoint, model), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: payload,
  });
}

async function parseGeminiResponse(response: Response): Promise<{ text: string; json: unknown }> {
  const data = (await response.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>;
  };
  const parts = data.candidates?.[0]?.content?.parts ?? [];
  const visible = parts.filter(part => !part.thought).map(part => part.text ?? '').join('');
  const text = visible || parts.map(part => part.text ?? '').join('');
  return { text, json: text ? extractJsonObject(text) : null };
}

/** Execute a Gemini generateContent call with AQ endpoint routing and deprecated-model fallback. */
async function sendGeminiPayload(
  config: ApiKeyConfig,
  payload: string,
): Promise<{ model: string; text: string; json: unknown }> {
  const modelCacheKey = `${config.apiKey}\0${config.model}`;
  const { model: activeModel, endpoint } = geminiRoute(config);

  const response = await postGemini(endpoint, activeModel, config.apiKey, payload);
  if (response.ok) {
    geminiEndpointCache.set(config.apiKey, endpoint);
    return { model: activeModel, ...(await parseGeminiResponse(response)) };
  }

  const bodyText = await response.text().catch(() => '');
  if (response.status === 404) {
    const replacement = deprecatedGeminiReplacement(bodyText, activeModel);
    if (replacement) {
      const retryRes = await postGemini(endpoint, replacement, config.apiKey, payload);
      if (retryRes.ok) {
        geminiModelCache.set(modelCacheKey, replacement);
        geminiEndpointCache.set(config.apiKey, endpoint);
        return { model: replacement, ...(await parseGeminiResponse(retryRes)) };
      }
      const retryText = await retryRes.text().catch(() => '');
      throw formatApiError(retryRes.status, retryText, replacement);
    }
  }

  if (
    endpoint === 'aistudio' &&
    config.apiKey.startsWith('AQ.') &&
    geminiEndpointCache.get(config.apiKey) !== 'aistudio' &&
    (response.status === 400 || response.status === 401 || response.status === 403)
  ) {
    const vertexRes = await postGemini('vertex', activeModel, config.apiKey, payload);
    if (vertexRes.ok) {
      geminiEndpointCache.set(config.apiKey, 'vertex');
      return { model: activeModel, ...(await parseGeminiResponse(vertexRes)) };
    }
    const vertexText = await vertexRes.text().catch(() => '');
    if (/SERVICE_DISABLED/i.test(vertexText)) {
      throw formatApiError(response.status, bodyText, activeModel);
    }
    throw formatApiError(vertexRes.status, vertexText, activeModel);
  }

  throw formatApiError(response.status, bodyText, activeModel);
}

async function callGemini(
  config: ApiKeyConfig,
  system: string,
  turns: Turn[],
  userText: string,
  annotatedImage?: EncodedVisionImage | null,
): Promise<unknown> {
  const userParts: Array<Record<string, unknown>> = annotatedImage
    ? [
        { inlineData: { mimeType: annotatedImage.mimeType, data: annotatedImage.base64 } },
        { text: userText },
      ]
    : [{ text: userText }];
  const contents = [
    ...turns.flatMap(turn => [
      { role: 'user', parts: [{ text: turn.input }] },
      { role: 'model', parts: [{ text: turn.output }] },
    ]),
    { role: 'user', parts: userParts },
  ];
  const payload = JSON.stringify({
    systemInstruction: { parts: [{ text: system }] },
    contents,
    generationConfig: {
      temperature: 0.2,
      responseMimeType: 'application/json',
    },
  });
  return (await sendGeminiPayload(config, payload)).json;
}

function claudeHeaders(apiKey: string): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    'x-api-key': apiKey,
    'anthropic-version': '2023-06-01',
    'anthropic-dangerous-direct-browser-access': 'true',
  };
}

function openAiEndpointFromConfig(config: Pick<ApiKeyConfig, 'provider' | 'baseUrl'>): string {
  const base = openAiBaseFromConfig(config);
  return `${base}/chat/completions`;
}

function isUnsupportedTemperatureError(status: number, bodyText: string): boolean {
  return status === 400 && /temperature/i.test(bodyText) &&
    /(unsupported|not supported|does not support|only the default|invalid|cannot be|not allowed)/i.test(bodyText);
}

function customConnectionError(error: unknown, route: 'models' | 'chat/completions'): Error {
  const hint = route === 'models' ? ' Nhập tên model để kiểm tra trực tiếp mà không cần tải danh sách.' : '';
  if ((error as Error | null)?.name === 'TimeoutError') {
    return new Error(`Hết thời gian chờ /${route}.${hint}`);
  }
  const origin = globalThis.location?.origin || 'trang web này';
  return new Error(`Không kết nối được /${route} (VPS chưa bật CORS hoặc sai Base URL). Hãy bật CORS trên VPS của bạn cho ${origin} (OPTIONS, Authorization, Content-Type).${hint}`);
}

async function fetchOpenAiChat(config: ApiKeyConfig, body: string, ping = false): Promise<Response> {
  const endpoint = openAiEndpointFromConfig(config);
  const init = { method: 'POST', headers: openAiHeaders(config), body };
  try {
    return ping ? await fetchApiWithRetry(endpoint, init, 20_000, 0) : await fetchApiWithRetry(endpoint, init);
  } catch (error) {
    if (config.provider !== 'custom') throw error;
    throw customConnectionError(error, 'chat/completions');
  }
}

async function callClaude(
  config: ApiKeyConfig,
  system: string,
  turns: Turn[],
  userText: string,
  annotatedImage?: EncodedVisionImage | null,
): Promise<unknown> {
  const userContent = annotatedImage
    ? [
        {
          type: 'image',
          source: { type: 'base64', media_type: annotatedImage.mimeType, data: annotatedImage.base64 },
        },
        { type: 'text', text: userText },
      ]
    : userText;
  const messages = [
    ...turns.flatMap(turn => [
      { role: 'user', content: turn.input },
      { role: 'assistant', content: turn.output },
    ]),
    { role: 'user', content: userContent },
  ];
  const response = await fetchApiWithRetry('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: claudeHeaders(config.apiKey),
    body: JSON.stringify({
      model: config.model,
      max_tokens: 4096,
      temperature: 0.2,
      system,
      messages,
    }),
  });
  if (!response.ok) throw await readApiError(response, config.model);
  const data = (await response.json()) as { content?: Array<{ type?: string; text?: string }> };
  const text = data.content?.filter(part => part.type === 'text').map(part => part.text ?? '').join('') ?? '';
  return text ? extractJsonObject(text) : null;
}

async function callOpenAiCompatible(
  config: ApiKeyConfig,
  system: string,
  turns: Turn[],
  userText: string,
  annotatedImage?: EncodedVisionImage | null,
): Promise<unknown> {
  const buildMessages = (withImg: boolean) => [
    { role: 'system', content: system },
    ...turns.flatMap(turn => [
      { role: 'user', content: turn.input },
      { role: 'assistant', content: turn.output },
    ]),
    {
      role: 'user',
      content: withImg && annotatedImage
        ? [
            { type: 'text', text: userText },
            { type: 'image_url', image_url: { url: `data:${annotatedImage.mimeType};base64,${annotatedImage.base64}` } },
          ]
        : userText,
    },
  ];
  const attemptModes: Array<{ useResponseFormat: boolean; withImg: boolean }> = annotatedImage
    ? [
        { useResponseFormat: true, withImg: true },
        { useResponseFormat: false, withImg: true },
        { useResponseFormat: true, withImg: false },
        { useResponseFormat: false, withImg: false },
      ]
    : [
        { useResponseFormat: true, withImg: false },
        { useResponseFormat: false, withImg: false },
      ];

  let omitTemperature = false;
  for (let i = 0; i < attemptModes.length; i++) {
    const { useResponseFormat, withImg } = attemptModes[i];
    const response = await fetchOpenAiChat(config, JSON.stringify({
      model: config.model,
      ...(omitTemperature ? {} : { temperature: 0.2 }),
      ...(useResponseFormat ? { response_format: { type: 'json_object' } } : {}),
      messages: buildMessages(withImg),
    }));
    if (response.ok) {
      const data = (await response.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const text = data.choices?.[0]?.message?.content ?? '';
      return text ? extractJsonObject(text) : null;
    }
    const bodyText = await response.text().catch(() => '');
    if (!omitTemperature && isUnsupportedTemperatureError(response.status, bodyText)) {
      omitTemperature = true;
      i--;
      continue;
    }
    const visionRejected =
      withImg &&
      (response.status === 400 || response.status === 415 || response.status === 422) &&
      /image|vision|multimodal|media|content.*array|expected.*string/i.test(bodyText);
    if (visionRejected) {
      while (i + 1 < attemptModes.length && attemptModes[i + 1].withImg) i++;
      continue;
    }
    if (response.status === 400 && useResponseFormat) continue;
    throw formatApiError(response.status, bodyText, config.model);
  }
  return null;
}

const EXCLUDED_GEMINI_MODEL_RE =
  /(?:-tts|-image|nano-banana|lyria|robotics|computer-use|transcribe|deep-research|antigravity|customtools|omni|embedding|imagen|veo|aqa)/iu;
const EXCLUDED_OPENAI_MODEL_RE =
  /(?:whisper|tts|dall-e|embedding|moderation|sora|realtime|audio|babbage|davinci)/iu;

async function fetchGeminiModels(apiKey: string): Promise<{ models: ApiModelOption[] }> {
  try {
    const response = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=100', {
      method: 'GET',
      credentials: 'omit',
      signal: AbortSignal.timeout(15_000),
      headers: { 'x-goog-api-key': apiKey },
    });
    if (!response.ok) return { models: [] };
    const data = (await response.json()) as {
      models?: Array<{
        name?: string;
        displayName?: string;
        supportedGenerationMethods?: string[];
      }>;
    };
    const models: ApiModelOption[] = [];
    for (const entry of data.models ?? []) {
      if (!entry.supportedGenerationMethods?.includes('generateContent')) continue;
      const id = (entry.name ?? '').replace(/^models\//u, '').trim();
      if (!id || DEPRECATED_GEMINI_DEFAULT_MODELS.has(id) || EXCLUDED_GEMINI_MODEL_RE.test(id)) continue;
      models.push({ id, label: entry.displayName?.trim() || id });
    }
    return { models };
  } catch {
    return { models: [] };
  }
}

function openAiBaseFromConfig(config: Pick<ApiKeyConfig, 'provider' | 'baseUrl'>): string {
  const raw = (config.baseUrl ?? API_PROVIDERS[config.provider].baseUrl ?? 'https://api.openai.com/v1').replace(/\/+$/u, '');
  return raw.endsWith('/chat/completions') ? raw.slice(0, -'/chat/completions'.length) : raw;
}

function openAiHeaders(config: Pick<ApiKeyConfig, 'provider' | 'apiKey'>): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
    ...(config.provider === 'openrouter' ? { 'X-Title': 'Lilyzono' } : {}),
  };
}

async function fetchOpenAiCompatibleModels(
  config: ApiKeyConfig,
): Promise<{ models: ApiModelOption[]; error?: Error }> {
  const base = openAiBaseFromConfig(config);
  let response: Response;
  try {
    response = await fetch(`${base}/models`, {
      method: 'GET',
      credentials: 'omit',
      signal: AbortSignal.timeout(15_000),
      headers: {
        ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
        ...(config.provider === 'openrouter' ? { 'X-Title': 'Lilyzono' } : {}),
      },
    });
  } catch (error) {
    return config.provider === 'custom' ? { models: [], error: customConnectionError(error, 'models') } : { models: [] };
  }
  if (response.status === 401 || response.status === 403) {
    return { models: [], error: await readApiError(response, config.model) };
  }
  if (!response.ok) {
    if (config.provider !== 'custom') return { models: [] };
    return { models: [], error: new Error(`Không tải được /models (HTTP ${response.status}). Kiểm tra Base URL hoặc nhập tên model trực tiếp.`) };
  }
  try {
    const data = (await response.json()) as {
      data?: Array<{ id?: string; name?: string }>;
    };
    const raw = (data.data ?? [])
      .map(entry => ({
        id: (entry.id ?? '').trim(),
        label: (entry.name ?? entry.id ?? '').trim(),
      }))
      .filter(entry => entry.id && !EXCLUDED_OPENAI_MODEL_RE.test(entry.id));

    const curatedIds = new Set(API_PROVIDERS[config.provider].models.map(item => item.id));
    const sorted = [
      ...raw.filter(item => curatedIds.has(item.id)),
      ...raw.filter(item => !curatedIds.has(item.id)).sort((a, b) => a.id.localeCompare(b.id)),
    ];
    return { models: sorted.slice(0, 40) };
  } catch {
    if (config.provider !== 'custom') return { models: [] };
    return { models: [], error: new Error('Dữ liệu /models không hợp lệ. Kiểm tra Base URL hoặc nhập tên model trực tiếp.') };
  }
}

async function fetchClaudeModels(apiKey: string, model: string): Promise<{ models: ApiModelOption[]; error?: Error }> {
  try {
    const response = await fetch('https://api.anthropic.com/v1/models', {
      method: 'GET',
      credentials: 'omit',
      signal: AbortSignal.timeout(15_000),
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
    });
    if (response.status === 401 || response.status === 403) {
      return { models: [], error: await readApiError(response, model) };
    }
    if (!response.ok) return { models: [] };
    const data = (await response.json()) as {
      data?: Array<{ id?: string; display_name?: string }>;
    };
    const models = (data.data ?? [])
      .map(entry => ({
        id: (entry.id ?? '').trim(),
        label: (entry.display_name ?? entry.id ?? '').trim(),
      }))
      .filter(entry => entry.id);
    return { models };
  } catch {
    return { models: [] };
  }
}

async function pingClaude(config: ApiKeyConfig): Promise<void> {
  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    credentials: 'omit',
    signal: AbortSignal.timeout(20_000),
    headers: claudeHeaders(config.apiKey),
    body: JSON.stringify({
      model: config.model,
      max_tokens: 8,
      temperature: 0,
      messages: [{ role: 'user', content: 'Reply OK' }],
    }),
  });
  if (!response.ok) throw await readApiError(response, config.model);
}

async function pingOpenAiCompatible(config: ApiKeyConfig): Promise<void> {
  const reasoning = /(?:^|\/)(?:o[1-9](?:$|[-._])|gpt-5(?:$|[-._]))/iu.test(config.model.trim());
  let tokenField: 'max_tokens' | 'max_completion_tokens' = reasoning ? 'max_completion_tokens' : 'max_tokens';
  let withTemp = !reasoning;
  for (let step = 0; step < 4; step++) {
    const tokens = tokenField === 'max_completion_tokens' ? 64 : 16;
    const response = await fetchOpenAiChat(config, JSON.stringify({
      model: config.model,
      ...(withTemp ? { temperature: 0 } : {}),
      [tokenField]: tokens,
      messages: [{ role: 'user', content: 'Reply OK' }],
    }), true);
    if (response.ok) return;
    const bodyText = await response.text().catch(() => '');
    const needCompletionField = response.status === 400 && tokenField === 'max_tokens' && /max_completion_tokens/i.test(bodyText);
    const needNoTemp = withTemp && isUnsupportedTemperatureError(response.status, bodyText);
    if (needCompletionField || needNoTemp) {
      if (needCompletionField) tokenField = 'max_completion_tokens';
      if (needNoTemp) withTemp = false;
      continue;
    }
    throw formatApiError(response.status, bodyText, config.model);
  }
}

/** Verify the API key, discover available provider models, and return a merged selectable list. */
export async function testApiKeyConnection(rawConfig: ApiKeyConfig): Promise<ApiConnectionResult> {
  let provider: ApiKeyProvider;
  let apiKey: string;
  let baseUrl: string | undefined;
  let requestedModel: string;
  try {
    provider = parseApiKeyProvider(rawConfig.provider);
    baseUrl = provider === 'custom'
      ? validateApiBaseUrl(rawConfig.baseUrl ?? '')
      : API_PROVIDERS[provider].baseUrl;
    apiKey = rawConfig.apiKey.trim();
    if (!apiKey && !(provider === 'custom' && isLocalApiBaseUrl(baseUrl))) {
      throw new Error('Chưa nhập API Key. Hãy dán API Key vào mục Bản dịch → API Key.');
    }
    requestedModel = migrateDeprecatedApiModel(provider, rawConfig.model.trim());
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      models: [],
    };
  }

  let models: ApiModelOption[] = [...API_PROVIDERS[provider].models];
  let discoveryError: Error | undefined;
  if (provider === 'gemini') {
    const discovered = await fetchGeminiModels(apiKey);
    models = mergeApiModelOptions(provider, discovered.models);
  } else if (provider === 'claude') {
    const discovered = await fetchClaudeModels(apiKey, requestedModel || API_PROVIDERS.claude.defaultModel);
    discoveryError = discovered.error;
    models = mergeApiModelOptions(provider, discovered.models);
  } else if (provider !== 'custom' || !requestedModel) {
    // Self-hosted routers may allow chat but not expose /models to browsers.
    const discovered = await fetchOpenAiCompatibleModels({ provider, apiKey, model: requestedModel, baseUrl });
    discoveryError = discovered.error;
    models = mergeApiModelOptions(provider, discovered.models);
  }

  if (discoveryError) {
    return { ok: false, error: discoveryError.message, models };
  }

  const targetModel = requestedModel || models[0]?.id || API_PROVIDERS[provider].defaultModel;
  if (!targetModel) {
    return { ok: false, error: 'Hãy chọn hoặc nhập tên model cho API tùy chỉnh.', models };
  }

  const targetConfig: ApiKeyConfig = {
    provider,
    apiKey,
    model: targetModel,
    ...(baseUrl ? { baseUrl } : {}),
  };

  try {
    if (provider === 'gemini') {
      const result = await sendGeminiPayload(
        targetConfig,
        JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: 'Reply OK' }] }],
          generationConfig: { temperature: 0, maxOutputTokens: 8 },
        }),
      );
      return { ok: true, model: result.model, models };
    }
    if (provider === 'claude') {
      await pingClaude(targetConfig);
    } else {
      await pingOpenAiCompatible(targetConfig);
    }
    return { ok: true, model: targetModel, models };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      models,
    };
  }
}

const CJK_HAN_RE = /[\u4e00-\u9fff]/u;
const KANA_RE = /[\u3041-\u3096\u30a1-\u30fa\u31f0-\u31ff\uff66-\uff9f]/u;

function sourceLanguageLabel(sourceLang: SourceLanguage): string {
  switch (sourceLang) {
    case 'ko':
      return 'Korean manhwa/webtoon';
    case 'zh':
      return 'Chinese manhua';
    case 'auto':
      return 'Japanese manga, Korean manhwa, or Chinese manhua';
    default:
      return 'Japanese manga';
  }
}

function buildMultilingualApiSystemPrompt(opts: {
  sourceLang: SourceLanguage;
  language: TargetLanguage;
  panels: string;
  sfxKeys: readonly string[];
  pronounLock: readonly string[];
  chapterGlossary: readonly string[];
  guide?: string;
}): string {
  const sourceLabel = sourceLanguageLabel(opts.sourceLang);
  if (opts.language === 'vi') {
    const styleHints =
      opts.sourceLang === 'ko'
        ? 'Giữ văn phong manhwa/webtoon Hàn Quốc tự nhiên: xưng hô phù hợp (형/오빠 → anh, 누나/언니 → chị, 선배 → tiền bối/anh/chị, thầy/sư phụ, ngươi/ta hoặc đại từ đời thường); không để sót chữ Hangul hay đuôi -nim/-ssi thô.'
        : opts.sourceLang === 'zh'
          ? 'Giữ văn phong manhua Trung Quốc tự nhiên (hiện đại dùng ngôi tự nhiên; cổ trang/tu tiên dùng sư phụ/sư huynh/tại hạ/các hạ/bản tọa/ngươi/ta và Hán-Việt mượt); tuyệt đối không để sót chữ Hán hay phiên âm pinyin thô.'
          : 'Tự động nhận diện ngôn ngữ gốc (Nhật/Hàn/Trung) và dịch sang tiếng Việt tự nhiên, không để sót chữ gốc (Kana/Hangul/Hán tự).';
    return [
      `Bạn là dịch giả ${sourceLabel} sang tiếng Việt (Vietnamese). Dịch chính xác từng bóng thoại và hiệu ứng âm thanh trong JSON sang tiếng Việt tự nhiên, giữ nguyên khóa JSON.`,
      styleHints,
      'Dịch ngắn gọn vừa bóng thoại; dịch cả hiệu ứng âm thanh/chữ nền thành tiếng động tiếng Việt tự nhiên (RẦM, XOẸT, BỐP, THÌNH THỊCH, VÚT…).',
      ...(opts.panels ? [opts.panels] : []),
      ...(opts.sfxKeys.length
        ? [`Khóa hiệu ứng âm thanh / chữ nền (SFX): ${opts.sfxKeys.join(', ')}.`]
        : []),
      'Chỉ trả về DUY NHẤT một JSON object hợp lệ khớp đúng khóa đầu vào, không giải thích hay markdown.',
      ...(opts.pronounLock.length
        ? ['[Xưng hô từ các trang trước]\n' + opts.pronounLock.map(pair => '- ' + pair).join('\n')]
        : []),
      ...(opts.chapterGlossary.length ? ['[Thuật ngữ lặp lại]\n' + opts.chapterGlossary.join('\n')] : []),
      ...(opts.guide ? ['[Ràng buộc xưng hô & tên riêng]:\n' + opts.guide] : []),
    ].join('\n');
  }
  return [
    `Translate ${sourceLabel} dialogue, narration and sound effects into natural English.`,
    'Preserve meaning, tone, uncertainty and the numbered JSON keys. Use panel grouping and earlier pages as context.',
    'Keep each balloon concise. Use the provided forms of address and names exactly.',
    ...(opts.panels ? [opts.panels] : []),
    ...(opts.sfxKeys.length
      ? ['Off-bubble sound effects or scene text keys: ' + opts.sfxKeys.join(', ') + '. Translate them as concise natural comic sound effects/captions.']
      : []),
    'Return a valid JSON object mapping every input key to one translated string, with no remarks or markdown.',
    ...(opts.chapterGlossary.length ? ['[Chapter recurring terms]\n' + opts.chapterGlossary.join('\n')] : []),
    ...(opts.guide ? ['[Hard Constraint] Names, terms and forms of address:\n' + opts.guide] : []),
  ].join('\n');
}

type ApiMetadata = Pick<StructuredApiExtraction, 'characters' | 'relations' | 'terms' | 'speakers'>;
type CachedApiTranslation = { translations: Record<string, string>; metadata: ApiMetadata | null };

function apiCacheRoute(config: ApiKeyConfig): string | null {
  if (config.provider === 'gemini') {
    const { model, endpoint } = geminiRoute(config);
    return JSON.stringify([config.provider, config.model, model, geminiUrl(endpoint, model)]);
  }
  const endpoint = config.provider === 'claude'
    ? 'https://api.anthropic.com/v1/messages'
    : openAiEndpointFromConfig(config);
  if (config.provider === 'custom') {
    const url = new URL(endpoint);
    if (url.username || url.password || url.search || url.hash) return null;
  }
  return JSON.stringify([config.provider, config.model, endpoint]);
}

async function translationImageId(image: EncodedVisionImage | null): Promise<string | undefined> {
  if (!image) return 'text';
  try {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(image.base64));
    const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    return `${image.mimeType}:${image.width}x${image.height}:${hash}`;
  } catch {
    return undefined;
  }
}

function seriesMetadataInstruction(language: TargetLanguage, vision = false): string {
  const schema = '{"characters":[{"name":"...","traits":"..."}],"relations":[{"speaker":"...","listener":"...","selfPronoun":"...","otherPronoun":"..."}],"terms":[{"source":"...","target":"..."}]}';
  return language === 'en'
    ? `Optional series reference fields on the top-level JSON object: ${schema}. Include only reliably identified characters and relationships, and established names or recurring terms that appear in both the source and your translation. Do not guess or include dialogue as reference data.${vision ? '' : ' If adding metadata, put all translation keys inside "lines".'}`
    : `Có thể thêm các trường tham chiếu bộ truyện vào JSON cấp cao nhất: ${schema}. Chỉ ghi nhân vật, mối quan hệ có căn cứ và tên riêng hoặc thuật ngữ lặp lại xuất hiện trong cả bản gốc lẫn bản dịch. Không suy đoán hoặc ghi lời thoại làm tham chiếu.${vision ? '' : ' Nếu thêm dữ liệu, đặt tất cả khóa bản dịch trong "lines".'}`;
}

function evidencedMetadata(
  metadata: StructuredMemoryUpdate,
  lines: ReadonlyArray<{ src: string; tr: string }>,
): StructuredMemoryUpdate {
  const translated = lines.filter(line => line.src && line.tr && line.src !== line.tr);
  if (!translated.length) return { characters: [], relations: [], terms: [] };
  return {
    characters: metadata.characters,
    relations: metadata.relations,
    terms: metadata.terms.filter(term => translated.some(line =>
      line.src.normalize('NFC').includes(term.source.normalize('NFC')) &&
      line.tr.normalize('NFC').toLowerCase().includes(term.target.normalize('NFC').toLowerCase()),
    )),
  };
}

export async function translateWithApiKey(
  entries: DetectedLayoutEntry[],
  options: {
    language: TargetLanguage;
    sourceLang?: SourceLanguage;
    instructions?: string;
    progress: ProgressCallback;
    pages: readonly PageState[];
    config: ApiKeyConfig;
    image?: Blob;
    chapterMemory?: ChapterPronounMemory;
    pageIndex?: number;
    series?: string;
  },
) {
  const sourceLang: SourceLanguage = options.sourceLang ?? 'ja';
  const config = validateApiKeyConfig(options.config);
  const source = numbered(entries);
  const keys = Object.keys(source);
  if (!keys.length) return { entries: entries.map(entry => ({ ...entry, translation: '' })) };
  await editorCore();

  const context = beginSeriesTranslation(options.instructions ?? '', options.language, options.series);
  const guide = context.guide.trim();
  const chapterGlossary = extractChapterGlossary(options.pages, false, sourceLang);
  const panels = panelGroupSummary(entries);
  const sfxKeys = entries.flatMap((entry, index) =>
    entry.ja.trim() && entry.kind === 'free_text' ? [bubbleId(index)] : [],
  );
  const vi = options.language === 'vi';
  const isJa = sourceLang === 'ja';
  const memoryPrompt = formatChapterMemoryPrompt(options.chapterMemory, context.enabled ? options.language : 'vi', options.pageIndex);
  const annotatedImage =
    options.image && config.sendImage !== false && isVisionCapableApiConfig(config)
      ? await encodeAnnotatedPageForVision(
          options.image,
          entries.map(e => e.source),
          1024,
        )
      : null;

  const viSpeakerInstruction = vi
    ? [
        '[Speaker & Pronoun Reasoning JSON]',
        'Trước khi dịch từng bóng thoại, hãy xác định ai nói với ai ("sp" → "to") và quan hệ giữa hai nhân vật để chọn đúng xưng hô tiếng Việt cho TỪNG CẶP nhân vật (cùng một trang có thể đổi cặp, ví dụ em–chị và tao–mày).',
        'Có thể trả JSON dạng có phân vai: {"characters":[{"name":"...","traits":"nam/nữ, vai vế"}],"relations":["A → B: tự xưng / gọi"],"lines":{"B001":{"sp":"A","to":"B","tr":"..."}}} (hoặc {"B001":"..."}), giữ ĐÚNG tất cả khóa B001.. ở mục lines.',
        ...(memoryPrompt ? [memoryPrompt] : []),
      ].join('\n')
    : '';

  const jvrOptions =
    vi && isJa
      ? {
          panels,
          sfxKeys,
          sfxHints: lookupJvrSfxHints(source, sfxKeys),
          pronounLock: summarizeJvrPronounLock(options.pages),
          jaCues: detectJvrJaPronounCues(source),
          chapterGlossary,
          guide,
        }
      : null;
  const baseSystem = jvrOptions
    ? `${buildJvrSystemPrompt(jvrOptions)}${viSpeakerInstruction ? `\n${viSpeakerInstruction}` : ''}`
    : !isJa
      ? `${buildMultilingualApiSystemPrompt({
          sourceLang,
          language: options.language,
          panels,
          sfxKeys,
          pronounLock: vi ? summarizeJvrPronounLock(options.pages) : [],
          chapterGlossary,
          guide,
        })}${viSpeakerInstruction ? `\n${viSpeakerInstruction}` : ''}`
      : [
          'Translate Japanese manga dialogue, narration and sound effects into natural English.',
          'Preserve meaning, tone, uncertainty and the numbered JSON keys. Use the reading order and earlier pages as context.',
          'Keep each balloon concise. Use the provided forms of address and names exactly.',
          'When the relationship is unclear, use neutral wording. Never invent a speaker, gender or relationship.',
          ...(panels ? [panels] : []),
          ...(sfxKeys.length
            ? ['Off-bubble sound effects or scene text keys: ' + sfxKeys.join(', ') + '. Translate them as concise natural manga sound effects/captions.']
            : []),
          'Return a valid JSON object mapping every input key to one translated string, with no remarks or markdown.',
          ...(chapterGlossary.length ? ['[Chapter recurring terms]\n' + chapterGlossary.join('\n')] : []),
          ...(guide ? ['[Hard Constraint] Names, terms and forms of address:\n' + guide] : []),
        ].join('\n');

  const metadataPrompt = context.learnFromApi
    ? `\n${seriesMetadataInstruction(options.language)}${!vi && memoryPrompt ? `\n${memoryPrompt}` : ''}`
    : '';
  const turns = previousTurns(options.pages, false);
  const previous = turns.at(-1);
  const sourceJson = JSON.stringify(source);
  const somNote = annotatedImage
    ? `Ảnh đính kèm đã đánh khung đỏ [1]..[${entries.length}] tương ứng với ${keys.map((k, i) => `${k}=[${entries.findIndex((_, idx) => bubbleId(idx) === k) + 1 || i + 1}]`).join(', ')}. Hãy nhìn mặt nhân vật, tuổi tác, giới tính và đuôi bóng thoại để chọn đúng người nói ("sp") và người nghe ("to").\n`
    : '';
  const userPayload = `${somNote}${sourceJson}`;
  const providerLabel = API_PROVIDERS[config.provider].label.split(' ')[0];
  const imageId = context.enabled ? await translationImageId(annotatedImage) : undefined;
  const route = imageId ? apiCacheRoute(config) : null;
  const cache = route && imageId ? context.cache<CachedApiTranslation>([
    'api-ocr', route, sourceLang, imageId, baseSystem + metadataPrompt, userPayload,
    JSON.stringify(turns.map(turn => [turn.input, turn.output])),
  ], config.apiKey) : null;
  const hit = cache?.read();
  const cached = hit && (!vi || !isJa || !detectJvrPronounDrift(options.pages, hit.translations, source, guide)) ? hit : undefined;

  let correction = '';
  let withHistory = true;
  let fallbackCandidate: Record<string, string> | undefined;
  let fallbackExtracted: ReturnType<typeof extractStructuredApiLines> = null;
  let finalTranslations = cached?.translations;
  let finalExtracted: ApiMetadata | null = cached?.metadata ?? null;
  let cacheableResult = false;

  for (let attempt = 0; !finalTranslations && attempt < 2; attempt++) {
    options.progress(
      `API ${providerLabel} (${config.model})${attempt === 0 ? ' đang dịch…' : ' đang chỉnh lại xưng hô / câu thoại…'}`,
    );
    const system = (jvrOptions && correction
      ? `${buildJvrSystemPrompt({ ...jvrOptions, correction })}${viSpeakerInstruction ? `\n${viSpeakerInstruction}` : ''}`
      : correction
        ? `${baseSystem}\n[Correction]\nLần dịch trước bị lỗi cần sửa ngay: ${correction}`
        : baseSystem) + metadataPrompt;
    const activeTurns = withHistory ? turns : [];
    const activeImage = attempt === 0 ? annotatedImage : withHistory ? annotatedImage : null;
    const raw = config.provider === 'gemini'
      ? await callGemini(config, system, activeTurns, userPayload, activeImage)
      : config.provider === 'claude'
        ? await callClaude(config, system, activeTurns, userPayload, activeImage)
        : await callOpenAiCompatible(config, system, activeTurns, userPayload, activeImage);
    const extracted = extractStructuredApiLines(raw);
    const lineCandidate = extracted?.flatLines ?? raw;
    const translations = checkedLines(lineCandidate, keys, vi, source, false, sourceLang);
    if (!translations) {
      if (vi && isJa) {
        const repaired = checkedLines(lineCandidate, keys, true, source, true, sourceLang);
        if (repaired && !detectJvrPronounDrift(options.pages, repaired, source, guide)) {
          fallbackCandidate ??= repaired;
          fallbackExtracted ??= extracted;
        }
      }
      withHistory = false;
      continue;
    }
    const echoed = previous ? keys.filter(key =>
      source[key] !== previous.source[key] && translations[key] === previous.translations[key],
    ).length : 0;
    if (echoed >= 2 && 2 * echoed >= keys.length) {
      withHistory = false;
      continue;
    }

    if (vi && isJa) {
      const drift = detectJvrPronounDrift(options.pages, translations, source, guide);
      if (drift && attempt === 0) {
        fallbackCandidate ??= translations;
        fallbackExtracted ??= extracted;
        correction = drift;
        withHistory = true; // Keep prior pages + character memory when fixing pronoun drift
        continue;
      }
    }
    finalTranslations = translations;
    finalExtracted = extracted;
    cacheableResult = attempt === 0;
    break;
  }

  finalTranslations ??= fallbackCandidate;
  finalExtracted ??= fallbackExtracted;
  if (finalTranslations) {
    const translations = finalTranslations;
    const metadata = finalExtracted;
    if (cache && cacheableResult && route === apiCacheRoute(config)) {
      cache.write({ translations, metadata: metadata && {
        speakers: metadata.speakers,
        characters: metadata.characters,
        relations: metadata.relations,
        terms: metadata.terms,
      } });
    }
    if (options.chapterMemory || (context.learnFromApi && metadata)) {
      const turnLines = keys.map(key => ({
        sp: metadata?.speakers[key]?.sp,
        to: metadata?.speakers[key]?.to,
        src: source[key] ?? '',
        tr: translations[key] ?? '',
      }));
      if (options.chapterMemory) {
        mergeChapterMemory(
          options.chapterMemory,
          { characters: metadata?.characters, relations: metadata?.relations, lines: turnLines },
          options.pageIndex ?? options.pages.length,
        );
      }
      if (context.learnFromApi && metadata && cacheableResult) {
        context.remember(evidencedMetadata(metadata, turnLines), config.apiKey);
      }
    }
    return {
      entries: entries.map((entry, index) => {
        const text = translations[bubbleId(index)] ?? '';
        return { ...entry, translation: text === entry.ja.trim() ? '' : text };
      }),
    };
  }
  const sourceNoun = sourceLang === 'ko' ? 'chữ Hàn' : sourceLang === 'zh' ? 'chữ Trung' : sourceLang === 'auto' ? 'chữ gốc' : 'chữ Nhật';
  throw new Error(`API (${config.model}) trả bản dịch thiếu câu, lặp từ, còn ${sourceNoun} hoặc lặp trang trước. Bấm Dịch tiếp để thử lại.`);
}

export interface EncodedVisionImage {
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  base64: string;
  width: number;
  height: number;
}

export class VisionUnsupportedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VisionUnsupportedError';
  }
}

function uint8ToBase64(bytes: Uint8Array): string {
  if (typeof Buffer === 'function') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** Downscale and JPEG-encode a page Blob for multimodal Vision API calls (returns null if non-raster). */
export async function encodeBlobForVision(image: Blob, maxSide = 1568): Promise<EncodedVisionImage | null> {
  if (typeof createImageBitmap !== 'function') return null;
  let bitmap: ImageBitmap | undefined;
  try {
    bitmap = await createImageBitmap(image);
    if (!bitmap.width || !bitmap.height) return null;
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    let outBlob: Blob | null = null;
    if (typeof OffscreenCanvas === 'function') {
      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(bitmap, 0, 0, width, height);
      outBlob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.86 });
    } else if (typeof document !== 'undefined') {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(bitmap, 0, 0, width, height);
      outBlob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.86));
    }
    if (!outBlob) return null;
    const bytes = new Uint8Array(await outBlob.arrayBuffer());
    if (!bytes.byteLength) return null;
    return { mimeType: 'image/jpeg', base64: uint8ToBase64(bytes), width, height };
  } catch {
    return null;
  } finally {
    bitmap?.close?.();
  }
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function parseNormalizedBoxFrom1000(raw: unknown): NormalizedBox | null {
  if (!Array.isArray(raw) || raw.length !== 4) return null;
  const nums = raw.map(Number);
  if (nums.some(n => !Number.isFinite(n))) return null;
  const scale = nums.some(n => n > 1.001) ? 1000 : 1;
  const top = clamp01(nums[0] / scale);
  const left = clamp01(nums[1] / scale);
  const bottom = clamp01(nums[2] / scale);
  const right = clamp01(nums[3] / scale);
  if (right - left < 0.015 || bottom - top < 0.012) return null;
  return asNormalizedBox({ left, top, right, bottom });
}

function insetRoomBox(source: NormalizedBox): NormalizedBox {
  const w = source.right - source.left;
  const h = source.bottom - source.top;
  const dx = Math.min(0.015, w * 0.06);
  const dy = Math.min(0.015, h * 0.05);
  return asNormalizedBox({
    left: source.left + dx,
    top: source.top + dy,
    right: Math.max(source.left + dx + 0.005, source.right - dx),
    bottom: Math.max(source.top + dy + 0.005, source.bottom - dy),
  });
}

function iouBoxes(a: NormalizedBox, b: NormalizedBox): number {
  const ix = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  const iy = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  const inter = ix * iy;
  if (!inter) return 0;
  const areaA = Math.max(1e-6, (a.right - a.left) * (a.bottom - a.top));
  const areaB = Math.max(1e-6, (b.right - b.left) * (b.bottom - b.top));
  return inter / Math.max(1e-6, areaA + areaB - inter);
}

function formatVisionContextSection(pages: readonly PageState[]): string {
  const lines: string[] = [];
  for (const page of pages.slice(-2)) {
    for (const entry of page.entries) {
      const src = entry.ja.trim();
      const tr = entry.translation.trim();
      if (src && tr) lines.push(`${src.slice(0, 48)} → ${tr.slice(0, 64)}`);
    }
  }
  const recent = lines.slice(-10);
  if (!recent.length) return '';
  return '[Recent chapter dialogue (maintain consistent names & pronouns)]\n' + recent.join('\n');
}

function cleanVisionTranslation(raw: string, language: TargetLanguage, sourceLang: SourceLanguage): string {
  const cleaned = language === 'vi'
    ? cleanJvrTranslationText(raw)
    : raw.trim().replace(/\s+/gu, ' ');
  if (!cleaned) return '';
  if (KANA_RE.test(cleaned) || HANGUL_RE.test(cleaned)) return '';
  if ((sourceLang === 'zh' || sourceLang === 'auto' || language === 'vi') && CJK_HAN_RE.test(cleaned)) {
    return '';
  }
  return cleaned;
}

async function callVisionApi(
  config: ApiKeyConfig,
  encoded: EncodedVisionImage,
  system: string,
  userPrompt: string,
): Promise<unknown> {
  if (config.provider === 'gemini') {
    const payload = JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [
        {
          role: 'user',
          parts: [
            { inlineData: { mimeType: encoded.mimeType, data: encoded.base64 } },
            { text: userPrompt },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.2,
        responseMimeType: 'application/json',
      },
    });
    return (await sendGeminiPayload(config, payload)).json;
  }

  if (config.provider === 'claude') {
    const response = await fetchApiWithRetry('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: claudeHeaders(config.apiKey),
      body: JSON.stringify({
        model: config.model,
        max_tokens: 4096,
        temperature: 0.2,
        system,
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'image',
                source: { type: 'base64', media_type: encoded.mimeType, data: encoded.base64 },
              },
              { type: 'text', text: userPrompt },
            ],
          },
        ],
      }),
    });
    if (!response.ok) throw await readApiError(response, config.model);
    const data = (await response.json()) as { content?: Array<{ type?: string; text?: string }> };
    const text = data.content?.filter(p => p.type === 'text').map(p => p.text ?? '').join('') ?? '';
    return text ? extractJsonObject(text) : null;
  }

  const imageUrl = `data:${encoded.mimeType};base64,${encoded.base64}`;
  const messages = [
    { role: 'system', content: system },
    {
      role: 'user',
      content: [
        { type: 'text', text: userPrompt },
        { type: 'image_url', image_url: { url: imageUrl } },
      ],
    },
  ];

  let omitTemperature = false;
  const responseFormats = [true, false];
  for (let i = 0; i < responseFormats.length; i++) {
    const useResponseFormat = responseFormats[i];
    const response = await fetchOpenAiChat(config, JSON.stringify({
      model: config.model,
      ...(omitTemperature ? {} : { temperature: 0.2 }),
      ...(useResponseFormat ? { response_format: { type: 'json_object' } } : {}),
      messages,
    }));
    if (response.ok) {
      const data = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> };
      const text = data.choices?.[0]?.message?.content ?? '';
      return text ? extractJsonObject(text) : null;
    }
    const bodyText = await response.text().catch(() => '');
    if (!omitTemperature && isUnsupportedTemperatureError(response.status, bodyText)) {
      omitTemperature = true;
      i--;
      continue;
    }
    const visionRejected =
      (response.status === 400 || response.status === 415 || response.status === 422) &&
      /image|vision|multimodal|media|content.*array|expected.*string/i.test(bodyText);
    if (response.status === 400 && useResponseFormat && !visionRejected) continue;
    if (visionRejected) {
      throw new VisionUnsupportedError(`Model "${config.model}" không hỗ trợ Vision (${response.status}).`);
    }
    throw formatApiError(response.status, bodyText, config.model);
  }
  return null;
}

/**
 * Translate a comic page directly using a Multimodal Vision API model.
 * Uses detected ComicTextDetector boxes (hybrid mode) when available to preserve
 * exact speech-balloon contours, and supports full-page bubble discovery for
 * borderless webtoon panels.
 */
export async function translatePageWithVisionApi(options: {
  image: Blob;
  visionImage?: EncodedVisionImage;
  detectedRegions: readonly DetectedLayoutEntry[];
  language: TargetLanguage;
  sourceLang: SourceLanguage;
  sfxMode?: SfxMode;
  instructions?: string;
  progress: ProgressCallback;
  pages: readonly PageState[];
  config: ApiKeyConfig;
  chapterMemory?: ChapterPronounMemory;
  pageIndex?: number;
  series?: string;
}): Promise<{ entries: DialogueEntry[] }> {
  const config = validateApiKeyConfig(options.config);
  if (config.sendImage === false) {
    throw new VisionUnsupportedError('Vision API cần ảnh, nhưng tùy chọn gửi ảnh đã tắt.');
  }
  await editorCore();
  const context = beginSeriesTranslation(options.instructions ?? '', options.language, options.series);
  const hasRegions = options.detectedRegions.length > 0;
  const encoded = options.visionImage
    ?? (hasRegions
      ? await encodeAnnotatedPageForVision(options.image, options.detectedRegions.map(r => r.source), 1568)
      : null)
    ?? (await encodeBlobForVision(options.image));
  if (!encoded) {
    throw new VisionUnsupportedError('Không thể mã hóa ảnh cho Vision API.');
  }

  const providerLabel = API_PROVIDERS[config.provider].label.split(' ')[0];
  options.progress(`Vision ${providerLabel} (${config.model}) đang đọc và dịch trang…`);

  const targetDesc = options.language === 'en' ? 'natural English' : 'tự nhiên bằng tiếng Việt';
  const sourceDesc = sourceLanguageLabel(options.sourceLang);
  const guide = context.guide.trim();
  const contextSection = formatVisionContextSection(options.pages);
  const memorySection = formatChapterMemoryPrompt(options.chapterMemory, context.enabled ? options.language : 'vi', options.pageIndex);
  const pronounLock = options.language === 'vi' ? summarizeJvrPronounLock(options.pages) : [];
  const chapterGlossary = extractChapterGlossary(options.pages, false, options.sourceLang);
  const sfxKeep = options.sfxMode === 'keep';

  const systemLines = [
    `You are an expert ${sourceDesc} comic reader and translator. Read text accurately directly from the comic image and translate it into ${targetDesc}.`,
    options.language === 'vi'
      ? (options.sourceLang === 'ko'
        ? 'Dịch thoại manhwa/webtoon tự nhiên, xưng hô nhất quán theo từng cặp nhân vật, KHÔNG để sót chữ Hangul hoặc đuôi -nim/-ssi thô.'
        : options.sourceLang === 'zh'
          ? 'Dịch thoại manhua tự nhiên (hiện đại hoặc Hán-Việt mượt cho cổ trang/tu tiên), KHÔNG để sót chữ Hán hay pinyin.'
          : 'Dịch tự nhiên sang tiếng Việt, nhất quán xưng hô theo từng cặp nhân vật, KHÔNG để sót chữ gốc (Kana/Hangul/Hán tự).')
      : 'Keep dialogue concise, expressive, and natural for comic speech balloons.',
    'Omit furigana/ruby annotations. If a box is decorative art, noise, or watermark with no real text, set "src":"" and "tr":"". ',
    ...(pronounLock.length ? [`[Active Pronoun Lock]\nGiữ đúng xưng hô: ${pronounLock.join(', ')}`] : []),
    ...(memorySection ? [memorySection] : []),
    ...(chapterGlossary.length ? [`[Chapter recurring terms]\n${chapterGlossary.join('\n')}`] : []),
    ...(guide ? [`[Mandatory Glossary & Pronouns]\n${guide}`] : []),
    ...(context.learnFromApi ? [seriesMetadataInstruction(options.language, true)] : []),
    ...(contextSection ? [contextSection] : []),
  ];

  let userPrompt: string;
  if (hasRegions) {
    const boxSpecs = options.detectedRegions.map((entry, idx) => {
      const id = bubbleId(idx);
      const ymin = Math.round(entry.source.top * 1000);
      const xmin = Math.round(entry.source.left * 1000);
      const ymax = Math.round(entry.source.bottom * 1000);
      const xmax = Math.round(entry.source.right * 1000);
      return `[${idx + 1}] ${id} (${entry.kind === 'free_text' ? 'sfx' : 'dialogue'}): [${ymin}, ${xmin}, ${ymax}, ${xmax}]`;
    });
    userPrompt = [
      'Each numbered red box [1], [2]... on the image corresponds 1-to-1 with B001, B002... Look closely at characters, faces, and tail directions to assign accurate speaker ("sp") and listener ("to") pronouns:',
      ...boxSpecs,
      '',
      'Read the exact original text inside each numbered region and translate it.',
      'Return ONLY valid JSON matching:',
      sfxKeep
        ? '{"relations":["A → B: tự xưng / gọi"],"B001":{"sp":"A","to":"B","src":"original text","tr":"translated text"}}'
        : '{"relations":["A → B: tự xưng / gọi"],"B001":{"sp":"A","to":"B","src":"original text","tr":"translated text"},"extra":[{"box":[ymin,xmin,ymax,xmax],"src":"original","tr":"translated"}]}',
      ...(sfxKeep
        ? ['Translate every key listed above. Do not add "extra".']
        : ['If clear borderless speech/narration text sits completely outside all numbered boxes above, include it in "extra" (at most 6 items); otherwise omit "extra".']),
    ].join('\n');
  } else {
    userPrompt = [
      `Detect all readable ${sourceDesc} speech bubbles and narration boxes in this image, transcribe the original text in "ja", and translate it in "translation".`,
      'Coordinates [ymin, xmin, ymax, xmax] MUST be integers from 0 to 1000 relative to the full image.',
      'Return ONLY valid JSON: {"relations":["A → B: xưng / gọi"],"bubbles":[{"sp":"A","to":"B","box":[ymin,xmin,ymax,xmax],"ja":"original","translation":"translated"}]}',
      'Return {"bubbles":[]} if there is no text.',
    ].join('\n');
  }

  let parsed = await callVisionApi(config, encoded, systemLines.join('\n'), userPrompt);
  if (!parsed || typeof parsed !== 'object') {
    throw new Error(`Vision API (${config.model}) không trả về JSON hợp lệ.`);
  }
  let obj = parsed as Record<string, unknown>;

  if (hasRegions) {
    const mapEntries = (sourceObj: Record<string, unknown>) => {
      const flatTr: Record<string, string> = {};
      const flatSrc: Record<string, string> = {};
      const speakers: Record<string, { sp?: string; to?: string }> = {};
      const entries = options.detectedRegions.map((entry, idx) => {
        const key = bubbleId(idx);
        const item = sourceObj[key];
        let ja = entry.ja || '';
        let tr = '';
        if (typeof item === 'string') {
          tr = item;
        } else if (item && typeof item === 'object' && !Array.isArray(item)) {
          const rec = item as Record<string, unknown>;
          if (typeof rec.src === 'string') ja = rec.src.trim();
          else if (typeof rec.ja === 'string') ja = rec.ja.trim();
          if (typeof rec.tr === 'string') tr = rec.tr;
          else if (typeof rec.translation === 'string') tr = rec.translation;
          const sp = typeof rec.sp === 'string' && rec.sp.trim() ? rec.sp.trim().slice(0, 36) : undefined;
          const to = typeof rec.to === 'string' && rec.to.trim() ? rec.to.trim().slice(0, 36) : undefined;
          if (sp || to) speakers[key] = { ...(sp ? { sp } : {}), ...(to ? { to } : {}) };
        }
        const cleanTr = cleanVisionTranslation(tr, options.language, options.sourceLang);
        const finalTr = cleanTr && cleanTr !== ja ? cleanTr : '';
        flatSrc[key] = ja;
        flatTr[key] = finalTr;
        return {
          ...entry,
          ja,
          translation: finalTr,
        };
      });
      return { entries, flatSrc, flatTr, speakers };
    };

    let mapped = mapEntries(obj);
    if (options.language === 'vi') {
      const drift = detectJvrPronounDrift(options.pages, mapped.flatTr, mapped.flatSrc, guide);
      if (drift) {
        const retryParsed = await callVisionApi(
          config,
          encoded,
          `${systemLines.join('\n')}\n[Correction]\nSửa ngay lỗi xưng hô: ${drift}`,
          userPrompt,
        ).catch(() => null);
        if (retryParsed && typeof retryParsed === 'object') {
          const retryMapped = mapEntries(retryParsed as Record<string, unknown>);
          if (!detectJvrPronounDrift(options.pages, retryMapped.flatTr, retryMapped.flatSrc, guide)) {
            obj = retryParsed as Record<string, unknown>;
            mapped = retryMapped;
          }
        }
      }
    }

    if (options.chapterMemory || context.learnFromApi) {
      const metadata = extractStructuredMemory(obj);
      const turnLines = options.detectedRegions.map((_, idx) => {
        const key = bubbleId(idx);
        return {
          sp: mapped.speakers[key]?.sp,
          to: mapped.speakers[key]?.to,
          src: mapped.flatSrc[key] ?? '',
          tr: mapped.flatTr[key] ?? '',
        };
      });
      if (options.chapterMemory) {
        mergeChapterMemory(
          options.chapterMemory,
          { characters: metadata.characters, relations: metadata.relations, lines: turnLines },
          options.pageIndex ?? options.pages.length,
        );
      }
      if (context.learnFromApi) context.remember(evidencedMetadata(metadata, turnLines), config.apiKey);
    }

    const mappedEntries: DialogueEntry[] = mapped.entries;

    if (!sfxKeep && Array.isArray(obj.extra)) {
      for (const rawExtra of obj.extra.slice(0, 6)) {
        if (!rawExtra || typeof rawExtra !== 'object') continue;
        const rec = rawExtra as Record<string, unknown>;
        const box = parseNormalizedBoxFrom1000(rec.box);
        if (!box) continue;
        if (mappedEntries.some(e => iouBoxes(e.source, box) >= 0.35)) continue;
        const srcText = typeof rec.src === 'string' ? rec.src.trim() : typeof rec.ja === 'string' ? rec.ja.trim() : '';
        const trRaw = typeof rec.tr === 'string' ? rec.tr : typeof rec.translation === 'string' ? rec.translation : '';
        const cleanTr = cleanVisionTranslation(trRaw, options.language, options.sourceLang);
        if (!cleanTr) continue;
        mappedEntries.push({
          kind: 'dialogue',
          ja: srcText,
          translation: cleanTr,
          source: box,
          room: insetRoomBox(box),
        });
      }
    }
    return { entries: mappedEntries };
  }

  const bubbles = Array.isArray(obj.bubbles) ? obj.bubbles : [];
  const entries: DialogueEntry[] = [];
  for (const rawBubble of bubbles.slice(0, 48)) {
    if (!rawBubble || typeof rawBubble !== 'object') continue;
    const rec = rawBubble as Record<string, unknown>;
    const box = parseNormalizedBoxFrom1000(rec.box);
    if (!box) continue;
    const ja = typeof rec.ja === 'string' ? rec.ja.trim() : typeof rec.src === 'string' ? rec.src.trim() : '';
    const trRaw =
      typeof rec.translation === 'string'
        ? rec.translation
        : typeof rec.tr === 'string'
          ? rec.tr
          : '';
    const cleanTr = cleanVisionTranslation(trRaw, options.language, options.sourceLang);
    if (!cleanTr && !ja) continue;
    entries.push({
      kind: 'dialogue',
      ja,
      translation: cleanTr,
      source: box,
      room: insetRoomBox(box),
    });
  }
  if (context.learnFromApi) {
    context.remember(evidencedMetadata(extractStructuredMemory(obj), entries.map(entry => ({
      src: entry.ja, tr: entry.translation,
    }))), config.apiKey);
  }
  return { entries };
}

/**
 * Run a single lightweight text-only pre-pass over OCR dialogue across multiple pages
 * so the AI establishes every recurring character and Vietnamese pronoun relation upfront.
 */
export async function analyzeChapterPronounsWithApiKey(
  pagesOcr: ReadonlyArray<{ page: number; lines: ReadonlyArray<string> }>,
  options: {
    config: ApiKeyConfig;
    sourceLang?: SourceLanguage;
    language?: TargetLanguage;
    instructions?: string;
    progress?: ProgressCallback;
    series?: string;
  },
): Promise<ChapterPronounMemory> {
  const memory = createChapterMemory();
  const nonEmpty = pagesOcr.filter(p => p.lines.some(l => l.trim()));
  if (!nonEmpty.length || options.language === 'en') return memory;

  const config = validateApiKeyConfig(options.config);
  const chunks: string[] = [];
  let charBudget = 0;
  for (const item of nonEmpty.slice(0, 24)) {
    const lineText = item.lines
      .map(l => l.trim())
      .filter(Boolean)
      .slice(0, 30)
      .join(' | ');
    if (!lineText) continue;
    const row = `P${item.page + 1}: ${lineText}`;
    if (charBudget + row.length > 14_000) break;
    chunks.push(row);
    charBudget += row.length;
  }
  if (!chunks.length) return memory;

  options.progress?.('Đang phân tích nhân vật & quan hệ xưng hô cả chương…');
  const sourceLabel = sourceLanguageLabel(options.sourceLang ?? 'ja');
  const guide = beginSeriesTranslation(options.instructions ?? '', 'vi', options.series).guide.trim();
  const system = [
    `Bạn là biên tập viên manga/manhwa/manhua (${sourceLabel} → tiếng Việt).`,
    'Đọc toàn bộ lời thoại OCR theo thứ tự trang dưới đây để xác định trước danh sách nhân vật (tên, giới tính, vai vế/đặc điểm) và bảng xưng hô tiếng Việt cố định giữa từng cặp nhân vật.',
    'Không dùng "bạn" hay "tôi" gượng gạo với người thân/bạn thân; tuân thủ tuyệt đối [Ràng buộc] nếu có.',
    'Chỉ trả về JSON hợp lệ dạng: {"characters":[{"name":"...","traits":"nam/nữ, vai vế"}],"relations":["Nhân vật A → Nhân vật B: tự xưng / gọi"]}.',
    ...(guide ? [`[Ràng buộc xưng hô & thuật ngữ]\n${guide}`] : []),
  ].join('\n');

  const userText = chunks.join('\n');
  const raw =
    config.provider === 'gemini'
      ? await callGemini(config, system, [], userText)
      : config.provider === 'claude'
        ? await callClaude(config, system, [], userText)
        : await callOpenAiCompatible(config, system, [], userText);

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return memory;
  const { characters, relations } = extractStructuredMemory(raw as Record<string, unknown>);
  mergeChapterMemory(memory, { characters, relations }, 0);
  return memory;
}
