# Repository map

**English** | [Tiếng Việt](repository-layout.md)

## Principles

- Interface code and libraries are apart; modules are kept together by feature.
- The repository develops the Windows app only. Studio is the interface embedded in WebView2, packed with the app in `studio.pack`.
- The address of Studio, the names of the binaries and the layout of the release package do not change just because source code moves.
- New code goes into the folder with that responsibility. Do not bring back a `web/` folder that collects several kinds of apps.

## Main folders

| Folder | Responsibility |
| --- | --- |
| [frontend](../../frontend/) | TypeScript, HTML and workers of Studio |
| [crates/psd](../../crates/psd/) | Reads and writes PSD and its text layers |
| [crates/script-core](../../crates/script-core/) | Reads translations in TXT, DOCX and XLSX |
| [crates/pipeline](../../crates/pipeline/) | Page processing shared by Studio (through WASM) and the Windows engine (directly): HighRes input and post-processing, text removal (`cleanup`: masks, paper sampling, redrawing speed lines, LaMa patches and tone), OCR and text box detection and placing text read by the browser, font names (`font_names`), lettering (`lettering`: layout, horizontal, vertical and curved text, SFX expansion), PDF import and export (`pdf`), quality checks (`quality`), find and replace in dialogue (`find`), understanding what is typed or said to LilyDive without a model (`request`), and the LZP manifest, archive filter and old regions with the PSD layer matrix (`project`) |
| [crates/wasm-editor](../../crates/wasm-editor/) | The WebAssembly core of Studio (`koharu-page.wasm`): wraps `crates/pipeline`, `crates/translation-core`, `crates/psd` and `crates/script-core` for the browser |
| [crates/translation-core](../../crates/translation-core/) | Translation rules: prompts and answer checks for API, Vision and JVR, characters and forms of address, past lines of a series. The browser calls it through `crates/wasm-editor` |
| [crates/js-text](../../crates/js-text/) | The JavaScript rules for strings and numbers that code moved to Rust has to keep |
| [crates/engine](../../crates/engine/) | The engine of the Windows app: runs HighRes, LaMa, the light comic detector and MangaOCR with ONNX Runtime (CUDA, DirectML or CPU) for Studio at `https://lilyzono-engine.localhost` |
| [crates/xtask](../../crates/xtask/) | Commands for developers: the size limit of the WASM file (`wasm-budget`), Rust and TypeScript line counts (`lang-report`) and the Studio package for the Windows app (`studio-pack`) |
| [vendor/tinyasr](../../vendor/tinyasr/) | Speech recognition for the engine, copied unchanged from its own project |
| [site](../../site/) | Static source files of Studio (CSS, icons, fonts, licenses, `_headers`) |
| `dist/` | Build output, not committed: `dist/site` (what `studio.pack` is made from), `dist/app-fonts` |
| [desktop](../../desktop/) | The Windows app (Rust, tao + wry WebView2); `desktop/pages/` holds the TypeScript of the start screen and the update notice; `desktop/offline/` pins the web fonts and the model for reading English that ship with Studio in `studio.pack` |
| [tools](../../tools/) | Building, packaging and preparing releases |
| [tests](../../tests/) | Unit tests, browser tests, helpers and fixtures |
| [docs](../README.md) | Architecture, guides, research and history |

Shared settings are in the root: [Cargo](../../Cargo.toml), [npm](../../package.json) and [TypeScript](../../tsconfig.json). [tools](../../tools/tsconfig.json) and [desktop/pages](../../desktop/pages/tsconfig.json) have a `tsconfig.json` of their own that extends the one in the root.

## Finding interface code by feature

Every folder in [frontend](../../frontend/) is one feature, with both its interface and its calls to the Rust core.

| Folder | Contents |
| --- | --- |
| [lily-dive](../../frontend/lily-dive/) | LilyDive: the bar, reading the Studio screen, the rules for what it may press, recording speech |
| [agent](../../frontend/agent/) | The Agent tab and the commands sent to ChatGPT, Ollama, LM Studio, Claude Code and Gemini CLI through the app |
| [editor](../../frontend/editor/) | The workspace: state, forms, running each step, the lettering session (`session`), editing dialogue, text boxes, masks, comparing, find and replace |
| [batch](../../frontend/batch/) | Batch: the queue and exporting several chapters |
| [library](../../frontend/library/) | The bookshelf tab: comics in a folder of the computer, and those found in web sources |
| [companion](../../frontend/companion/) | Companion: translating over another window and scanning a chapter |
| [page-worker](../../frontend/page-worker/) | The worker that processes a whole page and what calls it: finding, reading and removing text |
| [detection](../../frontend/detection/) | Finding balloons and text: HighRes, page layout, text outside balloons |
| [ocr](../../frontend/ocr/) | Reading text: MangaOCR, Korean, Chinese and English line by line, finding a page's language, text outside balloons, the text reader built into the browser |
| [cleanup](../../frontend/cleanup/) | Removing text: masks, paper, speed lines, LaMa |
| [lettering](../../frontend/lettering/) | Lettering and fonts |
| [translation](../../frontend/translation/) | Translating with an API, Google or a model on this computer; names and terms, forms of address, past lines of a series |
| [quality](../../frontend/quality/) | Quality checks and text style presets |
| [project](../../frontend/project/) | LZP projects, drafts, PSD, PDF, CBZ, saving folders, cutting long strips |
| [layer-editor](../../frontend/layer-editor/) | Editing picture layers |
| [models](../../frontend/models/) | Downloading and loading models, choosing the GPU, calling the engine of the Windows app |
| [core](../../frontend/core/) | Loading the WASM core and passing pictures and coordinates to Rust |
| [pages](../../frontend/pages/) | The HTML frame and the parts of the main page |
| [types](../../frontend/types/) | Domain types and shared declarations |

The root of `frontend/` holds only what all of Studio uses: `app.ts` (the entry point), `app-shell.ts` (when it runs in the Windows app), `app-mode.ts` (Read/Edit), `onboarding.ts`, `theme.ts`, `status.ts`, `thinking-progress.ts` and the texts in two languages (`i18n.ts`, `messages-en.ts`).

## Source code and build output

`npm run build` runs `build:editor` and then `build:web`. All output is in `dist/` and is not committed.

| Source or tool | Output |
| --- | --- |
| [site](../../site/) | Copied as it is to `dist/site/`; the build adds the `?v=` hashes to the HTML in the copy |
| [frontend/pages](../../frontend/pages/) + [build_frontend.ts](../../tools/build_frontend.ts) | `dist/site/index.html` |
| TypeScript in [frontend](../../frontend/) | Bundles and chunks, workers and `sw.js` in `dist/site/` |
| CSS sources in [site](../../site/) | Bundled CSS with a hash in `dist/site/assets/bundles/` |
| [crates/wasm-editor](../../crates/wasm-editor/) + [build_wasm_editor.ts](../../tools/build_wasm_editor.ts) | `dist/site/assets/koharu-page.wasm` |
| [desktop/pages](../../desktop/pages/) + [desktop/build.rs](../../desktop/build.rs) | Scripts embedded in `Lilyzono.exe` (building needs Node.js) |

After a change in Rust, build the WASM before the web part, because the HTML, the workers and the service worker use the hashes of the files.

## Cargo boundaries

- `Cargo.toml` in the root is a workspace of all crates in `crates/` and of `desktop/`. There is one `Cargo.lock` and one `target/`; `cargo test --workspace` runs everything, `-p <crate>` one crate.
- Profiles are set in the root only: `release` for the app and `wasm` (based on `release`, optimized for size) for the WASM core of Studio.

## Tests and local data

Tests are TypeScript in CommonJS form (`.cts`), which Node 22.18+ runs without compiling. Unit tests (`*.test.cts`, names in snake_case) are in [tests/unit](../../tests/unit/), browser tests (`*.browser.cts`) in [tests/browser](../../tests/browser/), and the drawn pages that measure quality in [tests/page-quality](../../tests/page-quality/). The bundling helpers are in [tests/helpers](../../tests/helpers/); frontend tests share the simulated page in [helpers/frontend-harness.cts](../../tests/helpers/frontend-harness.cts), and browser tests also use [helpers/browser-support.cts](../../tests/helpers/browser-support.cts). Sample pictures are in [tests/fixtures](../../tests/fixtures/). The layout test checks the paths of the manifests.

Build folders, dependency caches, models and output are not source code. Do not move or delete them when reorganizing the repository. Fonts, pictures and user data that git does not track are handled separately; do not run `git add .` automatically.

See [CONTRIBUTING](../../CONTRIBUTING.md) for the build and test commands.
