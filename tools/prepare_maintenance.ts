import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { stripTypes } from './strip_types.ts';

// Builds a maintenance deployment from the current build: the site in dist/site,
// the Pages Functions and a gate middleware that answers 503 without the access key.
const [keyHash, ...extraArgs] = process.argv.slice(2);
if (!/^[a-f0-9]{64}$/.test(keyHash ?? '') || extraArgs.length) {
  console.error('Usage: node tools/prepare_maintenance.ts <sha256-of-access-key>');
  process.exit(1);
}

const repo = resolve(import.meta.dirname, '..');
const site = join(repo, 'dist', 'site');
if (!existsSync(join(site, 'index.html'))) {
  console.error('Missing dist/site. Check out the production commit and run npm run build first.');
  process.exit(1);
}

const folder = mkdtempSync(join(tmpdir(), 'lilyzono-maintenance-'));
cpSync(site, join(folder, 'dist', 'site'), { recursive: true });
cpSync(join(repo, 'functions'), join(folder, 'functions'), { recursive: true });
copyFileSync(join(repo, 'wrangler.toml'), join(folder, 'wrangler.toml'));

const gateFolder = join(folder, 'deploy', 'maintenance');
const routesFile = join(folder, 'dist', 'site', '_routes.json');
const originalRoutes = JSON.parse(readFileSync(routesFile, 'utf8')) as { include: string[]; exclude: string[] };
const accessScript = stripTypes(join(repo, 'deploy', 'maintenance', 'access.ts'));
mkdirSync(gateFolder, { recursive: true });
copyFileSync(join(repo, 'deploy', 'maintenance', 'gate.ts'), join(gateFolder, 'gate.ts'));
writeFileSync(
  join(folder, 'functions', '_middleware.ts'),
  `import { maintenance } from '../deploy/maintenance/gate.ts';\nexport const onRequest = maintenance('${keyHash}', ${JSON.stringify(originalRoutes)}, ${JSON.stringify(accessScript)});\n`,
  { flag: 'wx' },
);
writeFileSync(routesFile, `${JSON.stringify({ version: 1, include: ['/*'], exclude: [] }, null, 2)}\n`);

console.log(folder);
