# lilyzono-unicode

Zero-dependency crate holding the shared Unicode tables and JavaScript-compatible text helpers used by `crates/pipeline` and `crates/translation-core`.

## What it provides

- Normalization: `nfc`, `nfkc`.
- Character properties (ECMAScript `/u` and Unicode General Category / Script ranges): `is_letter`, `is_upper_letter`, `is_punct`, `is_symbol`, `is_decimal_digit`, `is_mark`, `is_word_char`, `is_cjk`, `is_latin`, `is_hiragana`, `is_katakana`, `is_han`.
- JavaScript-compatible helpers: `js_is_whitespace`, `js_trim`, `js_collapse_ws`, `js_utf16_len`, `utf16_slice`, `js_round`.

## Tests

```sh
cargo test --locked -p lilyzono-unicode
```
