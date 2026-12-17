export function onRequest(): Response {
  return new Response(null, {
    status: 302,
    headers: {
      'Location': '/downloads/Lilyzono-for-Photoshop-1.1.zip',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
