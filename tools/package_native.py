"""Package an already-built Windows backend, without any model/runtime store."""
import argparse
import json
from pathlib import Path
import subprocess
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser()
parser.add_argument('--cargo', default='cargo')
parser.add_argument('--runtime-dir', type=Path, help='MinGW bin folder, for GNU builds')
args = parser.parse_args()
binary = ROOT / 'native/target/release/lilyzono-native.exe'
if not binary.is_file():
    raise SystemExit('Build native/Cargo.toml in release mode first.')
metadata = json.loads(subprocess.check_output([
    args.cargo, 'metadata', '--locked', '--offline', '--format-version', '1',
    '--filter-platform', 'x86_64-pc-windows-gnu' if args.runtime_dir else 'x86_64-pc-windows-msvc',
    '--manifest-path', str(ROOT / 'native/Cargo.toml'),
], text=True, encoding='utf-8'))
destination = ROOT / 'dist/downloads/Lilyzono-Native-Windows.zip'
destination.parent.mkdir(parents=True, exist_ok=True)
with zipfile.ZipFile(destination, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
    def add(name, content):
        info = zipfile.ZipInfo('Lilyzono-Native/' + name, (2026, 12, 11, 0, 0, 0))
        info.compress_type = zipfile.ZIP_DEFLATED
        archive.writestr(info, content, compresslevel=9)
    add(binary.name, binary.read_bytes())
    for name in ['Start-Lilyzono.cmd', 'README.md']:
        add(name, (ROOT / 'native' / name).read_bytes())
    licenses = []
    for package in metadata['packages']:
        folder = Path(package['manifest_path']).parent
        identity = package['name'] + '-' + package['version']
        licenses.append({'package': identity, 'license': package.get('license'), 'source': package.get('source')})
        for path in folder.iterdir():
            if path.is_file() and path.name.upper().startswith(('LICENSE', 'LICENCE', 'COPYING', 'NOTICE')):
                if path.stat().st_size > 1:
                    add('licenses/' + identity + '/' + path.name, path.read_bytes())
    add('licenses/dependencies.json', json.dumps(licenses, indent=2).encode())
    add('licenses/koharu-MIT.txt', (ROOT / 'site/licenses/koharu-mit.txt').read_bytes())
    if args.runtime_dir:
        for name in ['libstdc++-6.dll', 'libgcc_s_seh-1.dll', 'libwinpthread-1.dll']:
            add(name, (args.runtime_dir / name).read_bytes())
        notices = {
            'GCC-GPLv3.txt': 'https://raw.githubusercontent.com/gcc-mirror/gcc/releases/gcc-15.2.0/COPYING3',
            'GCC-runtime-exception.txt': 'https://raw.githubusercontent.com/gcc-mirror/gcc/releases/gcc-15.2.0/COPYING.RUNTIME',
            'winpthreads.txt': 'https://raw.githubusercontent.com/mingw-w64/mingw-w64/v13.0.0/mingw-w64-libraries/winpthreads/COPYING',
        }
        for name, url in notices.items():
            with urllib.request.urlopen(url, timeout=60) as response:
                add('licenses/' + name, response.read())
        add('licenses/MinGW-source.txt', b'GCC 15.2.0 runtime: https://gcc.gnu.org/releases.html\nMinGW-w64 13.0.0 winpthreads: https://github.com/mingw-w64/mingw-w64/tree/v13.0.0/mingw-w64-libraries/winpthreads\nGCC runtime libraries use GPLv3 with the GCC Runtime Library Exception.\n')
if destination.stat().st_size > 25 * 1024 * 1024:
    raise SystemExit('Archive exceeds the Cloudflare Pages 25 MiB per-file limit.')
print(f'{destination}: {destination.stat().st_size:,} bytes')
