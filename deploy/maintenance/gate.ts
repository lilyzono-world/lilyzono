const accessPath = '/__lilyzono_maintenance/access';
const cookieName = '__Host-lilyzono-maintenance';
const cookieMaxAge = 400 * 24 * 60 * 60;
const notice = 'Lilyzono đang bảo trì. Vui lòng quay lại sau.';
const keyPattern = /^[a-f0-9]{64}$/;
const encoder = new TextEncoder();
const policy = "default-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const pageHeaders: Record<string, string> = {
  'Cache-Control': 'no-store',
  'Content-Type': 'text/html; charset=utf-8',
  'Content-Security-Policy': policy,
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};

interface MaintenanceRoutes {
  include: string[];
  exclude: string[];
}

interface MaintenanceContext {
  request: Request;
  next: () => Promise<Response>;
  env: { ASSETS: { fetch(request: Request): Promise<Response> } };
}

function page(
  request: Request,
  status: number,
  content: string,
  headers: Record<string, string> = pageHeaders,
): Response {
  const html = `<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <title>Lilyzono đang bảo trì</title>
</head>
<body><main>${content}</main></body>
</html>`;
  return new Response(request.method === 'HEAD' ? null : html, { status, headers });
}

function accessForm(request: Request, invalid = false): Response {
  const nonce = crypto.randomUUID();
  return page(
    request,
    invalid ? 403 : 200,
    `<h1>Truy cập Lilyzono trong lúc bảo trì</h1>
  ${invalid ? '<p>Mã truy cập không hợp lệ.</p>' : ''}
  <form method="post" action="${accessPath}" autocomplete="off">
    <label for="access-key">Mã truy cập</label>
    <input id="access-key" name="key" type="password" required minlength="64" maxlength="64" spellcheck="false">
    <button type="submit">Mở Lilyzono</button>
  </form>
  <script nonce="${nonce}">
    const key = location.hash.slice(1);
    if (key) history.replaceState(null, '', location.pathname);
    if (/^[a-f0-9]{64}$/.test(key)) {
      document.getElementById('access-key').value = key;
      document.querySelector('form').requestSubmit();
    }
  </script>`,
    {
      ...pageHeaders,
      'Content-Security-Policy': `${policy}; script-src 'nonce-${nonce}'`,
      'Referrer-Policy': 'same-origin',
    },
  );
}

function matches(path: string, routes: string[]): boolean {
  return routes.some(route => (route.endsWith('*') ? path.startsWith(route.slice(0, -1)) : path === route));
}

function accessCookie(key: string): string {
  return `${cookieName}=${key}; Path=/; Max-Age=${cookieMaxAge}; Secure; HttpOnly; SameSite=Lax`;
}

export function maintenance(
  keyHash: string,
  originalRoutes: MaintenanceRoutes,
): (context: MaintenanceContext) => Promise<Response> {
  if (!keyPattern.test(keyHash)) throw new Error('Invalid maintenance access key hash');
  const expected = Uint8Array.from((keyHash.match(/../g) ?? []).map(byte => Number.parseInt(byte, 16)));

  async function isAllowed(key: string | null | undefined): Promise<boolean> {
    if (!key || !keyPattern.test(key)) return false;
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(key)));
    let difference = 0;
    for (let index = 0; index < expected.length; index++) {
      difference |= digest[index] ^ expected[index];
    }
    return difference === 0;
  }

  return async ({ request, next, env }: MaintenanceContext): Promise<Response> => {
    const url = new URL(request.url);
    if (url.pathname === accessPath) {
      if (request.method === 'GET' || request.method === 'HEAD') return accessForm(request);
      const mediaType = request.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase();
      if (
        request.method === 'POST' &&
        request.headers.get('Origin') === url.origin &&
        mediaType === 'application/x-www-form-urlencoded'
      ) {
        const form = await request.formData().catch(() => null);
        const rawKey = form?.get('key');
        const key = typeof rawKey === 'string' ? rawKey : '';
        if (await isAllowed(key)) {
          return new Response(null, {
            status: 303,
            headers: {
              'Location': '/',
              'Cache-Control': 'no-store',
              'Set-Cookie': accessCookie(key),
            },
          });
        }
        return accessForm(request, true);
      }
    }

    const cookie = request.headers
      .get('Cookie')
      ?.split(';')
      .map(part => part.trim())
      .find(part => part.startsWith(`${cookieName}=`));
    const key = cookie?.slice(cookieName.length + 1);
    if (await isAllowed(key)) {
      const usesFunction =
        matches(url.pathname, originalRoutes.include) && !matches(url.pathname, originalRoutes.exclude);
      const upstream = usesFunction ? await next() : await env.ASSETS.fetch(request);
      const response = new Response(upstream.body, upstream);
      response.headers.set('Cache-Control', 'private, no-store');
      if (request.method === 'GET' && url.pathname === '/' && key) {
        response.headers.append('Set-Cookie', accessCookie(key));
      }
      return response;
    }

    return page(request, 503, `<h1>${notice}</h1>`);
  };
}
