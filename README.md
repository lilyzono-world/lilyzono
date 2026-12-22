[Tiếng Việt](README.vi.md) · **English** · [Français](README.fr.md)

<h1 align="center">Lilyzono</h1>

[![CI](https://github.com/lilyzono-world/lilyzono/actions/workflows/ci.yml/badge.svg)](https://github.com/lilyzono-world/lilyzono/actions/workflows/ci.yml) [![License: Apache 2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE) [![Release](https://img.shields.io/github/v/release/lilyzono-world/lilyzono)](https://github.com/lilyzono-world/lilyzono/releases)

<p align="center">
  <a href="#companion"><img src="desktop/assets/pet/idle.webp" width="20%" align="middle" alt="Companion"><img src="docs/brand/tagline-en.svg" width="79%" align="middle" alt="Read translated comics from any platform right on your computer"></a>
</p>

[![Download for Windows](docs/brand/download-windows.svg)](https://github.com/lilyzono-world/lilyzono/releases/latest/download/Lilyzono-Windows-x64.zip)

Lilyzono is a Windows app for translating manga, manhwa and manhua:

- [**Studio**](#studio) removes the text, translates it and letters it again, for one page or a whole chapter.
- [**LilyDive**](#lilydive) works Studio for you when you type or say what you want.
- [**Companion**](#companion) shows the translation over the window your comic is open in, without importing any page.

![A page in the Studio: the Japanese text is found, removed and replaced with English](docs/images/example-demo-en.webp)

The app finds, removes and letters text on your computer and sends no picture anywhere for it. Once the models are downloaded, these steps work offline. An NVIDIA card is not required. Comics in Japanese, Korean or Chinese can be translated into Vietnamese, English, Spanish, Portuguese, Indonesian, French, German or Italian, depending on the [translator](#translators).

> **The download is currently v0.9.9.** LilyDive, the Agent tab, **Scan chapter**, **Names and terms**, **Past lines** and the six languages besides Vietnamese and English are only in the source code here, not in v0.9.9. The full list is under **Unreleased** in [CHANGELOG.md](CHANGELOG.md).

## Install

You need 64-bit Windows 10 or 11.

1. **Download** [`Lilyzono-Windows-x64.zip`](https://github.com/lilyzono-world/lilyzono/releases/latest/download/Lilyzono-Windows-x64.zip) (about 46 MB).
2. **Extract it**: right-click the ZIP file and choose **Extract All…**. Do not open the app inside the ZIP. Keep the folder in **Documents** or on the **Desktop**, not in `C:\Program Files`, where the app cannot update itself.
3. **Open** `Lilyzono.exe` in the extracted folder. The files in it have to stay together; for quick access make a shortcut instead of moving `Lilyzono.exe`.
4. The builds are not code-signed, so Windows may show **"Windows protected your PC"** the first time. Click **More info**, then **Run anyway**. To be sure the file was not changed, compare its SHA-256 with the one on the [release page](https://github.com/lilyzono-world/lilyzono/releases/latest) before you open it.

On the first start the app opens its **Quick guide** with a practice page. The first time you detect text it needs a connection to download the models; those for finding and removing text are about 380 MB.

**The app does not open?**

- It says "Lilyzono could not start…": install the [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/) (the **Evergreen Bootstrapper**) and open the app again. Windows 11 already has it.
- Nothing happens on a double-click: check that you extracted the ZIP and that `Lilyzono.exe` is next to `studio.pack`.
- Still stuck? [Report it](https://github.com/lilyzono-world/lilyzono/issues/new/choose) with your Windows version and the message you saw.

**Update:** the app shows a notice when there is a new version; press **Update** and it downloads, checks and installs it. If the button says **Download**, get the new ZIP and extract it over the old folder.

**Remove:** save your projects and export your pages, then delete the extracted folder. Drafts, settings and models are in `%LOCALAPPDATA%\Lilyzono`; delete that folder too to remove everything.

## Studio

| Original | Text removed | Lettered |
| --- | --- | --- |
| ![Original page with Japanese dialogue](docs/images/example-raw.webp) | ![The same page with the text removed](docs/images/example-clean.webp) | ![The same page with English dialogue](docs/images/example-lettered-en.webp) |

1. **Open** images, CBZ, ZIP, PDF, PSD/PSB or a Lilyzono project (LZP), up to 50 pages at a time. Long webtoon strips are split into pages in the gaps between panels.
2. **Detect & OCR** finds balloons, text outside them and sound effects, and reads the original.
3. **Clean text** removes the original text and redraws what is behind it.
4. **Translate** with the translator you choose, type the lines yourself, or load a finished translation (TXT, DOCX, XLSX).
5. **Typeset** puts the translation on the page, ready for you to adjust.
6. **Export** PNG, PSD with separate layers, CBZ, PDF or ZIP, or save an LZP project to go on later.

Run the steps one at a time, or let **Translate page** do all of them for one page or every page. **Batch** works through several chapters.

For adjusting by hand:

- **Dialogue** lists the original beside the translation, with numbers that match the boxes on the page. **Find and replace** (`Ctrl+F`) covers all open pages.
- **Names and terms** keeps names the same through a series. **Past lines** offers your earlier translation when a later chapter has exactly the same original.
- The bar under a selected box changes font, size, colours, outline, direction, alignment and spacing. Move a box and its text follows.
- **Layers** has a brush, an eraser and a clone stamp. **Compare** puts the original beside the result. **Read** shows the pages full screen.

The [user guide](docs/guides/user-guide.md) explains each part.

**How well does it work?** On [pages drawn for measuring](tests/page-quality/README.md) it found and removed all 22 lines in balloons and read 98% of their characters correctly. It read 82% of text on artwork correctly, but only 33% of sound effects, so check those.

**How fast is it?** On a laptop with an RTX 4060, finding, removing and lettering the text of a page like the one above took about 10 seconds, or 35 with the graphics card turned off. This was measured in version 0.9.3, without the time for translating.

<sub>The manga page in the table and the recording is shown with permission and is not covered by this repository's license. The English lines were typed in, and the two captions on the drawing were given wider boxes by hand. The recording leaves out the waiting. Both were made with a build after v0.9.9 and fonts that come with the app.</sub>

## LilyDive

Press **LilyDive** in the top bar, then type or say what you want, in English or Vietnamese. A flower appears at the top of the window, with what LilyDive hears or does and a stop button.

![LilyDive has opened page 3 and the Layers tab, as asked with “open page 3 and show the layers”](docs/images/lilydive-en.webp)

- **What Studio has a name for is done at once**, on your computer, without an AI model: "open page 3 and show the layers", "switch to Google Translate and translate page 2 into French".
- **Other requests need a model** connected in the **Agent** tab: ChatGPT, Ollama, LM Studio, Claude Code or Gemini CLI. The model chooses the steps, and Studio checks each one before doing it.
- **You decide.** Exporting, translating over the network and every button not known to be harmless wait until you click **Allow**. **Auto** skips most of these questions, but LilyDive always asks before removing pages, deleting saved data, large downloads and choosing files.
- **A click, scroll or key press gives you back control** at once. `Esc` stops the request, and a second `Esc` closes LilyDive.

Speech recognition is a separate download: 567 MB on a computer with a graphics card the app can use, 252 MB without one. Sound is processed on your computer, is not saved and is not sent anywhere. On an i7-13650HX with an RTX 4060 Laptop, a short command was recognized in 0.31 to 0.45 seconds; it takes longer while another program uses the graphics card. It does mishear: on 25 recordings of Vietnamese speakers the large model got 11% of the words wrong and the small one 24%.

LilyDive works in Studio only and does not control other programs.

## Companion

Read in your browser or comic reader as usual. When you stop scrolling, Lilyzono translates the part in view; when you scroll on, the translation goes away.

1. In Studio, choose Google Translate, an API key or a model on your computer, then click **Companion**.
2. Choose the window your comic is open in. Drag over the preview to mark the comic, or keep the whole window.
3. Click **Start translating**. You can minimize Studio.

**Click the character** to pause or go on, **drag** it out of the way, and **right-click** it to see the original, change the area or the window, or return to Studio. The **Fast** preview covers the original text with the background colour; **Quality** redraws the background and takes longer.

**Scan chapter** captures a whole chapter from that window as pages to work on in Studio, and does not call any translator:

1. Go to the start of the chapter, choose the window, mark the comic closely, and choose **Auto-scroll**, scrolling by hand or turning pages by hand.
2. Click **Start scan** and keep the window visible. If you scroll by hand, leave some of the last view on screen so that the app can join the pictures.
3. Click **Finish** before the site goes on to the next chapter. Check the cuts that are marked, then import the pages into Studio, up to 50 in a set.

## Translators

| Translator | Languages | Runs | Needs |
| --- | --- | --- | --- |
| Google Translate | Japanese, Korean, Chinese → all eight languages | Online | No key |
| Gemini, OpenAI, OpenRouter, DeepSeek, Groq, Claude or an OpenAI-compatible server | Japanese, Korean, Chinese → all eight languages | Online | Your own API key |
| JVR 9 Quality (selected first) | Japanese → Vietnamese | On your computer | 6.7 GB download, 12 GB RAM |
| JVR 7 Lite | Japanese → Vietnamese | On your computer | 4.2 GB download, 8 GB RAM |
| JVR 7 | Japanese → Vietnamese | On your computer | 15.8 GB download, 24 GB RAM |
| Hy-MT3 1.8B | Japanese → Vietnamese or English | On your computer | 1.4 GB download, 8 GB RAM |
| Index-Translate 9B | Japanese, Korean, Chinese → Vietnamese or English | On your computer | 5.8 GB download, 16 GB RAM |

The eight languages are Vietnamese, English, Spanish, Portuguese (Brazil), Indonesian, French, German and Italian. Models on your computer are downloaded once, on first use.

## What leaves your computer

| When you use | What is sent |
| --- | --- |
| Detect & OCR, Clean text, Typeset, speech recognition, a translation model on your computer | Nothing |
| Google Translate | The dialogue |
| An API key | The dialogue. In Studio, a model that can read pictures also gets the page picture; in Companion it does not |
| Chat in the Agent tab | Your message and the recent chat, to the model you connected |
| LilyDive, when a request needs a model | Your request, the names of the buttons and the text in the fields on screen, including the dialogue. No pictures and no API keys |

With Ollama and LM Studio, this goes to that program on your computer. Models are downloaded from Hugging Face. The app asks GitHub for a new version when it starts and every six hours. It sends no usage statistics.

## Build from source

Install Node.js 22.18 or later, stable Rust through rustup, and Visual Studio Build Tools with **Desktop development with C++**.

```sh
git clone https://github.com/lilyzono-world/lilyzono.git
cd lilyzono
rustup target add wasm32-unknown-unknown
npm ci
npm run build                 # Rust to WASM, then Studio into dist/site/
node tools/build_desktop.ts   # target/release/Lilyzono.exe and studio.pack
```

Rust does the processing; TypeScript draws the interface and passes data to it.

| Path | Contents |
| --- | --- |
| [crates/pipeline](crates/pipeline/) | Shared processing: finding text, OCR, cleanup, lettering, projects, understanding requests for LilyDive |
| [crates/wasm-editor](crates/wasm-editor/) | Brings that processing into Studio as WebAssembly |
| [crates/engine](crates/engine/) | Runs the detection, cleanup and speech models with ONNX Runtime |
| [desktop/](desktop/) | The Windows app: window, Companion, Scan chapter, Agent, updates |
| [frontend/](frontend/), [site/](site/) | The Studio interface and its static files |
| [tests/](tests/), [tools/](tools/) | Tests and build scripts |

More: [repository map](docs/architecture/repository-layout.md), [how the Windows app works](desktop/README.md), [other documents](docs/README.md).

## Contributing

Ask questions and show finished pages in [Discussions](https://github.com/lilyzono-world/lilyzono/discussions) or on [Discord](https://discord.gg/H8TKBS5xdZ). [Report bugs and suggest ideas](https://github.com/lilyzono-world/lilyzono/issues/new/choose) in English or Vietnamese. Read [CONTRIBUTING.md](CONTRIBUTING.md) before you change code. Report vulnerabilities privately, as described in [SECURITY.md](SECURITY.md). Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).

## License

[Apache License 2.0](LICENSE) for original Lilyzono code. Third-party code, models, fonts and trademarks keep their own terms: see [NOTICE.md](NOTICE.md) and [site/licenses](site/licenses/). This is an independent project, not sponsored by NVIDIA or any publisher. Only process works you have the right to use.

The version that runs in a browser, at [lilyzono.pages.dev](https://lilyzono.pages.dev/), is not developed in this repository.
