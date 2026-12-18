# lilyzono-reader-wasm

WebAssembly wrapper for `crates/reader-core` (`dist/site/assets/reader-core.wasm`), used by `/read` and the Layer Editor.

Nothing in this crate does image or state logic itself; it manages thread-local input/output buffers and forwards calls to `lilyzono_reader` (`reader_json` and typed numeric/pixel exports).

## Build and checks

```sh
node tools/build_wasm_editor.ts reader
cargo check --locked -p lilyzono-reader-wasm --target wasm32-unknown-unknown
cargo clippy --locked -p lilyzono-reader-wasm --all-targets -- -D warnings
cargo test --locked -p lilyzono-reader-wasm
```
