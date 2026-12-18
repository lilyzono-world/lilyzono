import { buildRelease } from './rust_release.ts';

buildRelease(['--release', '-p', 'lilyzono-desktop', '--target-dir', 'target'], 'target/release/Lilyzono.exe');
