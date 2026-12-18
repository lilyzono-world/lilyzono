# lilyzono-reader

Lilyzono's pure Reader and Layer Editor processing, compiled for `/read` via `crates/wasm-reader`.

Nothing here touches the DOM, Canvas, IndexedDB, or `fetch`: callers pass pixel buffers, frame samples, and library/queue state in and get results back.

## Tests

```sh
cargo test --locked -p lilyzono-reader
```
