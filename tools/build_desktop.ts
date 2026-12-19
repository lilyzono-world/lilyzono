// Builds target/release/Lilyzono (Lilyzono.exe on Windows) and studio.pack, the copy of Studio it opens.
// Run `npm ci` and `npm run build` first.
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { buildRelease } from './rust_release.ts';
import './fetch_app_fonts.ts';

const program = process.platform === 'win32' ? 'Lilyzono.exe' : 'Lilyzono';
buildRelease(['--release', '-p', 'lilyzono-desktop', '--target-dir', 'target'], `target/release/${program}`);
execFileSync('cargo', ['run', '--locked', '--release', '-p', 'xtask', '--target-dir', 'target', '--', 'studio-pack'], {
  cwd: resolve(import.meta.dirname, '..'), stdio: 'inherit',
});
