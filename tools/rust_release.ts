import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const home = homedir();
const cargoHome = resolve(process.env.CARGO_HOME || join(home, '.cargo'));
const rustupHome = resolve(process.env.RUSTUP_HOME || join(home, '.rustup'));
// rustc takes the last matching prefix. Prefer more specific roots over home.
const paths = [[home, '/home/build'], [cargoHome, '/cargo'], [rustupHome, '/rustup'], [root, '/lilyzono']];

export function releaseFlags(env: NodeJS.ProcessEnv, mappings: string[][]) {
  // Cargo uses ASCII unit separators so spaces in profile names stay intact.
  const flags = env.CARGO_ENCODED_RUSTFLAGS?.split('\x1f') ?? env.RUSTFLAGS?.split(/\s+/) ?? [];
  for (const [from, to] of mappings) flags.push(`--remap-path-prefix=${from}=${to}`);
  return flags.filter(Boolean).join('\x1f');
}

export function checkPaths(bytes: Buffer, mappings: string[][]) {
  for (const [from] of mappings) {
    for (const prefix of new Set([from, from.replaceAll('\\', '/')])) {
      if (bytes.includes(Buffer.from(prefix)) || bytes.includes(Buffer.from(prefix, 'utf16le'))) {
        throw new Error('Release contains a local build path. Do not distribute this artifact.');
      }
    }
  }
}

export function buildRelease(args: string[], output: string, flags: string[] = []) {
  const name = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
  const installed = join(cargoHome, 'bin', name);
  const cargo = process.env.CARGO || (existsSync(installed) ? installed : name);
  execFileSync(cargo, ['build', '--locked', ...args], {
    cwd: root, stdio: 'inherit',
    env: { ...process.env, CARGO_ENCODED_RUSTFLAGS: [releaseFlags(process.env, paths), ...flags].join('\x1f') },
  });
  checkPaths(readFileSync(resolve(root, output)), paths);
}
