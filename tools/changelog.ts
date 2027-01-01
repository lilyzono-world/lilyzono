// Run from the repository root. Preview and CI never modify the checkout.
import { readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const kinds = ['added', 'changed', 'fixed', 'removed', 'security'];
const history = 'CHANGELOG.md';
const read = (file: string) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');

function fragments() {
  const notes = [];
  for (const entry of readdirSync('changes', { withFileTypes: true })) {
    if (entry.name === 'README.md') continue;
    const file = join('changes', entry.name);
    const match = /^[a-z0-9]+(?:-[a-z0-9]+)*\.([a-z]+)\.md$/.exec(entry.name);
    if (!entry.isFile() || !match || !kinds.includes(match[1])) {
      throw new Error(`${file}: expected <topic>.<${kinds.join('|')}>.md`);
    }
    const text = read(file).trim();
    if (!text || /[\r\n]|^#|^[-*+]\s/.test(text)) {
      throw new Error(`${file}: write one non-empty line without a heading or bullet`);
    }
    notes.push({ file, text, kind: kinds.indexOf(match[1]) });
  }
  return notes.sort((a, b) => a.kind - b.kind || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
}

function run(mode: string) {
  if (!['preview', 'release', 'verify-tag'].includes(mode) || process.argv.length > 3) {
    throw new Error('Usage: node tools/changelog.ts [preview|release|verify-tag]');
  }
  const notes = fragments();
  const source = read(history);
  // During the transition there can still be an Unreleased section from older PRs.
  const first = /^## \[v(\d+\.\d+\.\d+)\]/m.exec(source);
  if (!first) throw new Error('Expected a version heading in CHANGELOG.md');
  const prefix = source.slice(0, first.index).trim();
  const header = '# Release history';
  const pending = '# Release history\n\n## Unreleased';
  if (prefix !== header && prefix !== pending && !prefix.startsWith(`${pending}\n`)) {
    throw new Error('Unexpected content above the first release in CHANGELOG.md');
  }
  const legacy = prefix.slice(pending.length).trim();
  if (/^## /m.test(legacy)) throw new Error('Unexpected heading in Unreleased');
  const body = [legacy, notes.map(note => `- ${note.text}`).join('\n')].filter(Boolean).join('\n\n');
  const version: string = JSON.parse(read('package.json')).version;
  if (mode === 'preview') {
    console.log(body || 'No pending changes.');
    return;
  }
  if (mode === 'verify-tag') {
    if (body || version !== first[1] || `v${version}` !== process.env.GITHUB_REF_NAME) {
      throw new Error('Release notes are pending or the tag does not match the latest changelog and package version.');
    }
    return;
  }
  if (!body) throw new Error('No pending changes to release.');
  const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
  const previous = first[1].split('.').map(Number);
  const next = String(version).split('.').map(Number);
  const part = next.findIndex((value, i) => value !== previous[i]);
  if (!semver.test(version) || part < 0 || next[part] <= previous[part]) {
    throw new Error(`Bump package.json to a stable version newer than ${first[1]} first.`);
  }
  const tag = `v${version}`;
  const heading = `## [${tag}](https://github.com/lilyzono-world/lilyzono/tree/${tag})`;
  const updated = `${header}\n\n${heading}\n\n${body}\n\n${source.slice(first.index)}`;
  // Keep all inputs until the entire versioned history is in place.
  const temp = `${history}.${process.pid}.tmp`;
  writeFileSync(temp, updated, { flag: 'wx' });
  renameSync(temp, history);
  for (const { file } of notes) unlinkSync(file);
  console.log(`Prepared ${tag}. Review CHANGELOG.md and commit it with the consumed fragments.`);
}

try {
  run(process.argv[2] ?? 'preview');
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
