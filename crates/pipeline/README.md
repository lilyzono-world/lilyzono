# lilyzono-pipeline

Lilyzono's page processing, shared by the web Studio and the Windows app.

- Studio runs it in the browser through `crates/wasm-editor`, which copies pixels and model outputs into WebAssembly memory and results back out.
- The Windows app runs it natively in `crates/engine`, next to the models.

Both get the same results because they run the same code. Nothing here touches the browser, the file system or a model runtime: callers pass pixels and model outputs in and get results back.

## What it holds

- `highres::input`: the HighRes model's input tensor from an RGB page (letterbox, resize, ImageNet normalisation), in bands or whole.
- `highres::layout`: everything after HighRes runs. It chooses detections from the class scores, recovers weak lettering another query agrees with, projects and fits each mask to the page's glyphs, merges effects, keeps panel and balloon lines out of the masks, and sorts the text in reading order. `Layout::encode` is the form that crosses to Studio.
- `highres::fit` and `highres::morphology`: fitting a detection's mask to its glyphs, ported from Koharu's `measure.rs`.
- `scene`: lettering on art from the YOLO26 segmentation model: reading its detection head, joining the scans of a page (both halves of a spread, the stretched and white-ink views), and building a box's mask from its prototype weights.
- `strip`: cutting a long webtoon strip into pages, where the least is drawn.
- `cleanup`: mask work around text removal. Growing and shrinking masks (`alpha`), keeping them off panel borders and growing them over glyph halos (`borders`), panel framing, balloon patch sizing, polygon bounds, and group clip planning (`boundaries`), page cleanup and mask-inpaint sizing, thresholds, and candidate selection (`plan`), filling smooth backgrounds without a model (`telea`), redrawing ruled strokes behind letters from their visible edges (`speed_lines`), splitting tall pages into bands for the glyph model (`tiles`), turning a mask into the boxes LaMa redraws and feathering its edge (`regions`), planning the windows LaMa repaints (`windows`), matching what it draws to the page (`patch`, `tone`), reading the glyph model's mask: merging bands, finding glyphs in a box, splitting lines and columns, choosing proposed text blocks (`glyphs`), and quality/residual ink review (`review`).
- `ocr`: preparing MangaOCR's crops (the views a cleanup region is read in, dark ink on white from a mask, sound effects on a white square) and cleaning the text it returns. `ocr::lines` reads Korean and Chinese with PP-OCR (splitting a region into lines, laying vertical Chinese out horizontally, the model's input, decoding), and `ocr::scene` reads lettering on art (the model's input, choosing tokens).
- `detections`: the light comic detector's overlapping views, which small sound effects to trust, and the balloon around a line of dialogue.
- `evidence`: checking whether OCR readings across views confirm Japanese dialogue, sound effects, white lettering or numeric captions.
- `lettering`: Vietnamese two-syllable compound gap detection and phrase balancing for manga balloons.
- `find`: finding and replacing text in dialogue lines. It compares NFC and treats a letter with its marks as one letter, so composed and decomposed Vietnamese match.
- `studio`: balloon contour extraction, display-lettering checks, SFX room lane geometry, region contrast sampling, room snapping, layer-editor transform/paint bounds, block-ownership capture/extraction, and scene worker/project validation.

Browser DOM/Canvas drawing, model execution, and storage stay in TypeScript (`frontend/`).

## Tests

```sh
cargo test --locked -p lilyzono-pipeline
```
