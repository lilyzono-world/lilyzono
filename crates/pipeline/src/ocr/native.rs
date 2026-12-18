//! Browser `TextDetector` box filtering, reading-order sorting and region
//! assignment for Japanese, Korean, Chinese and auto source languages.
//!
//! Moved from `frontend/translation/native-ocr.ts`. Keeps f64 arithmetic,
//! UTF-16 code-unit string semantics and V8's TimSort comparison order.

use icu_properties::CodePointMapData;
use icu_properties::props::Script;
use lilyzono_js_text::array_sort::v8_sort;
use lilyzono_js_text::v8_unicode::v8_unassigned;
use lilyzono_js_text::wtf16::{collapse_whitespace_u16, iter_code_points, js_trim_u16};
use lilyzono_js_text::{js_max, js_min};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SourceLang {
    Ja,
    Ko,
    Zh,
    Auto,
}

impl SourceLang {
    pub fn from_code(code: u32) -> Option<Self> {
        match code {
            0 => Some(Self::Ja),
            1 => Some(Self::Ko),
            2 => Some(Self::Zh),
            3 => Some(Self::Auto),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct NativeBox<'a> {
    pub text: &'a [u16],
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
}

#[derive(Clone, Copy, Debug)]
pub struct RegionBox {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum NativeAssignOutput {
    Native(Vec<(usize, Vec<u16>)>),
    Texts(Vec<Vec<u16>>),
}

#[inline]
fn is_hangul_unit(unit: u16) -> bool {
    matches!(unit, 0xAC00..=0xD7A3 | 0x1100..=0x11FF | 0x3130..=0x318F)
}

fn has_hangul(units: &[u16]) -> bool {
    units.iter().copied().any(is_hangul_unit)
}

/// Matches `hasSourceScript` in `frontend/translation/source-scripts.ts`.
pub fn has_source_script(text: &[u16], source_lang: SourceLang) -> bool {
    let trimmed = js_trim_u16(text);
    if trimmed.is_empty() {
        return false;
    }
    let scripts = CodePointMapData::<Script>::new();
    let mut cps = iter_code_points(trimmed)
        .flatten()
        .filter(|&ch| !v8_unassigned(ch));
    match source_lang {
        SourceLang::Ko => has_hangul(trimmed) || cps.any(|ch| scripts.get(ch) == Script::Han),
        SourceLang::Zh => cps.any(|ch| scripts.get(ch) == Script::Han),
        SourceLang::Auto => cps.any(|ch| {
            matches!(
                scripts.get(ch),
                Script::Han | Script::Hiragana | Script::Katakana | Script::Hangul
            )
        }),
        SourceLang::Ja => cps.any(|ch| {
            matches!(
                scripts.get(ch),
                Script::Han | Script::Hiragana | Script::Katakana
            )
        }),
    }
}

pub fn assign_multilang_native_text(
    detected: &[NativeBox<'_>],
    regions: &[RegionBox],
    rtl: bool,
    source_lang: SourceLang,
) -> NativeAssignOutput {
    let mut valid: Vec<usize> = detected
        .iter()
        .enumerate()
        .filter_map(|(i, b)| has_source_script(b.text, source_lang).then_some(i))
        .collect();

    if regions.is_empty() {
        v8_sort(&mut valid, |&ia, &ib| {
            let (a, b) = (&detected[ia], &detected[ib]);
            let overlap_y = js_min(a.bottom, b.bottom) - js_max(a.top, b.top);
            let min_h = js_min(a.bottom - a.top, b.bottom - b.top);
            if overlap_y > min_h * 0.5 {
                if rtl {
                    b.right - a.right
                } else {
                    a.left - b.left
                }
            } else {
                a.top - b.top
            }
        });
        let native = valid
            .into_iter()
            .map(|idx| (idx, js_trim_u16(detected[idx].text).to_vec()))
            .collect();
        return NativeAssignOutput::Native(native);
    }

    let mut assigned: Vec<Vec<usize>> = vec![Vec::new(); regions.len()];
    for &idx in &valid {
        let b = &detected[idx];
        let area = js_max(1e-6, (b.right - b.left) * (b.bottom - b.top));
        let mut best_index: isize = -1;
        let mut best_coverage = 0.45f64;
        for (i, target) in regions.iter().enumerate() {
            let ix = js_max(
                0.0,
                js_min(b.right, target.right) - js_max(b.left, target.left),
            );
            let iy = js_max(
                0.0,
                js_min(b.bottom, target.bottom) - js_max(b.top, target.top),
            );
            let coverage = (ix * iy) / area;
            if coverage > best_coverage {
                best_coverage = coverage;
                best_index = i as isize;
            }
        }
        if best_index >= 0 {
            assigned[best_index as usize].push(idx);
        }
    }

    let texts = assigned
        .into_iter()
        .map(|mut group| {
            if group.is_empty() {
                return Vec::new();
            }
            let is_vertical_group = group.iter().any(|&idx| {
                let b = &detected[idx];
                (b.bottom - b.top) > (b.right - b.left) * 1.4
            });
            v8_sort(&mut group, |&ia, &ib| {
                let (a, b) = (&detected[ia], &detected[ib]);
                if is_vertical_group
                    && matches!(
                        source_lang,
                        SourceLang::Zh | SourceLang::Ja | SourceLang::Auto
                    )
                {
                    let overlap_x = js_min(a.right, b.right) - js_max(a.left, b.left);
                    let min_w = js_min(a.right - a.left, b.right - b.left);
                    if overlap_x > min_w * 0.45 {
                        return a.top - b.top;
                    }
                    return b.right - a.right;
                }
                let overlap_y = js_min(a.bottom, b.bottom) - js_max(a.top, b.top);
                let min_h = js_min(a.bottom - a.top, b.bottom - b.top);
                if overlap_y > min_h * 0.45 {
                    a.left - b.left
                } else {
                    a.top - b.top
                }
            });
            let group_has_hangul = group.iter().any(|&idx| has_hangul(detected[idx].text));
            let use_space = source_lang == SourceLang::Ko || group_has_hangul;
            let mut joined = Vec::new();
            for &idx in &group {
                let trimmed = js_trim_u16(detected[idx].text);
                if trimmed.is_empty() {
                    continue;
                }
                if use_space && !joined.is_empty() {
                    joined.push(b' ' as u16);
                }
                joined.extend_from_slice(trimmed);
            }
            collapse_whitespace_u16(&joined)
        })
        .collect();

    NativeAssignOutput::Texts(texts)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn u16s(s: &str) -> Vec<u16> {
        s.encode_utf16().collect()
    }

    #[test]
    fn preserves_korean_hangul_and_filters_latin() {
        let t1 = u16s("안녕하세요!");
        let t2 = u16s("선배님!");
        let t3 = u16s("Hello");
        let detected = [
            NativeBox {
                text: &t1,
                left: 0.12,
                top: 0.12,
                right: 0.35,
                bottom: 0.18,
            },
            NativeBox {
                text: &t2,
                left: 0.14,
                top: 0.20,
                right: 0.33,
                bottom: 0.26,
            },
            NativeBox {
                text: &t3,
                left: 0.15,
                top: 0.15,
                right: 0.20,
                bottom: 0.17,
            },
        ];
        let regions = [RegionBox {
            left: 0.1,
            top: 0.1,
            right: 0.4,
            bottom: 0.3,
        }];
        let out = assign_multilang_native_text(&detected, &regions, false, SourceLang::Ko);
        assert_eq!(
            out,
            NativeAssignOutput::Texts(vec![u16s("안녕하세요! 선배님!")])
        );
        assert!(has_source_script(&u16s("你好"), SourceLang::Zh));
        assert!(!has_source_script(&u16s("Hello"), SourceLang::Ko));
    }

    #[test]
    fn sorts_over_64_boxes_without_panicking() {
        let text = u16s("あ");
        let detected: Vec<_> = (0..180)
            .map(|i| {
                let row = ((i * 37) % 18) as f64 * 0.05;
                let col = (i % 10) as f64 * 0.09;
                NativeBox {
                    text: &text,
                    left: col,
                    top: row,
                    right: col + 0.08,
                    bottom: row + 0.04,
                }
            })
            .collect();
        let out = assign_multilang_native_text(&detected, &[], true, SourceLang::Ja);
        let NativeAssignOutput::Native(native) = out else {
            panic!("expected native output");
        };
        assert_eq!(native.len(), 180);
    }

    #[test]
    fn vertical_chinese_orders_right_to_left_columns() {
        let t_right = u16s("甲");
        let t_left = u16s("乙");
        let detected = [
            NativeBox {
                text: &t_left,
                left: 0.1,
                top: 0.1,
                right: 0.2,
                bottom: 0.4,
            },
            NativeBox {
                text: &t_right,
                left: 0.3,
                top: 0.1,
                right: 0.4,
                bottom: 0.4,
            },
        ];
        let regions = [RegionBox {
            left: 0.0,
            top: 0.0,
            right: 0.5,
            bottom: 0.5,
        }];
        let out = assign_multilang_native_text(&detected, &regions, false, SourceLang::Zh);
        assert_eq!(out, NativeAssignOutput::Texts(vec![u16s("甲乙")]));
    }
}
