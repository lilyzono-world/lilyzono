[Tiếng Việt](README.vi.md) · **English** · [Français](README.fr.md)

<h1 align="center">Lilyzono</h1>

[![CI](https://github.com/lilyzono-world/lilyzono/actions/workflows/ci.yml/badge.svg)](https://github.com/lilyzono-world/lilyzono/actions/workflows/ci.yml) [![License: Apache 2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE) [![Release](https://img.shields.io/github/v/release/lilyzono-world/lilyzono)](https://github.com/lilyzono-world/lilyzono/releases)

<p align="center">
  <a href="#companion"><img src="desktop/assets/pet/idle.webp" width="20%" align="middle" alt="Companion"><img src="docs/brand/tagline-en.svg" width="79%" align="middle" alt="Read translated comics from any platform right on your computer"></a>
</p>

[![Download for Windows](docs/brand/download-windows.svg)](https://github.com/lilyzono-world/lilyzono/releases/latest/download/Lilyzono-Windows-x64.zip)

Lilyzono is a Windows app for translating manga, manhwa and manhua. Use **Studio** to clean, translate and letter a page or a whole chapter. Just want to read? Turn on [**Companion**](#companion) to see translations right over the comic in its own window.

![A page in the Studio: the Japanese text is found, removed and replaced with English](docs/images/example-demo-en.webp)

- **Runs on your computer.** Finding, removing and lettering text sends no picture anywhere, and works offline once the models are downloaded.
- **No NVIDIA card needed.** A slower computer only takes longer to scan and clean; the quality is the same because the app uses the same models. See the [measured times](#example-and-speed).
- **Translate your way.** Google Translate, your own API key, a model on your computer, or lines you wrote yourself.
- **From Japanese, Korean or Chinese** into Vietnamese, English, Spanish, Portuguese, Indonesian, French, German or Italian. [Which translator does what](#translators).

## Companion

Since v0.9.8, you can read in your browser or comic reader without importing pages into Studio. The translation disappears as you scroll. When you stop, Lilyzono translates the part of the comic now in view.

1. In Studio, choose Google Translate, your API key or a local model, then click **Companion**.
2. Select the window showing the comic. Drag over the preview to mark the page, or keep the whole window selected.
3. Click **Start translating**. You can minimize Studio and keep reading as usual.

**Click the character** to pause or resume translation. **Drag** it out of the way if it covers any text. **Right-click** to show the original, change the area or window, or return to Studio.

In Companion, Google Translate and API providers receive only the text Lilyzono reads, never an image of the window.

### Live translation and Scan chapter (development build)

- **Live translation** defaults to **Fast**, which covers text with a nearby background colour. Choose **Quality** to restore the background instead. Companion reuses matching parts of the view and translations within a session. Right-click the character for stage timings and token counts when the provider reports them.
- **Scan chapter** needs no translator. Start at the top of the chapter, choose the window and mark the comic area without toolbars. Choose **Auto-scroll**, scroll manually or turn pages manually. For spreads, choose which half comes first. Click **Start scan** and keep the window visible. If scrolling manually, leave some overlap and wait for the capture count to advance.
- Click **Finish** before crossing into another chapter, especially in continuous readers. If overlap is lost, scroll back a little and resume. Lilyzono joins and cuts the captures locally at the displayed resolution, using temporary storage. Check flagged cuts and split, join or remove pages before import. Studio accepts up to 50 pages in a set.
- Turn off automatic opening in translation settings to always review the scan. Capture never calls a translation API. **Translate the next scan** is off by default. If enabled, the new pages are translated after import using Studio’s translator and image-sharing rules.

## Install

You need a 64-bit Windows 10 or 11 computer. No Node.js, Rust or other programming tools are needed.

### First install

1. **Download the app.** Click [`Lilyzono-Windows-x64.zip`](https://github.com/lilyzono-world/lilyzono/releases/latest/download/Lilyzono-Windows-x64.zip). The file is about 46 MB and usually lands in your **Downloads** folder.
2. **Extract it.** Right-click the ZIP file, choose **Extract All…**, then click **Extract**. Windows makes a `Lilyzono-Windows-x64` folder next to the ZIP.
   - Extract first. If you double-click `Lilyzono.exe` inside the ZIP, the app is missing the files that come with it (`studio.pack`, `onnxruntime.dll`, `DirectML.dll`) and does not work.
   - Keep the folder somewhere of your own, such as **Documents** or **Desktop**, not in `C:\Program Files`. Under `Program Files` the app cannot install its own updates.
3. **Open the app.** Go into the extracted folder and double-click **`Lilyzono.exe`**.
4. **If Windows warns you.** The builds are not code-signed, so at the first start Windows may show a blue **"Windows protected your PC"** box. Click **More info**, then **Run anyway**. To be sure the file was not changed, check its SHA-256 against the one on the [release page](https://github.com/lilyzono-world/lilyzono/releases/latest) before opening it.
5. **First use.** The app opens its **Quick guide** with a practice page. The first time you scan a page, the app downloads the models that find, read and remove text; those for finding and removing are about 380 MB, so this first time needs a connection. After that these steps work offline.

### Make a shortcut

Right-click `Lilyzono.exe` and choose **Send to → Desktop (create shortcut)**. On Windows 11, choose **Show more options** first to see it. Then open the app from the icon on your desktop. Do not move `Lilyzono.exe` on its own: it must stay in the same folder as the files that came with it.

### If the app does not open

- **"Lilyzono could not start…"**: the computer lacks the [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/). Windows 11 has it; Windows 10 usually has it if Edge is up to date. If not, download the **Evergreen Bootstrapper** from that page, install it and open the app again.
- **Nothing happens on double-click**: check that you extracted the ZIP (step 2) and that `Lilyzono.exe` sits next to `studio.pack`.
- Still stuck? [Report it](https://github.com/lilyzono-world/lilyzono/issues/new/choose) with your Windows version and the message you saw.

### Update and remove

- **Update**: when a new version is out, the app shows a notice. Press **Update** and the app downloads, checks and installs it, then offers to restart. If the button says **Download** (the app folder is not writable), download the new ZIP and extract it over the old folder.
- **Remove**: close the app and delete the extracted folder. Drafts, settings and downloaded models are in `%LOCALAPPDATA%\Lilyzono`; delete that folder too to remove everything. Save your projects or export your pages first.

How to use it, step by step: [user guide](docs/guides/user-guide.md). Changes in each version: [CHANGELOG.md](CHANGELOG.md).

## Example and speed

| Original | Text removed | Lettered |
| --- | --- | --- |
| ![Original page with Japanese dialogue](docs/images/example-raw.webp) | ![The same page with the text removed](docs/images/example-clean.webp) | ![The same page with English dialogue](docs/images/example-lettered-en.webp) |

**Remove SFX** is selected, so the sound effects are erased too. The cleaned and lettered pages and the recording at the top of this page were made with the Studio in development after v0.9.9, in a browser: the English lines were typed in and drawn in fonts that come with the app, and the two captions on the drawing were given wider boxes by hand. The recording leaves out the waiting, about 4 minutes to detect and read and about 1 minute to clean on 4 CPU cores without the app's native engine. The page is shown with permission and is not covered by this repository's license.

Time for this page (1411 × 2000, 7 lines of dialogue, sound effects kept):

| Step | With NVIDIA | Without NVIDIA |
| --- | --- | --- |
| Detect & OCR (find and read text) | 7.4 s | 26.5 s |
| Clean text | 2.1 s | 8.7 s |
| Typeset | 0.2 s | 0.2 s |
| **All three** | **9.8 s** | **35.3 s** |
| First page after opening the app | 12.0 s | 47.2 s |

Translation with an API key is not included: it depends on the provider, the model and the connection.

Measured in the Windows app 0.9.3 on a laptop with an RTX 4060 8 GB, a Core i7-13650HX and 24 GB RAM. The table holds the median of the three pages after the first. The NVIDIA column uses DirectML, without the CUDA pack. The other column is the same computer with **Without NVIDIA** selected and the GPU turned off, without the CPU acceleration pack.

How much text the app finds, reads and removes correctly is measured on [drawn test pages](tests/page-quality/README.md): all 13 balloons there were read and cleaned without a mistake, while drawn sound effects are often misread.

## What it does

1. **Open** images, CBZ, ZIP, PDF, PSD/PSB or a Lilyzono project (LZP). Long webtoon strips are split into pages in the gaps between panels.
2. **Detect & OCR**: finds balloons, free text and sound effects, and reads the source text.
3. **Clean text**: removes the original text and restores the artwork behind it.
4. **Translate**, or type and paste your own lines (TXT, DOCX, XLSX).
5. **Typeset** the translation into the page and adjust it.
6. **Export** PNG, PSD with separate layers, CBZ, PDF or ZIP, or save the project as LZP and continue later.

Run the steps one at a time, or let **Translate** run the whole chain for one page or all of them. **Batch** queues several chapters.

Adjusting by hand in the Studio:

- **Dialogue**: the source text and translation of every line, with numbers that match the boxes on the page.
- **Names and terms**: how names are written in this series, one per line. Google Translate, an API key and the models on your computer follow the list, and it is saved with the project.
- **Find and replace** (Ctrl+F): lists every match on all open pages, replaces one or all of them, and one undo takes it back.
- **Past lines**: keeps the translated lines of a series on your computer and offers them when the same original comes up in a later chapter.
- **Text style bar**, right under the selected box: font, size, colours, outline, direction, alignment and spacing.
- **Text boxes** are moved and resized on the page, and the text follows its box.
- **Layers**: the image layers, with brush, eraser and clone stamp.
- **Compare**: the original and the result on one page, with a divider to drag, and a PNG of both to save.
- **Read**: the pages full screen on black.

## Translators

| Translator | Languages | Runs | Needs |
| --- | --- | --- | --- |
| Google Translate | Japanese, Korean, Chinese → all eight languages | Online | Nothing, no key |
| Gemini, OpenAI, OpenRouter, DeepSeek, Groq, Claude or any OpenAI-compatible server | Japanese, Korean, Chinese → all eight languages | Online | Your own API key |
| JVR 7 Lite, JVR 9 Quality, JVR 7 | Japanese → Vietnamese | On your device | 4.2, 6.7 or 15.8 GB download; 8, 12 or 24 GB RAM |
| Hy-MT3 1.8B | Japanese → Vietnamese or English | On your device | About 1.4 GB download, 8 GB RAM |
| Index-Translate 9B | Japanese, Korean, Chinese → Vietnamese or English | On your device | 5.8 GB download, 16 GB RAM |

The eight languages are Vietnamese, English, Spanish, Portuguese (Brazil), Indonesian, French, German and Italian. Choose the translator at the top of the window. Models download once, on first use; with less RAM, choose a lighter model or translate online.

When you translate pages online in Studio, the service you choose receives the dialogue. With an API key for a model that can read pictures, the page picture is sent too.

## Build from source

Install Node.js 22.18 or later and stable Rust through rustup.

```sh
git clone https://github.com/lilyzono-world/lilyzono.git
cd lilyzono
rustup target add wasm32-unknown-unknown
npm ci
npm run build        # Rust to WASM, then Studio into dist/site/
node tools/build_desktop.ts   # target/release/Lilyzono.exe and studio.pack
```

### How the code is arranged

Rust does the processing; TypeScript draws the interface and passes data to it. Studio and the app's engine share the same Rust code.

| Path | Contents |
| --- | --- |
| [crates/pipeline](crates/pipeline/) | Page processing: detection results, OCR, cleanup, lettering, PDF and projects |
| [crates/wasm-editor](crates/wasm-editor/) | The Rust code compiled to WebAssembly for the Studio |
| [crates/engine](crates/engine/) | Detection and cleanup models in the Windows app, with ONNX Runtime |
| [crates/](crates/) | Other libraries: translation rules, PSD, scripts, build tasks |
| [desktop/](desktop/) | The Windows app |
| [frontend/](frontend/), [site/](site/) | The Studio interface in TypeScript, and its static files |
| [tests/](tests/), [tools/](tools/) | Tests and build scripts |

The full map is in [docs/architecture/repository-layout.md](docs/architecture/repository-layout.md), and the other technical documents are listed in [docs/](docs/README.md).

## Contributing

Questions and finished pages go to [Discussions](https://github.com/lilyzono-world/lilyzono/discussions) or [Discord](https://discord.gg/H8TKBS5xdZ). Bug reports, ideas and pull requests are welcome, in English or Vietnamese. Start with [CONTRIBUTING.md](CONTRIBUTING.md) and the [issue forms](https://github.com/lilyzono-world/lilyzono/issues/new/choose). Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md). Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).

## License

[Apache License 2.0](LICENSE) for original Lilyzono code. Third-party code, models, fonts and trademarks keep their own terms: see [NOTICE.md](NOTICE.md) and [site/licenses](site/licenses/). This independent project is not sponsored by NVIDIA or any publisher. Only process works you have the right to use.

## Web version

A version that runs in the browser, with nothing to install: [lilyzono.pages.dev](https://lilyzono.pages.dev/). This repository develops the Windows app only.
