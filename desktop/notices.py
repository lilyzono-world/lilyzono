"""Collect the license texts of the locked dependency tree for distribution.

Usage: python desktop/notices.py [target triple, Windows by default]
"""
import json
from pathlib import Path
import subprocess
import sys

# Crates published without the license file of their repository.
UPSTREAM = {
    'webview2-com': 'webview2-rs.txt',
    'dlopen2': 'dlopen2.txt',
    'objc2': 'objc2.txt', 'block2': 'objc2.txt', 'dispatch2': 'objc2.txt',
}
target = sys.argv[1] if len(sys.argv) > 1 else 'x86_64-pc-windows-msvc'
root = Path(__file__).resolve().parent
metadata = json.loads(subprocess.check_output([
    'cargo', 'metadata', '--format-version', '1', '--locked', '--manifest-path', str(root / 'Cargo.toml'),
    '--filter-platform', target,
]))
# The workspace also holds the server and Studio's WASM core; keep only what
# the app links: its normal dependencies, followed from the app's own package.
nodes = {node['id']: node for node in metadata['resolve']['nodes']}
app = next(p['id'] for p in metadata['packages'] if p['name'] == 'lilyzono-desktop')
shipped, pending = set(), [app]
while pending:
    for dep in nodes[pending.pop()]['deps']:
        if any(kind['kind'] is None for kind in dep['dep_kinds']) and dep['pkg'] not in shipped:
            shipped.add(dep['pkg'])
            pending.append(dep['pkg'])
licenses = {}
for package in metadata['packages']:
    if not package['source'] or package['id'] not in shipped:
        continue
    folder = Path(package['manifest_path']).parent
    label = f"{package['name']} {package['version']} ({package['license']})"
    files = [p for p in sorted(folder.iterdir()) if p.is_file() and
             p.name.lower().startswith(('license', 'licence', 'copying', 'notice')) and p.suffix != '.spdx']
    for prefix, name in UPSTREAM.items():
        if not files and package['name'].startswith(prefix):
            files.append(root.parent / 'licenses' / name)
    if not files:
        raise RuntimeError('Missing license: ' + label)
    for path in files:
        text = path.read_text(encoding='utf-8-sig').strip()
        licenses.setdefault(text, set()).add(label)

with Path('ThirdPartyNotices.txt').open('w', encoding='utf8', newline='\n') as output:
    for text, packages in licenses.items():
        output.write('\n'.join(sorted(packages)) + '\n\n' + text + '\n\n' + '-' * 72 + '\n\n')
