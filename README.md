# Lilyzono Core

**English** · [Tiếng Việt](README.vi.md) · [Web app](https://lilyzono.pages.dev/) · [Source notices](NOTICE.md)

The local image-processing engine behind **Lilyzono x NVIDIA**. Detect manga text and sound effects, inspect each mask, remove ink and fit supplied dialogue inside speech balloons. The engine runs in a browser using TypeScript, Rust/WebAssembly and ONNX Runtime Web.

This is the core, not a copy of the [full Studio](https://github.com/lilyzono-rs/lilyzono-web). It has no account system, remote translation provider, OCR model or JVR language model. It uses WebGPU, **not** a CUDA runtime. It prefers an NVIDIA adapter when the browser exposes one, can run on other GPUs and falls back to WASM on CPU. This project is independent of NVIDIA.

## Try it locally

Install Node.js 22.14+ with npm and stable Rust via rustup. On Windows use PowerShell with `npm.cmd` if script execution is disabled.

```sh
git clone https://github.com/lilyzono-rs/lilyzono.git
cd lilyzono
rustup target add wasm32-unknown-unknown
npm ci
npm run build
npm start
```

Open **http://127.0.0.1:4173/** in a recent Chrome or Edge. Choose an image you have permission to process, click **Detect text**, inspect the highlight and click **Restore background**. Save the transparent mask or the full PNG. Sound effects are excluded by default. Use **CPU only** to compare backends. The demo restores the background; it does not translate text.

**First run:** detection downloads a pinned HighRes ONNX model (~175 MB). Complex backgrounds may trigger a separate LaMa model download. These requests go to Hugging Face; the engine does not upload page pixels or text. Model files and a bounded set of per-page geometry/masks can persist in browser Cache Storage. Clear site data to remove them. No model weights or proprietary fonts are stored in this repository.

## Use the browser API

Serve the built `dist/` tree at the origin root. Serve `.wasm` as `application/wasm` and `.mjs` as JavaScript, over HTTPS or localhost. The example server sets `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` for threaded WASM. Keep the asset paths intact.

```js
import { detect, makeMask, restore } from '/assets/lilyzono.js';

// page is a File or Blob from a local image picker.
export async function removeDialogue(page) {
  const options = { rtl: true, cpuOnly: false, onProgress: console.log };
  const blocks = await detect(page, options);
  const dialogue = blocks.filter(b => b.kind === 'dialogue' && b.layoutMask);
  const mask = await makeMask(page, dialogue);
  return restore(page, mask, { ...options, keepScreentone: true });
}
```

- `detect(image, options)` returns ordered blocks with normalized `source` and `room` boxes. Each available `layoutMask` has a pixel-space box and a cropped PNG blob. A detector can miss text or select artwork: review masks before applying them.
- `makeMask(image, blocks)` composes a full-resolution alpha PNG. `restore(image, mask, options)` requires matching image dimensions. **Nonzero alpha means selected**, regardless of RGB. Do not pass an opaque black-and-white image as the mask.
- `layout(input, measure)` fits caller-supplied translations and returns line positions and overflow indices. Use `language: 'vi'` and `style: { mangaVi: true, align: 'center' }` on dialogue entries for Vietnamese phrase balancing. `measure(text, px, index)` must return the rendered width in pixels for the same font. See [layout inputs](frontend/types/wasm.ts) and [entry types](frontend/types/domain.ts).

## How it works

| Stage | Implementation |
| --- | --- |
| Adapter selection, worker reuse and cache | [GPU selection](frontend/translation/gpu-device.ts), [layout queue](frontend/translation/koharu-layout.ts) |
| 1920 px HighRes inference, projection and mask refinement | [Worker](frontend/translation/koharu-layout-worker.ts), [Rust core](crates/wasm-editor/highres.rs) |
| Paper, tones, local repair and LaMa inpainting | [Restoration](frontend/local-typeset/cleanup.ts), [GPU worker](frontend/local-typeset/lama-gpu-worker.ts) |
| Balloon bounds and Vietnamese lettering | [Rust fitter](crates/wasm-editor/lettering.rs), [phrase balancing](frontend/local-typeset/manga-vi.ts) |

## Development

```sh
npm run typecheck
npm run build
npm test
cargo test --locked --manifest-path crates/wasm-editor/Cargo.toml
```

Build before testing: the test suite exercises the generated WASM. The automated tests use synthetic inputs and mock GPU/worker boundaries; they are not a hardware performance benchmark. See [Contributing](CONTRIBUTING.md).

## License

[MIT](LICENSE) for original Lilyzono code. Third-party components and separately downloaded models have their own terms. See [NOTICE.md](NOTICE.md) for credits, upstream revisions and license texts.
