#!/usr/bin/env bash
# Packages the app for the system this runs on, after tools/build_desktop.ts:
#   Linux: Lilyzono-Linux-x64.deb and Lilyzono-Linux-x64.tar.gz
#   macOS: Lilyzono-macOS-arm64.zip with Lilyzono.app
# Each gets a .sha256 file. `package.sh runtime` only fetches ONNX Runtime into
# engine-runtime/, for the engine's tests.
set -euo pipefail
cd "$(dirname "$0")/.."

ort=1.24.4
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64)
    triple=x86_64-unknown-linux-gnu ort_name=onnxruntime-linux-x64-$ort
    ort_hash=3a211fbea252c1e66290658f1b735b772056149f28321e71c308942cdb54b747
    ort_file=libonnxruntime.so.$ort library=libonnxruntime.so ;;
  Darwin-arm64)
    triple=aarch64-apple-darwin ort_name=onnxruntime-osx-arm64-$ort
    ort_hash=93787795f47e1eee369182e43ed51b9e5da0878ab0346aecf4258979b8bba989
    ort_file=libonnxruntime.$ort.dylib library=libonnxruntime.dylib ;;
  *) echo "No package for $(uname -s) $(uname -m)" >&2; exit 1 ;;
esac

sha256() { if command -v sha256sum > /dev/null; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }

fetch_runtime() {
  mkdir -p engine-runtime/licenses
  curl -fsSL --retry 3 -o engine-runtime/ort.tgz "https://github.com/microsoft/onnxruntime/releases/download/v$ort/$ort_name.tgz"
  [ "$(sha256 engine-runtime/ort.tgz | cut -d' ' -f1)" = "$ort_hash" ] || { echo "$ort_name.tgz does not match its pinned hash" >&2; exit 1; }
  tar -xzf engine-runtime/ort.tgz -C engine-runtime
  cp "engine-runtime/$ort_name/lib/$ort_file" "engine-runtime/$library"
  cp "engine-runtime/$ort_name/LICENSE" engine-runtime/licenses/onnxruntime-LICENSE.txt
  cp "engine-runtime/$ort_name/ThirdPartyNotices.txt" engine-runtime/licenses/onnxruntime-ThirdPartyNotices.txt
}

[ -f "engine-runtime/$library" ] || fetch_runtime
if [ "${1:-}" = runtime ]; then exit 0; fi

version=$(cargo metadata --locked --format-version 1 --no-deps | python3 -c "import json, sys; print(next(p['version'] for p in json.load(sys.stdin)['packages'] if p['name'] == 'lilyzono-desktop'))")
if [ "${GITHUB_REF_TYPE:-}" = tag ] && [ "v$version" != "$GITHUB_REF_NAME" ]; then echo 'Desktop version must match tag' >&2; exit 1; fi
python3 desktop/notices.py "$triple"
out=target/package
rm -rf "$out"

# Copies the licenses and documents every package carries.
documents() {
  mkdir -p "$1/licenses/fonts"
  cp engine-runtime/licenses/*.txt "$1/licenses"
  cp desktop/offline/licenses/*.txt "$1/licenses/fonts"
  cp LICENSE NOTICE.md desktop/README.md ThirdPartyNotices.txt "$1"
}

if [ "$library" = libonnxruntime.so ]; then
  name=Lilyzono-Linux-x64
  app=$out/deb/opt/lilyzono
  documents "$app"
  install -m 755 target/release/Lilyzono "$app/Lilyzono"
  install -m 644 target/release/studio.pack "engine-runtime/$library" "$app"
  chmod -R u=rwX,go=rX "$out"
  tar -czf "$name.tar.gz" --owner=0 --group=0 -C "$out/deb/opt" lilyzono

  install -Dm 644 desktop/linux/dev.pages.lilyzono.desktop "$out/deb/usr/share/applications/dev.pages.lilyzono.desktop"
  for size in 192 512; do
    install -Dm 644 "site/assets/icon-$size.png" "$out/deb/usr/share/icons/hicolor/${size}x$size/apps/dev.pages.lilyzono.png"
  done
  mkdir -p "$out/deb/usr/bin" "$out/deb/DEBIAN"
  ln -s /opt/lilyzono/Lilyzono "$out/deb/usr/bin/lilyzono"
  cat > "$out/deb/DEBIAN/control" <<EOF
Package: lilyzono
Version: $version
Section: graphics
Priority: optional
Architecture: amd64
Installed-Size: $(du -sk "$out/deb" | cut -f1)
Depends: libc6 (>= 2.35), libstdc++6, libgtk-3-0 | libgtk-3-0t64, libwebkit2gtk-4.1-0, libssl3 | libssl3t64, xdg-utils
Maintainer: Lilyzono <noreply@lilyzono.pages.dev>
Homepage: https://lilyzono.pages.dev
Description: Translate, clean and letter manga pages
 Finds the lettering on comic pages, removes it, translates it and sets the
 translation in its place.
EOF
  dpkg-deb --root-owner-group --build "$out/deb" "$name.deb"
  files=("$name.deb" "$name.tar.gz")
else
  name=Lilyzono-macOS-arm64
  app=$out/Lilyzono.app
  mkdir -p "$app/Contents/MacOS" "$app/Contents/Frameworks" "$app/Contents/Resources"
  documents "$app/Contents/Resources"
  sed "s/@VERSION@/$version/" desktop/macos/Info.plist > "$app/Contents/Info.plist"
  install -m 755 target/release/Lilyzono "$app/Contents/MacOS/Lilyzono"
  install -m 644 target/release/studio.pack "$app/Contents/Resources"
  install -m 644 "engine-runtime/$library" "$app/Contents/Frameworks"
  icons=$out/Lilyzono.iconset
  mkdir -p "$icons"
  for size in 16 32 128 256; do
    sips -z $size $size site/assets/icon-512.png --out "$icons/icon_${size}x$size.png" > /dev/null
    sips -z $((size * 2)) $((size * 2)) site/assets/icon-512.png --out "$icons/icon_${size}x$size@2x.png" > /dev/null
  done
  cp site/assets/icon-512.png "$icons/icon_512x512.png"
  iconutil -c icns "$icons" -o "$app/Contents/Resources/Lilyzono.icns"
  # Not a Developer ID signature: Apple silicon runs no code without one at all.
  codesign --force --sign - "$app/Contents/Frameworks/$library"
  codesign --force --sign - "$app"
  codesign --verify --deep --strict "$app"
  ditto -c -k --keepParent "$app" "$name.zip"
  files=("$name.zip")
fi
for file in "${files[@]}"; do sha256 "$file" > "$file.sha256"; done
cat "${files[@]/%/.sha256}"
