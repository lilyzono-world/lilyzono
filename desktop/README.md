# Lilyzono Desktop · Windows, Linux, macOS

[Download a release](https://github.com/lilyzono-world/lilyzono/releases) · [Use Studio in your browser](https://lilyzono.pages.dev/#studio)

**Windows:** extract the entire ZIP and launch **Lilyzono.exe**. You need Windows 10/11 x64, and the [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/). Studio is in the package (`studio.pack`) and opens without an internet connection. The AI models download once, the first time you use them; after that they work offline too. Google Translate and API keys always need a connection. You don't need Node.js or Rust to run the release. Builds are not code-signed. Verify a download using its SHA-256 checksum before opening it.

**Linux (x64):** install the package with `sudo apt install ./Lilyzono-Linux-x64.deb` on Ubuntu 22.04, Debian 12 or newer. Elsewhere install WebKitGTK 4.1 and OpenSSL 3, extract the `.tar.gz` and run `lilyzono/Lilyzono`. It is built on Ubuntu 22.04 (glibc 2.35).

**macOS (Apple silicon, macOS 14 or newer):** open the ZIP and move Lilyzono to Applications. The app has no Apple notarization, so the first start is refused; allow it under System Settings → Privacy & Security → Open Anyway. Intel Macs are not supported: ONNX Runtime no longer has builds for them.

**Tiếng Việt:** Giải nén toàn bộ gói rồi mở **Lilyzono.exe**. Bản Windows dùng Rust để quản lý cửa sổ và WebView2 để chạy Studio. Giao diện Studio nằm sẵn trong gói (`studio.pack`) nên mở được khi không có mạng. Model AI tải một lần khi dùng lần đầu, sau đó chạy ngoại tuyến. Google Dịch và API Key luôn cần mạng. Nếu đã tải model bằng Chrome hoặc Edge, ứng dụng vẫn có thể cần tải lại vì sử dụng vùng lưu trữ riêng.

## What runs where

- Rust owns the native window, start-up screen, update notices, application icon, profile location and navigation policy. WebView2 opens `https://lilyzono.pages.dev/?shell=desktop#studio`, which switches Studio to its app layout. The app answers that address itself from `studio.pack`, inside its own window only, so the website is never contacted for the interface. The address stays the same because WebView2 stores drafts, fonts, settings and downloaded models under it. The pack also holds the web fonts Studio uses (licenses in `licenses/fonts/`) and ONNX Runtime's WebGPU file. No models are included.
- The application uses `%LOCALAPPDATA%\Lilyzono\WebView2` for its own web profile. Save projects and export your work before closing the app or clearing this directory. A new profile does not import your browser's models, logins, or drafts.
- Text detection (HighRes) and cleanup (LaMa Manga) run in the app itself with ONNX Runtime: DirectML on the high-performance GPU, or up to 8 CPU threads without one. On NVIDIA cards the app can also download a CUDA pack (about 1.5 GB, into `%LOCALAPPDATA%\Lilyzono\engine\cuda`), which is faster and is used from the next start. Studio reaches this engine at `https://lilyzono-engine.localhost`, an address WebView2 answers inside the app and that no website can use. It exchanges image tensors only and never touches your files. The two models (about 380 MB) download once into `%LOCALAPPDATA%\Lilyzono\engine\models` from the same pinned Hugging Face commits Studio uses. If the engine cannot start, Studio runs the models in WebView2 as before. `onnxruntime.dll` and `DirectML.dll` ship in the ZIP; their licenses are in `licenses/`.
- The window only navigates within Lilyzono's production origin. HTTPS popups open in the system browser. Studio gets no native file-command bridge. On Windows there is also no local server or script injection; on macOS `window.confirm` is replaced, because the WebView does not show it. The start-up screen and update notice are local pages drawn by the app itself. Use Studio's file picker, download and save actions.
- At start and every six hours the app asks the GitHub Releases API for the latest version. When a newer one exists, a small notice shows its highlights with **Update**, **Later** and **Skip this version**. Update downloads the ZIP, checks it against the SHA-256 file published with it, replaces the files next to `Lilyzono.exe` and offers to restart; if a step fails, the old files are put back. Nothing is downloaded before you press it. When the app cannot write to its own folder (for example under Program Files), the button is **Download** and opens the release page instead: extract the new ZIP over the old folder. Set the environment variable `LILYZONO_NO_UPDATE_CHECK=1` to turn the check off.
- Window size, position and the skipped version are stored in `%LOCALAPPDATA%\Lilyzono\desktop.ini`. Delete it to reset them.
- To match the lettering, install licensed copies of **000 WildWords2 TB Roman** and **000 ObelixPro TB** or import them in Studio. Automatic large unboxed text uses the latter with a size-dependent white outline. Manual styles take precedence.

## Linux and macOS

The same program with three differences:

- WebKitGTK or WKWebView draws the window instead of WebView2. Both refuse to hand `https` requests to an app, so the app serves Studio and the engine on `http://localhost:47653` ([src/server.rs](src/server.rs)). The address is reachable from this computer only; requests with another host name or from another website's page are refused. Drafts, settings and models are stored under that address, so the port is fixed, and a second Lilyzono cannot start while one is open.
- Detection and cleanup run on the CPU with the official ONNX Runtime 1.24.4 in the package. The CUDA and OpenVINO packs hold Windows libraries and are not offered. WebGPU is used by the other models where the system's WebKit has it.
- The app does not replace its own files. The notice of a new version opens the release page.

Exports are saved to the Downloads folder, which then opens. Data is in `~/.local/share/Lilyzono` on Linux, and in `~/Library/Application Support/Lilyzono` and `~/Library/WebKit/dev.pages.lilyzono` on macOS. If the window stays blank on Linux with the NVIDIA driver, start the app with `WEBKIT_DISABLE_DMABUF_RENDERER=1`.

## Build from source

On Windows use stable Rust for `x86_64-pc-windows-msvc` (1.92 or later), Visual Studio Build Tools with **Desktop development with C++** and the Windows SDK. The build needs Node.js 22.18+ on `PATH` and the `wasm32-unknown-unknown` target for Studio. From the repository root:

```powershell
cargo test --locked --release -p lilyzono-desktop
npm ci
npm run build                    # Studio, into dist/site/
node tools/build_desktop.ts      # target/release/Lilyzono.exe and studio.pack
.\target\release\Lilyzono.exe
```

On Linux install `libgtk-3-dev libwebkit2gtk-4.1-dev libssl-dev`, on macOS the Xcode command line tools. After `node tools/build_desktop.ts`, `desktop/package.sh` fetches ONNX Runtime and makes the packages, and `node tests/desktop_app.mts <folder>` opens the packaged app and works through the guide's practice page.

For distribution, use the build script instead of a plain `cargo build`. It remaps local Rust paths and rejects binaries that still contain the builder’s home, Cargo, rustup or checkout path. `npm run build:editor` runs the same checks on WASM.

The Windows release workflow uses MSVC and links Microsoft's WebView2 loader statically. GNU builds are for development and require MinGW binutils plus the matching x64 `WebView2Loader.dll` beside the executable. A desktop tag pins the native host and the Studio it carries. Studio on the website updates separately.

## Publish an update

Increment `desktop/Cargo.toml` and update the root `Cargo.lock` (`cargo update -p lilyzono-desktop`), update `CHANGELOG.md`, test and commit. Create a new annotated `vMAJOR.MINOR.PATCH` tag matching the desktop version. Push the commit and the tag together. The [workflow](../.github/workflows/desktop.yml) checks the version, tests the app on Windows, Linux and macOS, and publishes the packages with their checksums to GitHub Releases. Do not move existing tags.
