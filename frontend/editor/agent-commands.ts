export const externalModels = {
  gemini: ['default', 'auto', 'pro', 'flash', 'flash-lite'],
  claude: ['default', 'sonnet', 'opus', 'haiku'],
} as const;

export type ExternalProvider = keyof typeof externalModels;
export type ConnectedProvider = 'codex' | 'ollama' | 'lmstudio';
export type AgentProvider = ExternalProvider | ConnectedProvider;
export type AgentModel = { id: string; name: string };
export type ConnectOperation = 'status' | 'install' | 'login' | 'logout' | 'models';
export type Connection = { state: 'missing' | 'ready' | 'connected'; models: AgentModel[] };
export type AgentMessage = { role: 'user' | 'assistant'; text: string };
export type AgentPlan = { action: 'reply'; text: string } | { action: 'translate' | 'detect' | 'cleanup' | 'export' };
export type AgentWindow = { usedPercent: number; resetsAt: number | null };
export type AgentLimits = { fiveHour: AgentWindow | null; weekly: AgentWindow | null };

export function isConnectedProvider(value: string): value is ConnectedProvider {
  return value === 'codex' || value === 'ollama' || value === 'lmstudio';
}

export function isAgentProvider(value: string): value is AgentProvider {
  return isConnectedProvider(value) || Object.hasOwn(externalModels, value);
}

function validModelId(id: unknown): id is string {
  return typeof id === 'string' && /^[a-z0-9][a-z0-9._/:+\-]{0,127}$/i.test(id) && !id.includes('..');
}

function validModel(provider: AgentProvider, id: string): boolean {
  return isConnectedProvider(provider) ? validModelId(id) : (externalModels[provider] as readonly string[]).includes(id);
}

function textValue(value: unknown, max: number): string {
  if (typeof value !== 'string' || !value.trim() || Array.from(value).length > max || /\p{Cc}/u.test(value.replace(/[\r\n\t]/gu, ''))) {
    throw new Error('invalid');
  }
  return value;
}

export const agentCommand = (value: string): string => textValue(value.trim(), 2000);

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid');
  return value as Record<string, unknown>;
}

function exact(value: Record<string, unknown>, ...keys: string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

export function validateAgentPlan(value: unknown): AgentPlan {
  const plan = record(value);
  const { action } = plan;
  if (action === 'reply' && exact(plan, 'action', 'text')) return { action, text: textValue(plan.text, 4000) };
  if ((action === 'translate' || action === 'detect' || action === 'cleanup' || action === 'export') && exact(plan, 'action')) return { action };
  throw new Error('invalid');
}

export function parseAgentCommand(input: string): AgentPlan {
  const command = agentCommand(input).normalize('NFC');
  if (/^(?:dịch tất cả|translate all)$/iu.test(command)) return { action: 'translate' };
  if (/^(?:quét thoại|detect dialogue)$/iu.test(command)) return { action: 'detect' };
  if (/^(?:xóa chữ|remove text)$/iu.test(command)) return { action: 'cleanup' };
  if (/^(?:xuất|export) png zip$/iu.test(command)) return { action: 'export' };
  throw new Error('command');
}

export function requireAgentLocalTranslator(mode: string): void {
  if (mode !== 'local' && mode !== 'jvr') throw new Error('translator');
}

function limitWindow(value: unknown): AgentWindow | null {
  if (value === null) return null;
  const window = record(value);
  const { usedPercent, resetsAt } = window;
  if (!exact(window, 'usedPercent', 'resetsAt') || typeof usedPercent !== 'number' || !Number.isFinite(usedPercent)
    || usedPercent < 0 || usedPercent > 100 || (resetsAt !== null && (typeof resetsAt !== 'number'
      || !Number.isSafeInteger(resetsAt) || resetsAt <= 0 || resetsAt > 253_402_300_799))) throw new Error('invalid');
  return { usedPercent, resetsAt };
}

function validateLimits(value: unknown): AgentLimits {
  const limits = record(value);
  if (!exact(limits, 'fiveHour', 'weekly')) throw new Error('invalid');
  return { fiveHour: limitWindow(limits.fiveHour), weekly: limitWindow(limits.weekly) };
}

const nativeErrors = ['missing', 'login', 'busy', 'timeout', 'failed', 'invalid'] as const;

async function postAgent(route: 'chat' | 'limits' | 'connect', signal: AbortSignal, body: object, timeout = 100_000): Promise<unknown> {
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
    throw new Error(combined.aborted ? 'timeout' : 'failed');
  }
  if (result && typeof result === 'object' && 'error' in result) {
    throw new Error(nativeErrors.find(code => code === result.error) ?? 'failed');
  }
  if (!response.ok) throw new Error('failed');
  return result;
}

export async function requestAgentChat(provider: AgentProvider, model: string, input: string,
  history: readonly AgentMessage[], signal: AbortSignal): Promise<{ plan: AgentPlan; limits: AgentLimits | null }> {
  if (!isAgentProvider(provider) || !validModel(provider, model) || history.length > 6) throw new Error('invalid');
  const messages = history.map(item => {
    const message = record(item);
    if (!exact(message, 'role', 'text') || (message.role !== 'user' && message.role !== 'assistant')) throw new Error('invalid');
    return { role: message.role, text: textValue(message.text, 4000) };
  });
  const result = record(await postAgent('chat', signal, { provider, model, command: agentCommand(input), history: messages }));
  if (!exact(result, 'plan', 'limits')) throw new Error('invalid');
  const plan = validateAgentPlan(result.plan);
  let limits: AgentLimits | null = null;
  if (provider === 'claude' && result.limits !== null) {
    try { limits = validateLimits(result.limits); } catch { /* A quota-only failure must not discard a valid reply. */ }
  }
  return { plan, limits };
}

export async function requestAgentLimits(signal: AbortSignal): Promise<AgentLimits> {
  return validateLimits(await postAgent('limits', signal, { provider: 'codex' }, 25_000));
}

export async function requestAgentConnection(provider: ConnectedProvider, operation: ConnectOperation, signal: AbortSignal): Promise<Connection> {
  const timeouts = { status: 25_000, install: 310_000, login: 190_000, logout: 25_000, models: 25_000 };
  if (!isConnectedProvider(provider) || !Object.hasOwn(timeouts, operation) || (provider !== 'codex' && operation !== 'models')) throw new Error('invalid');
  const value = record(await postAgent('connect', signal, { provider, operation }, timeouts[operation]));
  const { state, models } = value;
  if (!exact(value, 'state', 'models') || (state !== 'missing' && state !== 'ready' && state !== 'connected')
    || !Array.isArray(models) || models.length > 200 || (state !== 'connected' && models.length)) throw new Error('invalid');
  const seen = new Set<string>();
  const catalog = models.map(value => {
    const model = record(value);
    if (!exact(model, 'id', 'name') || !validModelId(model.id) || seen.has(model.id)
      || typeof model.name !== 'string' || /\p{Cc}/u.test(model.name)) throw new Error('invalid');
    seen.add(model.id);
    return { id: model.id, name: textValue(model.name, 160) };
  });
  return { state, models: catalog };
}
