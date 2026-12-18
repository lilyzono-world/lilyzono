# lilyzono-pipeline

Lilyzono's page processing, shared by the web Studio and the Windows app.

- Studio runs it in the browser through `crates/wasm-editor`, which copies pixels and model outputs into WebAssembly memory and results back out.
- The Windows app runs it natively in `crates/engine`, next to the models.

Both get the same results because they run the same code. Nothing here touches the browser, the file system or a model runtime: callers pass pixels and model outputs in and get results back.

## What it holds

- `highres::input`: the HighRes model's input tensor from an RGB page (letterbox, resize, ImageNet normalisation), in bands or whole.
- `highres::layout`: everything after HighRes runs. It chooses detections from the class scores, recovers weak lettering another query agrees with, projects and fits each mask to the page's glyphs, merges effects, keeps panel and balloon lines out of the masks, and sorts the text in reading order. `Layout::encode` is the form that crosses to Studio.
- `highres::fit` and `highres::morphology`: fitting a detection's mask to its glyphs, ported from Koharu's `measure.rs`.
- `cleanup`: mask work around text removal. Growing and shrinking masks (`alpha`), keeping them off panel borders and growing them over glyph halos (`borders`), enclosed paper/balloon/glyph-group protection (`balloon`, `enclosed_paper`, `glyph_groups`, `glyph_protection`, `outlined`, `panel`, `paper`, `paper_sample`, `printed_ink`), filling smooth backgrounds without a model (`telea`), splitting tall pages into bands (`tiles`), line continuation, screentone/tone helpers, redraw windows, scene ink/recovery/regions, and `ops` dispatch.
- `ocr`: CJK/Manga OCR preprocessing and CTC decoding (`cjk_ocr`, `manga_ocr`), detection grouping and layout ordering (`detection`, `comic_layout`, `japanese_page`, `sfx_detections`, `native_assign`, `scene_ocr`).
- `lettering`: balloon room geometry and shaping (`geometry`, `contour`, `bounds`), Vietnamese compound keeping (`vi_compounds`), wrapping, glyph placement, and styling (`layout`, `manga_vi`, `render`, `font_profile`, `style`, `sfx_room`), plus project serialization and PDF export (`project`, `scene_project`, `pdf`).
- `project_archive`: `.lzp` project archive listing and extraction.
- `quality::project_quality`: project-wide translation, glossary, numeric consistency, overflow, and cleanup review checks (using `lilyzono-unicode`).

## Tests

```sh
cargo test --locked -p lilyzono-pipeline
```
