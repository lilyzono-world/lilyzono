import { t } from '../i18n.js';
import { type ApiModelOption } from './api-providers.js';

/** What the app answers instead of a result. */
const CODES = ['missing', 'login', 'busy', 'timeout', 'failed', 'invalid', 'cancelled',
  'network', 'unavailable', 'limit', 'plan', 'ungranted', 'account', 'unrevoked', 'rejected'] as const;

/** The message is one of the codes. The detail is the provider's own reason, when it gave one. */
export class AgentError extends Error {
  constructor(code: string, readonly detail = '') {
    super(code);
  }
}

/** What the user can do about a request to ChatGPT that failed. */
export const chatGptProblems: Record<string, string> = {
  login: 'Chưa đăng nhập ChatGPT hoặc phiên đã hết hạn. Mở Agent → Connect rồi bấm Tiếp tục với ChatGPT.',
  network: 'Không kết nối được tới ChatGPT. Kiểm tra mạng rồi thử lại.',
  unavailable: 'ChatGPT đang quá tải. Chờ một lát rồi thử lại.',
  limit: 'Đã dùng hết hạn mức của gói ChatGPT hoặc phần dành cho Lilyzono. Xem trong cài đặt ChatGPT, mục Usage.',
  plan: 'ChatGPT chưa cho Lilyzono dùng gói của bạn. Đăng nhập lại và đồng ý quyền này. Tài khoản công ty hoặc trường học có thể bị chặn.',
  ungranted: 'Bạn đã đồng ý, nhưng OpenAI không cấp quyền cho Lilyzono và không nói lý do. Gói Free thường gặp lỗi này; các gói được hỗ trợ là Go, Plus, Pro và Business. Nếu bạn đã có gói trả tiền, hãy bấm Đăng nhập bằng cửa sổ riêng tư: lỗi này còn do phiên cũ hoặc nhiều tài khoản trong trình duyệt.',
  account: 'Đây không phải tài khoản ChatGPT đã dùng lần trước. Đăng nhập lại bằng tài khoản đó, hoặc bấm Dùng tài khoản khác.',
  rejected: 'Yêu cầu bị từ chối: {detail}',
};

export const hasNativeAgent = (): boolean => (globalThis as { __lilyzonoAgent?: boolean }).__lilyzonoAgent === true;

/** Asks the app itself, which holds the sign-ins. Studio never sees a token. */
export async function postAgent(route: 'chat' | 'dive' | 'translate' | 'connect' | 'cancel', signal: AbortSignal, body: object, timeout: number): Promise<unknown> {
  const combined = AbortSignal.any([signal, AbortSignal.timeout(timeout)]);
  let response: Response;
  let result: unknown;
  try {
    combined.throwIfAborted();
    response = await fetch(`https://lilyzono-agent.localhost/${route}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      credentials: 'omit', cache: 'no-store', redirect: 'error', signal: combined,
    });
    result = await response.json();
    combined.throwIfAborted();
  } catch (error) {
    if (signal.aborted) throw error;
    throw new AgentError(combined.aborted ? 'timeout' : 'failed');
  }
  if (result && typeof result === 'object' && 'error' in result) {
    const code = CODES.find(code => code === result.error) ?? 'failed';
    const detail = 'detail' in result && typeof result.detail === 'string' ? result.detail.slice(0, 300) : '';
    throw new AgentError(code, detail);
  }
  if (!response.ok) throw new AgentError('failed');
  return result;
}

export type ChatGptPage = {
  model: string;
  instructions: string;
  /** Earlier pages, each with the answer it got. */
  turns: readonly { input: string; output: string }[];
  text: string;
  /** A data URL. */
  image: string | null;
  /** For live lines: as little thinking as the model offers. */
  quick: boolean;
};
export type ChatGptAnswer = { text: string; usage: { input: number; output: number } | null };

/** Puts a page to the user's ChatGPT. What is given up here is stopped in the app as well, so it takes no more of the plan. */
export async function askChatGpt(page: ChatGptPage, timeout: number, signal?: AbortSignal): Promise<ChatGptAnswer> {
  const id = crypto.randomUUID();
  const limit = AbortSignal.timeout(timeout);
  const until = signal ? AbortSignal.any([signal, limit]) : limit;
  try {
    return await postAgent('translate', until, { id, ...page }, timeout + 10_000) as ChatGptAnswer;
  } catch (error) {
    if (!until.aborted) throw error;
    postAgent('cancel', new AbortController().signal, { translation: id }, 10_000).catch(() => undefined);
    throw until.reason;
  }
}

/** The app has forgotten the sign-in, so the next one asks in the browser again. */
export const endsSignIn = (error: unknown): boolean => error instanceof Error && ['login', 'plan'].includes(error.message);

/** The reason in the user's language, for the status line of Studio. */
export function chatGptError(error: unknown): unknown {
  if (!(error instanceof AgentError)) return error;
  if (endsSignIn(error)) saveChatGptModels([]);
  const { message: code, detail } = error;
  if (code === 'rejected') return new Error(`ChatGPT: ${detail}`);
  return new Error(Object.hasOwn(chatGptProblems, code) ? t(`dyn.agent.error.${code}`, chatGptProblems[code])
    : t('dyn.api.chatgptFailed', 'ChatGPT không trả lời được yêu cầu này. Hãy thử lại hoặc chọn model khác.'));
}

const MODELS_KEY = 'lilyzono.chatgpt.models';

/** The models ChatGPT last listed for the user, kept so the list is there before the app has asked again. */
export function chatGptModels(): ApiModelOption[] {
  try {
    const saved: unknown = JSON.parse(globalThis.localStorage?.getItem(MODELS_KEY) ?? '[]');
    return Array.isArray(saved)
      ? saved.filter((item): item is ApiModelOption => typeof item?.id === 'string' && typeof item.label === 'string')
      : [];
  } catch { return []; }
}

/** None once the user is signed out. */
export function saveChatGptModels(models: readonly ApiModelOption[]): void {
  try {
    if (models.length) globalThis.localStorage?.setItem(MODELS_KEY, JSON.stringify(models));
    else globalThis.localStorage?.removeItem(MODELS_KEY);
  } catch { /* They are then asked for again the next time. */ }
  document.dispatchEvent(new Event('chatgptmodelschange'));
}

/** Opens Agent and signs in there, from wherever the user asked for it. */
export function requestChatGptSignIn(): void {
  document.dispatchEvent(new Event('chatgptsignin'));
}
