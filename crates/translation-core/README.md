# lilyzono-translation

Lilyzono's pure translation and Japanese-to-Vietnamese rules, shared across the browser Studio and native targets.

- Studio runs it in the browser through `crates/wasm-editor` (`ops::dispatch`).
- Nothing here touches the browser, IndexedDB, `fetch`, or model runtimes: callers pass text, detections, and memory snapshots in and get results back.
- Uses `lilyzono-unicode` (`crates/unicode-js`) for shared NFC/NFKC normalization, Unicode character predicates, JS whitespace/UTF-16 helpers, and `js_round`.

## What it holds

- `api_key`: multilingual and JVR prompt construction, structured response parsing, and vision discovery normalization.
- `glossary_extract`: recurring term extraction excluding existing glossary entries.
- `japanese_evidence`: Japanese script, punctuation, and numeric evidence checks for scanned text.
- `jvr9_quality`: numbered Vietnamese translation quality prompts and response parsing.
- `jvr_manga`: JVR SFX lexicon, romaji blacklist, pronoun cues, registers, and drift/repetition checks.
- `pronoun_memory` and `series_memory`: speaker/listener pronoun locks, chapter memory formatting, and series glossary/register serialization.
- `ops`: JSON operation dispatcher invoked across the WASM boundary.

## Tests

```sh
cargo test --locked -p lilyzono-translation
```
