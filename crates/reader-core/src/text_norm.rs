//! The JavaScript string rules the reader's stored names and searches were built with.

use unicode_normalization::UnicodeNormalization;

pub use lilyzono_js_text::{
    collapse_whitespace, is_js_whitespace, js_trim, parse_json, utf16_len, utf16_slice,
};

/// `normalize('NFD').replace(/[\u0300-\u036f]/g, '')`.
pub fn strip_marks(text: &str) -> String {
    text.nfd()
        .filter(|c| !('\u{0300}'..='\u{036F}').contains(c))
        .collect()
}

pub fn nfc(text: &str) -> String {
    text.nfc().collect()
}

/// Lowercase without diacritics, with `đ` as `d`. The whole string is lowercased at once:
/// a capital sigma at the end of a word becomes `ς`, which per-character lowercasing misses.
pub fn fold_vi_lowercase(input: &str) -> String {
    strip_marks(&input.to_lowercase()).replace('đ', "d")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folds_vietnamese_diacritics_and_d_stroke() {
        assert_eq!(fold_vi_lowercase("Pháp Sư Tiễn Táng"), "phap su tien tang");
        assert_eq!(fold_vi_lowercase("Đảo Hải Tặc đĐ"), "dao hai tac dd");
        assert_eq!(fold_vi_lowercase("e\u{0301}A\u{0302}"), "ea");
        assert_eq!(fold_vi_lowercase("ΑΣ"), "ας");
    }
}
