# Source and third-party notices

Lilyzono. Copyright 2026 Lilyzono contributors.

The Apache License 2.0 ([LICENSE](LICENSE)) applies to the original Lilyzono contributions in this repository. Releases up to v0.9.2 were published under the MIT license and stay under it. The license does not cover third-party code, model weights, training data, user files, fonts or trademarks. License texts shipped with the website are in [site/licenses](site/licenses/) and listed on its [software licenses page](site/software-licenses.html).

## Code

- HighRes postprocessing, PSD text encoding and portions of the layout, cleanup and native pipeline are adapted from or depend on [Koharu](https://github.com/koharu-rs/koharu/tree/3fb220a6c3e265e765d95dfd14d155b0a2f23779) by Mayo Takanashi and contributors ([MIT notice](site/licenses/koharu-mit.txt), [crates/psd notice](crates/psd/LICENSE-KOHARU)). See also the [Leptonica notices](site/licenses/leptonica.txt) for image-processing routines.
- Browser inference uses [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) ([MIT](site/licenses/ort.txt)); on-device translation uses [wllama](https://github.com/ngxson/wllama) / llama.cpp (MIT) and [Bergamot](https://github.com/browsermt/bergamot-translator) ([MPL-2.0](site/assets/bergamot/LICENSE)). Hashing uses [hash-wasm](site/licenses/hash-wasm.txt). PSD parsing is informed by [PhotoCraft](site/licenses/photocraft.txt).
- English line breaking uses [Hypher](https://github.com/typst/hypher) ([code and pattern notices](site/licenses/hypher.txt); [LGPL text](site/licenses/lgpl-3.0.txt)). Review applicable dependency terms, including hyphenation data, when distributing compiled builds.
- Dependency versions and sources are locked in [package-lock.json](package-lock.json), [Cargo.lock](Cargo.lock) (every Rust crate except Native) and [native/Cargo.lock](native/Cargo.lock).
- The app uses [Tao](https://github.com/tauri-apps/tao) (Apache-2.0), [Wry](https://github.com/tauri-apps/wry) (MIT or Apache-2.0) and [webview2-com](licenses/webview2-rs.txt). Microsoft Edge WebView2 and its loader are subject to [Microsoft's terms](https://learn.microsoft.com/microsoft-edge/webview2/concepts/distribution). On Linux and macOS it uses the WebKit of the system, [tiny_http](https://github.com/tiny-http/tiny-http) (MIT or Apache-2.0) and [rfd](https://github.com/PolyMeilex/rfd) (MIT).

## Models

Models are downloaded at run time from pinned revisions and are never stored in this repository.

- Detection: [Koharu Layout HighRes ONNX](https://huggingface.co/erdeneetemp/koharu-layout-highres-onnx/tree/a5818861f184f496c2e45063c9542ffb7abccd37), from the [original model](https://huggingface.co/mayocream/koharu-layout-highres) ([model license](site/licenses/koharu-highres-license.txt), [notice](site/licenses/koharu-highres-notice.txt)); [Comic Text Detector](https://github.com/dmMaze/comic-text-detector) ([notice](site/licenses/comic-text-detector.txt)).
- Restoration: [LaMa Manga ONNX](https://huggingface.co/mayocream/lama-manga-onnx/tree/b55497aadbfcb9740e1ed16f008268d71b4f3f79). Consult its model card and upstream terms before use or redistribution.
- Translation models (Index-Translate 9B, Hy-MT3, JVR) are fetched from their Hugging Face repositories under their own licenses; see [site/model-licenses](site/model-licenses/).

## Fonts and assets

The website bundles Comic Neue ([OFL](site/licenses/comic-neue.txt)) and Shantell Sans SemiBold, subset to Latin and Vietnamese ([OFL](site/licenses/shantell-sans.txt)). The Windows app also carries Bangers, Be Vietnam Pro, Bricolage Grotesque, JetBrains Mono, Lora, Pangolin and Patrick Hand from Google Fonts, subset to Latin and Vietnamese ([OFL](desktop/offline/licenses/)). Other font names identify local typefaces only; no proprietary fonts are distributed and users are responsible for their own font licenses. Test and sample pages are original, code-drawn illustrations. The manga page in the README (`docs/images/example-*.webp`) is shown with permission; it is not under the Apache License 2.0 and may not be reused from here.

The Lilyzono name and icon are the project's brand assets, not a grant of trademark rights. NVIDIA is a trademark of NVIDIA Corporation; this independent project is not sponsored, approved or maintained by NVIDIA.
