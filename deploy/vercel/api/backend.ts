import { setTimeout as delay } from 'node:timers/promises';
import { Sandbox } from '@vercel/sandbox';

const WEB_ORIGIN = 'https://lilyzono.pages.dev';
const SANDBOX_NAME = 'lilyzono-cloud';
const START_SCRIPT = '/vercel/sandbox/start-lilyzono.sh';
const PUBLIC_SANDBOX = process.env.LILYZONO_SANDBOX_URL;
const HEALTH_TTL_MS = 5_000;
const RETRY_AFTER_SECONDS = 15;

interface HealthPayload {
  ok?: boolean;
  editor_only?: boolean;
  api_base?: string;
  [key: string]: unknown;
}

interface BackendCacheEntry {
  health: HealthPayload | null;
  expiresAt: number;
}

let backendRequest: Promise<BackendCacheEntry> | undefined;
let lastResult: BackendCacheEntry | undefined;

async function readHealth(apiBase: string): Promise<HealthPayload | null> {
  try {
    const response = await fetch(`${apiBase}/api/health`, { signal: AbortSignal.timeout(2_000) });
    const health = response.ok ? ((await response.json()) as HealthPayload | null) : null;
    return health?.ok && health.editor_only ? health : null;
  } catch {
    return null;
  }
}

async function getSandbox(request: VercelRequest) {
  const token = request.headers['x-vercel-oidc-token'];
  const teamId = process.env.LILYZONO_VERCEL_TEAM_ID;
  const projectId = process.env.LILYZONO_VERCEL_PROJECT_ID;
  const credentials = typeof token === 'string' && teamId && projectId ? { token, teamId, projectId } : {};
  return Sandbox.get({ name: SANDBOX_NAME, resume: true, ...credentials });
}

export default async function handler(request: VercelRequest, response: VercelResponse): Promise<void> {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Vary', 'Origin');
  if (request.headers.origin !== WEB_ORIGIN) {
    return response.status(403).json({ detail: 'Địa chỉ truy cập không hợp lệ.' });
  }

  response.setHeader('Access-Control-Allow-Origin', WEB_ORIGIN);
  response.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  if (request.method === 'OPTIONS') return response.status(204).end();
  if (request.method !== 'POST') {
    response.setHeader('Allow', 'POST, OPTIONS');
    return response.status(405).json({ detail: 'Phương thức không được hỗ trợ.' });
  }

  const { health, expiresAt } = await getBackend(request);
  if (health) return response.status(200).json(health);
  response.setHeader('Retry-After', String(Math.max(1, Math.ceil((expiresAt - Date.now()) / 1000))));
  return response.status(503).json({ detail: 'Máy chủ miễn phí đang khởi động hoặc đã hết hạn mức. Vui lòng thử lại sau.' });
}

function getBackend(request: VercelRequest): Promise<BackendCacheEntry> {
  if (lastResult && lastResult.expiresAt > Date.now()) return Promise.resolve(lastResult);
  backendRequest ??= resolveBackend(request)
    .then(health => {
      const ttl = health ? HEALTH_TTL_MS : RETRY_AFTER_SECONDS * 1000;
      lastResult = { health, expiresAt: Date.now() + ttl };
      return lastResult;
    })
    .finally(() => {
      backendRequest = undefined;
    });
  return backendRequest;
}

async function resolveBackend(request: VercelRequest): Promise<HealthPayload | null> {
  if (PUBLIC_SANDBOX) {
    const health = await readHealth(PUBLIC_SANDBOX);
    if (health) return { ...health, api_base: PUBLIC_SANDBOX };
  }

  try {
    const sandbox = await getSandbox(request);
    const apiBase = sandbox.domain(8000);
    if (PUBLIC_SANDBOX && apiBase !== PUBLIC_SANDBOX) throw new Error('Sandbox domain differs from configured domain');
    let health = await readHealth(apiBase);
    if (!health) {
      await sandbox.runCommand({ cmd: 'bash', args: [START_SCRIPT], detached: true });
      const deadline = Date.now() + 20_000;
      while (Date.now() < deadline && !health) {
        await delay(750);
        health = await readHealth(apiBase);
      }
    }
    if (health) return { ...health, api_base: apiBase };
  } catch (error) {
    const err = error as {
      name?: string;
      status?: unknown;
      statusCode?: unknown;
      response?: { status?: unknown };
      cause?: { status?: unknown };
      message?: unknown;
    } | null;
    const status = err?.status ?? err?.statusCode ?? err?.response?.status ?? err?.cause?.status;
    const message = String(err?.message ?? '').split('\n', 1)[0].replace(/[\w.-]{32,}/g, '[redacted]');
    console.error('Lilyzono backend startup failed:', err?.name, status ?? '', message);
  }

  return null;
}
