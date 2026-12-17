# Lilyzono

[![CI](https://github.com/lilyzono-world/lilyzono/actions/workflows/ci.yml/badge.svg)](https://github.com/lilyzono-world/lilyzono/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE) [![Release](https://img.shields.io/github/v/release/lilyzono-world/lilyzono)](https://github.com/lilyzono-world/lilyzono/releases)

**English** · [Tiếng Việt](README.vi.md)

[![Open Lilyzono Web — translate and letter manga in your browser](docs/lilyzono-web.svg)](https://lilyzono.pages.dev/)

Lilyzono reads, translates, cleans and letters comic pages you are allowed to work on. Text detection, artwork restoration and lettering run on your own device with WebGPU or WebAssembly; pages are not uploaded unless you pick an online translator.

| Use it | What you get |
| --- | --- |
| **[Lilyzono Web](https://lilyzono.pages.dev/)** | The full Studio in the browser: reader, chapter scan, OCR, translation (Google, your own API key, on-device Index-Translate 9B / Hy-MT3, JVR for Japanese → Vietnamese), cleanup, lettering and PNG/PSD/ZIP export. |
| **[Windows app](https://github.com/lilyzono-world/lilyzono/releases/latest)** | A Rust + WebView2 window for the Studio with its own profile and update notices. Extract the ZIP and run `Lilyzono.exe`. See [desktop/](desktop/README.md). |
| **[Engine](docs/engine.md)** | The detection, restoration and lettering modules as a small browser API with a local demo. |

New here? Read the [user guide (Vietnamese)](docs/guides/huong-dan-su-dung.md).

## Build from source

Install Node.js 22.14+ and stable Rust via rustup.

```sh
git clone https://github.com/lilyzono-world/lilyzono.git
cd lilyzono
rustup target add wasm32-unknown-unknown
npm ci
npm run build        # WASM engine + website into dist/site/
npm start            # http://127.0.0.1:4173/
```

`cargo run --release -- desktop` serves the same build through the Rust server with the Photoshop bridge. The Windows app is built with `cargo build --release --manifest-path desktop/Cargo.toml`.

## Repository layout

| Path | Contents |
| --- | --- |
| [frontend/](frontend/) | TypeScript for the Studio and reader. [core/](frontend/core/) is the public engine API, [local-typeset/](frontend/local-typeset/) cleanup and lettering, [translation/](frontend/translation/) OCR, detection and translators. |
| [crates/](crates/) | Rust libraries: [wasm-editor](crates/wasm-editor/) (WASM engine), [psd](crates/psd/), [script-core](crates/script-core/). |
| [server/](server/src/) | Rust HTTP server, local desktop mode, Photoshop bridge and packaging. |
| [desktop/](desktop/) | Windows app (tao + wry WebView2). |
| [native/](native/), [photoshop/](photoshop/) | Native model backend and the Photoshop plug-in. |
| [site/](site/) | Hand-written static files of the website. The build assembles them with the bundles in `dist/site/` (not committed). |
| [functions/](functions/) | Cloudflare Pages Functions. |
| [demo/](demo/) | Standalone engine demo. |
| [tests/](tests/), [tools/](tools/) | Node test suite and build scripts. |
| [docs/](docs/README.md) | Architecture, guides and research notes. |

## Contributing

Bug reports, ideas and pull requests are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md), use the [issue forms](https://github.com/lilyzono-world/lilyzono/issues/new/choose) and report vulnerabilities privately as described in [SECURITY.md](SECURITY.md). Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).

## License

[MIT](LICENSE) for original Lilyzono code. Third-party code, models, fonts and trademarks keep their own terms: see [NOTICE.md](NOTICE.md) and [site/licenses](site/licenses/). This independent project is not sponsored by NVIDIA or any publisher. Only process works you have the right to use.
