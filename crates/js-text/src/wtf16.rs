//! UTF-16 helpers that preserve lone surrogates identically to JavaScript strings.

use crate::is_js_whitespace;

/// ECMAScript white space for a single UTF-16 code unit. All JS white space
/// characters are in the BMP, so lone surrogates never match.
#[inline]
pub fn is_js_whitespace_unit(unit: u16) -> bool {
    char::from_u32(u32::from(unit)).is_some_and(is_js_whitespace)
}

/// `String.prototype.trim` over UTF-16 code units, preserving lone surrogates.
pub fn js_trim_u16(units: &[u16]) -> &[u16] {
    let start = units
        .iter()
        .position(|&u| !is_js_whitespace_unit(u))
        .unwrap_or(units.len());
    let end = units[start..]
        .iter()
        .rposition(|&u| !is_js_whitespace_unit(u))
        .map_or(start, |idx| start + idx + 1);
    &units[start..end]
}

/// `text.replace(/\s+/gu, ' ').trim()` over UTF-16 code units.
pub fn collapse_whitespace_u16(units: &[u16]) -> Vec<u16> {
    let trimmed = js_trim_u16(units);
    let mut out = Vec::with_capacity(trimmed.len());
    let mut in_space = false;
    for &u in trimmed {
        if is_js_whitespace_unit(u) {
            if !in_space {
                out.push(b' ' as u16);
                in_space = true;
            }
        } else {
            out.push(u);
            in_space = false;
        }
    }
    out
}

/// Iterates UTF-16 code units as Unicode scalar values, yielding `None` for
/// lone surrogates (which have no Unicode script or letter property).
pub fn iter_code_points(units: &[u16]) -> impl Iterator<Item = Option<char>> + '_ {
    let mut i = 0usize;
    std::iter::from_fn(move || {
        let u = *units.get(i)?;
        if (0xD800..=0xDBFF).contains(&u)
            && let Some(&low) = units.get(i + 1)
            && (0xDC00..=0xDFFF).contains(&low)
        {
            i += 2;
            let cp = 0x10000 + ((u32::from(u - 0xD800) << 10) | u32::from(low - 0xDC00));
            return Some(char::from_u32(cp));
        }
        i += 1;
        Some(char::from_u32(u32::from(u)))
    })
}

/// Applies `transform` to each valid UTF-8 run in `units`, leaving lone
/// surrogates untouched. Used for operations like `normalize('NFC')` and
/// `toLowerCase()`.
pub fn map_valid_utf8(units: &[u16], mut transform: impl FnMut(&str) -> String) -> Vec<u16> {
    let mut out = Vec::with_capacity(units.len());
    let mut run = String::new();
    let mut i = 0usize;
    while i < units.len() {
        let u = units[i];
        if (0xD800..=0xDBFF).contains(&u)
            && let Some(&low) = units.get(i + 1)
            && (0xDC00..=0xDFFF).contains(&low)
        {
            let cp = 0x10000 + ((u32::from(u - 0xD800) << 10) | u32::from(low - 0xDC00));
            if let Some(ch) = char::from_u32(cp) {
                run.push(ch);
            }
            i += 2;
            continue;
        }
        if let Some(ch) = char::from_u32(u32::from(u)) {
            run.push(ch);
        } else {
            if !run.is_empty() {
                out.extend(transform(&run).encode_utf16());
                run.clear();
            }
            out.push(u);
        }
        i += 1;
    }
    if !run.is_empty() {
        out.extend(transform(&run).encode_utf16());
    }
    out
}

/// `String.prototype.toLowerCase` over UTF-16 code units.
pub fn js_to_lowercase_u16(units: &[u16]) -> Vec<u16> {
    map_valid_utf8(units, str::to_lowercase)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_lone_surrogates_in_trim_and_collapse() {
        let units = [
            0x3000,
            0xD83D,
            b'a' as u16,
            0xFEFF,
            0x00A0,
            0xDC00,
            b' ' as u16,
        ];
        assert_eq!(
            js_trim_u16(&units),
            &[0xD83D, b'a' as u16, 0xFEFF, 0x00A0, 0xDC00]
        );
        assert_eq!(
            collapse_whitespace_u16(&units),
            vec![0xD83D, b'a' as u16, b' ' as u16, 0xDC00]
        );
    }

    #[test]
    fn decodes_surrogate_pairs_and_marks_lone_surrogates() {
        // '漢' + U+20000 (D840 DC00) + lone D800 + 'あ'
        let units = [0x6F22, 0xD840, 0xDC00, 0xD800, 0x3042];
        let cps: Vec<Option<char>> = iter_code_points(&units).collect();
        assert_eq!(cps, vec![Some('漢'), Some('\u{20000}'), None, Some('あ')]);
    }
}
