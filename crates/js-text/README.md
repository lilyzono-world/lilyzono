# lilyzono-js-text

JavaScript's string and number rules that ported code has to keep: whitespace and trim, UTF-16 lengths and slices, `Math.round`, and JSON that contains half of a surrogate pair. Used by [`crates/reader-core`](../reader-core/), [`crates/translation-core`](../translation-core/) and [`crates/wasm-editor`](../wasm-editor/).

```sh
cargo test --locked -p lilyzono-js-text
```
