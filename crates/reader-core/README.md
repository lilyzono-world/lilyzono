# lilyzono-reader

Lilyzono's pure Reader and Layer Editor processing, compiled for `/read` via `crates/wasm-reader`.

Nothing here touches the DOM, Canvas, IndexedDB, or `fetch`: callers pass pixel buffers, frame samples, and library/queue state in and get results back.

## What it holds

- `enhance`, `fit`, `layer_pixels`: strip-based image recovery, page crop detection/scaling, and layer placement/paint bounds.
- `video_crop`, `live_tab`, `bubble_geometry`: video frame inset measurement/voting, live-tab luma/dhash64 matching, and bubble tap geometry.
- `scan_matcher`, `scan_seams`: chapter scan emptiness/similarity/overlap and seam row-cost break detection.
- `search_intel`, `text_norm`: Vietnamese-folded search normalization, title suggestions, relaxed terms, and Damerau-Levenshtein matching.
- `library_collection`, `personal_collection`, `queue_cost`, `queue_state`, `backup`, `archive`, `qr`: library indexing, shelf filtering, queue cost/state transitions, backup parsing, archive filename validation, and QR matrix encoding.

## Tests

```sh
cargo test --locked -p lilyzono-reader
```
