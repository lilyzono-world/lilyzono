# Lilyzono

[![CI](https://github.com/lilyzono-world/lilyzono/actions/workflows/ci.yml/badge.svg)](https://github.com/lilyzono-world/lilyzono/actions/workflows/ci.yml) [![License: Apache 2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE) [![Release](https://img.shields.io/github/v/release/lilyzono-world/lilyzono)](https://github.com/lilyzono-world/lilyzono/releases)

[Tiếng Việt](README.md) · **English**

[![Download for Windows](docs/brand/download-windows.svg)](https://github.com/lilyzono-world/lilyzono/releases/latest/download/Lilyzono-Windows-x64.zip)

Linux x64: [**.deb**](https://github.com/lilyzono-world/lilyzono/releases/latest/download/Lilyzono-Linux-x64.deb), [**.tar.gz**](https://github.com/lilyzono-world/lilyzono/releases/latest/download/Lilyzono-Linux-x64.tar.gz) · macOS 14 or newer, Apple silicon: [**.zip**](https://github.com/lilyzono-world/lilyzono/releases/latest/download/Lilyzono-macOS-arm64.zip)

Lilyzono reads, translates, cleans and letters manga pages. Text detection, cleanup and lettering run on your own device. A page or its text leaves the device only when you choose an online translator.

**It works on slower computers and without an NVIDIA card.** For scanning, cleaning and typesetting, a slower computer only takes longer; the quality stays the same because the app uses the same models. An NVIDIA card only adds speed: see the [measured times](#example-and-speed). [Translation models that run on your device](#translators) do need enough RAM; with less, choose a lighter model or translate online.

The app opens without a connection. On Windows detection and cleanup run on the GPU (DirectML, or CUDA on NVIDIA cards) or the CPU; on Linux and macOS they run on the CPU. The app tells you about new versions: on Windows **Update** installs them, on Linux and macOS it opens the download page. Installation steps are [below](#install-the-app).

## Example and speed

| Original | Text removed | Lettered |
| --- | --- | --- |
| ![Original page with Japanese dialogue](docs/images/example-raw.webp) | ![The same page with the text removed](docs/images/example-clean.webp) | ![The same page with Vietnamese dialogue](docs/images/example-lettered.webp) |

The three images come from app 0.9.4 with **Remove SFX** selected, so the sound effects are erased too; the Vietnamese lines were typed in. The page is shown with permission and is not covered by this repository's license.

Time for this page (1411 × 2000, 7 lines of dialogue, sound effects kept):

| Step | With NVIDIA | Without NVIDIA |
| --- | --- | --- |
| Scan (find and read text) | 7.4 s | 26.5 s |
| Clean | 2.1 s | 8.7 s |
| Typeset | 0.2 s | 0.2 s |
| **All three** | **9.8 s** | **35.3 s** |
| First page after opening the app | 12.0 s | 47.2 s |

Translation with an API key is not included: it depends on the provider, the model and the connection.

Measured in the Windows app 0.9.3 on a laptop with an RTX 4060 8 GB, a Core i7-13650HX and 24 GB RAM. The table holds the median of the three pages after the first. The NVIDIA column uses DirectML, without the CUDA pack. The other column is the same computer with **Without NVIDIA** selected and the GPU turned off, without the CPU acceleration pack.

## What it does

1. **Open** images, CBZ, ZIP, PDF, PSD/PSB or a Lilyzono project (LZP).
2. **Scan** the page: finds balloons, free text and sound effects, and reads the source text.
3. **Clean** the original text and restore the artwork behind it.
4. **Translate**, or type and paste your own lines (TXT, DOCX, XLSX).
5. **Typeset** the translation into the page and adjust it.
6. **Export** PNG, PSD with separate layers, CBZ, PDF or ZIP, or save the project as LZP and continue later.

**Translate & Typeset** runs the whole chain, for one page or for all of them.

In the Studio:

- The **Dialogue** tab lists every line with its number, source text and translation. Both are edited in place, and the numbers match the boxes on the page.
- Selecting a line opens a style bar over the page: font, size, colours, outline, direction, alignment and spacing.
- Boxes can be moved and resized on the page. The text follows its box while you drag.
- **Layers** holds the image layers, with brush, eraser and clone stamp.
- The translation model is chosen at the top of the window. **Settings** has two tabs: **API Key** for the provider and key, and text removal.

## Translators

| Translator | Runs | Needs |
| --- | --- | --- |
| Google Translate | Online | Nothing, no key |
| Gemini, OpenAI, OpenRouter, DeepSeek, Groq, Claude or any OpenAI-compatible server | Online | Your own API key |
| JVR 7 Lite, JVR 9 Quality, JVR 7 (Japanese → Vietnamese) | On your device | 4.2, 6.7 or 15.8 GB download; 8, 12 or 24 GB RAM |
| Hy-MT3 1.8B (Japanese → Vietnamese or English) | On your device | About 1.4 GB download, 8 GB RAM |
| Index-Translate 9B | On your device | 5.8 GB download, 16 GB RAM |

Models download once, on first use, and are not part of this repository.

## Install the app

Older versions and the SHA-256 files to check downloads against are on the [release page](https://github.com/lilyzono-world/lilyzono/releases/latest). More in [desktop/README.md](desktop/README.md).

### Windows

1. Download [`Lilyzono-Windows-x64.zip`](https://github.com/lilyzono-world/lilyzono/releases/latest/download/Lilyzono-Windows-x64.zip).
2. Extract the whole ZIP and open `Lilyzono.exe`.

It needs Windows 10 or 11 x64 and the [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/). The builds are not code-signed, so Windows may warn at the first start.

### Linux

It needs an x64 computer and WebKitGTK 4.1, which Ubuntu 22.04, Debian 12 and newer versions have. Download [`Lilyzono-Linux-x64.deb`](https://github.com/lilyzono-world/lilyzono/releases/latest/download/Lilyzono-Linux-x64.deb) and install it:

```sh
sudo apt install ./Lilyzono-Linux-x64.deb
```

On other distributions install their WebKitGTK 4.1 package, extract [`Lilyzono-Linux-x64.tar.gz`](https://github.com/lilyzono-world/lilyzono/releases/latest/download/Lilyzono-Linux-x64.tar.gz) and run `lilyzono/Lilyzono`. If the window stays blank with the NVIDIA driver, start it with the environment variable `WEBKIT_DISABLE_DMABUF_RENDERER=1`.

### macOS

It needs macOS 14 or newer and Apple silicon (M1 or later). There is no version for Intel Macs.

1. Download [`Lilyzono-macOS-arm64.zip`](https://github.com/lilyzono-world/lilyzono/releases/latest/download/Lilyzono-macOS-arm64.zip), open it and move Lilyzono to Applications.
2. The app is not notarized by Apple, so macOS refuses the first start. Go to **System Settings → Privacy & Security**, scroll down and press **Open Anyway**. This is needed once per version.

User guide (Vietnamese): [docs/guides/huong-dan-su-dung.md](docs/guides/huong-dan-su-dung.md). Changes in each version: [CHANGELOG.md](CHANGELOG.md).

## Build from source

Install Node.js 22.18 or later and stable Rust through rustup.

```sh
git clone https://github.com/lilyzono-world/lilyzono.git
cd lilyzono
rustup target add wasm32-unknown-unknown
npm ci
npm run build        # Rust to WASM, then the website into dist/site/
npm start            # http://127.0.0.1:4173/
```

After `npm run build`, build the app with:

```sh
node tools/build_desktop.ts   # the program and studio.pack in target/release/
desktop/package.sh            # Linux and macOS: the packages
```

## How the code is arranged

Rust does the processing; TypeScript draws the interface and passes data to it. The web Studio and the app share the same Rust code.

| Path | Contents |
| --- | --- |
| [crates/pipeline](crates/pipeline/) | Page processing: detection results, OCR, cleanup, lettering, PDF and projects |
| [crates/wasm-editor](crates/wasm-editor/), [crates/wasm-reader](crates/wasm-reader/) | The Rust code compiled to WebAssembly for the Studio and the reader |
| [crates/engine](crates/engine/) | Detection and cleanup models in the app, with ONNX Runtime |
| [crates/](crates/) | Other libraries: reader, translation rules, PSD, scripts, build tasks |
| [desktop/](desktop/) | The app for Windows, Linux and macOS |
| [frontend/](frontend/), [site/](site/) | Interface in TypeScript, and the static files of the website |
| [tests/](tests/), [tools/](tools/) | Tests and build scripts |

The full map is in [docs/architecture/repository-layout.md](docs/architecture/repository-layout.md), and the other technical documents are listed in [docs/](docs/README.md). The detection, cleanup and lettering code can also be used in your own page: see the [engine API](docs/engine.md).

## Contributing

Bug reports, ideas and pull requests are welcome, in English or Vietnamese. Start with [CONTRIBUTING.md](CONTRIBUTING.md) and the [issue forms](https://github.com/lilyzono-world/lilyzono/issues/new/choose). Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md). Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).

## License

[Apache License 2.0](LICENSE) for original Lilyzono code. Third-party code, models, fonts and trademarks keep their own terms: see [NOTICE.md](NOTICE.md) and [site/licenses](site/licenses/). This independent project is not sponsored by NVIDIA or any publisher. Only process works you have the right to use.

## Web version

The same Studio and a chapter reader in the browser, with WebGPU or WebAssembly and nothing to install: [lilyzono.pages.dev](https://lilyzono.pages.dev/).
