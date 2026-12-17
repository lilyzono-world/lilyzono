import { createServer } from 'node:http';
import { createReadStream, readdirSync } from 'node:fs';
import { extname, join } from 'node:path';

// Serve only regular files in the built tree. No filesystem paths from the client.
const files = new Map<string, string>();
function add(dir: string, prefix = ''): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const url = `${prefix}/${entry.name}`, path = join(dir, entry.name);
    if (entry.isDirectory()) add(path, url);
    else if (entry.isFile()) files.set(url, path);
  }
}
const root = process.argv[2] || 'dist/site';
add(root);
const types: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript',
  '.mjs': 'text/javascript', '.wasm': 'application/wasm' };
const port = Number(process.env.PORT || 4173);
createServer((req, res) => {
  const name = (req.url ?? '/').split('?')[0];
  const path = files.get(name === '/' ? '/index.html' : name);
  if (!path || !['GET', 'HEAD'].includes(req.method ?? '')) return res.writeHead(404).end();
  res.writeHead(200, {
    'Content-Type': types[extname(path)] || 'text/plain; charset=utf-8',
    'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp',
    'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store',
  });
  if (req.method === 'HEAD') return res.end();
  createReadStream(path).on('error', () => res.destroy()).pipe(res);
}).listen(port, '127.0.0.1', () => console.log(`Serving ${root}: http://127.0.0.1:${port}/`));
