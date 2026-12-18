//! Zero-dependency Unicode normalization, ECMAScript `/u` character property
//! predicates, and JavaScript-compatible whitespace, rounding, and UTF-16
//! string helpers shared across Lilyzono crates.

mod tables;

use tables::{
    CCC_TABLE, COMP_PAIRS, DECOMP_POOL, DECOMP_TABLE, HAN_RANGES, HIRA_RANGES, KATA_RANGES,
    L_RANGES, LU_RANGES, ND_RANGES, P_RANGES, RANGES_CJK, RANGES_LATIN, RANGES_M, RANGES_N,
    S_RANGES,
};

fn in_ranges(ch: char, ranges: &[(u32, u32)]) -> bool {
    let cp = ch as u32;
    ranges
        .binary_search_by(|&(start, end)| {
            if cp < start {
                std::cmp::Ordering::Greater
            } else if cp > end {
                std::cmp::Ordering::Less
            } else {
                std::cmp::Ordering::Equal
            }
        })
        .is_ok()
}

/// Returns `true` for ECMAScript `WhiteSpace` and `LineTerminator` code points.
pub fn js_is_whitespace(ch: char) -> bool {
    matches!(
        ch,
        '\u{0009}'..='\u{000d}'
            | ' '
            | '\u{00a0}'
            | '\u{1680}'
            | '\u{2000}'..='\u{200a}'
            | '\u{2028}'..='\u{2029}'
            | '\u{202f}'
            | '\u{205f}'
            | '\u{3000}'
            | '\u{feff}'
    )
}

/// Trims leading and trailing JavaScript whitespace (`String.prototype.trim`).
pub fn js_trim(s: &str) -> &str {
    s.trim_matches(js_is_whitespace)
}

/// Returns the number of UTF-16 code units (`String.prototype.length` in JS).
pub fn js_utf16_len(s: &str) -> usize {
    s.chars().map(char::len_utf16).sum()
}

/// Returns the longest prefix of `s` whose UTF-16 code-unit length does not exceed `max_units`,
/// without splitting a UTF-8 scalar value.
pub fn utf16_slice(s: &str, max_units: usize) -> &str {
    let mut units = 0usize;
    for (idx, ch) in s.char_indices() {
        let len = ch.len_utf16();
        if units + len > max_units {
            return &s[..idx];
        }
        units += len;
    }
    s
}

/// Trims and collapses runs of JavaScript whitespace to single ASCII spaces.
pub fn js_collapse_ws(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut in_ws = false;
    for ch in js_trim(s).chars() {
        if js_is_whitespace(ch) {
            if !in_ws {
                out.push(' ');
                in_ws = true;
            }
        } else {
            out.push(ch);
            in_ws = false;
        }
    }
    out
}

/// Matches JavaScript `Math.round`: halves go up toward +infinity (including `-2.5 -> -2.0`),
/// and values just below `0.5` stay at `0.0`.
pub fn js_round(v: f64) -> f64 {
    let floor = v.floor();
    if v - floor >= 0.5 { floor + 1.0 } else { floor }
}

/// Matches Unicode General Category `Letter` (`\p{L}`).
pub fn is_letter(ch: char) -> bool {
    in_ranges(ch, L_RANGES)
}

/// Matches Unicode General Category `Uppercase_Letter` (`\p{Lu}`).
pub fn is_upper_letter(ch: char) -> bool {
    in_ranges(ch, LU_RANGES)
}

/// Matches Unicode General Category `Punctuation` (`\p{P}`).
pub fn is_punct(ch: char) -> bool {
    in_ranges(ch, P_RANGES)
}

/// Matches Unicode General Category `Symbol` (`\p{S}`).
pub fn is_symbol(ch: char) -> bool {
    in_ranges(ch, S_RANGES)
}

/// Matches Unicode General Category `Decimal_Number` (`\p{Nd}`).
pub fn is_decimal_digit(ch: char) -> bool {
    in_ranges(ch, ND_RANGES)
}

/// Matches Unicode General Category `Mark` (`\p{M}`).
pub fn is_mark(ch: char) -> bool {
    in_ranges(ch, RANGES_M)
}

/// Matches Unicode letters, marks, and numbers (`\p{L}|\p{M}|\p{N}`).
pub fn is_word_char(ch: char) -> bool {
    in_ranges(ch, L_RANGES) || in_ranges(ch, RANGES_M) || in_ranges(ch, RANGES_N)
}

/// Matches CJK unified/extension/kana/hangul blocks used in quality checks.
pub fn is_cjk(ch: char) -> bool {
    in_ranges(ch, RANGES_CJK)
}

/// Matches Unicode `Script=Latin` (`\p{Script=Latin}`).
pub fn is_latin(ch: char) -> bool {
    in_ranges(ch, RANGES_LATIN)
}

/// Matches Unicode `Script=Hiragana` (`\p{Script=Hiragana}`).
pub fn is_hiragana(ch: char) -> bool {
    in_ranges(ch, HIRA_RANGES)
}

/// Matches Unicode `Script=Katakana` (`\p{Script=Katakana}`).
pub fn is_katakana(ch: char) -> bool {
    in_ranges(ch, KATA_RANGES)
}

/// Matches Unicode `Script=Han` (`\p{Script=Han}`).
pub fn is_han(ch: char) -> bool {
    in_ranges(ch, HAN_RANGES)
}

const S_BASE: u32 = 0xAC00;
const L_BASE: u32 = 0x1100;
const V_BASE: u32 = 0x1161;
const T_BASE: u32 = 0x11A7;
const L_COUNT: u32 = 19;
const V_COUNT: u32 = 21;
const T_COUNT: u32 = 28;
const N_COUNT: u32 = 588;
const S_COUNT: u32 = 11172;

fn is_hangul_s(cp: u32) -> bool {
    (S_BASE..S_BASE + S_COUNT).contains(&cp)
}

fn ccc_of(cp: u32) -> u8 {
    match CCC_TABLE.binary_search_by_key(&cp, |&(c, _)| c) {
        Ok(idx) => CCC_TABLE[idx].1,
        Err(_) => 0,
    }
}

fn compose_pair(starter: u32, ch: u32) -> Option<u32> {
    COMP_PAIRS
        .binary_search_by_key(&(starter, ch), |&(a, b, _)| (a, b))
        .ok()
        .map(|idx| COMP_PAIRS[idx].2)
}

fn normalize_impl(s: &str, compat: bool) -> String {
    let mut buf: Vec<u32> = Vec::with_capacity(s.len());
    for c in s.chars() {
        let cp = c as u32;
        if is_hangul_s(cp) {
            let s_idx = cp - S_BASE;
            buf.push(L_BASE + s_idx / N_COUNT);
            buf.push(V_BASE + (s_idx % N_COUNT) / T_COUNT);
            let t = s_idx % T_COUNT;
            if t != 0 {
                buf.push(T_BASE + t);
            }
        } else if let Ok(idx) = DECOMP_TABLE.binary_search_by_key(&cp, |&(c, _, _)| c) {
            let (_, nfd_meta, nfkd_meta) = DECOMP_TABLE[idx];
            let meta = if compat { nfkd_meta } else { nfd_meta };
            if meta == 0 {
                buf.push(cp);
            } else {
                let off = (meta >> 8) as usize;
                let len = (meta & 0xFF) as usize;
                for d in DECOMP_POOL[off..off + len].chars() {
                    buf.push(d as u32);
                }
            }
        } else {
            buf.push(cp);
        }
    }

    for i in 1..buf.len() {
        let ci = ccc_of(buf[i]);
        if ci == 0 {
            continue;
        }
        let mut j = i;
        while j > 0 {
            let cj = ccc_of(buf[j - 1]);
            if cj <= ci {
                break;
            }
            buf.swap(j, j - 1);
            j -= 1;
        }
    }

    let mut out: Vec<u32> = Vec::with_capacity(buf.len());
    let mut starter_idx: Option<usize> = None;
    let mut last_ccc: u8 = 0;
    for ch in buf {
        let ccc = ccc_of(ch);
        if let Some(si) = starter_idx
            && (last_ccc < ccc || last_ccc == 0)
        {
            let starter = out[si];
            if (L_BASE..L_BASE + L_COUNT).contains(&starter)
                && (V_BASE..V_BASE + V_COUNT).contains(&ch)
            {
                out[si] = S_BASE + (starter - L_BASE) * N_COUNT + (ch - V_BASE) * T_COUNT;
                continue;
            }
            if is_hangul_s(starter)
                && (starter - S_BASE).is_multiple_of(T_COUNT)
                && (T_BASE + 1..T_BASE + T_COUNT).contains(&ch)
            {
                out[si] = starter + (ch - T_BASE);
                continue;
            }
            if let Some(composed) = compose_pair(starter, ch) {
                out[si] = composed;
                continue;
            }
        }
        if ccc == 0 {
            starter_idx = Some(out.len());
        }
        last_ccc = ccc;
        out.push(ch);
    }

    out.into_iter().filter_map(char::from_u32).collect()
}

/// Normalizes `s` using Unicode Normalization Form C (NFC).
pub fn nfc(s: &str) -> String {
    normalize_impl(s, false)
}

/// Normalizes `s` using Unicode Normalization Form KC (NFKC).
pub fn nfkc(s: &str) -> String {
    normalize_impl(s, true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_nfc_and_nfkc() {
        assert_eq!(nfkc("３周年…！？　ｶﾞ"), "3周年...!? ガ");
        assert_eq!(nfc("Ca\u{0301}nh Hoa"), "Cánh Hoa");
        assert_eq!(nfkc("は\u{309a}"), "ぱ");
        assert_eq!(nfc("\u{1100}\u{1161}\u{11A8}"), "각");
        assert_eq!(nfkc("ﬁﬂ²¼"), "fifl21⁄4");
        assert_eq!(nfc("a\u{0323}\u{0302}"), "ậ");
        assert_eq!(nfc("a\u{0302}\u{0323}"), "ậ");
    }

    #[test]
    fn property_predicates_cover_bmp_and_smp() {
        assert!(is_letter('A'));
        assert!(is_letter('ệ'));
        assert!(is_letter('漢'));
        assert!(is_letter('𝐚'));
        assert!(!is_letter('1'));

        assert!(is_upper_letter('A'));
        assert!(is_upper_letter('Đ'));
        assert!(!is_upper_letter('a'));

        assert!(is_mark('\u{0301}'));
        assert!(!is_mark('a'));

        assert!(is_decimal_digit('5'));
        assert!(is_decimal_digit('５'));
        assert!(!is_decimal_digit('Ⅰ'));

        assert!(is_word_char('A'));
        assert!(is_word_char('\u{0301}'));
        assert!(is_word_char('Ⅰ'));
        assert!(is_word_char('5'));
        assert!(!is_word_char('!'));

        assert!(is_punct('!'));
        assert!(is_punct('。'));
        assert!(!is_punct('A'));

        assert!(is_symbol('+'));
        assert!(is_symbol('♪'));
        assert!(!is_symbol('a'));

        assert!(is_cjk('漢'));
        assert!(is_cjk('あ'));
        assert!(is_cjk('ア'));
        assert!(is_cjk('한'));
        assert!(is_cjk('\u{20000}'));
        assert!(!is_cjk('A'));

        assert!(is_latin('A'));
        assert!(is_latin('ệ'));
        assert!(is_latin('ﬁ'));
        assert!(!is_latin('あ'));

        assert!(is_hiragana('あ'));
        assert!(!is_hiragana('ア'));
        assert!(is_katakana('ア'));
        assert!(!is_katakana('あ'));
        assert!(is_han('漢'));
        assert!(is_han('\u{20000}'));
        assert!(!is_han('あ'));
    }

    #[test]
    fn js_whitespace_and_utf16_helpers_match_ecmascript() {
        assert!(js_is_whitespace(' '));
        assert!(js_is_whitespace('\u{00a0}'));
        assert!(js_is_whitespace('\u{3000}'));
        assert!(js_is_whitespace('\u{feff}'));
        assert!(!js_is_whitespace('a'));

        assert_eq!(js_trim("\u{3000}\t hello \n\u{00a0}"), "hello");
        assert_eq!(js_collapse_ws("  a\u{3000}\t b \n c  "), "a b c");

        assert_eq!(js_utf16_len("abc"), 3);
        assert_eq!(js_utf16_len("😀a"), 3);
        assert_eq!(utf16_slice("a😀b", 2), "a");
        assert_eq!(utf16_slice("a😀b", 3), "a😀");
        assert_eq!(utf16_slice("a😀b", 10), "a😀b");
    }

    #[test]
    fn js_round_matches_javascript_math_round() {
        assert_eq!(js_round(2.5), 3.0);
        assert_eq!(js_round(-2.5), -2.0);
        assert_eq!(js_round(-2.51), -3.0);
        assert_eq!(js_round(-0.5), 0.0);
        assert_eq!(js_round(0.499_999_999_999_999_94), 0.0);
        assert_eq!(js_round(4_503_599_627_370_497.0), 4_503_599_627_370_497.0);
    }
}
