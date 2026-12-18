# lilyzono-translation

Lilyzono's translation and Japanese-to-Vietnamese rules, shared across the browser Studio and native targets.

- Studio runs it in the browser through `crates/wasm-editor`.
- Nothing here touches the browser, IndexedDB, `fetch`, or model runtimes: callers pass text, detections, and memory snapshots in and get results back.

## Tests

```sh
cargo test --locked -p lilyzono-translation
```
