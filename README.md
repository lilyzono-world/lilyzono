<p align="center"><a href="README.vi.md">Tiếng Việt</a> · <b>English</b></p>

<h1 align="center">Lilyzono</h1>

<p align="center"><b>Open a comic in your browser, and the Companion letters it in your language in under a second.</b><br>A free, open-source Windows app that translates manga, manhwa and manhua.</p>

<p align="center">
  <a href="https://github.com/lilyzono-world/lilyzono/actions/workflows/ci.yml"><img src="https://github.com/lilyzono-world/lilyzono/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/lilyzono-world/lilyzono/releases"><img src="https://img.shields.io/github/v/release/lilyzono-world/lilyzono" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue.svg" alt="License: Apache 2.0"></a>
  <img src="https://visitor-badge.laobi.icu/badge?page_id=lilyzono-world.lilyzono&amp;left_text=views" alt="Page views">
  <a href="https://github.com/lilyzono-world/lilyzono/releases"><img src="https://img.shields.io/github/downloads/lilyzono-world/lilyzono/total?label=downloads&amp;color=blue" alt="Downloads"></a>
</p>

<p align="center"><a href="https://github.com/lilyzono-world/lilyzono/releases/latest/download/Lilyzono-Windows-x64.zip"><img src="docs/brand/download-windows.svg" alt="Download for Windows"></a></p>

<p align="center">About 125 MB, for 64-bit Windows 10 and 11. No installer: extract the ZIP and open the app. <a href="#install">How to install</a></p>

![A Japanese page and the same page as Studio cleans and letters it](docs/images/ultra-demo-en.webp)

<p align="center"><sub>Studio with <b>Ultra</b>, the default, and sound effects removed: about 4 seconds a page on a laptop with an RTX 4060, without the time of the translator.<br>Left is the original. The English lines were typed in, the two captions on the drawing were given wider boxes by hand, and the waiting is left out.</sub></p>

<p align="center"><a href="#companion">Companion</a> · <a href="#lilydive">LilyDive</a> · <a href="#studio">Studio</a> · <a href="#translators">Translators</a> · <a href="#install">Install</a> · <a href="#what-leaves-your-computer">What leaves your computer</a> · <a href="#build-from-source">Build from source</a></p>

- [**Companion**](#companion) shows the translation over the window your comic is open in, without importing any page. With a graphics card this takes under a second, plus the time of the translator.
- [**LilyDive**](#lilydive) works the app for you when you say or type what you want.
- [**Studio**](#studio) removes the text, translates it and letters it again, for one page or a whole chapter.

The app finds, removes and letters text on your computer and sends no picture anywhere for it. Once the models are downloaded, these steps work offline. An NVIDIA card is not required. Comics in Japanese, Korean, Chinese or English can be translated into Vietnamese, English, Spanish, Portuguese, Indonesian, French, German or Italian, depending on the [translator](#translators).

If Lilyzono is useful to you, a star on this page helps other readers and translators find it.

## Companion

<p align="center"><img src="desktop/assets/pet/idle.webp" width="20%" align="middle" alt="The Companion character"><img src="docs/brand/tagline-en.svg" width="79%" align="middle" alt="Read translated comics from any platform right on your computer"></p>

![The Companion replaces the Japanese in the balloons with English, and does so again when the page is scrolled](docs/images/companion-demo-en.webp)

<p align="center"><sub>Two views of a page, in real time: 0.58 and 0.43 seconds after the scrolling stopped, on a laptop with an RTX 4060.<br>The English lines were prepared; a translator adds the time it needs to answer.</sub></p>

Read in your browser or comic reader as usual. When you stop scrolling, Lilyzono translates the part in view; when you scroll on, the translation goes away.

1. In Studio, choose Google Translate, ChatGPT, an API key or a model on your computer, then click **Companion**.
2. Choose the window your comic is open in. Drag over the preview to mark the comic, or keep the whole window.
3. Click **Start translating**. You can minimize Studio.

**Click the character** to pause or go on, **drag** it out of the way, and **right-click** it to see the original, change the area or the window, or return to Studio. The **Fast** preview covers the original text with the background colour; **Quality** redraws the background and takes longer.

**How fast is it?** Measured from the moment the page stops moving until the lettering is on it, without the time the translator needs to answer:

| Window | Computer | Time |
| --- | --- | --- |
| One page, 1233 × 986 | RTX 4060 Laptop | 0.44 seconds on average, 0.73 at most (14 views) |
| Two pages side by side, 2403 × 986 | RTX 4060 Laptop | 0.68 seconds on average, 0.82 at most (13 views) |
| Two pages side by side, 2403 × 986 | No graphics card, i7-13650HX | 1.9 seconds on average, 2.4 at most (13 views) |

These are Japanese pages with the **Fast** preview and the models already loaded. Sound effects were kept in the first row and removed in the others. Google Translate gets the lines of a page in one request. To letter pages this fast in Studio, choose **Fast** under **Config → Choose the speed**.

<sub>The recording above is what the Companion drew with **Fast**, which covers the original text with the background colour, so text on the drawing leaves a blur. It uses the fonts that laptop has. The page is shown with permission and is not covered by this repository's license.</sub>

**Scan chapter** captures a whole chapter from that window as pages to work on in Studio, and does not call any translator:

1. Go to the start of the chapter, choose the window, mark the comic closely, and choose **Auto-scroll**, scrolling by hand or turning pages by hand.
2. Click **Start scan** and keep the window visible. If you scroll by hand, leave some of the last view on screen so that the app can join the pictures.
3. Click **Finish** before the site goes on to the next chapter. Check the cuts that are marked, then import the pages into Studio, up to 120 in a set.

## LilyDive

![LilyDive hears “Translate page two to English”, opens page 2 and translates it, and the speech bubble changes from Japanese to English](docs/images/lilydive-demo-en.webp)

Press **LilyDive** in the top bar. A flower appears at the top of the window and the microphone turns on, so you can start talking, in English or Vietnamese. To type instead, click the flower.

| You say | LilyDive |
| --- | --- |
| "translate page 2 to English and open the layers tab" | chooses English, opens page 2, translates it, then opens **Layers** |
| "switch to Google Translate and translate page 2 into French" | chooses the translator and the language, then translates the page |
| "translate all pages" | chooses **All pages** and translates them |
| "detect text, clean text and typeset" | runs the three steps on the open page |
| "open find and replace", "hide boxes overlay", "turn on light mode" | does it at once |
| "pause", "continue", "stop" | does so in the middle of its work |

**These requests need no AI model.** LilyDive reads them on your computer, by the names of the buttons, menus, pages, translators and languages in Studio. One request can have several steps. The language has to be one that the translator writes: JVR 9 Quality, which is selected first, writes only Vietnamese.

**A request with anything more in it**, such as "translate every page except the cover", goes to the model connected in the **Agent** tab: ChatGPT, Ollama, LM Studio, Claude Code or Gemini CLI. The model chooses the steps, and Studio checks each one before doing it.

**You decide.**

- Changing the view, finding and removing text, typesetting, and translating with ChatGPT or on your computer run without a question.
- Exporting, translating with Google or an API key and every button not known to be harmless wait until you click **Allow**. Saying "allow" is not enough, because a video in the room could say it too.
- **Auto** skips most of these questions. LilyDive still asks before removing pages, deleting saved data, large downloads and choosing files.
- A click, scroll or key press gives you back control at once. LilyDive goes on when you have left the app alone for 5 seconds.
- `Esc` stops the request, and a second `Esc` closes LilyDive.

**Speech recognition is part of the app**: nothing to download and no graphics card needed. It tells Vietnamese and English apart by itself. If you speak another language, pick it in the list beside the microphone button: there are 78 in all, and the model for one is downloaded once (30 to 40 MB). Studio carries out short requests by itself only in Vietnamese and English; in other languages a connected model reads them. Sound is processed on your computer, is not saved and is not sent anywhere. The microphone stays on until you press **Turn microphone off** or close LilyDive, and what it hears between two requests counts as the next one, so turn it off to talk to others. On an i7-13650HX a short command was recognized in about 0.1 seconds and a sentence of 11 seconds in 0.3. It does mishear: of 120 recordings of people reading Vietnamese it got 7.5% of the words wrong, and of 120 in English 8.5%.

LilyDive works in Studio only and does not control other programs.

<sub>The recording above runs in real time, on a laptop with an RTX 4060 and with the models already loaded. The request is spoken by a computer voice, and the line under the picture is a caption. **Auto** is on, so LilyDive does not wait for **Allow**. It was made with a build after v0.10.1, a sample page that comes with the app and Google Translate.</sub>

## Studio

![A page in the Studio: the Japanese text is found, removed and replaced with English](docs/images/example-demo-en.webp)

| Original | Text removed | Lettered |
| --- | --- | --- |
| ![Original page with Japanese dialogue](docs/images/example-raw.webp) | ![The same page with the text removed](docs/images/example-clean.webp) | ![The same page with English dialogue](docs/images/example-lettered-en.webp) |

<p align="center"><sub>The app found and removed the text and lettered the page. The English lines were typed in, and the two captions on the drawing were given wider boxes by hand.<br>The page is shown with permission and is not covered by this repository's license.</sub></p>

1. **Open** images, CBZ, ZIP, PDF, PSD/PSB or a Lilyzono project (LZP), up to 120 pages at a time. Long webtoon strips are split into pages in the gaps between panels.
2. **Detect & OCR** finds balloons, text outside them and sound effects, and reads the original.
3. **Clean text** removes the original text and redraws what is behind it.
4. **Translate** with the translator you choose, type the lines yourself, or load a finished translation (TXT, DOCX, XLSX).
5. **Typeset** puts the translation on the page, ready for you to adjust.
6. **Export** a folder of PNG pages or PSD pages with separate layers, a PDF or a CBZ, or save an LZP project to go on later.

Run the steps one at a time, or let **Translate page** do all of them for one page or every page. **Batch** works through several chapters. The **Bookshelf** tab shows the comics in a folder on your computer, with covers and a mark on the chapters you have translated. It also finds chapters in Pepper&Carrot and in OPDS catalogs you add, such as your Komga server, and downloads them to read or edit. For other comics it shows a short introduction and links to the chapters on the publisher's own site. **Read translated** opens the original there, and the **Companion** translates it on your screen.

For adjusting by hand:

- **Dialogue** lists the original beside the translation, with numbers that match the boxes on the page. **Find and replace** (`Ctrl+F`) covers all open pages.
- **Names and terms** keeps names the same through a series. **Past lines** offers your earlier translation when a later chapter has exactly the same original.
- The bar under a selected box changes font, size, colours, outline, direction, alignment and spacing. Move a box and its text follows.
- **Layers** has a brush, an eraser and a clone stamp. **Compare** puts the original beside the result. **Read** shows the pages full screen.

The [user guide](docs/guides/user-guide.md) explains each part.

**How well does it work?** On [pages drawn for measuring](tests/page-quality/README.md) it found and removed all 22 lines in balloons and read 98% of their characters correctly. It read 82% of text on artwork correctly, but only 33% of sound effects, so check those.

**How fast is it?** Studio has two speeds. On a laptop with an RTX 4060, a page of 800 × 1149 took about 4 seconds with **Ultra**, which redraws the background, and about 1 second with **Fast**, which covers the text with the background colour. With the graphics card turned off it was about 20 and 1. The time for translating is not included.

<sub>The recording shows the page in the table, with the same typed lines and widened boxes, and leaves out the waiting. Both were made with a build after v0.9.9 and fonts that come with the app.</sub>

## Translators

| Translator | Languages | Runs | Needs |
| --- | --- | --- | --- |
| Google Translate | Japanese, Korean, Chinese, English → all eight languages | Online | No key |
| ChatGPT | Japanese, Korean, Chinese, English → all eight languages | Online | Signing in with your ChatGPT account. It uses your plan, without an API key |
| Gemini, OpenAI, OpenRouter, DeepSeek, Groq, Claude or an OpenAI-compatible server | Japanese, Korean, Chinese, English → all eight languages | Online | Your own API key |
| JVR 9 Quality (selected first) | Japanese → Vietnamese | On your computer | 6.7 GB download, 12 GB RAM |
| JVR 7 Lite | Japanese → Vietnamese | On your computer | 4.2 GB download, 8 GB RAM |
| JVR 7 | Japanese → Vietnamese | On your computer | 15.8 GB download, 24 GB RAM |
| Hy-MT3 1.8B | Japanese → Vietnamese or English | On your computer | 1.4 GB download, 8 GB RAM |
| Index-Translate 9B | Japanese, Korean, Chinese, English → Vietnamese or English | On your computer | 5.8 GB download, 16 GB RAM |

The eight languages are Vietnamese, English, Spanish, Portuguese (Brazil), Indonesian, French, German and Italian. Models on your computer are downloaded once, on first use.

## Install

You need 64-bit Windows 10 or 11.

1. **Download** [`Lilyzono-Windows-x64.zip`](https://github.com/lilyzono-world/lilyzono/releases/latest/download/Lilyzono-Windows-x64.zip) (about 125 MB).
2. **Extract it**: right-click the ZIP file and choose **Extract All…**. Do not open the app inside the ZIP. Keep the folder in **Documents** or on the **Desktop**, not in `C:\Program Files`, where the app cannot update itself.
3. **Open** `Lilyzono.exe` in the extracted folder. The files in it have to stay together; for quick access make a shortcut instead of moving `Lilyzono.exe`.
4. The builds are not code-signed, so Windows may show **"Windows protected your PC"** the first time. Click **More info**, then **Run anyway**. To be sure the file was not changed, compare its SHA-256 with the one on the [release page](https://github.com/lilyzono-world/lilyzono/releases/latest) before you open it.

On the first start the app opens its **Quick guide** with a practice page. The first time you detect text it needs a connection to download the models; those for finding and removing text are about 380 MB, and those for reading Japanese about 130 MB; Korean and Chinese need smaller ones on top of that, and the one for English comes with the app.

**The app does not open?**

- It says "Lilyzono could not start…": install the [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/) (the **Evergreen Bootstrapper**) and open the app again. Windows 11 already has it.
- Nothing happens on a double-click: check that you extracted the ZIP and that `Lilyzono.exe` is next to `studio.pack`.
- Still stuck? [Report it](https://github.com/lilyzono-world/lilyzono/issues/new/choose) with your Windows version and the message you saw.

**Update:** the app shows a notice when there is a new version; press **Update** and it downloads, checks and installs it. To ask at once, choose **Help → Check for updates**. If the button says **Download**, get the new ZIP and extract it over the old folder. [CHANGELOG.md](CHANGELOG.md) lists what changed in each version.

**Remove:** save your projects and export your pages, then delete the extracted folder. Drafts, settings and models are in `%LOCALAPPDATA%\Lilyzono`; delete that folder too to remove everything.

## What leaves your computer

| When you use | What is sent |
| --- | --- |
| Detect & OCR, Clean text, Typeset, speech recognition, a translation model on your computer | Nothing |
| Google Translate | The dialogue |
| ChatGPT or an API key | The dialogue. In Studio, a model that can read pictures also gets the page picture; in Companion it does not |
| Chat in the Agent tab | Your message and the recent chat, to the model you connected |
| **Find online** in the Bookshelf | The title you search for, to MangaDex, AniList and the catalogs you added; for a comic you open, its name to Wikipedia. **Search on Google** opens your browser with the title |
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
| [frontend/](frontend/), [site/](site/) | The Studio interface, one folder per feature, such as [LilyDive](frontend/lily-dive/), and its static files |
| [tests/](tests/), [tools/](tools/) | Unit and browser tests, and build scripts |

More: [repository map](docs/architecture/repository-layout.en.md), [how the Windows app works](desktop/README.md), [other documents](docs/README.md).

## Contributing

Ask questions and show finished pages in [Discussions](https://github.com/lilyzono-world/lilyzono/discussions) or on [Discord](https://discord.gg/H8TKBS5xdZ). [Report bugs and suggest ideas](https://github.com/lilyzono-world/lilyzono/issues/new/choose) in English or Vietnamese. Read [CONTRIBUTING.md](CONTRIBUTING.md) before you change code. Report vulnerabilities privately, as described in [SECURITY.md](SECURITY.md). Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).

## Built on

Lilyzono stands on the work of others, above all [Koharu](https://github.com/koharu-rs/koharu) by Mayo Takanashi and contributors: its layout model finds the text and balloons, and parts of its layout, cleanup and PSD code are adapted here. The drawing is repaired with [LaMa Manga](https://huggingface.co/mayocream/lama-manga-onnx), and Japanese is read with [Manga OCR](https://huggingface.co/kha-white/manga-ocr-base) by Maciej Budyś and [Baberu OCR](https://huggingface.co/genshiai-daichi/baberu-ocr). [NOTICE.md](NOTICE.md) lists every model and library with its license.

## Contributors

Thanks to everyone who has contributed code to Lilyzono:

<p>
<a href="https://github.com/surinatheworld"><img src="https://avatars.githubusercontent.com/u/97045168?s=128&amp;v=4" width="64" height="64" alt="surinatheworld" title="surinatheworld"></a>
<a href="https://github.com/vishalhabib99"><img src="https://avatars.githubusercontent.com/u/265632417?s=128&amp;v=4" width="64" height="64" alt="vishalhabib99" title="vishalhabib99"></a>
<a href="https://github.com/sapeya-dev"><img src="https://avatars.githubusercontent.com/u/371130022?s=128&amp;v=4" width="64" height="64" alt="sapeya-dev" title="sapeya-dev"></a>
<a href="https://github.com/mzbgq29-ui"><img src="https://avatars.githubusercontent.com/u/318530875?s=128&amp;v=4" width="64" height="64" alt="mzbgq29-ui" title="mzbgq29-ui"></a>
<a href="https://github.com/jay23606"><img src="https://avatars.githubusercontent.com/u/4602056?s=128&amp;v=4" width="64" height="64" alt="jay23606" title="jay23606"></a>
<a href="https://github.com/Beehtrix"><img src="https://avatars.githubusercontent.com/u/26940511?s=128&amp;v=4" width="64" height="64" alt="Beehtrix" title="Beehtrix"></a>
<a href="https://github.com/MUHAMMADUSAMA64874"><img src="https://avatars.githubusercontent.com/u/141457800?s=128&amp;v=4" width="64" height="64" alt="MUHAMMADUSAMA64874" title="MUHAMMADUSAMA64874"></a>
<a href="https://github.com/S0CloseYetS0Far"><img src="https://avatars.githubusercontent.com/u/261806419?s=128&amp;v=4" width="64" height="64" alt="S0CloseYetS0Far" title="S0CloseYetS0Far"></a>
</p>

## License

[Apache License 2.0](LICENSE) for original Lilyzono code. Third-party code, models, fonts and trademarks keep their own terms: see [NOTICE.md](NOTICE.md) and [site/licenses](site/licenses/). This is an independent project, not sponsored by NVIDIA or any publisher. Only process works you have the right to use.

The version that runs in a browser, at [lilyzono.pages.dev](https://lilyzono.pages.dev/), is not developed in this repository.
