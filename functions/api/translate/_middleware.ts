// Keep translation out of _routes.json until a Managed widget is configured.
// The client must send a fresh token with action 'translate' for each POST.
function reject(status: number): Response {
  const detail = status === 503
    ? 'Chưa thể xác minh yêu cầu dịch. Vui lòng thử lại sau.'
    : 'Vui lòng xác minh lại trước khi dịch.';
  return Response.json({ detail }, { status, headers: { 'Cache-Control': 'no-store' } });
}

export async function onRequest(context: PagesContext): Promise<Response> {
  const { request, env } = context;
  if (request.method !== 'POST') return context.next();
  const url = new URL(request.url);
  if (request.headers.get('origin') !== url.origin) return reject(403);
  const secret = env.TURNSTILE_SECRET_KEY;
  if (!secret) return reject(503);
  const token = request.headers.get('cf-turnstile-response')?.trim();
  if (!token || token.length > 2048) return reject(403);

  try {
    const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: new URLSearchParams({ secret, response: token }),
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return reject(503);
    const result = await response.json();
    if (result?.success !== true || result.hostname !== url.hostname || result.action !== 'translate') {
      return reject(403);
    }
  } catch {
    return reject(503);
  }
  return context.next();
}
