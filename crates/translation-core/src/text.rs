//! Unicode classes used by the JavaScript patterns these rules were ported from.

use std::borrow::Cow;

use icu_normalizer::ComposingNormalizerBorrowed;
use icu_properties::CodePointMapData;
use icu_properties::props::{GeneralCategory, GeneralCategoryGroup};

pub use lilyzono_js_text::{
    collapse_whitespace, is_js_whitespace, js_round, js_trim, parse_json, utf16_len, utf16_slice,
};

/// `\p{L}`
pub fn is_letter(ch: char) -> bool {
    GeneralCategoryGroup::Letter.contains(CodePointMapData::<GeneralCategory>::new().get(ch))
}

/// `\p{Lu}`
pub fn is_upper_letter(ch: char) -> bool {
    CodePointMapData::<GeneralCategory>::new().get(ch) == GeneralCategory::UppercaseLetter
}

pub fn nfc(text: &str) -> Cow<'_, str> {
    ComposingNormalizerBorrowed::new_nfc().normalize(text)
}
