// Builds target/release/Lilyzono.exe, studio.pack, the copy of Studio it opens, and
// speech/, the models it recognizes speech with.
// Run `npm ci` and `npm run build` first.
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { buildRelease } from './rust_release.ts';
import './fetch_app_fonts.ts';
import './fetch_speech_models.ts';

buildRelease(['--release', '-p', 'lilyzono-desktop', '--target-dir', 'target'], 'target/release/Lilyzono.exe');
execFileSync('cargo', ['run', '--locked', '--release', '-p', 'xtask', '--target-dir', 'target', '--', 'studio-pack'], {
  cwd: resolve(import.meta.dirname, '..'), stdio: 'inherit',
});
