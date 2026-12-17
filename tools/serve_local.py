"""Serve the built Studio locally, including the isolation headers used by WASM workers.

Run `npm run build:web`, then `python tools/serve_local.py`.
Only the built website (dist/site) is served. Cloudflare Functions are not emulated.
"""
import argparse
from fnmatch import fnmatchcase
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

DOCS = Path(__file__).resolve().parents[1] / 'dist' / 'site'


def header_rules():
    rules = []
    for line in (DOCS / '_headers').read_text(encoding='utf-8').splitlines():
        if line.startswith('/'):
            rules.append((line.strip(), {}))
        elif rules and line[:1].isspace() and ':' in line:
            key, value = line.strip().split(':', 1)
            rules[-1][1][key.strip()] = value.strip()
    return rules


class StudioHandler(SimpleHTTPRequestHandler):
    rules = header_rules()
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, '.js': 'text/javascript',
                      '.mjs': 'text/javascript', '.wasm': 'application/wasm',
                      '.webmanifest': 'application/manifest+json', '.lzp': 'application/zip'}

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(DOCS), **kwargs)

    def send_head(self):
        target = Path(self.translate_path(self.path)).resolve()
        if not target.is_relative_to(DOCS):
            self.send_error(HTTPStatus.FORBIDDEN)
            return None
        return super().send_head()

    def list_directory(self, path):
        self.send_error(HTTPStatus.NOT_FOUND)
        return None

    def end_headers(self):
        path = urlsplit(self.path).path
        headers = {}
        for pattern, values in self.rules:
            if fnmatchcase(path, pattern):
                headers.update(values)
        # Local mutable previews should be revalidated after a rebuild.
        headers['Cache-Control'] = 'no-cache'
        for key, value in headers.items():
            if key.lower() not in {'content-type', 'strict-transport-security'}:
                self.send_header(key, value)
        super().end_headers()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=4173)
    args = parser.parse_args()
    with ThreadingHTTPServer(('127.0.0.1', args.port), StudioHandler) as server:
        print(f'Lilyzono Studio: http://localhost:{server.server_port}/#studio-demo', flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
