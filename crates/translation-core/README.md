# lilyzono-translation

Lilyzono's translation rules, as plain functions over text, detections and saved notes. No DOM, storage, `fetch` or model runtime. Studio and the reader run it in the browser through [`crates/wasm-editor`](../wasm-editor/), which passes operations 20–44 to `ops::dispatch`.

| Modules | What they do |
| --- | --- |
| `api_key` | Prompts for the API and Vision requests, the JSON in a reply, boxes and text of a Vision reply, which learned names the page supports |
| `jvr_manga`, `jvr9_quality` | Prompts and reply checks for the JVR models: sound effects, leftover English or romaji, repetition, forms of address |
| `pronoun_memory` | Characters, forms of address and recent dialogue kept across pages |
| `series_memory` | The text fields of the series memory form |
| `glossary_extract` | Recurring names suggested for the glossary |

The rules were written as JavaScript regular expressions. `regex-lite` limits `\s` to ASCII, so patterns that need JavaScript's whitespace or `.` use `js_space!` and `js_dot!`. Trim, UTF-16 lengths and rounding come from [`crates/js-text`](../js-text/).

```sh
cargo test --locked -p lilyzono-translation
```
