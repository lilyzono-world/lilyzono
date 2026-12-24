import { pictureBlob } from '../core/picture-blob.js';
import {
  type ApiKeyConfig,
  type ApiKeyProvider,
  type DetectedLayoutEntry,
  type DialogueEntry,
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
  defaultApiTimeoutSeconds,
  isLocalApiBaseUrl,
  isOpenAiReasoningModel,
  isVisionCapableApiConfig,
  mergeApiModelOptions,
  migrateRetiredApiModel,
  modelRequestFields,
  parseApiKeyProvider,
  validateApiBaseUrl,
  validateApiKeyConfig,
} from './api-providers.js';
import { AgentError, askChatGpt, chatGptError, saveChatGptModels } from '../agent/native-agent.js';
import { bubbleId, checkPageReply, pageContext } from './page-lines.js';
import {
  detectJvrJaPronounCues,
  detectJvrPronounDrift,
  lookupJvrSfxHints,
  summarizeJvrPronounLock,
} from './jvr-manga.js';
import {
  type ChapterPronounMemory,
  encodeAnnotatedPageForVision,
  extractStructuredApiLines,
  mergeChapterMemory,
  type StructuredMemoryUpdate,
} from './pronoun-memory.js';
import { editorCore, pageJson, requireEditorCore } from '../core/wasm.js';
import { t, tf } from '../i18n.js';
import { TranslationJsonOp } from '../types/wasm-translation.js';

export function extractJsonObject(raw: string): unknown {
  return pageJson(requireEditorCore(), TranslationJsonOp.API_EXTRACT_JSON, { raw }).value;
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
type CompanionOptions = {
  onUsage?: (usage: { input: number; output: number }) => void;
  context?: string[];
};
/** The chosen API with what cancels a request to it. */
type ApiRequest = ApiKeyConfig & { signal?: AbortSignal; companion?: CompanionOptions };

function reportUsage(config: ApiRequest, input?: number, output?: number, thoughts = 0): void {
  if (!config.companion?.onUsage || input === undefined || output === undefined) return;
  if (![input, output, thoughts, output + thoughts].every(n => Number.isSafeInteger(n) && n >= 0)) return;
  config.companion.onUsage({ input, output: output + thoughts });
}

/** The least thinking each model takes, from Google's table of levels on 2026-12-22. Gemini 3.8 Flash and Gemini 4 start at low. */
function geminiThinking(model: string) {
  if (/^gemini-2\.5-flash\b/i.test(model)) return { thinkingBudget: 0 };
  if (/^gemini-2\.5-pro\b/i.test(model)) return { thinkingBudget: 128 };
  if (/^gemini-3(?:\.[0-7])?-flash\b/i.test(model)) return { thinkingLevel: 'MINIMAL' };
  if (/^gemini-(?:3(?:\.\d+)?-(?:flash|pro)|4-)/i.test(model)) return { thinkingLevel: 'LOW' };
  return undefined;
}

function companionReasoning({ provider, model }: ApiRequest) {
  if (provider === 'openrouter') return { reasoning: { effort: 'none' } };
  if (provider === 'openai' && !/-pro\b|-chat\b/i.test(model)) {
    if (/^gpt-5\.[1-9]\d*\b/i.test(model)) return { reasoning_effort: 'none' };
    if (/^gpt-5\b/i.test(model)) return { reasoning_effort: 'minimal' };
    if (/^o[134]\b/i.test(model)) return { reasoning_effort: 'low' };
  }
  // Never assume an arbitrary OpenAI-compatible server accepts reasoning controls.
  return {};
}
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
  const suggested = rawSuggested || migrateRetiredApiModel('gemini', currentModel);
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

function translationTimeout(config: ApiKeyConfig): number {
  return 1000 * (config.timeoutSeconds ?? defaultApiTimeoutSeconds(config.provider, config.baseUrl));
}

// Include reading the response body: a server can send headers long before it finishes generating.
async function waitForTranslation<T>(config: ApiKeyConfig, progress: ProgressCallback, run: () => Promise<T>): Promise<T> {
  const start = Date.now();
  const timer = setInterval(() => progress(`API ${Math.floor((Date.now() - start) / 1000)}s`), 1000);
  try {
    return await run();
  } catch (error) {
    if ((error as Error | null)?.name !== 'TimeoutError') throw error;
    throw new Error(tf('dyn.api.timeout',
      'AI chưa trả lời sau {seconds} giây. Hãy tăng thời gian chờ dịch trong cấu hình API rồi thử lại trang này.',
      { seconds: translationTimeout(config) / 1000 }));
  } finally {
    clearInterval(timer);
  }
}

/** Send an API request with bounded retries and Retry-After handling for transient failures. */
async function fetchApiWithRetry(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  maxRetries = 2,
): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const timeout = AbortSignal.timeout(timeoutMs);
    const response = await fetch(url, {
      ...init,
      credentials: 'omit',
      signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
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
async function postGemini(endpoint: GeminiEndpoint, model: string, { apiKey, signal }: ApiRequest, payload: string, timeoutMs: number): Promise<Response> {
  return fetchApiWithRetry(geminiUrl(endpoint, model), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: payload,
    signal,
  }, timeoutMs);
}

async function parseGeminiResponse(response: Response, config: ApiRequest, probe: boolean): Promise<unknown> {
  let data: unknown;
  try {
    data = await response.json();
  } catch (error) {
    if ((error as Error)?.name !== 'SyntaxError') throw error;
    throw invalidGeminiReply();
  }
  const usage = (data as { usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number } } | null)?.usageMetadata;
  reportUsage(config, usage?.promptTokenCount, usage?.candidatesTokenCount, usage?.thoughtsTokenCount);
  const reply = pageJson(requireEditorCore(), TranslationJsonOp.API_GEMINI_REPLY, { response: data, probe });
  if ('value' in reply) return reply.value;
  // The live caller asks once more for the lines it is missing.
  if (config.companion && reply.error !== 'stopped') return null;
  if (reply.error === 'empty') {
    throw new Error(t('dyn.api.geminiEmpty', 'Gemini không trả về câu trả lời. Hãy thử lại hoặc chọn model khác.'));
  }
  if (reply.error === 'stopped') {
    if (reply.reason === 'MAX_TOKENS') {
      throw new Error(t('dyn.api.geminiLimit', 'Gemini đã đạt giới hạn đầu ra (MAX_TOKENS). Hãy dịch ít chữ hơn mỗi lần hoặc chọn model khác.'));
    }
    throw new Error(tf('dyn.api.geminiStopped', 'Gemini đã dừng tạo câu trả lời ({reason}). Hãy kiểm tra nội dung hoặc chọn model khác.', { reason: reply.reason }));
  }
  throw invalidGeminiReply();
}

function invalidGeminiReply(): Error {
  return new Error(t('dyn.api.geminiInvalid', 'Gemini không trả về bản dịch đúng định dạng JSON. Hãy thử lại hoặc chọn model khác.'));
}

/** Execute a Gemini generateContent call with AQ endpoint routing and deprecated-model fallback. */
async function sendGeminiPayload(
  config: ApiRequest,
  payload: string | ((model: string) => string),
  probe = false,
): Promise<{ model: string; json: unknown }> {
  const timeoutMs = translationTimeout(config);
  const modelCacheKey = `${config.apiKey}\0${config.model}`;
  const { model: activeModel, endpoint } = geminiRoute(config);

  const body = (model: string) => typeof payload === 'string' ? payload : payload(model);
  const response = await postGemini(endpoint, activeModel, config, body(activeModel), timeoutMs);
  if (response.ok) {
    geminiEndpointCache.set(config.apiKey, endpoint);
    return { model: activeModel, json: await parseGeminiResponse(response, config, probe) };
  }

  const bodyText = await response.text().catch(() => '');
  if (response.status === 404) {
    const replacement = deprecatedGeminiReplacement(bodyText, activeModel);
    if (replacement) {
      const retryRes = await postGemini(endpoint, replacement, config, body(replacement), timeoutMs);
      if (retryRes.ok) {
        geminiModelCache.set(modelCacheKey, replacement);
        geminiEndpointCache.set(config.apiKey, endpoint);
        return { model: replacement, json: await parseGeminiResponse(retryRes, config, probe) };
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
    const vertexRes = await postGemini('vertex', activeModel, config, body(activeModel), timeoutMs);
    if (vertexRes.ok) {
      geminiEndpointCache.set(config.apiKey, 'vertex');
      return { model: activeModel, json: await parseGeminiResponse(vertexRes, config, probe) };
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
  config: ApiRequest,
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
  const payload = (model: string) => JSON.stringify({
    systemInstruction: { parts: [{ text: system }] },
    contents,
    generationConfig: {
      temperature: 0.2,
      thinkingConfig: config.companion ? geminiThinking(model) : undefined,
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

async function fetchOpenAiChat(config: ApiRequest, body: string, ping = false): Promise<Response> {
  const endpoint = openAiEndpointFromConfig(config);
  const init = { method: 'POST', headers: openAiHeaders(config), body, signal: config.signal };
  try {
    return ping ? await fetchApiWithRetry(endpoint, init, 20_000, 0) : await fetchApiWithRetry(endpoint, init, translationTimeout(config));
  } catch (error) {
    if (config.provider !== 'custom' || config.signal?.aborted || (!ping && (error as Error | null)?.name === 'TimeoutError')) throw error;
    throw customConnectionError(error, 'chat/completions');
  }
}

/** Claude Sonnet 5, Opus 4.7, Haiku 5.5 and later reject a temperature, and their thinking counts in `max_tokens`. */
async function postClaude(config: ApiRequest, system: string, messages: unknown[]): Promise<unknown> {
  const response = await fetchApiWithRetry('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: claudeHeaders(config.apiKey),
    body: JSON.stringify({
      model: config.model,
      max_tokens: 16_000,
      ...modelRequestFields('claude', config.model),
      system,
      messages,
    }),
    signal: config.signal,
  }, translationTimeout(config));
  if (!response.ok) throw await readApiError(response, config.model);
  const data = (await response.json()) as { usage?: { input_tokens?: number; output_tokens?: number } } | null;
  reportUsage(config, data?.usage?.input_tokens, data?.usage?.output_tokens);
  const reply = pageJson(requireEditorCore(), TranslationJsonOp.API_CLAUDE_REPLY, { response: data });
  if ('value' in reply) return reply.value;
  if (reply.reason === 'refusal') {
    throw new Error(t('dyn.api.claudeRefused', 'Claude từ chối dịch trang này. Hãy chọn model khác hoặc nhà cung cấp khác cho trang này.'));
  }
  throw new Error(tf('dyn.api.claudeStopped', 'Claude dừng trước khi dịch xong ({reason}). Hãy dịch ít chữ hơn mỗi lần hoặc chọn model khác.', { reason: reply.reason }));
}

async function callClaude(
  config: ApiRequest,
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
  return postClaude(config, system, messages);
}

/** Sent by the app with the user's sign-in. There is nothing to retry here: the app has done so. */
async function callChatGpt(
  config: ApiRequest,
  system: string,
  turns: Turn[],
  userText: string,
  image?: EncodedVisionImage | null,
  needsImage = false,
): Promise<unknown> {
  const ask = (picture?: EncodedVisionImage | null) => askChatGpt({
    model: config.model,
    instructions: system,
    // The core's turns also hold the lines by key, and the app refuses a field it does not know.
    turns: turns.map(({ input, output }) => ({ input, output })),
    text: userText,
    image: picture ? `data:${picture.mimeType};base64,${picture.base64}` : null,
    quick: Boolean(config.companion),
  }, translationTimeout(config), config.signal);
  try {
    const { text, usage } = await ask(image).catch((error: unknown) => {
      const refused = image && error instanceof AgentError && error.message === 'rejected' && /image|vision|multimodal/i.test(error.detail);
      if (!refused) throw error;
      if (needsImage) throw new VisionUnsupportedError(`Model "${config.model}" không hỗ trợ Vision.`);
      return ask();
    });
    reportUsage(config, usage?.input, usage?.output);
    return extractJsonObject(text);
  } catch (error) {
    throw chatGptError(error);
  }
}

const translatorOf = ({ provider }: ApiKeyConfig) => provider === 'chatgpt' ? callChatGpt
  : provider === 'gemini' ? callGemini : provider === 'claude' ? callClaude : callOpenAiCompatible;

async function callOpenAiCompatible(
  config: ApiRequest,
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

  let omitTemperature = isOpenAiReasoningModel(config.model);
  for (let i = 0; i < attemptModes.length; i++) {
    const { useResponseFormat, withImg } = attemptModes[i];
    const response = await fetchOpenAiChat(config, JSON.stringify({
      model: config.model,
      ...(omitTemperature ? {} : { temperature: 0.2 }),
      // What a listed model is known to accept wins over the general rule for live lines.
      ...(config.companion ? companionReasoning(config) : {}),
      ...modelRequestFields(config.provider, config.model),
      ...(useResponseFormat ? { response_format: { type: 'json_object' } } : {}),
      messages: buildMessages(withImg),
    }));
    if (response.ok) {
      const data = (await response.json()) as {
        usage?: { prompt_tokens?: number; completion_tokens?: number };
        choices?: Array<{ message?: { content?: string } }>;
      };
      reportUsage(config, data.usage?.prompt_tokens, data.usage?.completion_tokens);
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
      if (!id || EXCLUDED_GEMINI_MODEL_RE.test(id)) continue;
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
      max_tokens: 64,
      ...modelRequestFields('claude', config.model),
      messages: [{ role: 'user', content: 'Reply OK' }],
    }),
  });
  if (!response.ok) throw await readApiError(response, config.model);
}

async function pingOpenAiCompatible(config: ApiKeyConfig): Promise<void> {
  const reasoning = isOpenAiReasoningModel(config.model);
  let tokenField: 'max_tokens' | 'max_completion_tokens' = reasoning ? 'max_completion_tokens' : 'max_tokens';
  let withTemp = !reasoning;
  for (let step = 0; step < 4; step++) {
    const tokens = tokenField === 'max_completion_tokens' ? 64 : 16;
    const response = await fetchOpenAiChat(config, JSON.stringify({
      model: config.model,
      ...(withTemp ? { temperature: 0 } : {}),
      ...modelRequestFields(config.provider, config.model),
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

/** The list needs a sign-in that works, and unlike an answer it takes nothing from the plan. */
async function testChatGptConnection(requested: string): Promise<ApiConnectionResult> {
  try {
    const { requestAgentConnection } = await import('../agent/agent-commands.js');
    const connection = await requestAgentConnection('chatgpt', 'models', new AbortController().signal);
    const models = connection.models.map(({ id, name }) => ({ id, label: name }));
    if (!models.length) throw new AgentError('login');
    saveChatGptModels(models);
    return { ok: true, model: models.some(model => model.id === requested) ? requested : models[0].id, models };
  } catch (error) {
    return { ok: false, error: (chatGptError(error) as Error).message, models: [] };
  }
}

/** Verify the API key, discover available provider models, and return a merged selectable list. */
export async function testApiKeyConnection(rawConfig: ApiKeyConfig): Promise<ApiConnectionResult> {
  if (rawConfig.provider === 'chatgpt') return testChatGptConnection(rawConfig.model.trim());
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
    requestedModel = migrateRetiredApiModel(provider, rawConfig.model.trim());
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
    await editorCore();
    if (provider === 'gemini') {
      const config = validateApiKeyConfig({ ...targetConfig, timeoutSeconds: rawConfig.timeoutSeconds });
      const result = await sendGeminiPayload(config, JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: 'Translate こんにちは into English. Return only a JSON object with the translation as the string value of B001.' }] }],
        generationConfig: { temperature: 0.2, responseMimeType: 'application/json' },
      }), true);
      return { ok: true, model: result.model, models };
    }
    if (provider === 'claude') {
      await pingClaude(targetConfig);
    } else {
      await pingOpenAiCompatible(targetConfig);
    }
    return { ok: true, model: targetModel, models };
  } catch (error) {
    if (provider === 'gemini' && (error as Error)?.name === 'TimeoutError') {
      const seconds = rawConfig.timeoutSeconds ?? defaultApiTimeoutSeconds(provider);
      return { ok: false, models, error: tf('dyn.api.geminiCheckTimeout',
        'Gemini chưa trả lời kiểm tra sau {seconds} giây. Hãy tăng thời gian chờ dịch hoặc chọn model khác.', { seconds }) };
    }
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      models,
    };
  }
}

function companionError(): Error {
  return new Error(t('window.error', 'Không thể xử lý vùng này. Hãy thử lại hoặc chọn trình dịch khác trong Studio.'));
}

async function translateCompanion(
  entries: DetectedLayoutEntry[],
  config: ApiRequest,
  options: Parameters<typeof translateWithApiKey>[1],
  sourceLang: SourceLanguage,
): Promise<{ entries: DialogueEntry[] }> {
  const core = requireEditorCore();
  const { source } = pageContext(entries, [], sourceLang);
  const translations: Record<string, string> = {};
  const translate = translatorOf(config);
  for (let attempt = 0; attempt < 2 && Object.keys(source).length; attempt++) {
    config.signal?.throwIfAborted();
    const promptRequest = {
      sourceLang, language: options.language, guide: options.instructions ?? '',
      companionContext: config.companion?.context ?? [],
      keys: Object.keys(source), sourceJson: JSON.stringify(source), entriesCount: entries.length,
      panels: '', sfxKeys: [], sfxHints: [], pronounLock: [], jaCues: [], chapterGlossary: [],
      memoryPrompt: '', hasAnnotatedImage: false, correction: '',
    };
    const { system, userPayload } = pageJson(core, TranslationJsonOp.API_BUILD_TRANSLATE_PROMPT, promptRequest);
    const raw = await waitForTranslation(config, options.progress, async () => {
      try {
        return await translate(config, system, [], userPayload);
      } catch (error) {
        // A provider error can echo credentials or OCR text. Never forward its body to the overlay.
        if (config.signal?.aborted || (error as Error | null)?.name === 'TimeoutError') throw error;
        throw companionError();
      }
    });
    const replyRequest = {
      source, sourceLang, reply: JSON.stringify(raw ?? null),
      strict: options.language === 'vi', repair: false, companion: true,
    };
    const { lines } = pageJson(core, TranslationJsonOp.PAGE_REPLY, replyRequest);
    // Rust returns only valid requested keys. Never renumber or overwrite a successful line.
    for (const [key, text] of Object.entries(lines ?? {})) {
      translations[key] = text;
      delete source[key];
    }
  }
  if (Object.keys(source).length) throw companionError();
  return { entries: entries.map((entry, i) => ({ ...entry, translation: translations[bubbleId(i)] ?? '' })) };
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
    /** Sent along to a model that can read pictures. Left out, only text is sent. */
    image?: Blob;
    chapterMemory?: ChapterPronounMemory;
    pageIndex?: number;
    signal?: AbortSignal;
    /** Live text only: no Studio history, memory updates or images. */
    companion?: CompanionOptions;
  },
): Promise<{ entries: DialogueEntry[] }> {
  const config: ApiRequest = {
    ...validateApiKeyConfig(options.config), signal: options.signal, companion: options.companion,
  };
  // Bound local OCR requests by dialogue count. Never split a Vision discovery image:
  // every request would rediscover the same page and could duplicate unlabelled regions.
  const batchSize = 16;
  if (config.provider === 'custom' && isLocalApiBaseUrl(config.baseUrl) && entries.length > batchSize) {
    const chapterMemory = !options.companion && options.chapterMemory ? { ...options.chapterMemory } : undefined;
    const translated: DialogueEntry[] = [];
    for (let i = 0; i < entries.length; i += batchSize) {
      const batch = await translateWithApiKey(entries.slice(i, i + batchSize), { ...options, chapterMemory });
      translated.push(...batch.entries);
    }
    // mergeChapterMemory replaces arrays. Publish them only after all requests succeeded.
    if (options.chapterMemory && chapterMemory) Object.assign(options.chapterMemory, chapterMemory);
    return { entries: translated };
  }
  const sourceLang: SourceLanguage = options.sourceLang ?? 'ja';
  await editorCore();
  if (options.companion) return translateCompanion(entries, config, options, sourceLang);
  const context = pageContext(entries, options.pages, sourceLang);
  const { source, sfxKeys, panels, chapterGlossary, turns } = context;
  const keys = Object.keys(source);
  if (!keys.length) return { entries: entries.map(entry => ({ ...entry, translation: '' })) };

  const guide = (options.instructions ?? '').trim();
  const vi = options.language === 'vi';
  const isJa = sourceLang === 'ja';
  const memoryPrompt = vi
    ? pageJson(requireEditorCore(), TranslationJsonOp.PRONOUN_FORMAT_PROMPT, {
        memory: options.chapterMemory,
        language: 'vi',
        ...(options.pageIndex !== undefined ? { pageIndex: options.pageIndex } : {}),
      }).prompt
    : '';
  const annotatedImage =
    options.image && isVisionCapableApiConfig(config)
      ? await encodeAnnotatedPageForVision(
          options.image,
          entries.map(e => e.source),
          1024,
        )
      : null;

  const sfxHints = vi && isJa ? lookupJvrSfxHints(source, sfxKeys) : [];
  const pronounLock = vi ? summarizeJvrPronounLock(options.pages) : [];
  const jaCues = vi && isJa ? detectJvrJaPronounCues(source) : [];
  const sourceJson = JSON.stringify(source);
  const promptReq = {
    sourceLang,
    language: options.language,
    panels,
    sfxKeys,
    sfxHints,
    pronounLock,
    jaCues,
    chapterGlossary,
    guide,
    memoryPrompt,
    entriesCount: entries.length,
    keys,
    sourceJson,
    hasAnnotatedImage: Boolean(annotatedImage),
    correction: '',
  };
  const initialPrompt = pageJson(requireEditorCore(), TranslationJsonOp.API_BUILD_TRANSLATE_PROMPT, promptReq);
  const providerLabel = API_PROVIDERS[config.provider].label.split(' ')[0];
  let correction = '';
  let withHistory = true;
  let fallbackCandidate: Record<string, string> | undefined;
  let fallbackExtracted: ReturnType<typeof extractStructuredApiLines> = null;
  let finalTranslations: Record<string, string> | undefined;
  let finalExtracted: ReturnType<typeof extractStructuredApiLines> = null;

  for (let attempt = 0; !finalTranslations && attempt < 2; attempt++) {
    options.progress(attempt === 0
      ? `API ${providerLabel} (${config.model}) đang dịch…`
      : `API ${providerLabel} (${config.model}) đang chỉnh lại xưng hô / câu thoại…`);
    const system = correction
      ? pageJson(requireEditorCore(), TranslationJsonOp.API_BUILD_TRANSLATE_PROMPT, {
          ...promptReq,
          correction,
        }).system
      : initialPrompt.system;
    const activeTurns = withHistory ? turns : [];
    const activeImage = attempt === 0 ? annotatedImage : withHistory ? annotatedImage : null;
    const translate = translatorOf(config);
    const raw = await waitForTranslation(config, options.progress, () =>
      translate(config, system, activeTurns, initialPrompt.userPayload, activeImage));
    const extracted = extractStructuredApiLines(raw);
    const { lines: translations, repaired, repeatsPrevious } = checkPageReply(
      JSON.stringify(extracted?.flatLines ?? raw ?? null),
      context,
      { sourceLang, strict: vi, repair: vi && isJa },
    );
    if (!translations) {
      if (repaired && !detectJvrPronounDrift(options.pages, repaired, source, guide)) {
        fallbackCandidate ??= repaired;
        fallbackExtracted ??= extracted;
      }
      withHistory = false;
      continue;
    }
    if (repeatsPrevious) {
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
    break;
  }

  finalTranslations ??= fallbackCandidate;
  finalExtracted ??= fallbackExtracted;
  if (finalTranslations) {
    const translations = finalTranslations;
    const metadata = finalExtracted;
    if (options.chapterMemory) {
      const turnLines = keys.map(key => ({
        sp: metadata?.speakers[key]?.sp,
        to: metadata?.speakers[key]?.to,
        src: source[key] ?? '',
        tr: translations[key] ?? '',
      }));
      mergeChapterMemory(
        options.chapterMemory,
        { characters: metadata?.characters, relations: metadata?.relations, lines: turnLines },
        options.pageIndex ?? options.pages.length,
      );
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

interface EncodedVisionImage {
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
      outBlob = await pictureBlob(canvas, 'image/jpeg', 0.86);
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

async function callVisionApi(
  config: ApiKeyConfig,
  encoded: EncodedVisionImage,
  system: string,
  userPrompt: string,
): Promise<unknown> {
  if (config.provider === 'chatgpt') return callChatGpt(config, system, [], userPrompt, encoded, true);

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
    return postClaude(config, system, [{
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: encoded.mimeType, data: encoded.base64 } },
        { type: 'text', text: userPrompt },
      ],
    }]);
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

  let omitTemperature = isOpenAiReasoningModel(config.model);
  const responseFormats = [true, false];
  for (let i = 0; i < responseFormats.length; i++) {
    const useResponseFormat = responseFormats[i];
    const response = await fetchOpenAiChat(config, JSON.stringify({
      model: config.model,
      ...(omitTemperature ? {} : { temperature: 0.2 }),
      ...modelRequestFields(config.provider, config.model),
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
}): Promise<{ entries: DialogueEntry[] }> {
  const config = validateApiKeyConfig(options.config);
  await editorCore();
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

  const guide = (options.instructions ?? '').trim();
  const sfxKeep = options.sfxMode === 'keep';
  const { system: visionSystem, userPrompt } = pageJson(
    requireEditorCore(),
    TranslationJsonOp.API_BUILD_VISION_PROMPTS,
    {
      language: options.language,
      sourceLang: options.sourceLang,
      sfxMode: options.sfxMode,
      guide,
      pages: options.pages,
      chapterMemory: options.chapterMemory,
      ...(options.pageIndex !== undefined ? { pageIndex: options.pageIndex } : {}),
      detectedRegions: options.detectedRegions,
    },
  );

  const request = (system: string) => waitForTranslation(config, options.progress, () =>
    callVisionApi(config, encoded, system, userPrompt));
  const parsed = await request(visionSystem);
  if (!parsed || typeof parsed !== 'object') {
    throw new Error(`Vision API (${config.model}) không trả về JSON hợp lệ.`);
  }
  let obj = parsed as Record<string, unknown>;

  if (hasRegions) {
    const mapRegions = (sourceObj: Record<string, unknown>) =>
      pageJson(requireEditorCore(), TranslationJsonOp.API_NORMALIZE_VISION, {
        kind: 'regions',
        obj: sourceObj,
        detectedRegions: options.detectedRegions,
        language: options.language,
        sourceLang: options.sourceLang,
        sfxKeep,
        guide,
        pages: options.pages,
      });

    let mapped = mapRegions(obj);
    if (options.language === 'vi' && mapped.drift) {
      const retryParsed = await request(`${visionSystem}\n[Correction]\nSửa ngay lỗi xưng hô: ${mapped.drift}`)
        .catch(() => null);
      if (retryParsed && typeof retryParsed === 'object') {
        const retryMapped = mapRegions(retryParsed as Record<string, unknown>);
        if (!retryMapped.drift) {
          obj = retryParsed as Record<string, unknown>;
          mapped = retryMapped;
        }
      }
    }

    const mappedEntries: DialogueEntry[] = options.detectedRegions.map((entry, idx) => ({
      ...entry,
      ja: (mapped.entries[idx]?.ja as string | undefined) ?? '',
      translation: (mapped.entries[idx]?.translation as string | undefined) ?? '',
    }));

    if (options.chapterMemory) {
      const metadata = (mapped.metadata ?? { characters: [], relations: [], terms: [] }) as StructuredMemoryUpdate;
      const speakers = mapped.speakers ?? {};
      const flatSrc = mapped.flatSrc ?? {};
      const flatTr = mapped.flatTr ?? {};
      const turnLines = options.detectedRegions.map((_, idx) => {
        const key = bubbleId(idx);
        return {
          sp: speakers[key]?.sp,
          to: speakers[key]?.to,
          src: flatSrc[key] ?? '',
          tr: flatTr[key] ?? '',
        };
      });
      mergeChapterMemory(
        options.chapterMemory,
        { characters: metadata.characters, relations: metadata.relations, lines: turnLines },
        options.pageIndex ?? options.pages.length,
      );
    }

    for (const extra of mapped.extras ?? []) {
      mappedEntries.push(extra as unknown as DialogueEntry);
    }
    return { entries: mappedEntries };
  }

  const entries = pageJson(requireEditorCore(), TranslationJsonOp.API_NORMALIZE_VISION, {
    kind: 'discovery',
    obj,
    language: options.language,
    sourceLang: options.sourceLang,
  }).entries as unknown as DialogueEntry[];
  return { entries };
}
