# lilyzono-reader-wasm

WebAssembly wrapper for [`crates/reader-core`](../reader-core/), built to `dist/site/assets/reader-core.wasm`. It keeps the input and output buffers and forwards calls; it does no processing.

Reserve every input buffer before taking a view of one: a larger reservation can grow the memory, which detaches views taken earlier.

```sh
node tools/build_wasm_editor.ts reader
cargo check --locked -p lilyzono-reader-wasm --target wasm32-unknown-unknown
```
