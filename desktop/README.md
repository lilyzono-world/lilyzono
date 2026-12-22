# Lilyzono Desktop · Windows x64

[Download a Windows release](https://github.com/lilyzono-world/lilyzono/releases) · [Use Studio in your browser](https://lilyzono.pages.dev/#studio)

Extract the entire ZIP and launch **Lilyzono.exe**. You need Windows 10/11 x64, and the [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/). Studio is in the package (`studio.pack`) and opens without an internet connection. The AI models download once, the first time you use them; after that they work offline too. Google Translate and API keys always need a connection. You don't need Node.js or Rust to run the release. Builds are not code-signed. Verify the ZIP using its SHA-256 checksum before opening it.

**Tiếng Việt:** Giải nén toàn bộ gói rồi mở **Lilyzono.exe**. Bản Windows dùng Rust để quản lý cửa sổ và WebView2 để chạy Studio. Giao diện Studio nằm sẵn trong gói (`studio.pack`) nên mở được khi không có mạng. Model AI tải một lần khi dùng lần đầu, sau đó chạy ngoại tuyến. Google Dịch và API Key luôn cần mạng. Nếu đã tải model bằng Chrome hoặc Edge, ứng dụng vẫn có thể cần tải lại vì sử dụng vùng lưu trữ riêng.

## What runs where

- Rust owns the native window, start-up screen, update notices, application icon, profile location and navigation policy. WebView2 opens `https://lilyzono.pages.dev/?shell=desktop#studio`, which switches Studio to its app layout. The app answers that address itself from `studio.pack`, inside its own window only, so the website is never contacted for the interface. The address stays the same because WebView2 stores drafts, fonts, settings and downloaded models under it. The pack also holds the web fonts Studio uses (licenses in `licenses/fonts/`) and ONNX Runtime's WebGPU file. No models are included.
- The application uses `%LOCALAPPDATA%\Lilyzono\WebView2` for its own web profile. Save projects and export your work before closing the app or clearing this directory. A new profile does not import your browser's models, logins, or drafts.
- Text detection (HighRes) and cleanup (LaMa Manga) run in the app itself with ONNX Runtime: DirectML on the high-performance GPU, or up to 8 CPU threads without one. On NVIDIA cards the app can also download a CUDA pack (about 1.5 GB, into `%LOCALAPPDATA%\Lilyzono\engine\cuda`), which is faster and is used from the next start. Studio reaches this engine at `https://lilyzono-engine.localhost`, an address WebView2 answers inside the app and that no website can use. It exchanges image tensors only and never touches your files. The two models (about 380 MB) download once into `%LOCALAPPDATA%\Lilyzono\engine\models` from the same pinned Hugging Face commits Studio uses. If the engine cannot start, Studio runs the models in WebView2 as before. `onnxruntime.dll` and `DirectML.dll` ship in the ZIP; their licenses are in `licenses/`.
- **Companion** is the app's own work too: a character in front of all windows (`src/companion.rs`, its page in `pages/companion.ts`, its pictures in `assets/pet/`) lists the open windows, and the app captures the chosen one, notices scrolling (`src/follow.rs`) and draws the translation over that window (`src/overlay.rs`). Studio reads text, translates, cleans and letters each still frame, also while it is minimized. Both reach this at `https://lilyzono-windows.localhost`, which answers only them. Nothing is captured before you call the companion, and captured pictures stay in memory on this computer. When the translator chosen in Studio is Google Translate or an API, it gets the recognised text only. The translation and the companion are windows of their own: sharing the whole screen shows them, sharing the comic's window alone does not.
- The window only navigates within Lilyzono's production origin. HTTPS popups open in the system browser. There is no local server or general filesystem or shell bridge for Studio. The start-up screen and update notice are local pages drawn by the app itself. Use Studio's file picker, download and save actions.
- At start and every six hours the app asks the GitHub Releases API for the latest version. When a newer one exists, a small notice shows its highlights with **Update**, **Later** and **Skip this version**. Update downloads the ZIP, checks it against the SHA-256 file published with it, replaces the files next to `Lilyzono.exe` and offers to restart; if a step fails, the old files are put back. Nothing is downloaded before you press it. When the app cannot write to its own folder (for example under Program Files), the button is **Download** and opens the release page instead: extract the new ZIP over the old folder. Set the environment variable `LILYZONO_NO_UPDATE_CHECK=1` to turn the check off.
- Window size, position and the skipped version are stored in `%LOCALAPPDATA%\Lilyzono\desktop.ini`. Delete it to reset them.
- To match the lettering, install licensed copies of **000 WildWords2 TB Roman** and **000 ObelixPro TB** or import them in Studio. Plain dialogue uses the first one, or another font whose name starts with 000 WildWords (such as **000 Wildword**) when it is not there. The app only ships fonts with an open licence, so neither comes with it; without them dialogue is drawn in Shantell Sans (Vietnamese) or Comic Neue (other languages). Large text outside balloons uses the second one, or another font whose name starts with 000 Obelix, with a white outline that grows with its size; without it that text is drawn in Bangers. Manual styles take precedence.

## Agent / BYOM

Open **Agent** next to **Settings**. Select a provider, open **Connect**, then pick a model in **Models** and open **Chat**. Lilyzono has its own provider connections and does not read the accounts of other apps. It remembers the provider and model, and checks last time's connection again when you open **Agent**. Built-in commands work with no provider.

- **ChatGPT (Codex):** Click **Sign in to ChatGPT** and complete OpenAI's sign-in in your browser. If needed, click **Download Codex component** first. Lilyzono downloads and verifies OpenAI's pinned Windows x64 runtime (a 172 MB download, about 420 MB installed) in its own app data, not as a system-wide install. The OpenAI App Server manages an isolated session for Lilyzono. **Sign out** affects only that session. **Models** shows the catalog returned for the account and **Usage** shows 5-hour and weekly limits with reset times when reported. Reading quota does not send a model prompt. **Cancel** ends a download or a sign-in that is under way.
- **Ollama / LM Studio:** Start the local service and load or download a model. **Connect** reads models and **Chat** uses the selected one on the service's default loopback port (11434 or 1234). Lilyzono waits up to 5 minutes for an answer, since the service may first have to load the model. Local models have no ChatGPT account quota.
- **External CLI options:** Claude Code and Gemini CLI are separate configurations, not BYOM sign-ins. Claude Code is detected at `%USERPROFILE%\.local\bin\claude.exe`. Gemini uses the default npm setup at `%APPDATA%\npm\node_modules\@google\gemini-cli` with Node in `%ProgramFiles%\nodejs\node.exe`; choose **Login with Google** in `/auth` if available. CLI policies, billing and hooks still apply. Lilyzono cannot attest Gemini's authentication method. Usage requires provider data; see `/usage` in Claude Code or `/stats` in Gemini CLI for details.

Chat sends the message and recent conversation, not artwork or project files. Do not include secrets. A model can answer a question or request one supported Studio action for the open pages: detect dialogue, remove text, translate, or export PNG ZIP. Agent does not open links or fetch chapters. Choose an on-device translator in **Settings** separately for translation work.

**LilyDive** in the top bar turns LilyDive on; press it again to turn it off. Its bar opens at the bottom, and you type a request or, with speech recognition downloaded, just say it. The model selected in the Agent tab then works in Studio itself: it gets a list of the controls on screen, names one step, Studio does it, and the model looks again, for up to 40 steps. It works with models that cannot read images. When a request is done, LilyDive waits for the next one, and the model is told of the last few requests and how they ended. What it may do is decided in Studio, not by the model:

- The model gets the names of controls, the text in fields (including the dialogue) and Studio's messages. It never gets images, API keys, file pickers, links, the Companion or the Agent panel.
- Changing views and fields, detecting, removing text, typesetting and translating on this computer run without asking. Every other button, such as removing pages, exporting or translating with Google or an API key, waits for your own click on **Allow**.
- A click, scroll or key press takes over at once. LilyDive looks again and goes on 5 seconds after your last input. After **Pause** it waits until you let it go on.
- **Esc** or **Stop** breaks off the request and stops the work it started. Pressed again, it closes LilyDive.
- What you type on its bar while it works is passed on as a further request. It never counts as **Allow**.
- It controls Studio only, no other window or program.

**Speech** is in Vietnamese or English. The microphone turns on with LilyDive and stays on, shown by a red dot, until you press **Turn microphone off** or close LilyDive. A request ends after 1.2 seconds of quiet or after 29 seconds. LilyDive holds its work while you talk and passes on what you said as a further request. A few words said on their own act at once, without asking the model: “dừng lại” or “stop”, “tạm dừng” or “pause”, “làm tiếp” or “go on”, and “không” or “no” to a permission question. While paused, anything else you say is dropped, since it may be meant for someone else. When LilyDive has nothing to do, everything it hears is taken as a request, so turn the microphone off to talk to others. Without speech only the last seconds of sound are kept, in memory. Permission itself is only given by pressing **Allow**.

- Speech runs in the app's engine, and sound is neither saved nor sent anywhere. The connected model gets your words as text. WebView2 asks for the microphone the first time, and Windows must allow desktop apps to use it.
- The models are downloaded when you ask for them, from pinned Hugging Face commits, into `%LOCALAPPDATA%\Lilyzono\engine\models\speech`. Recognition uses Silero VAD to tell whether anyone is speaking, and Whisper large-v3-turbo (567 MB together) when the engine runs on the graphics card, or Whisper small (252 MB together) when it does not or when the card fails to run the larger model, until the app is restarted.
- Whisper makes mistakes, so check the recognized text, which appears in the chat. On 25 recordings of Vietnamese speakers (269 words) the large model got 11% of the words wrong and the small one 24%, measured in Python with the same model files. The engine got 11% wrong on the 215 of those words it was tested with.
- On an i7-13650HX with an RTX 4060 Laptop, recognizing a short command took about 1.5 seconds with the large model and about 1.2 seconds with the small one on the CPU. Loading the model takes another 1.5 seconds, which overlaps with speaking.
- Recognition with the CUDA pack has not been tested.

## Build from source

Use stable Rust for `x86_64-pc-windows-msvc` (1.92 or later), Visual Studio Build Tools with **Desktop development with C++** and the Windows SDK. The build needs Node.js 22.18+ on `PATH` and the `wasm32-unknown-unknown` target for Studio. From the repository root:

```powershell
cargo test --locked --release -p lilyzono-desktop
npm ci
npm run build                    # Studio, into dist/site/
node tools/build_desktop.ts      # target/release/Lilyzono.exe and studio.pack
.\target\release\Lilyzono.exe
```

For distribution, use the build script instead of a plain `cargo build`. It remaps local Rust paths and rejects binaries that still contain the builder’s home, Cargo, rustup or checkout path. `npm run build:editor` runs the same checks on WASM.

The Windows release workflow uses MSVC and links Microsoft's WebView2 loader statically. GNU builds are for development and require MinGW binutils plus the matching x64 `WebView2Loader.dll` beside the executable. A desktop tag pins the native host and the Studio it carries.

## Publish an update

Increment `desktop/Cargo.toml` and update the root `Cargo.lock` (`cargo update -p lilyzono-desktop`), update `CHANGELOG.md`, test and commit. Create a new annotated `vMAJOR.MINOR.PATCH` tag matching the desktop version. Push the commit and the tag together. The Windows workflow checks the version and tests the host before publishing a ZIP and checksum to GitHub Releases. Do not move existing tags.
