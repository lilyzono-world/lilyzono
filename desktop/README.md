# Lilyzono Desktop · Windows x64

[Download a Windows release](https://github.com/lilyzono-world/lilyzono/releases) · [Use Studio in your browser](https://lilyzono.pages.dev/#studio)

Extract the entire ZIP and launch **Lilyzono.exe**. You need Windows 10/11 x64, the [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/) and an internet connection to the live Studio. You don't need Node.js or Rust to run the release. Builds are not code-signed. Verify the ZIP using its SHA-256 checksum before opening it.

**Tiếng Việt:** Giải nén toàn bộ gói rồi mở **Lilyzono.exe**. Bản Windows dùng Rust để quản lý cửa sổ và WebView2 để chạy Studio. Cần mạng để tải giao diện và tải model lần đầu. Nếu đã tải model bằng Chrome hoặc Edge, ứng dụng vẫn có thể cần tải lại vì sử dụng vùng lưu trữ riêng.

## What runs where

- Rust owns the native window, start-up screen, update notices, application icon, profile location and navigation policy. WebView2 opens the production `#studio` route with `?shell=desktop`, which switches Studio to its app layout. OCR, JVR, typesetting, projects and export use the hosted Studio, including its model downloads and provider-specific data policies. No private Studio source, models or font binaries are embedded.
- The application uses `%LOCALAPPDATA%\Lilyzono\WebView2` for its own web profile. Save projects and export your work before closing the app or clearing this directory. A new profile does not import your browser's models, logins, or drafts.
- Text detection (HighRes) and cleanup (LaMa Manga) run in the app itself with ONNX Runtime: DirectML on the high-performance GPU, or up to 8 CPU threads without one. On NVIDIA cards the app can also download a CUDA pack (about 1.5 GB, into `%LOCALAPPDATA%\Lilyzono\engine\cuda`), which is faster and is used from the next start. Studio reaches this engine at `https://lilyzono-engine.localhost`, an address WebView2 answers inside the app and that no website can use. It exchanges image tensors only and never touches your files. The two models (about 380 MB) download once into `%LOCALAPPDATA%\Lilyzono\engine\models` from the same pinned Hugging Face commits Studio uses. If the engine cannot start, Studio runs the models in WebView2 as before. `onnxruntime.dll` and `DirectML.dll` ship in the ZIP; their licenses are in `licenses/`.
- The window only navigates within Lilyzono's production origin. HTTPS popups open in the system browser. There is no local server, script injection or native file-command bridge for Studio. The start-up screen and update notice are local pages drawn by the app itself. Use Studio's file picker, download and save actions.
- At start and every six hours the app asks the GitHub Releases API for the latest version. When a newer one exists, a small notice shows its highlights with **Download** (opens the release page in your browser), **Later** and **Skip this version**. Nothing is downloaded or installed automatically, because builds are unsigned: check the SHA-256 checksum, then extract the new ZIP over the old folder. Set the environment variable `LILYZONO_NO_UPDATE_CHECK=1` to turn the check off.
- Window size, position and the skipped version are stored in `%LOCALAPPDATA%\Lilyzono\desktop.ini`. Delete it to reset them.
- To match the lettering, install licensed copies of **000 WildWords2 TB Roman** and **000 ObelixPro TB** or import them in Studio. Automatic large unboxed text uses the latter with a size-dependent white outline. Manual styles take precedence.

## Build from source

Use stable Rust for `x86_64-pc-windows-msvc` (1.92 or later), Visual Studio Build Tools with **Desktop development with C++** and the Windows SDK. The build needs Node.js 22.18+ on `PATH` (no npm install): `build.rs` removes the types of the page scripts in `desktop/pages/`, and the release script runs on it. From the repository root:

```powershell
cargo test --locked --release -p lilyzono-desktop
node tools/build_desktop.ts      # target/release/Lilyzono.exe
.\target\release\Lilyzono.exe
```

For distribution, use the build script instead of a plain `cargo build`. It remaps local Rust paths and rejects binaries that still contain the builder’s home, Cargo, rustup or checkout path. `npm run build:editor` runs the same checks on WASM.

The Windows release workflow uses MSVC and links Microsoft's WebView2 loader statically. GNU builds are for development and require MinGW binutils plus the matching x64 `WebView2Loader.dll` beside the executable. A desktop tag pins the native host and its dependencies, **not** the online Studio revision.

## Publish an update

Increment `desktop/Cargo.toml` and update the root `Cargo.lock` (`cargo update -p lilyzono-desktop`), update `CHANGELOG.md`, test and commit. Create a new annotated `vMAJOR.MINOR.PATCH` tag matching the desktop version. Push the commit and the tag together. The Windows workflow checks the version and tests the host before publishing a ZIP and checksum to GitHub Releases. Do not move existing tags.
