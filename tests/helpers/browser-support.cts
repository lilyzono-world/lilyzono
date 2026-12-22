const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { existsSync, mkdtempSync, readFileSync, rmSync } = require('node:fs');
const { createServer } = require('node:http');
const { tmpdir } = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../..');
const DOCS_DIR = path.join(ROOT, 'dist', 'site');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.ttf': 'font/ttf',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

function findBrowserExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter(Boolean);
  return candidates.find(existsSync);
}

/** Parses Cloudflare Pages `_headers` rules so localhost mirrors production COOP/COEP/CSP headers. */
function parseCloudflareHeaders(rawText) {
  const sections = [];
  let current = null;
  for (const rawLine of rawText.split(/\r?\n/)) {
    if (!rawLine.trim() || rawLine.trim().startsWith('#')) continue;
    if (!/^\s/.test(rawLine)) {
      current = { pattern: rawLine.trim(), headers: [] };
      sections.push(current);
      continue;
    }
    if (!current) continue;
    const colon = rawLine.indexOf(':');
    if (colon <= 0) continue;
    const name = rawLine.slice(0, colon).trim();
    const value = rawLine.slice(colon + 1).trim();
    if (name.toLowerCase() === 'strict-transport-security') continue;
    current.headers.push([name, value]);
  }
  return sections;
}

function matchHeaderPattern(pattern, pathname) {
  if (pattern === '/*') return true;
  if (pattern.endsWith('*')) {
    return pathname.startsWith(pattern.slice(0, -1));
  }
  return pathname === pattern;
}

function startStaticDocsServer(port = 0) {
  const headerRules = parseCloudflareHeaders(readFileSync(path.join(DOCS_DIR, '_headers'), 'utf8'));
  const server = createServer((req, res) => {
    const cleanUrl = (req.url || '/').split('?')[0].split('#')[0];
    const relPath = cleanUrl === '/' ? 'index.html' : decodeURIComponent(cleanUrl.replace(/^\/+/, ''));
    const absPath = path.resolve(DOCS_DIR, relPath);
    if (!absPath.startsWith(DOCS_DIR + path.sep) && absPath !== DOCS_DIR) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    if (!existsSync(absPath)) {
      res.writeHead(404).end('Not found');
      return;
    }
    for (const rule of headerRules) {
      if (matchHeaderPattern(rule.pattern, cleanUrl)) {
        for (const [k, v] of rule.headers) {
          res.setHeader(k, v);
        }
      }
    }
    const ext = path.extname(absPath).toLowerCase();
    res.setHeader('Content-Type', MIME_TYPES[ext] || 'application/octet-stream');
    res.writeHead(200);
    res.end(readFileSync(absPath));
  });
  return new Promise(resolve => server.listen(port, '127.0.0.1', () => resolve(server)));
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.events = new Map();
  }

  connect() {
    return new Promise((resolve, reject) => {
      const onOpen = () => {
        cleanup();
        resolve();
      };
      const onError = err => {
        cleanup();
        reject(err instanceof Error ? err : new Error(String(err)));
      };
      const cleanup = () => {
        this.ws.removeEventListener('open', onOpen);
        this.ws.removeEventListener('error', onError);
      };
      this.ws.addEventListener('open', onOpen);
      this.ws.addEventListener('error', onError);
      this.ws.addEventListener('message', event => {
        const msg = JSON.parse(String(event.data));
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve: res, reject: rej } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) rej(new Error(msg.error.message || JSON.stringify(msg.error)));
          else res(msg.result);
          return;
        }
        if (msg.method && this.events.has(msg.method)) {
          for (const handler of this.events.get(msg.method)) {
            handler(msg.params);
          }
        }
      });
    }).then(() => this.send('Browser.setDownloadBehavior', {
      // An isolated Chrome profile still uses the user's Downloads directory.
      // Test exports are inspected in memory; never write fixture files there.
      behavior: 'deny',
      eventsEnabled: true,
    }));
  }

  on(method, handler) {
    if (!this.events.has(method)) this.events.set(method, []);
    this.events.get(method).push(handler);
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      const text =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        JSON.stringify(res.exceptionDetails);
      throw new Error(`Page evaluation failed: ${text}`);
    }
    return res.result?.value;
  }

  close() {
    try {
      this.ws.close();
    } catch {}
  }
}

async function waitFor(fn, label, timeoutMs = 15000, intervalMs = 100) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for: ${label}`);
    }
    await new Promise(r => setTimeout(r, intervalMs));
  }
}

/**
 * Starts headless Chromium with a DevTools port in a profile under `profileDir`.
 * GitHub's runners sometimes take more than 15 s to bring Chromium up, which
 * failed CI at random, so this waits longer and tries once more in a fresh
 * profile before giving up.
 */
async function launchBrowser(profileDir, args = []) {
  const executable = findBrowserExecutable();
  assert.ok(executable, 'No Chromium/Edge binary found; set CHROME_PATH to run browser tests.');
  for (let attempt = 1; ; attempt++) {
    const profile = path.join(profileDir, `profile-${attempt}`);
    const proc = spawn(executable, [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-dev-shm-usage',
      '--password-store=basic',
      '--use-mock-keychain',
      // The default size differs between Chromium versions. In a short window the
      // text style bar covers the box handles the smoke test drags.
      '--window-size=1280,900',
      // A first run follows the system language; the tests read the Vietnamese interface.
      '--accept-lang=vi-VN,vi',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      // Chromium refuses its sandbox as root, as in containers.
      ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []),
      ...args,
      'about:blank',
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    proc.stderr.on('data', chunk => { stderr += String(chunk); });
    const exited = new Promise(resolve => proc.once('exit', resolve));
    // Chromium prints the port on stderr and also writes it to DevToolsActivePort.
    const port = await waitFor(async () => {
      if (proc.exitCode !== null) return -1;
      const printed = /DevTools listening on ws:\/\/[^:]+:(\d+)/.exec(stderr);
      if (printed) return Number(printed[1]);
      try {
        return Number(readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]) || 0;
      } catch {
        return 0;
      }
    }, 'Chromium to start', 45000, 100).catch(() => 0);
    if (port > 0) return { proc, port };
    proc.kill('SIGKILL');
    await exited;
    const reason = `Chromium did not start (attempt ${attempt}, exit ${proc.exitCode}): ${stderr.slice(-2000)}`;
    if (attempt === 2) throw new Error(reason);
    console.warn(reason);
  }
}

module.exports = { assert, spawn, existsSync, mkdtempSync, readFileSync, rmSync, tmpdir, path, ROOT, DOCS_DIR, findBrowserExecutable, startStaticDocsServer, CdpClient, waitFor, launchBrowser };
