# Lilyzono Native

Local LibTorch backend for Lilyzono's web Studio. HighRes segmentation, source-aware glyph fitting and LaMa inference use the actual Koharu Rust crates pinned to `3fb220a6c3e265e765d95dfd14d155b0a2f23779`. The browser retains OCR, translation, typography, masks, independent block patches, selection, locking, undo and project serialization.

Native is not distributed on its own; the web Studio needs nothing installed. It is being moved into the Windows app as an optional component. For development, build it (below) and run it while using Studio. The first processing request downloads native libraries and checkpoints; subsequent pages reuse loaded models. NVIDIA CUDA is selected by Koharu's hardware discovery, independently of Chrome's graphics adapter. Actual device information is returned by `/health` after initialization. Native BF16/FP32 follows Koharu's device policy, without reducing HighRes's 1920px input or the 10px mask dilation.

The server binds **127.0.0.1:16344 only**. It allows the production web origin and localhost development origins; validates Host, rejects other browser origins, requires a custom POST header/preflight, caps request bytes/image dimensions and serializes inference on a dedicated thread. API accepts uploaded images only, never local paths, executable commands or remote URLs. Images are processed in memory, not saved. Browser local-network permission may be required. A missing service keeps the web backend available; an error after choosing native is surfaced rather than silently changing engines.

Runtime storage is isolated beside the release executable (`store/` on writable Windows installations). **Do not symlink this store to another application's store:** upstream runtime prunes its old library versions. Close the program to release GPU allocations. Debug/non-Windows builds follow Koharu's OS cache convention; use release builds for isolated Windows storage.

## Build

Rust stable, a C/C++ toolchain and libclang are needed at build time. End users do not need Python, a Rust toolchain or CUDA Toolkit.

```sh
cargo build --release --locked --manifest-path native/Cargo.toml
cargo test --release --locked --manifest-path native/Cargo.toml
```

`LIBCLANG_PATH` can point to a folder containing libclang. Windows GNU builds also need a MinGW compiler on PATH. The runtime downloads pinned native DLLs separately. Keep the executable in a writable folder with enough space for several GB of runtime/model data. Never put weights in the static web deployment.

The model thresholds explicitly match the existing web checkpoint settings (text .25, SFX .3, bubble .5, panel .4) for comparison. The browser applies the existing 10px dilation and ownership rules. LaMa uses the same browser context windows and tone matching, with native inference replacing ONNX. This preserves per-block editing; it does not claim reconstructed artwork is identical to the hidden original.

Upstream [Koharu](https://github.com/koharu-rs/koharu/tree/3fb220a6c3e265e765d95dfd14d155b0a2f23779) is MIT/Apache-2.0 dual licensed. License copies accompany the binary package. Model and runtime packages retain their upstream licenses.
