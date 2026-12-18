# lilyzono-pipeline

Lilyzono's page processing, shared by the web Studio and the Windows app.

- Studio runs it in the browser through `crates/wasm-editor`, which copies pixels and model outputs into WebAssembly memory and results back out.
- The Windows app runs it natively in `crates/engine`, next to the models.

Both get the same results because they run the same code. Nothing here touches the browser, the file system or a model runtime: callers pass pixels and model outputs in and get results back.

## What it holds

- `highres::input`: the HighRes model's input tensor from an RGB page (letterbox, resize, ImageNet normalisation), in bands or whole.
- `highres::layout`: everything after HighRes runs. It chooses detections from the class scores, recovers weak lettering another query agrees with, projects and fits each mask to the page's glyphs, merges effects, keeps panel and balloon lines out of the masks, and sorts the text in reading order. `Layout::encode` is the form that crosses to Studio.
- `highres::fit` and `highres::morphology`: fitting a detection's mask to its glyphs, ported from Koharu's `measure.rs`.

The rest of the processing still in TypeScript (`frontend/local-typeset`, `frontend/translation`) moves here next: cleanup masks, OCR decoding and lettering.

## Tests

```sh
cargo test --locked -p lilyzono-pipeline
```
