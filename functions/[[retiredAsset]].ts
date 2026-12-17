// The retired paths in _routes.json must bypass copies already cached by Pages.
export function onRequest(): Response {
  return new Response(null, {
    status: 404,
    headers: {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
