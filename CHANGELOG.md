# Release history

## Unreleased

- New `crates/engine`: the Windows app can run HighRes detection and LaMa cleanup itself with ONNX Runtime instead of in WebView2. Studio sends it tensors through `https://lilyzono-engine.localhost`, an address that only exists inside the app, and keeps using WebGPU or WASM in browsers or when the engine is unavailable. The Windows package now includes ONNX Runtime 1.24.4 with DirectML (`onnxruntime.dll`, `DirectML.dll`, licenses in `licenses/`). Detection sends the page's RGB bytes, which the engine resizes with the same Rust code as Studio, instead of the 44 MB input tensor. Each engine request is logged to `%LOCALAPPDATA%\Lilyzono\engine\engine.log`. Settings come from measurements on an RTX 4060 laptop: DirectML runs HighRes in about 4.1 s with graph fusion off, CUDA (when present) in 2.4 s with TF32 off and the GPU arena shrunk after each page. LaMa's 5-D DFT MatMuls fail on DirectML, so the engine rewrites them as Squeeze, MatMul with the transposed matrix and Unsqueeze before loading (same output, 88 ms per 512 window). Model downloads are checked against SHA-256 pins. Model downloads used to panic before connecting (ureq was left on rustls, which is not built); they now use the Windows certificate store. On machines with an NVIDIA driver the app can fetch an optional CUDA pack (ONNX Runtime 1.24.4 GPU, CUDA 12.9, cuDNN 9.10; 15 files, 2.2 GB, about 1.5 GB downloaded from the official PyPI wheels with range requests, each file checked by SHA-256). It is used from the next start; HighRes then takes 2.6 s instead of 4.3 s on an RTX 4060. If CUDA fails, the app notes it and goes back to DirectML.
- In the app, the cleanup settings offer the CUDA pack when the engine finds an NVIDIA driver, with a progress bar and a note to restart the app once it is downloaded.
- The 7,300-line frontend test file was split by topic (analytics, cleanup and OCR, Studio, reader, browser models, translation services, library and backup, site pages) with its shared setup in `tests/helpers/frontend-harness.cts`.

## [v0.6.1](https://github.com/lilyzono-world/lilyzono/tree/v0.6.1) — Faster on laptops with two GPUs

- The app asks Windows for the high-performance GPU, so WebGPU detection and cleanup run on the NVIDIA or AMD card instead of the integrated one. On a test laptop, HighRes detection took 7 s on its RTX 4060 and 160 s on its Intel UHD graphics.
- The window title shows the open chapter and page.
- Rust code is formatted with rustfmt and CI checks it. The `psd` and `script-core` crates use the standard `src/` layout, and every package declares the MIT license. Added `.editorconfig`.
- Removed the unused Studio client for the Native backend and the outdated Qt plan in `docs/archive`.
- Text detection (Layout HighRes) runs on the GPU again. Since the switch to GPU mask output it failed on every page and quietly fell back to the CPU, so a page took about 55 s on an RTX 4060; it now takes about 6.6 s from detection to lettering.
- Vietnamese lettering keeps common two-syllable words such as "chiến đấu" on one line when the balloon has room.
- Added `tests/pipeline_benchmark.browser.cts` to time each pipeline stage on a folder of pages, and `tools/ort-bench`, a native ONNX Runtime timer for the layout and LaMa models.

## [v0.6.0](https://github.com/lilyzono-world/lilyzono/tree/v0.6.0) — Studio layout for the app

- Studio opens in a layout made for the app: one toolbar from scanning to typesetting, a clear This page / All pages switch and the Ctrl+Enter shortcut on the main button.
- Rendered, clean, original, compare and mask views are always one click away, and each tool shows its shortcut key.
- Progress and errors appear as a small card over the page instead of pushing it down. The web Studio in a browser is unchanged.
- The web Studio, server, native backend and engine moved here from `lilyzono-web`, replacing the hand-copied engine subset. The engine API now lives in `frontend/core/` and builds on the same modules as the Studio. Core fixes kept: lettering presets accept RGB arrays, the LaMa worker only loads the pinned model.
- Website sources moved to `site/`; builds go to `dist/` and are no longer committed. Pushes to `main` deploy the website to Cloudflare Pages. Download packages are served from GitHub Releases.
- Removed Lilyzono for Photoshop: the plug-in, its local bridge (`lilyzono-web photoshop`, port 16343), `package-photoshop`, the download link and "Send to Photoshop". PSD import and export in the Studio are unchanged.
- Removed unused code: the withdrawn Accelerator build helper, the Vercel sandbox backend, `render.yaml` and a duplicate Python dev server. Tests use snake_case names; helpers and fixtures live in `tests/helpers` and `tests/fixtures`. Brand artwork moved to `docs/brand`.
- Tests, test helpers and the benchmark script are TypeScript (`.cts`, run directly by Node 22.18+), and the engine demo is `demo/demo.ts`, type-checked against `frontend/core`. The repository no longer contains hand-written JavaScript.
- Lilyzono Native is no longer a separate download: the web Studio needs nothing installed, and Native is moving into the Windows app as an optional component. Removed the `native.html` page and its download links; old links redirect to the home page.
- Developer docs moved to `docs/`; new English README, contributing guide, notices and engine guide.

## [v0.5.0](https://github.com/lilyzono-world/lilyzono/tree/v0.5.0) — Smoother desktop app

- A start-up screen is shown while Studio loads, so the window no longer opens blank. It says when you are offline and keeps retrying.
- Update notices: the app checks GitHub Releases at start and every six hours, then shows what's new with Download, Later and Skip this version. It never downloads or installs anything by itself.
- The window reopens at its last size, position and maximized state, and never off-screen after a monitor is unplugged.
- Project health files: issue and pull request templates, security policy, code of conduct and monthly Dependabot updates. `package.json` now reports the same version as the desktop release.

## [v0.4.0](https://github.com/lilyzono-world/lilyzono/tree/v0.4.0) — Lilyzono Desktop

- Windows x64 application written in Rust, using WebView2 to open the live Studio with a dedicated user profile. The Studio UI and model downloads require network access.
- Windows builds, tests and GitHub Releases for version tags, including a SHA-256 checksum. The accompanying Studio update was deployed at revision `3e81183`; the hosted UI can change independently.

## [v0.3.0](https://github.com/lilyzono-world/lilyzono/tree/v0.3.0) — Display lettering

- Detect large freestanding effects and titles independently of the dialogue preset. Prefer 000 ObelixPro TB and scale the white outline to the final size. Preserve explicit edits and balloon dialogue.

## [v0.2.0](https://github.com/lilyzono-world/lilyzono/tree/v0.2.0) — Canvas typesetting

- Studio glyph painting, local font loading, Vietnamese balloon fitting, PNG export, synthetic sample page and bilingual usage guides.

## [v0.1.0](https://github.com/lilyzono-world/lilyzono/tree/v0.1.0) — Open-source core

- Browser-based HighRes detection, mask inspection, WebGPU/CPU restoration and Rust/WASM layout.
