import { postAgent } from '../translation/native-agent.js';

export const externalModels = {
  gemini: ['default', 'auto', 'pro', 'flash', 'flash-lite'],
  claude: ['default', 'sonnet', 'opus', 'haiku'],
} as const;

export type ExternalProvider = keyof typeof externalModels;
export type ConnectedProvider = 'chatgpt' | 'ollama' | 'lmstudio';
export type AgentProvider = ExternalProvider | ConnectedProvider;
export type AgentModel = { id: string; name: string };
/** `register` signs in with another ChatGPT account than the last one. */
export type ConnectOperation = 'status' | 'login' | 'register' | 'private' | 'logout' | 'models';
/** The account is the address of the ChatGPT account, also after signing out. */
export type Connection = { state: 'ready' | 'connected'; models: AgentModel[]; account: string | null };
export type AgentMessage = { role: 'user' | 'assistant'; text: string };
export type AgentPlan = { action: 'reply'; text: string } | { action: 'translate' | 'detect' | 'cleanup'; pages?: AgentPages } | { action: 'export' };
/** The pages a request names: the one on screen, all, or one by its number from 1. */
export type AgentPages = 'open' | 'all' | number;
/** One step of LilyDive. A target is the number of a control on the screen it was sent. */
export type DiveStep = { action: 'click'; target: number } | { action: 'write' | 'choose'; target: number; text: string }
  | { action: 'wait' } | { action: 'finish'; text: string };
export type AgentWindow = { usedPercent: number; resetsAt: number | null };
export type AgentLimits = { fiveHour: AgentWindow | null; weekly: AgentWindow | null };

export function isConnectedProvider(value: string): value is ConnectedProvider {
  return value === 'chatgpt' || value === 'ollama' || value === 'lmstudio';
}

export function isAgentProvider(value: string): value is AgentProvider {
  return isConnectedProvider(value) || Object.hasOwn(externalModels, value);
}

function validModelId(id: unknown): id is string {
  return typeof id === 'string' && /^[a-z0-9][a-z0-9._/:+@\-]{0,127}$/i.test(id) && !id.includes('..');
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
  if (action === 'export' && exact(plan, 'action')) return { action };
  if (action === 'translate' || action === 'detect' || action === 'cleanup') {
    if (exact(plan, 'action')) return { action };
    const { pages } = plan;
    if (exact(plan, 'action', 'pages') && (pages === 'open' || pages === 'all'
      || (typeof pages === 'number' && Number.isSafeInteger(pages) && pages > 0))) return { action, pages };
  }
  throw new Error('invalid');
}

function validateDiveStep(value: unknown): DiveStep {
  const step = record(value);
  const { action, target, text } = step;
  if (action === 'wait' && exact(step, 'action')) return { action };
  if (action === 'finish' && exact(step, 'action', 'text')) return { action, text: textValue(text, 4000) };
  if (typeof target !== 'number' || !Number.isSafeInteger(target) || target < 0) throw new Error('invalid');
  if (action === 'click' && exact(step, 'action', 'target')) return { action, target };
  if ((action === 'write' || action === 'choose') && exact(step, 'action', 'target', 'text')) {
    return { action, target, text: action === 'write' && text === '' ? '' : textValue(text, 4000) };
  }
  throw new Error('invalid');
}

/** One to three steps in the order to do them. Only the last can wait or finish. */
export function validateDiveSteps(value: unknown): DiveStep[] {
  const plan = record(value);
  if (!exact(plan, 'steps') || !Array.isArray(plan.steps) || !plan.steps.length || plan.steps.length > 3) throw new Error('invalid');
  const steps = plan.steps.map(validateDiveStep);
  if (steps.slice(0, -1).some(({ action }) => action === 'wait' || action === 'finish')) throw new Error('invalid');
  return steps;
}

export function parseAgentCommand(input: string): AgentPlan {
  const command = agentCommand(input).normalize('NFC');
  if (/^(?:dịch tất cả|translate all)$/iu.test(command)) return { action: 'translate', pages: 'all' };
  if (/^(?:quét thoại|detect dialogue)$/iu.test(command)) return { action: 'detect' };
  if (/^(?:xóa chữ|remove text)$/iu.test(command)) return { action: 'cleanup' };
  if (/^(?:xuất|export) png zip$/iu.test(command)) return { action: 'export' };
  throw new Error('command');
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

// A little longer than the app's own limits, so its answer arrives first.
const answerTimeout = (provider: AgentProvider) => provider === 'ollama' || provider === 'lmstudio' ? 310_000 : 100_000;

/** The app takes no more. What the user says while LilyDive works adds to its own 40 steps. */
const MAX_DIVE_STEPS = 40;
/** How a step tells what the user said. */
export const USER_SAYS = 'The user says: ';

/** The last steps, and before them what the user said rather than what LilyDive did. */
function lastSteps(steps: readonly string[]): string[] {
  let excess = steps.length - MAX_DIVE_STEPS;
  return steps.filter(step => excess <= 0 || step.startsWith(USER_SAYS) || !excess--).slice(-MAX_DIVE_STEPS);
}

/** Asks for the next steps towards `goal`. The model gets the listed controls, never a picture. */
export async function requestAgentSteps(provider: AgentProvider, model: string, goal: string, screen: string,
  steps: readonly string[], signal: AbortSignal): Promise<DiveStep[]> {
  if (!isAgentProvider(provider) || !validModel(provider, model)) throw new Error('invalid');
  const result = record(await postAgent('dive', signal, { provider, model, goal: agentCommand(goal), screen, steps: lastSteps(steps) }, answerTimeout(provider)));
  if (!exact(result, 'plan', 'limits')) throw new Error('invalid');
  return validateDiveSteps(result.plan);
}

export async function requestAgentChat(provider: AgentProvider, model: string, input: string,
  history: readonly AgentMessage[], signal: AbortSignal): Promise<{ plan: AgentPlan; limits: AgentLimits | null }> {
  if (!isAgentProvider(provider) || !validModel(provider, model) || history.length > 6) throw new Error('invalid');
  const messages = history.map(item => {
    const message = record(item);
    if (!exact(message, 'role', 'text') || (message.role !== 'user' && message.role !== 'assistant')) throw new Error('invalid');
    return { role: message.role, text: textValue(message.text, 4000) };
  });
  const result = record(await postAgent('chat', signal, { provider, model, command: agentCommand(input), history: messages }, answerTimeout(provider)));
  if (!exact(result, 'plan', 'limits')) throw new Error('invalid');
  const plan = validateAgentPlan(result.plan);
  let limits: AgentLimits | null = null;
  if (provider === 'claude' && result.limits !== null) {
    try { limits = validateLimits(result.limits); } catch { /* A quota-only failure must not discard a valid reply. */ }
  }
  return { plan, limits };
}

/** Ends the request the app is working on. Resolves once the app takes the next one. */
export async function requestAgentCancel(): Promise<void> {
  await postAgent('cancel', new AbortController().signal, {}, 10_000);
}

export async function requestAgentConnection(provider: ConnectedProvider, operation: ConnectOperation, signal: AbortSignal): Promise<Connection> {
  const timeouts = { status: 35_000, login: 310_000, register: 310_000, private: 310_000, logout: 35_000, models: 35_000 };
  if (!isConnectedProvider(provider) || !Object.hasOwn(timeouts, operation) || (provider !== 'chatgpt' && operation !== 'models')) throw new Error('invalid');
  const value = record(await postAgent('connect', signal, { provider, operation }, timeouts[operation]));
  const { state, models, account } = value;
  if (!exact(value, 'state', 'models', 'account') || (state !== 'ready' && state !== 'connected')
    || (account !== null && (typeof account !== 'string' || /\p{Cc}/u.test(account)))
    || !Array.isArray(models) || models.length > 200 || (state !== 'connected' && models.length)) throw new Error('invalid');
  const seen = new Set<string>();
  const catalog = models.map(value => {
    const model = record(value);
    if (!exact(model, 'id', 'name') || !validModelId(model.id) || seen.has(model.id)
      || typeof model.name !== 'string' || /\p{Cc}/u.test(model.name)) throw new Error('invalid');
    seen.add(model.id);
    return { id: model.id, name: textValue(model.name, 160) };
  });
  return { state, models: catalog, account };
}

const CHOICE_KEY = 'lilyzono.agent.choice';
/** What the Agent opens with next time. It holds no account data. */
export type AgentChoice = { provider: AgentProvider; model: string; connected: boolean };

export function readAgentChoice(): AgentChoice | null {
  try {
    const { provider, model, connected } = record(JSON.parse(globalThis.localStorage?.getItem(CHOICE_KEY) ?? 'null'));
    if (typeof provider !== 'string' || !isAgentProvider(provider) || typeof model !== 'string') return null;
    return { provider, model: model && validModel(provider, model) ? model : '', connected: connected === true && isConnectedProvider(provider) };
  } catch { return null; }
}

export function saveAgentChoice(choice: AgentChoice | null): void {
  try {
    if (choice) globalThis.localStorage?.setItem(CHOICE_KEY, JSON.stringify(choice));
    else globalThis.localStorage?.removeItem(CHOICE_KEY);
  } catch { /* The choice then lasts until the app closes. */ }
}
