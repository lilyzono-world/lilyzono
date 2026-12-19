// Opens the packaged Linux or macOS app and works through the guide's practice
// page: find the dialogue, clean, letter, save. Run desktop/package.sh first, then
//   node tests/desktop_app.mts <output folder>
// WebKit has no debugging port, so a copy of the app gets a script added to its
// Studio. It presses the buttons and reports to this program over localhost.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const mac = process.platform === 'darwin';
const output = resolve(process.argv[2] ?? 'output/desktop-app');
const work = join(tmpdir(), `lilyzono-app-${process.pid}`);
const home = join(work, 'home');
const PORT = 47700;

type Report = Record<string, unknown> & { step: string };

/** Runs in Studio, on both starts of the app. */
async function page(port: number): Promise<void> {
  const tell = (step: string, data: object = {}) => fetch(`http://localhost:${port}/`, { method: 'POST', mode: 'no-cors', body: JSON.stringify({ step, ...data }) });
  const sleep = (ms: number) => new Promise(done => setTimeout(done, ms));
  const get = (selector: string) => document.querySelector<HTMLElement>(selector);
  const until = async (what: string, test: () => unknown, ms: number): Promise<number> => {
    const start = performance.now();
    while (!test()) {
      if (performance.now() - start > ms) throw new Error(`${what}: not after ${ms / 1000} s. ${get('#status-banner')?.innerText ?? ''} ${get('.guide-count')?.textContent ?? ''}`);
      await sleep(100);
    }
    return Math.round(performance.now() - start);
  };
  // WebKit reports a ResizeObserver that needs one more frame as an error.
  addEventListener('error', event => { if (!event.message.startsWith('ResizeObserver loop')) void tell('error', { message: event.message, at: `${event.filename}:${event.lineno}` }); });
  addEventListener('unhandledrejection', event => { void tell('error', { message: String(event.reason) }); });
  addEventListener('securitypolicyviolation', event => { void tell('blocked', { uri: event.blockedURI, rule: event.violatedDirective }); });
  // A promise a browser never settles must not stop the test without a word.
  const soon = <T,>(what: string, value: Promise<T>): Promise<T | undefined> => Promise.race([
    value, sleep(20000).then(() => { void tell('stuck', { what }); return undefined; }),
  ]);
  try {
    await tell('script', { state: document.readyState, agent: navigator.userAgent });
    if (document.readyState !== 'complete') await new Promise(done => addEventListener('load', done, { once: true }));
    if (localStorage.getItem('lilyzono.ui.lang') !== 'vi') {
      localStorage.setItem('lilyzono.ui.lang', 'vi');
      location.reload();
      return;
    }
    await sleep(1500);
    await soon('fonts', document.fonts.ready);
    await tell('open', {
      secure: isSecureContext, isolated: crossOriginIsolated, webgpu: Boolean(navigator.gpu && await soon('gpu', navigator.gpu.requestAdapter().catch(() => null))),
      cores: navigator.hardwareConcurrency, agent: navigator.userAgent, shell: document.documentElement.dataset.shell,
      fonts: [...document.fonts].filter(font => font.status === 'loaded').length, size: `${innerWidth}x${innerHeight}`,
      models: (await soon('caches', caches.keys()))?.length,
      databases: (await soon('databases', indexedDB.databases()))?.map(d => d.name),
    });
    const second = localStorage.getItem('app-test') === 'done';
    if (second) {
      await until('the draft of the first start', () => get('#draft-recovery-banner')?.hidden === false, 15000);
      await tell('draft');
    }
    let engine: { state: { phase: string; error?: string } };
    const started = performance.now();
    do {
      engine = await (await fetch('https://lilyzono-engine.localhost/status')).json();
      await sleep(500);
    } while (['idle', 'loading', 'downloading'].includes(engine.state.phase) && performance.now() - started < 300000);
    await tell('engine', { ...engine, ms: Math.round(performance.now() - started) });
    if (second) { await tell('end'); return; }

    const step = (count: string, ms: number) => until(`guide ${count}`, () => get('.guide-count')?.textContent?.includes(count), ms);
    const act = (label: string) => [...document.querySelectorAll<HTMLElement>('#quick-guide .guide-actions button')].find(b => b.textContent === label)?.click();
    get('#open-guide')!.click();
    await sleep(500);
    act('Bắt đầu');
    await step('Bước 1', 15000);
    await sleep(700);
    get('#detect-submit-btn')!.click();
    await tell('detect', { ms: await step('Bước 2', 240000) });
    get('#clean-submit-btn')!.click();
    await tell('clean', { ms: await step('Bước 3', 240000) });
    await sleep(500);
    act('Làm giúp tôi');
    await step('Bước 4', 15000);
    const fields = [...document.querySelectorAll<HTMLTextAreaElement>('#dock-edit-panel textarea')].map(field => field.value);
    get('#submit-btn')!.click();
    await tell('letter', { ms: await step('Bước 5', 60000), fields });
    await sleep(1500);
    await tell('picture');
    await sleep(2500);
    // The choice of File > Save LZP project; the other group's button is hidden.
    get('.canvas-export .workspace-actions:not([hidden]):not(.inactive-export) [data-format="lzp"]')!.click();
    await sleep(4000);
    await tell('saved');
    if (port && /Macintosh/.test(navigator.userAgent)) {
      await tell('question');
      await tell('answer', { yes: confirm('Lilyzono?') });
    }
    localStorage.setItem('app-test', 'done');
    // Drafts are written a moment after the last change.
    await sleep(3000);
    await tell('end');
  } catch (error) {
    await tell('failed', { message: String(error), stack: (error as Error).stack });
  }
}

function prepare(): string {
  mkdirSync(home, { recursive: true });
  mkdirSync(output, { recursive: true });
  let program: string, pack: string;
  if (mac) {
    execFileSync('ditto', ['-x', '-k', 'Lilyzono-macOS-arm64.zip', work]);
    program = join(work, 'Lilyzono.app/Contents/MacOS/Lilyzono');
    pack = join(work, 'Lilyzono.app/Contents/Resources/studio.pack');
  } else {
    execFileSync('tar', ['-xzf', 'Lilyzono-Linux-x64.tar.gz', '-C', work]);
    program = join(work, 'lilyzono/Lilyzono');
    pack = join(work, 'lilyzono/studio.pack');
  }
  const site = join(work, 'lilyzono.pages.dev');
  execFileSync('unzip', ['-q', pack, 'lilyzono.pages.dev/index.html', '-d', work]);
  const index = join(site, 'index.html');
  writeFileSync(index, readFileSync(index, 'utf8').replace('</head>', '<script src="/app-test.js"></script></head>'));
  writeFileSync(join(site, 'app-test.js'), `(${page})(${PORT});`);
  execFileSync('zip', ['-q', '-u', pack, 'lilyzono.pages.dev/index.html', 'lilyzono.pages.dev/app-test.js'], { cwd: work });
  return program;
}

const reports: Report[] = [];
let heard: (() => void) | undefined;
const server = createServer((request, response) => {
  let body = '';
  request.on('data', part => { body += part; });
  request.on('end', () => {
    const report = JSON.parse(body) as Report;
    reports.push(report);
    console.log(report.step, JSON.stringify({ ...report, step: undefined }));
    response.writeHead(204, { 'Cross-Origin-Resource-Policy': 'cross-origin' }).end();
    heard?.();
  });
});
await new Promise<void>(done => server.listen(PORT, done));

function picture(name: string): void {
  const file = join(output, name);
  try {
    if (mac) execFileSync('screencapture', ['-x', file]);
    else execFileSync('import', ['-window', 'root', file]);
  } catch (error) { console.log(`no picture: ${error}`); }
}

const data = mac ? join(home, 'Library/Application Support/Lilyzono') : join(home, '.local/share/Lilyzono');

async function start(program: string, name: string): Promise<Report[]> {
  const first = reports.length;
  const { XDG_DATA_HOME: _data, XDG_CONFIG_HOME: _config, ...rest } = process.env;
  const app = spawn(program, { env: { ...rest, HOME: home, CFFIXED_USER_HOME: home, LILYZONO_NO_UPDATE_CHECK: '1' }, stdio: ['ignore', 'inherit', 'inherit'] });
  let closed: number | null | undefined;
  app.on('exit', code => { closed = code; heard?.(); });
  const limit = Date.now() + 15 * 60000;
  try {
    for (let seen = first; ;) {
      while (seen < reports.length) {
        const { step } = reports[seen++];
        if (step === 'open' || step === 'picture') picture(`${name}-${step}.png`);
        if (step === 'question') {
          // Longer than the ten seconds after which WebKit ends a request.
          await new Promise(done => setTimeout(done, 12000));
          picture(`${name}-question.png`);
          // A notification of the system can take the focus, and with it the key.
          for (let i = 0; i < 10 && seen === reports.length; i++) {
            execFileSync('osascript', ['-e', 'tell application "System Events" to key code 36']);
            await new Promise(done => setTimeout(done, 2000));
          }
        }
        if (step === 'end') return reports.slice(first);
        if (step === 'failed') throw new Error('The page gave up');
      }
      if (closed !== undefined) throw new Error(`The app closed with ${closed}`);
      if (Date.now() > limit) throw new Error('No answer from the app');
      await new Promise<void>(done => { heard = done; setTimeout(done, 5000); });
    }
  } catch (error) {
    picture(`${name}-failed.png`);
    throw error;
  } finally {
    app.kill();
    await new Promise(done => setTimeout(done, 2000));
  }
}

try {
  const program = prepare();
  if (!mac) {
    mkdirSync(join(home, '.config'), { recursive: true });
    writeFileSync(join(home, '.config/user-dirs.dirs'), 'XDG_DOWNLOAD_DIR="$HOME/Downloads"\n');
  }
  mkdirSync(join(home, 'Downloads'), { recursive: true });
  // A cache of the two models, when the workflow has one.
  const models = process.env.LILYZONO_TEST_MODELS;
  if (models && existsSync(models)) cpSync(models, join(data, 'engine/models'), { recursive: true });

  const first = await start(program, 'first');
  if (models) cpSync(join(data, 'engine/models'), models, { recursive: true });
  const of = (step: string, from = first) => from.find(report => report.step === step)!;
  assert.deepEqual(first.filter(report => report.step === 'error'), []);
  assert.equal(of('open').secure, true);
  assert.equal(of('open').isolated, true, 'WASM threads need an isolated page');
  assert.equal(of('open').shell, 'desktop');
  assert.ok(Number(of('open').fonts) > 0, 'the web fonts come from the app');
  assert.equal(of('engine').highres, 'cpu');
  assert.equal(of('engine').lama, 'cpu');
  assert.ok((of('letter').fields as string[]).every(Boolean));
  const saved = readdirSync(join(home, 'Downloads'));
  console.log('Downloads:', saved);
  assert.ok(saved.some(name => name.endsWith('.lzp') && statSync(join(home, 'Downloads', name)).size > 10000));
  if (mac) assert.equal(of('answer').yes, true);

  // Settings and the draft are kept under the same address.
  const second = await start(program, 'second');
  assert.ok(of('draft', second));
  console.log('The app works.');
} finally {
  const log = join(data, 'engine/engine.log');
  if (existsSync(log)) console.log(readFileSync(log, 'utf8').split('\n').filter(line => !line.includes('/status')).join('\n'));
  server.close();
  server.closeAllConnections();
  rmSync(work, { recursive: true, force: true });
}
