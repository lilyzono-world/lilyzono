# lilyzono-reader

The reader's processing, as plain functions over pixels, frame samples and saved records. No DOM, Canvas, IndexedDB or `fetch`. The reader runs it in the browser through [`crates/wasm-reader`](../wasm-reader/).

| Modules | What they do |
| --- | --- |
| `enhance`, `fit` | Image recovery in strips; finding the page inside its background |
| `video_crop`, `live_tab`, `bubble_geometry` | Phone bars and gutters in a recording; live-tab frame comparison and crop; which bubble was tapped |
| `scan_matcher`, `scan_seams` | Empty, repeated and overlapping captures; where to cut a joined strip |
| `search_intel`, `text_norm` | Title aliases and typo correction; JavaScript's trim, case and diacritic rules |
| `library_collection`, `personal_collection`, `queue_cost`, `queue_state`, `backup`, `archive`, `qr` | Library shelves, personal labels, the translation queue, backup files, chapter archives and QR codes |

`text_norm` follows JavaScript because saved labels and chapter ids were written by it. JSON numbers are parsed with serde_json's `float_roundtrip`; its default parser can be off in the last bit.

```sh
cargo test --locked -p lilyzono-reader
```
