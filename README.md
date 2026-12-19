# Lilyzono

[![CI](https://github.com/lilyzono-world/lilyzono/actions/workflows/ci.yml/badge.svg)](https://github.com/lilyzono-world/lilyzono/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE) [![Release](https://img.shields.io/github/v/release/lilyzono-world/lilyzono)](https://github.com/lilyzono-world/lilyzono/releases)

**English** · [Tiếng Việt](README.vi.md)

[![Open Lilyzono Web — translate and letter manga in your browser](docs/brand/lilyzono-web.svg)](https://lilyzono.pages.dev/)

Lilyzono is a tool for reading, translating, cleaning and lettering manga pages. Detection, cleanup and lettering run locally with WebGPU or WebAssembly. Pages leave your device only if you choose an online translator.

- [Lilyzono Web](https://lilyzono.pages.dev/): reader, chapter scan, OCR, translation (Google, your own API key, Index-Translate 9B and Hy-MT3 on device, JVR for Japanese to Vietnamese), cleanup, lettering, PNG/PSD/ZIP export.
- [Windows app](https://github.com/lilyzono-world/lilyzono/releases/latest): carries the Studio, opens it in a WebView2 window with its own profile, with or without an internet connection, and checks for new versions. See [desktop/](desktop/README.md).
- [Engine](docs/engine.md): detection, cleanup and lettering as a small browser API, with a demo page.

User guide (Vietnamese): [docs/guides/huong-dan-su-dung.md](docs/guides/huong-dan-su-dung.md).

## Build from source

Install Node.js 22.18+ and stable Rust via rustup.

```sh
git clone https://github.com/lilyzono-world/lilyzono.git
cd lilyzono
rustup target add wasm32-unknown-unknown
npm ci
npm run build        # WASM engine + website into dist/site/
npm start            # http://127.0.0.1:4173/
```

`cargo run --release -- desktop` serves the same build through the local Rust server. The Windows app is built with `node tools/build_desktop.ts` after `npm run build`.

## Repository layout

| Path | Contents |
| --- | --- |
| [frontend/](frontend/) | TypeScript for the Studio and reader. [core/](frontend/core/) is the public engine API, [local-typeset/](frontend/local-typeset/) cleanup and lettering, [translation/](frontend/translation/) OCR, detection and translators. |
| [crates/](crates/) | Rust libraries: [pipeline](crates/pipeline/) (cleanup, OCR, detections, lettering, PDF, quality, LZP projects), [wasm-editor](crates/wasm-editor/) (Studio WASM), [reader-core](crates/reader-core/) & [wasm-reader](crates/wasm-reader/) (reader & scan WASM), [translation-core](crates/translation-core/), [js-text](crates/js-text/), [engine](crates/engine/), [psd](crates/psd/), [script-core](crates/script-core/), [xtask](crates/xtask/). |
| [server/](server/src/) | Rust HTTP server, local desktop mode and CLI tools. |
| [desktop/](desktop/) | Windows app (tao + wry WebView2). |
| [native/](native/) | LibTorch model backend, to become an optional component of the Windows app. |
| [site/](site/) | Hand-written static files of the website. The build assembles them with the bundles in `dist/site/` (not committed). |
| [functions/](functions/) | Cloudflare Pages Functions. |
| [demo/](demo/) | Standalone engine demo. |
| [tests/](tests/), [tools/](tools/) | Node test suite and build scripts. |
| [docs/](docs/README.md) | Architecture, guides and research notes. |

## Contributing

Bug reports, ideas and pull requests are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md), use the [issue forms](https://github.com/lilyzono-world/lilyzono/issues/new/choose) and report vulnerabilities privately as described in [SECURITY.md](SECURITY.md). Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).

## License

[MIT](LICENSE) for original Lilyzono code. Third-party code, models, fonts and trademarks keep their own terms: see [NOTICE.md](NOTICE.md) and [site/licenses](site/licenses/). This independent project is not sponsored by NVIDIA or any publisher. Only process works you have the right to use.
