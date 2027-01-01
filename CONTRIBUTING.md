# Contributing to Lilyzono

This repository is for the Lilyzono Windows app only. Studio runs in WebView2 from a local `studio.pack`. The website mentioned in the README is not developed or deployed here. Read the [repository map](docs/architecture/repository-layout.en.md) first; the [docs index](docs/README.md) lists the technical guides. Bạn có thể viết issue và PR bằng tiếng Việt.

## Set up

- Node.js 22.18+ (tools run TypeScript directly, and building the Windows app needs it on `PATH`); CI uses Node.js 22.
- Stable Rust with edition 2024 and the `wasm32-unknown-unknown` target.
- A C/C++ toolchain. On Windows with a GNU host, MinGW (`gcc.exe`, `dlltool.exe`) must be on `PATH`.
- Chrome, Chromium or Edge for browser tests (`npm ci` does not install one; set `CHROME_PATH` if it is not in the default location).

```sh
rustup target add wasm32-unknown-unknown
npm ci
npm run build                # Build WASM first, then assemble Studio in dist/site/
node tools/build_desktop.ts  # Package Studio and build the Windows executable
.\target\release\Lilyzono.exe
```

See the [Windows build notes](desktop/README.md) for WebView2 and toolchain requirements. `npm start` is an optional local preview of Studio, not a substitute for testing the app.

On PowerShell, call `npm.cmd` if the shell picks the PowerShell shim; no execution-policy change is needed.

## Where things go

- Hand-written Studio assets (CSS, icons, fonts, license texts, `_headers`) live in [site/](site/). `npm run build:web` copies them to `dist/site/` and adds hashed bundles, workers, the service worker and vendor runtimes. **Never commit `dist/`**; edit sources in [frontend/](frontend/) and [site/](site/).
- The repository has no JavaScript sources: write TypeScript or Rust. Scripts that no bundler handles (the Windows app's own pages) are TypeScript files whose types are removed by [tools/strip_types.ts](tools/strip_types.ts).
- [desktop/](desktop/) hosts Studio in WebView2. [docs/](docs/) contains developer documentation.

## Check your change

Run what your change touches:

```sh
npm run typecheck
npm run build && npm test                  # tests read the built Studio assets and WASM
cargo test --locked --release -p lilyzono-desktop  # Windows host changes
npm run test:e2e-browser                   # UI changes; also test:scene-browser, test:typeset-browser
cargo run --locked -p xtask -- wasm-budget # after a build: size limits of the two WASM files
cargo test --locked --workspace           # every crate in the root workspace, or -p <crate>
```

`npm run test:page-quality` measures finding, reading and cleaning text on drawn pages with the real models. Run it before and after a change to that processing; it takes about 20 minutes on a CPU. See [its README](tests/page-quality/README.md).

`cargo run --locked -p xtask -- lang-report` counts the lines of Rust and TypeScript.

Clippy runs in CI with `-D warnings` for every crate in the root workspace.

## Rules

1. One topic per pull request, from a feature branch. Fill in the pull request checklist; CI must pass. Pull requests are merged by maintainers once green.
2. Add a regression test for behavior changes (`tests/unit/*.test.cts` for unit tests, `tests/browser/*.browser.cts` for browser tests). Prefer generated masks and synthetic geometry over scans.
3. Never commit user images, manga pages you may not share, credentials, API keys, font files without an open license, model weights, `node_modules`, `target/` or `dist/`.
4. Preserve upstream notices. Contributions must be compatible with the Apache License 2.0. A new model needs a pinned source, license information and a documented download path; add it to [NOTICE.md](NOTICE.md).
5. When you move a file, update manifests, build tools, CI, test helpers and links in the same change.
6. For anything a user would notice, add a [release note](changes/README.md) in its own file (for example `changes/page-names.fixed.md`) and run `npm run notes`. Leave the shared changelog to the release PR.

For interface changes, rebuild the desktop package and check the changed state in the Windows app. Include a screenshot in the pull request. Report browser-only checks separately.

Technical invariants: keep detector coordinates in the original page's reference frame, mask edits confined to the selection, and the CPU path functional without WebGPU. Use full line bands (not just baseline width) when changing lettering. Build WASM before bundling Studio: HTML, workers and the service worker embed asset hashes.

## Secret scanning

Before pushing, review `git diff --cached` privately. With Gitleaks 8.30.0 installed, run `gitleaks git --staged --redact=100 --ignore-gitleaks-allow .` before committing, and `gitleaks git --log-opts="--all" --redact=100 --ignore-gitleaks-allow .` for local history. CI scans full history on pushes and pull requests, and Windows release publication requires a successful scan. This is a post-push check, not GitHub Push Protection. Repository admins should enable Secret Scanning and Push Protection in GitHub's code security settings.

If a real credential was exposed, revoke or rotate it immediately and contact the maintainers privately. Never post a secret in an issue or a scan report. Removing it from a later commit does not remove it from history.

## Windows releases

- Merging into `main` does not publish an app update. Test the packaged executable and `studio.pack` together before tagging a release.
- Bump `package.json` and `package-lock.json` together, then `desktop/Cargo.toml` and the root `Cargo.lock`. Run `npm run notes:release` to assemble [CHANGELOG.md](CHANGELOG.md) and commit the removed fragments with the new version. See [release steps](changes/README.md#preparing-a-release).
- Versions follow [Semantic Versioning](https://semver.org/). `package.json`, `desktop/Cargo.toml` (with the root `Cargo.lock`) and the changelog carry the same version. Pushing a `vX.Y.Z` tag builds the Windows app and publishes a GitHub Release with its SHA-256 checksum.

By taking part you agree to the [code of conduct](CODE_OF_CONDUCT.md). Report security problems privately ([SECURITY.md](SECURITY.md)).
