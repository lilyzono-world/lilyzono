import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const [keyHash, ref = 'HEAD', ...extraArgs] = process.argv.slice(2);
if (!/^[a-f0-9]{64}$/.test(keyHash ?? '') || extraArgs.length) {
  console.error('Usage: node tools/prepare_maintenance.ts <sha256-of-access-key> [release-ref]');
  process.exit(1);
}

const repo = resolve(import.meta.dirname, '..');
const commit = execFileSync('git', ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`], {
  cwd: repo,
  encoding: 'utf8',
}).trim();
// Current releases have no edge bundle. Keep it only for historical releases
// whose Pages functions still import it; git archive rejects missing paths.
const releasePaths = ['docs', 'functions', 'wrangler.toml'];
const legacyEdge = execFileSync('git', ['ls-tree', '--name-only', commit, '--', 'web/edge'], {
  cwd: repo,
  encoding: 'utf8',
}).trim();
if (legacyEdge === 'web/edge') releasePaths.push(legacyEdge);
const folder = mkdtempSync(join(tmpdir(), 'lilyzono-maintenance-'));
const archive = join(folder, 'release.tar');

try {
  execFileSync('git', ['archive', '-o', archive, commit, ...releasePaths], {
    cwd: repo,
    stdio: 'inherit',
  });
  execFileSync('tar', ['-xf', archive, '-C', folder], { stdio: 'inherit' });
} finally {
  if (existsSync(archive)) unlinkSync(archive);
}

const gateFolder = join(folder, 'deploy', 'maintenance');
const routesFile = join(folder, 'docs', '_routes.json');
const originalRoutes = JSON.parse(readFileSync(routesFile, 'utf8')) as { include: string[]; exclude: string[] };
mkdirSync(gateFolder, { recursive: true });
copyFileSync(join(repo, 'deploy', 'maintenance', 'gate.ts'), join(gateFolder, 'gate.ts'));
writeFileSync(
  join(folder, 'functions', '_middleware.ts'),
  `import { maintenance } from '../deploy/maintenance/gate.ts';\nexport const onRequest = maintenance('${keyHash}', ${JSON.stringify(originalRoutes)});\n`,
  { flag: 'wx' },
);
writeFileSync(routesFile, `${JSON.stringify({ version: 1, include: ['/*'], exclude: [] }, null, 2)}\n`);

console.log(folder);
