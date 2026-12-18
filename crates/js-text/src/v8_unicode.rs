//! Code points that `icu_properties` 2.4 (Unicode 18.0) treats as assigned,
//! but V8 13.6.233.17 (Node 24.21, Unicode 17.0) and Chrome 158 still classify
//! as `\p{Cn}` (unassigned) in regular-expression `\p{...}` property escapes.
//!
//! Studio previously checked these properties in V8, so the Rust port treats
//! them as unassigned to match it. Regenerate this sorted table by scanning all
//! non-surrogate scalar values against V8 `/^\p{Cn}$/u` and `icu_properties`
//! `GeneralCategory::Unassigned` whenever V8 updates its regex Unicode tables.

use std::cmp::Ordering;

const V8_UNASSIGNED: &[(u32, u32)] = &[
    (0x0558, 0x0558),
    (0x058B, 0x058C),
    (0x05C8, 0x05C9),
    (0x0B53, 0x0B54),
    (0x1ADE, 0x1ADF),
    (0x1AEC, 0x1AF0),
    (0x208F, 0x208F),
    (0x209D, 0x209F),
    (0x20C2, 0x20C4),
    (0x2E60, 0x2E63),
    (0xA7DD, 0xA7DD),
    (0xA7E2, 0xA7E2),
    (0xAB6C, 0xAB6D),
    (0x107BB, 0x107BF),
    (0x10EC9, 0x10ECF),
    (0x10ED9, 0x10EEE),
    (0x10EF0, 0x10EF9),
    (0x11B0A, 0x11B0A),
    (0x11DF0, 0x11DF1),
    (0x1246F, 0x1246F),
    (0x12475, 0x1247F),
    (0x12550, 0x12686),
    (0x18CD6, 0x18CDA),
    (0x18D1F, 0x18D20),
    (0x18E00, 0x19191),
    (0x191A0, 0x191D2),
    (0x1B123, 0x1B128),
    (0x1B168, 0x1B168),
    (0x1CED2, 0x1CED4),
    (0x1CEDD, 0x1CEDF),
    (0x1CEF1, 0x1CEFD),
    (0x1D127, 0x1D128),
    (0x1D1EB, 0x1D1FF),
    (0x1D250, 0x1D281),
    (0x1D6A6, 0x1D6A6),
    (0x1DB00, 0x1DB1C),
    (0x1DF1F, 0x1DF24),
    (0x1DF2B, 0x1DF81),
    (0x1DF90, 0x1DF96),
    (0x1DFCD, 0x1DFFF),
    (0x1F1AE, 0x1F1AE),
    (0x1F6D9, 0x1F6D9),
    (0x1F7DA, 0x1F7DB),
    (0x1F7F1, 0x1F7FF),
    (0x1FA8B, 0x1FA8D),
    (0x1FACC, 0x1FACC),
    (0x1FADD, 0x1FADD),
    (0x1FAEB, 0x1FAEB),
    (0x1FAF9, 0x1FAFA),
    (0x2B81E, 0x2B81E),
    (0x3D000, 0x3FC3F),
];

/// Returns `true` when V8 treats `ch` as unassigned (`\p{Cn}`).
pub fn v8_unassigned(ch: char) -> bool {
    let cp = u32::from(ch);
    V8_UNASSIGNED
        .binary_search_by(|&(start, end)| {
            if cp < start {
                Ordering::Greater
            } else if cp > end {
                Ordering::Less
            } else {
                Ordering::Equal
            }
        })
        .is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_v8_unassigned_samples() {
        assert!(v8_unassigned('\u{2B81E}'));
        assert!(!v8_unassigned('\u{2B81D}'));
        assert!(v8_unassigned('\u{1B123}'));
        assert!(!v8_unassigned('あ'));
    }
}
