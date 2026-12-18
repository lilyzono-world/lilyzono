//! Lilyzono's pure translation, JVR lexicon, Japanese evidence evaluation,
//! glossary extraction, pronoun/series memory logic, and LLM prompt/response
//! normalization. No browser, storage, or network runtime lives here.

pub mod api_key;
pub mod glossary_extract;
pub mod japanese_evidence;
pub mod jvr9_quality;
pub mod jvr_manga;
pub mod ops;
pub mod pronoun_memory;
pub mod series_memory;
mod unicode;

pub use ops::dispatch;

#[cfg(test)]
mod unicode_tests {
    use super::unicode::{nfc, nfkc};

    #[test]
    fn normalizes_fullwidth_kana_and_vietnamese() {
        assert_eq!(nfkc("３周年…！？　ｶﾞ"), "3周年...!? ガ");
        assert_eq!(nfc("Ca\u{0301}nh Hoa"), "Cánh Hoa");
        assert_eq!(nfkc("は\u{309a}"), "ぱ");
    }
}
