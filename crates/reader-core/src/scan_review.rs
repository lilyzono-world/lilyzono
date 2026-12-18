//! Region selection, frame review heuristics and saved scan profile validation
//! moved from `frontend/raw/scan-pro.ts`.
//!
//! Arithmetic stays in `f64` and matches JavaScript's `Math.min`/`Math.max`
//! (`NaN` propagation and signed zero) as well as V8's `\p{L}\p{M}\p{N}` rules.

use crate::scan_matcher::{SCAN_H, SCAN_W, scan_overlap, scan_sharpness};
use icu_properties::CodePointMapData;
use icu_properties::props::{GeneralCategory, GeneralCategoryGroup};
use lilyzono_js_text::v8_unicode::v8_unassigned;
use lilyzono_js_text::wtf16::iter_code_points;
use lilyzono_js_text::{collapse_whitespace, js_max, js_min, js_round, utf16_len};
use serde::{Deserialize, Deserializer, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScanRegion {
    pub left: i64,
    pub right: i64,
    pub top: i64,
    pub bottom: i64,
}

/// Raw region edges passed as `f64` so non-integer, `NaN` and `Infinity`
/// values behave identically to JavaScript's `Number.isInteger`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RawRegion {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ScanBounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ScanMode {
    Page,
    Auto,
    Scroll,
}

impl ScanMode {
    pub fn from_code(code: u32) -> Option<Self> {
        match code {
            0 => Some(Self::Page),
            1 => Some(Self::Auto),
            2 => Some(Self::Scroll),
            _ => None,
        }
    }
}

pub struct ReviewFrameInput<'a> {
    pub width: f64,
    pub height: f64,
    pub grid: &'a [u8],
    pub soft: bool,
    pub skipped_before: bool,
    pub comic_region: Option<RawRegion>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ReviewCheck {
    pub overlap: f64,
    pub mismatch: bool,
    pub duplicate: isize,
    pub incomplete: bool,
    pub blur: bool,
    pub skipped: bool,
    pub gap: bool,
}

#[inline]
fn js_is_valid_edge(n: f64) -> bool {
    n.is_finite() && n.fract() == 0.0 && (0.0..=1000.0).contains(&n)
}

pub fn valid_region(region: RawRegion) -> bool {
    js_is_valid_edge(region.left)
        && js_is_valid_edge(region.top)
        && js_is_valid_edge(region.right)
        && js_is_valid_edge(region.bottom)
        && region.right - region.left >= 20.0
        && region.bottom - region.top >= 20.0
}

pub fn drag_region(x1: f64, y1: f64, x2: f64, y2: f64) -> Option<ScanRegion> {
    let unit = |v: f64| js_min(1000.0, js_max(0.0, js_round(v * 1000.0)));
    let raw = RawRegion {
        left: unit(js_min(x1, x2)),
        top: unit(js_min(y1, y2)),
        right: unit(js_max(x1, x2)),
        bottom: unit(js_max(y1, y2)),
    };
    valid_region(raw).then_some(ScanRegion {
        left: raw.left as i64,
        top: raw.top as i64,
        right: raw.right as i64,
        bottom: raw.bottom as i64,
    })
}

pub fn scan_bounds(width: f64, height: f64, region: Option<RawRegion>) -> ScanBounds {
    let Some(region) = region.filter(|&r| valid_region(r)) else {
        return ScanBounds {
            x: 0.0,
            y: 0.0,
            width,
            height,
        };
    };
    let x = js_min(width - 1.0, js_round(region.left * width / 1000.0));
    let y = js_min(height - 1.0, js_round(region.top * height / 1000.0));
    ScanBounds {
        x,
        y,
        width: js_max(1.0, js_round(region.right * width / 1000.0) - x),
        height: js_max(1.0, js_round(region.bottom * height / 1000.0) - y),
    }
}

pub fn region_grid(grid: &[u8], region: Option<RawRegion>) -> Vec<u8> {
    let Some(region) = region else {
        return grid.to_vec();
    };
    let bounds = scan_bounds(SCAN_W as f64, SCAN_H as f64, Some(region));
    (0..grid.len())
        .map(|i| {
            let row = bounds.y + ((i / SCAN_W) as f64 * bounds.height / (SCAN_H as f64)).floor();
            let col = bounds.x + ((i % SCAN_W) as f64 * bounds.width / (SCAN_W as f64)).floor();
            let idx = row * (SCAN_W as f64) + col;
            if idx >= 0.0 && idx < grid.len() as f64 {
                grid[idx as usize]
            } else {
                0
            }
        })
        .collect()
}

pub fn similar(a: &[u8], b: &[u8]) -> bool {
    let mut error = 0.0f64;
    let mut changed = 0usize;
    let len_f = a.len() as f64;
    for (i, &av) in a.iter().enumerate() {
        let d = match b.get(i) {
            Some(&bv) => (f64::from(av) - f64::from(bv)).abs(),
            None => f64::NAN,
        };
        error += js_min(64.0, d);
        if d >= 22.0 {
            changed += 1;
        }
        if (changed as f64) > len_f * 0.08 || error > len_f * 8.0 {
            return false;
        }
    }
    true
}

pub fn blank_band(grid: &[u8]) -> bool {
    let mut flat = 0usize;
    for y in 0..SCAN_H {
        let start = y * SCAN_W + 8;
        let mut min = 255.0f64;
        let mut max = 0.0f64;
        for x in start..(start + SCAN_W - 16) {
            let v = grid.get(x).map_or(f64::NAN, |&b| f64::from(b));
            min = js_min(min, v);
            max = js_max(max, v);
        }
        flat = if max - min < 10.0 { flat + 1 } else { 0 };
        if (flat as f64) >= (SCAN_H as f64) * 0.32 {
            return true;
        }
    }
    false
}

pub fn review_scans(
    images: &[ReviewFrameInput<'_>],
    mode: ScanMode,
    region: Option<RawRegion>,
    individual: bool,
) -> Vec<ReviewCheck> {
    let box_for = |image: &ReviewFrameInput<'_>| {
        if individual {
            image.comic_region
        } else {
            region
        }
    };
    let grids: Vec<Vec<u8>> = images
        .iter()
        .map(|image| region_grid(image.grid, box_for(image)))
        .collect();
    let bounds: Vec<ScanBounds> = images
        .iter()
        .map(|image| {
            let b = box_for(image);
            scan_bounds(image.width, image.height, b)
        })
        .collect();

    let mut result: Vec<ReviewCheck> = images
        .iter()
        .enumerate()
        .map(|(i, image)| {
            let grid = &grids[i];
            let size = bounds[i];
            let mismatch = i > 0 && {
                let prev = bounds[i - 1];
                prev.width != size.width || prev.height != size.height
            };
            let overlap = if i > 0 && !mismatch && mode != ScanMode::Page {
                js_round((scan_overlap(&grids[i - 1], grid) as f64) * size.height / (SCAN_H as f64))
            } else {
                0.0
            };
            let duplicate = grids[..i]
                .iter()
                .position(|other| similar(other, grid))
                .map_or(-1isize, |j| j as isize);
            let incomplete = blank_band(grid);
            let blur = image.soft
                || scan_sharpness(grid) < 95.0
                || js_min(size.width, size.height) < 320.0;
            ReviewCheck {
                overlap,
                mismatch,
                duplicate,
                incomplete,
                blur,
                skipped: image.skipped_before,
                gap: false,
            }
        })
        .collect();

    if mode == ScanMode::Scroll || result.iter().any(|r| r.overlap > 0.0) {
        for (i, r) in result.iter_mut().enumerate() {
            r.gap = i > 0 && r.duplicate < 0 && (r.overlap == 0.0 || r.overlap.is_nan());
        }
    }
    result
}

fn is_profile_name_char(ch: char) -> bool {
    if matches!(ch, ' ' | '.' | '_' | '(' | ')' | '-') {
        return true;
    }
    if v8_unassigned(ch) {
        return false;
    }
    let cat = CodePointMapData::<GeneralCategory>::new().get(ch);
    GeneralCategoryGroup::Letter.contains(cat)
        || GeneralCategoryGroup::Mark.contains(cat)
        || GeneralCategoryGroup::Number.contains(cat)
}

pub fn profile_name(input: &str) -> String {
    let name = collapse_whitespace(input);
    if name.is_empty() || utf16_len(&name) > 64 {
        return String::new();
    }
    if name.chars().all(is_profile_name_char) {
        name
    } else {
        String::new()
    }
}

/// Validates a UTF-16 profile name without losing lone surrogates; lone
/// surrogates cannot match `[\p{L}\p{M}\p{N} ._()-]` and return empty.
pub fn profile_name_u16(units: &[u16]) -> String {
    let mut s = String::with_capacity(units.len());
    for cp in iter_code_points(units) {
        let Some(ch) = cp else {
            return String::new();
        };
        s.push(ch);
    }
    profile_name(&s)
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct ScanProfile {
    pub name: String,
    pub mode: ScanMode,
    pub lang: String,
    pub hd: bool,
    pub crop: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub region: Option<ScanRegion>,
}

#[derive(Clone, Debug, Default)]
pub enum RegionField {
    #[default]
    Absent,
    Invalid,
    Box {
        left: Option<f64>,
        top: Option<f64>,
        right: Option<f64>,
        bottom: Option<f64>,
    },
}

impl<'de> Deserialize<'de> for RegionField {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct RegionVisitor;
        impl<'de> serde::de::Visitor<'de> for RegionVisitor {
            type Value = RegionField;
            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("scan region object or invalid value")
            }
            fn visit_bool<E>(self, _: bool) -> Result<Self::Value, E> {
                Ok(RegionField::Invalid)
            }
            fn visit_i64<E>(self, _: i64) -> Result<Self::Value, E> {
                Ok(RegionField::Invalid)
            }
            fn visit_u64<E>(self, _: u64) -> Result<Self::Value, E> {
                Ok(RegionField::Invalid)
            }
            fn visit_f64<E>(self, _: f64) -> Result<Self::Value, E> {
                Ok(RegionField::Invalid)
            }
            fn visit_str<E>(self, _: &str) -> Result<Self::Value, E> {
                Ok(RegionField::Invalid)
            }
            fn visit_unit<E>(self) -> Result<Self::Value, E> {
                Ok(RegionField::Invalid)
            }
            fn visit_seq<A: serde::de::SeqAccess<'de>>(
                self,
                mut seq: A,
            ) -> Result<Self::Value, A::Error> {
                while seq.next_element::<serde::de::IgnoredAny>()?.is_some() {}
                Ok(RegionField::Invalid)
            }
            fn visit_map<A: serde::de::MapAccess<'de>>(
                self,
                mut map: A,
            ) -> Result<Self::Value, A::Error> {
                #[derive(Deserialize)]
                #[serde(untagged)]
                enum NumOrInvalid {
                    Num(f64),
                    Other(serde::de::IgnoredAny),
                }
                impl NumOrInvalid {
                    fn into_f64(self) -> Option<f64> {
                        match self {
                            Self::Num(n) => Some(n),
                            Self::Other(_) => None,
                        }
                    }
                }
                let (mut left, mut top, mut right, mut bottom) = (None, None, None, None);
                while let Some(key) = map.next_key::<String>()? {
                    let val: Option<NumOrInvalid> = map.next_value()?;
                    let num = val.and_then(NumOrInvalid::into_f64);
                    match key.as_str() {
                        "left" => left = num,
                        "top" => top = num,
                        "right" => right = num,
                        "bottom" => bottom = num,
                        _ => {}
                    }
                }
                Ok(RegionField::Box {
                    left,
                    top,
                    right,
                    bottom,
                })
            }
        }
        deserializer.deserialize_any(RegionVisitor)
    }
}

#[derive(Clone, Debug, Deserialize)]
pub struct RawProfileInput {
    pub name: Option<String>,
    pub mode: Option<String>,
    pub lang: Option<String>,
    pub hd: Option<bool>,
    pub crop: Option<bool>,
    #[serde(default)]
    pub region: RegionField,
}

pub fn clean_profile(raw: &RawProfileInput) -> Option<ScanProfile> {
    let raw_name = raw.name.as_deref()?;
    let clean_name = profile_name(raw_name);
    if clean_name.is_empty() {
        return None;
    }
    let mode = match raw.mode.as_deref()? {
        "page" => ScanMode::Page,
        "auto" => ScanMode::Auto,
        "scroll" => ScanMode::Scroll,
        _ => return None,
    };
    let lang = match raw.lang.as_deref()? {
        "ja" | "ko" | "zh" | "auto" => raw.lang.clone()?,
        _ => return None,
    };
    let hd = raw.hd?;
    let crop = raw.crop?;
    let region = match raw.region {
        RegionField::Absent => None,
        RegionField::Invalid => return None,
        RegionField::Box {
            left,
            top,
            right,
            bottom,
        } => {
            let box_f64 = RawRegion {
                left: left.unwrap_or(f64::NAN),
                top: top.unwrap_or(f64::NAN),
                right: right.unwrap_or(f64::NAN),
                bottom: bottom.unwrap_or(f64::NAN),
            };
            if !valid_region(box_f64) {
                return None;
            }
            Some(ScanRegion {
                left: box_f64.left as i64,
                top: box_f64.top as i64,
                right: box_f64.right as i64,
                bottom: box_f64.bottom as i64,
            })
        }
    };
    Some(ScanProfile {
        name: clean_name,
        mode,
        lang,
        hd,
        crop,
        region,
    })
}

pub fn read_profiles(items: &[Option<RawProfileInput>]) -> Vec<ScanProfile> {
    items
        .iter()
        .take(32)
        .filter_map(|item| item.as_ref().and_then(clean_profile))
        .collect()
}

pub fn write_profiles(items: &[Option<RawProfileInput>]) -> Option<Vec<ScanProfile>> {
    if items.len() > 32 {
        return None;
    }
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        out.push(item.as_ref().and_then(clean_profile)?);
    }
    Some(out)
}

#[derive(Deserialize)]
#[serde(untagged)]
enum ProfileElement {
    Valid(RawProfileInput),
    Invalid(serde::de::IgnoredAny),
}

impl ProfileElement {
    fn into_option(self) -> Option<RawProfileInput> {
        match self {
            Self::Valid(p) => Some(p),
            Self::Invalid(_) => None,
        }
    }
}

pub enum ProfileJsonResult {
    InvalidInput,
    RejectedWrite,
    Ok(Vec<u8>),
}

/// Parses raw profile JSON (`InvalidInput` on malformed JSON, `RejectedWrite` when
/// write validation rejects an item or >32 entries, `Ok` with encoded JSON).
pub fn clean_profiles_json(raw: &str, write_mode: bool) -> ProfileJsonResult {
    let Some(elements) = lilyzono_js_text::parse_json::<Vec<ProfileElement>>(raw) else {
        return ProfileJsonResult::InvalidInput;
    };
    let items: Vec<Option<RawProfileInput>> = elements
        .into_iter()
        .map(ProfileElement::into_option)
        .collect();
    let cleaned = if write_mode {
        let Some(valid) = write_profiles(&items) else {
            return ProfileJsonResult::RejectedWrite;
        };
        valid
    } else {
        read_profiles(&items)
    };
    ProfileJsonResult::Ok(serde_json::to_vec(&cleaned).expect("write profiles json"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lcg(mut seed: u64, count: usize) -> Vec<u8> {
        (0..count)
            .map(|_| {
                seed = seed * 16807 % 2147483647;
                (seed % 256) as u8
            })
            .collect()
    }

    #[test]
    fn review_flags_soft_incomplete_duplicates_and_gaps() {
        let a = lcg(13, SCAN_W * SCAN_H);
        let a_noisy: Vec<u8> = a
            .iter()
            .enumerate()
            .map(|(i, &v)| if i % 25 != 0 { v } else { 255 - v })
            .collect();
        let mut partial = lcg(91, a.len());
        partial[SCAN_W * 70..].fill(252);
        let empty = vec![0u8; a.len()];

        let frames: Vec<_> = [&a, &a_noisy, &partial, &empty]
            .into_iter()
            .map(|grid| ReviewFrameInput {
                width: 600.0,
                height: 800.0,
                grid,
                soft: false,
                skipped_before: false,
                comic_region: None,
            })
            .collect();
        let checks = review_scans(&frames, ScanMode::Scroll, None, false);
        assert!(!checks[0].blur);
        assert_eq!(checks[1].duplicate, 0);
        assert!(checks[2].incomplete);
        assert!(checks[2].gap);
        assert!(checks[3].blur);
    }

    #[test]
    fn profile_name_and_region_validation_match_rules() {
        assert_eq!(profile_name("https://host.invalid/path?private"), "");
        assert_eq!(profile_name("  Tủ   sách  "), "Tủ sách");
        assert_eq!(drag_region(0.2, 0.2, 0.2, 0.5), None);
        assert_eq!(
            drag_region(0.8, 0.9, 0.1, 0.1),
            Some(ScanRegion {
                left: 100,
                top: 100,
                right: 800,
                bottom: 900
            })
        );
        let out_of_range = RawProfileInput {
            name: Some("Comics.invalid".to_string()),
            mode: Some("scroll".to_string()),
            lang: Some("ko".to_string()),
            hd: Some(true),
            crop: Some(true),
            region: RegionField::Box {
                left: Some(1800.0),
                top: Some(100.0),
                right: Some(900.0),
                bottom: Some(900.0),
            },
        };
        assert_eq!(read_profiles(&[Some(out_of_range)]), Vec::new());
    }
}
