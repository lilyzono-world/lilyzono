# lilyzono-translation

Lilyzono's translation rules, as plain functions over text, detections and saved notes. No DOM, storage, `fetch` or model runtime. Studio runs it in the browser through [`crates/wasm-editor`](../wasm-editor/), which passes operations 20–48 to `ops::dispatch`.

| Modules | What they do |
| --- | --- |
| `api_key` | Prompts for the API and Vision requests, the JSON in a reply, boxes and text of a Vision reply, which learned names the page supports |
| `jvr_page` | The exchange with the JVR models: the numbered bubbles of a page with roles, names and the lines before it, in a form for models that think and one for JVR 7 Lite; the check of the numbered reply |
| `jvr_manga` | Vietnamese manga rules shared by JVR and the API translators: sound effects, leftover English or romaji, repetition, forms of address |
| `page_lines` | The numbered lines of a page, its panels, recurring names and the pages before it; the checks of the lines a model returns |
| `pronoun_memory` | Characters, forms of address and recent dialogue kept across pages |
| `series_memory` | Lines already translated in a series: which to keep, and what to offer when the same original comes up again |

The rules were written as JavaScript regular expressions. `regex-lite` limits `\s` to ASCII, so patterns that need JavaScript's whitespace or `.` use `js_space!` and `js_dot!`. Trim, UTF-16 lengths and rounding come from [`crates/js-text`](../js-text/).

```sh
cargo test --locked -p lilyzono-translation
```
