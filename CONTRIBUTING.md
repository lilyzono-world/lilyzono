# Contributing to Lilyzono

Thanks for helping. Lilyzono is one repository for the web Studio, the Windows app, the Photoshop plug-in, the native backend and the engine they share. Read the [repository map](docs/architecture/repository-layout.md) first; the [docs index](docs/README.md) lists the technical guides. Bạn có thể viết issue và PR bằng tiếng Việt.

## Set up

- Node.js 22.18+ (tools run TypeScript directly); CI uses Node.js 22.
- Stable Rust with edition 2024 and the `wasm32-unknown-unknown` target.
- A C/C++ toolchain for the server and libclang for [native](native/README.md). On Windows with a GNU host, MinGW (`gcc.exe`, `dlltool.exe`) must be on `PATH`.
- Chrome, Chromium or Edge for browser tests (`npm ci` does not install one; set `CHROME_PATH` if it is not in the default location).

```sh
rustup target add wasm32-unknown-unknown
npm ci
npm run build      # build:editor (Rust → dist/site/assets/koharu-page.wasm) + build:web (dist/site/)
npm start          # serve dist/site on http://127.0.0.1:4173/
```

On PowerShell, call `npm.cmd` if the shell picks the PowerShell shim; no execution-policy change is needed.

## Where things go

- Hand-written website files (HTML pages, CSS, icons, fonts, license texts, `_headers`, `_redirects`) live in [site/](site/). `npm run build:web` copies them to `dist/site/` and adds hashed bundles, workers, the service worker and vendor runtimes. **Never commit `dist/`**; edit sources in [frontend/](frontend/) and [site/](site/).
- The public engine API is [frontend/core/](frontend/core/); keep it working when you change shared modules in `frontend/local-typeset/` or `frontend/translation/` (`tests/typeset.test.cjs` and `tests/restore.test.cjs` cover it). Try it with `npm run build:demo && npm run start:demo`.
- [desktop/](desktop/) is the Windows app; [docs/](docs/) is developer documentation, not the website.

## Check your change

Run what your change touches:

```sh
npm run typecheck
npm run build && npm test                  # tests read the built site and WASM
npm run test:e2e-browser                   # UI changes; also test:scene-browser, test:typeset-browser
cargo test --locked --manifest-path crates/wasm-editor/Cargo.toml
cargo test --locked --bin lilyzono-web && cargo test --locked -p lilyzono-script
cargo test --locked --release --manifest-path native/Cargo.toml -j 2
cargo test --locked --release --manifest-path desktop/Cargo.toml   # Windows only
```

Clippy runs in CI with `-D warnings` for the server, script and WASM crates.

## Rules

1. One topic per pull request, from a feature branch. Fill in the pull request checklist; CI must pass. Pull requests are merged by maintainers once green.
2. Add a regression test for behavior changes (`*.test.cjs` for unit tests, `*.browser.cjs` for browser tests). Prefer generated masks and synthetic geometry over scans.
3. Never commit user images, manga pages you may not share, credentials, API keys, font files without an open license, model weights, `node_modules`, `target/` or `dist/`.
4. Preserve upstream notices. Contributions must be compatible with the MIT license. A new model needs a pinned source, license information and a documented download path; add it to [NOTICE.md](NOTICE.md).
5. When you move a file, update manifests, build tools, CI, test helpers and links in the same change.
6. Add a line under **Unreleased** in [CHANGELOG.md](CHANGELOG.md) for anything a user would notice.

Technical invariants: keep detector coordinates in the original page's reference frame, mask edits confined to the selection, and the CPU path functional without WebGPU. Use full line bands (not just baseline width) when changing lettering. Build WASM before the website: HTML, workers and the service worker embed asset hashes.

## Releases and deployment

- Every push to `main` builds the website and deploys `dist/site/` with [functions/](functions/) to Cloudflare Pages ([deploy-web.yml](.github/workflows/deploy-web.yml)).
- Versions follow [Semantic Versioning](https://semver.org/). `package.json`, `desktop/Cargo.toml` and the changelog carry the same version. Pushing a `vX.Y.Z` tag builds the Windows app and publishes a GitHub Release with its SHA-256 checksum.
- Photoshop and Native packages are built locally (`lilyzono-web package-photoshop`, [tools/package_native.py](tools/package_native.py)) into `dist/downloads/` and attached to a GitHub Release; [site/_redirects](site/_redirects) points the website's download links there.
- The Docker image serves a prebuilt `dist/site/`; run `npm run build` before `docker build`.

By taking part you agree to the [code of conduct](CODE_OF_CONDUCT.md). Report security problems privately ([SECURITY.md](SECURITY.md)).
