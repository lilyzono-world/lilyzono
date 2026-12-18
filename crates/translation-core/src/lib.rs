//! Lilyzono's translation rules: prompts, checks of model replies, the JVR sound-effect lexicon,
//! glossary suggestions and memory of forms of address. No browser, storage or network here.

/// JavaScript's `\s` inside a bracketed class, which `regex-lite` limits to ASCII.
macro_rules! js_space {
    () => {
        r"\t-\r \u{a0}\u{1680}\u{2000}-\u{200a}\u{2028}\u{2029}\u{202f}\u{205f}\u{3000}\u{feff}"
    };
}
/// JavaScript's `.`, which stops at four line terminators.
macro_rules! js_dot {
    () => {
        r"[^\n\r\u{2028}\u{2029}]"
    };
}

pub mod api_key;
pub mod glossary_extract;
pub mod jvr9_quality;
pub mod jvr_manga;
pub mod ops;
pub mod pronoun_memory;
pub mod series_memory;
pub mod series_store;
mod text;

pub use ops::dispatch;
