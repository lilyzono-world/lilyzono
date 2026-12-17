# Lilyzono · Desktop & Core

[![Core checks](https://github.com/lilyzono-world/lilyzono/actions/workflows/ci.yml/badge.svg)](https://github.com/lilyzono-world/lilyzono/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE) [![Release](https://img.shields.io/github/v/release/lilyzono-world/lilyzono)](https://github.com/lilyzono-world/lilyzono/releases)

**English** · [Tiếng Việt](README.vi.md) · [Local demo](#try-it-locally) · [Browser API](#use-the-browser-api)

[![Open Lilyzono Web — translate and letter manga in your browser](docs/lilyzono-web.svg)](https://lilyzono.pages.dev/)

**[Open Lilyzono Web →](https://lilyzono.pages.dev/)** Want to translate a chapter without building anything? Read the original dialogue with OCR, translate Japanese into Vietnamese with **JVR 9**, then fine-tune each balloon in Studio and export the finished pages.

**[Download for Windows x64](https://github.com/lilyzono-world/lilyzono/releases)** · [Build the Rust app](desktop/README.md) · [Release history](CHANGELOG.md)

Lilyzono Desktop is a Rust application with a dedicated WebView2 window and profile. It opens the live Studio, so it needs an internet connection. It does not share your browser's cached models. Extract the Windows ZIP and launch `Lilyzono.exe`. See [desktop requirements](desktop/README.md).

## Lilyzono Core

This repository also contains the **open-source image and lettering engine behind Lilyzono x NVIDIA**. Detect text and sound effects, review the masks, restore artwork and render your own dialogue into a full-resolution PNG. The core runs in the browser with TypeScript, Rust/WebAssembly and ONNX Runtime Web. OCR, JVR, account services and the full editor belong to Lilyzono Web, not this package.

The engine uses WebGPU, not CUDA. It prefers an NVIDIA adapter when the browser exposes one, supports other GPUs and falls back to WASM on CPU. This project is independent of NVIDIA.

## Try it locally

Install Node.js 22.14+ with npm and stable Rust via rustup. On Windows use PowerShell with `npm.cmd` if script execution is disabled.

```sh
git clone https://github.com/lilyzono-world/lilyzono.git
cd lilyzono
rustup target add wasm32-unknown-unknown
npm ci
npm run build
npm start
```

Open **http://127.0.0.1:4173/** in a recent Chrome or Edge.

- **Just try lettering:** edit the two sample balloons, click **Render lettering** and select **Save lettered PNG**. Switch between Vietnamese and English or try a local font. The sample needs **no model download**.
- **Use your own page:** select **Choose page** → **Detect text**, review the highlighted ink, then click **Restore background**. Enter dialogue in the numbered fields and render. Empty fields leave the restored area blank. You can also save the mask or the restored page separately. Use **Include sound effects** to process SFX or **CPU only** to compare backends.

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

### Letter a page

`typeset` measures the font, fits the lines to each balloon and paints the result. Supply an original page for finding the contours and an optional **full restored image of identical dimensions** for drawing. Omit `background` for an already blank page. You can use your own geometry without running detection or loading a model.

```js
import { typeset, loadLetteringFont } from '/assets/lilyzono.js';

// Replace these normalized coordinates with the balloon on your page.
export async function letterPage(page, background, fontFile) {
  const room = { left: 0.1, top: 0.1, right: 0.45, bottom: 0.5 };
  const entries = [{
    kind: 'dialogue', ja: '', translation: 'Cậu có thấy ngôi sao kia không?',
    source: { left: 0.2, top: 0.2, right: 0.34, bottom: 0.4 },
    room, balloon: room,
  }];
  const face = fontFile ? await loadLetteringFont(fontFile) : undefined;
  try {
    const { png, overflow } = await typeset(page, entries, {
      background, language: 'vi', font: face?.family,
    });
    if (overflow.length) throw new Error(`Shorten the text in regions: ${overflow.join(', ')}`);
    return png; // Native-size PNG Blob
  } finally {
    if (face) document.fonts.delete(face);
  }
}
```

- Already have detector output? Use `blocks.map((block, i) => ({ ...block, translation: lines[i] ?? '' }))` for `entries`, preserving the order used for your translations. `positions[].index` is zero-based. `overflow` lists **one-based** region numbers that did not fit and were **not drawn**.
- Automatic Vietnamese dialogue uses centered capitals, 1.31× line spacing and phrase-aware wrapping within the available width of each line. The renderer prefers locally installed **000 WildWords2 TB Roman**. If unavailable, it tries system alternatives. To match the same lettering across machines, select a licensed copy with **Choose font**. Font files are neither bundled nor uploaded.
- [Large freestanding captions and effects](frontend/local-typeset/display-lettering.ts) use **000 ObelixPro TB** with a white stroke scaled to 16% of the final font size (2–12 px). Text inside balloons and explicit styles are excluded. If the font isn't installed, `typeset` uses bold Arial or you can pass `displayFont: face.family` for a separately loaded face.
- Hard line breaks and custom styles take priority. Use `style` for font size, alignment, RGB colors, outlines, gradients, tracking, shadows, rotation, vertical text or curves. Inspect decorative effects before export. See the [renderer](frontend/local-typeset/lettering.ts) and [sample](demo/demo.js).

## How it works

| Stage | Implementation |
| --- | --- |
| Adapter selection, worker reuse and cache | [GPU selection](frontend/translation/gpu-device.ts), [layout queue](frontend/translation/koharu-layout.ts) |
| 1920 px HighRes inference, projection and mask refinement | [Worker](frontend/translation/koharu-layout-worker.ts), [Rust core](crates/wasm-editor/highres.rs) |
| Paper, tones, local repair and LaMa inpainting | [Restoration](frontend/local-typeset/cleanup.ts), [GPU worker](frontend/local-typeset/lama-gpu-worker.ts) |
| Balloon bounds and Vietnamese lettering | [Contours](frontend/local-typeset/lettering-contour.ts), [Rust fitter](crates/wasm-editor/lettering.rs), [phrase balancing](frontend/local-typeset/manga-vi.ts) |
| Font selection, sound effects and PNG rendering | [Local fonts](frontend/local-typeset/lettering-fonts.ts), [SFX placement](frontend/local-typeset/sfx-room.ts), [Canvas lettering](frontend/local-typeset/lettering-paint.ts) |

## Development

```sh
npm run typecheck
npm run build
npm test
cargo test --locked --manifest-path crates/wasm-editor/Cargo.toml
```

Build before testing: the test suite exercises the generated WASM. The automated tests use synthetic inputs and mock Canvas, GPU and worker boundaries; they are not a hardware performance benchmark. See [Contributing](CONTRIBUTING.md).

Questions and ideas go in [issues](https://github.com/lilyzono-world/lilyzono/issues/new/choose). Report vulnerabilities privately as described in the [security policy](SECURITY.md). Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).

## License

[MIT](LICENSE) for original Lilyzono code. Third-party components and separately downloaded models have their own terms. See [NOTICE.md](NOTICE.md) for credits, upstream revisions and license texts.
