//! LZP project manifest rules, image archive filtering/naming, legacy v1 region
//! conversion, and layer-editor PSD type-matrix / color parsing helpers.

use crate::cleanup::boundaries::mask_bounds;
use lilyzono_js_text::utf16_len;
use std::collections::HashSet;

pub const MAX_PROJECT_BYTES: u64 = 384 * 1024 * 1024;
pub const MAX_EXT_LEN: usize = 8;
pub const MAX_STUDIO_FRAMES: usize = 100;
pub const MAX_STUDIO_FRAME_NAME_UTF16: usize = 100;
pub const MAX_ENTRIES: usize = 1000;
pub const MAX_HISTORY_SNAPSHOTS: usize = 50;
pub const MAX_HISTORY_LABEL_UTF16: usize = 160;
pub const MAX_FONT_NAME_UTF16: usize = 150;
pub const MIN_PROJECT_VERSION: u32 = 1;
pub const MAX_PROJECT_VERSION: u32 = 3;
pub const CURRENT_PROJECT_VERSION: u32 = 3;
pub const MAX_PROJECT_PAGES: usize = 120;
pub const MIN_HISTORY_INDEX: i64 = -1;
pub const PSD_TYPE_DATA_MIN_LEN: usize = 52;
pub const PSD_TYPE_DATA_MATRIX_OFFSET: usize = 2;
pub const PSD_TYPE_DATA_MATRIX_BYTES: usize = 48;

/// ECMAScript white space (`\s` and `String.prototype.trim`).
#[inline]
pub fn is_js_whitespace(ch: char) -> bool {
    matches!(
        ch,
        '\t' | '\n' | '\u{000B}' | '\u{000C}' | '\r' | ' ' | '\u{00A0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200A}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202F}'
                | '\u{205F}'
                | '\u{3000}'
                | '\u{FEFF}'
    )
}

/// `String.prototype.trim`.
#[inline]
pub fn js_trim(text: &str) -> &str {
    text.trim_matches(is_js_whitespace)
}

/// `String.prototype.slice(0, max_units)` in UTF-16 code units, stopping before
/// a surrogate pair that would be split in half so the result remains valid UTF-8.
pub fn utf16_slice(s: &str, max_units: usize) -> String {
    let mut count = 0usize;
    let mut end = 0usize;
    for (idx, ch) in s.char_indices() {
        let len = ch.len_utf16();
        if count + len > max_units {
            break;
        }
        count += len;
        end = idx + ch.len_utf8();
    }
    s[..end].to_string()
}

/// `Number(s)` following ECMAScript `StringToNumber` rules.
pub fn js_string_to_number(s: &str) -> f64 {
    let t = js_trim(s);
    if t.is_empty() {
        return 0.0;
    }
    if t == "Infinity" || t == "+Infinity" {
        return f64::INFINITY;
    }
    if t == "-Infinity" {
        return f64::NEG_INFINITY;
    }
    if let Some(hex) = t.strip_prefix("0x").or_else(|| t.strip_prefix("0X")) {
        return parse_radix_f64(hex, 16);
    }
    if let Some(bin) = t.strip_prefix("0b").or_else(|| t.strip_prefix("0B")) {
        return parse_radix_f64(bin, 2);
    }
    if let Some(oct) = t.strip_prefix("0o").or_else(|| t.strip_prefix("0O")) {
        return parse_radix_f64(oct, 8);
    }
    if !is_js_decimal_literal(t) {
        return f64::NAN;
    }
    t.parse::<f64>().unwrap_or(f64::NAN)
}

fn parse_radix_f64(digits: &str, radix: u32) -> f64 {
    if digits.is_empty() {
        return f64::NAN;
    }
    let mut acc = 0.0_f64;
    let base = f64::from(radix);
    for b in digits.bytes() {
        let digit = match b {
            b'0'..=b'9' => (b - b'0') as u32,
            b'a'..=b'f' => (b - b'a' + 10) as u32,
            b'A'..=b'F' => (b - b'A' + 10) as u32,
            _ => return f64::NAN,
        };
        if digit >= radix {
            return f64::NAN;
        }
        acc = acc * base + f64::from(digit);
    }
    acc
}

fn is_js_decimal_literal(s: &str) -> bool {
    let bytes = s.as_bytes();
    let mut i = 0;
    if matches!(bytes.first(), Some(b'+' | b'-')) {
        i += 1;
    }
    let int_start = i;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        i += 1;
    }
    let has_int = i > int_start;
    let mut has_frac = false;
    if i < bytes.len() && bytes[i] == b'.' {
        i += 1;
        let frac_start = i;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            i += 1;
        }
        has_frac = i > frac_start;
    }
    if !has_int && !has_frac {
        return false;
    }
    if i < bytes.len() && matches!(bytes[i], b'e' | b'E') {
        i += 1;
        if i < bytes.len() && matches!(bytes[i], b'+' | b'-') {
            i += 1;
        }
        let exp_start = i;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            i += 1;
        }
        if i == exp_start {
            return false;
        }
    }
    i == bytes.len()
}

/// Checks `!(bytes > MAX_PROJECT_BYTES)`, matching JS `bytes > MAX_PROJECT_BYTES`.
pub fn size_within_project_limit(bytes: f64) -> bool {
    bytes.is_nan() || bytes <= MAX_PROJECT_BYTES as f64
}

/// Checks `!(max_pages <= 0.0)`, matching JS `maxPages <= 0`.
pub fn max_pages_valid(max_pages: f64) -> bool {
    max_pages.is_nan() || max_pages > 0.0
}

/// Extracts a safe lowercase ASCII image extension (1..=8 chars) or falls back to `"png"`.
pub fn file_extension(name: &str) -> String {
    let value = name.rsplit('.').next().unwrap_or("").to_lowercase();
    if !value.is_empty()
        && value.len() <= MAX_EXT_LEN
        && value
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
    {
        value
    } else {
        "png".to_owned()
    }
}

/// MIME type for a stored raw image inside an `.lzp` archive.
pub fn stored_mime(ext: &str) -> &'static str {
    match ext {
        "webp" => "image/webp",
        "avif" => "image/avif",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        _ => "image/png",
    }
}

/// Resolves the stored MIME type for an `.lzp` raw image path.
pub fn stored_mime_for_path(path: &str) -> &'static str {
    stored_mime(&file_extension(path))
}

/// MIME type for a supported image entry inside a CBZ/ZIP image archive.
pub fn image_archive_mime(ext: &str) -> Option<&'static str> {
    match ext {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        "avif" => Some("image/avif"),
        _ => None,
    }
}

fn leaf(name: &str) -> &str {
    name.rsplit(['/', '\\']).next().unwrap_or("")
}

fn filename_char(c: char) -> char {
    if c.is_control() || "<>:\"/\\|?*".contains(c) {
        '_'
    } else {
        c
    }
}

fn image_stem(name: &str) -> &str {
    let name = leaf(name);
    match name.rsplit_once('.') {
        Some((stem, ext))
            if image_archive_mime(&ext.to_ascii_lowercase()).is_some()
                || ext.eq_ignore_ascii_case("bmp") =>
        {
            stem
        }
        _ => name,
    }
}

// Match the desktop folder saver's stem limit. Keep room for the suffix even
// when two names collide only after truncation.
const PAGE_STEM_LIMIT: usize = 120;

fn page_stem(name: &str, index: usize) -> String {
    // Studio also accepts images by MIME type (e.g. JPEG in a .jfif file).
    // Only archive entries are restricted to the archive extension list.
    let name = leaf(name);
    let base = match name.rsplit_once('.') {
        Some((base, _)) if !base.is_empty() => base,
        _ => name,
    };
    let mut stem: String = base
        .trim_start()
        .chars()
        .map(filename_char)
        .take(PAGE_STEM_LIMIT)
        .collect();
    let trim = |c: char| c == '.' || c.is_whitespace();
    stem.truncate(stem.trim_end_matches(trim).len());
    if stem.is_empty() {
        return format!("{:03}", index + 1);
    }
    // Windows treats a device name even before another extension as reserved.
    let device = stem
        .split('.')
        .next()
        .unwrap()
        .trim_end()
        .to_ascii_uppercase();
    if matches!(
        device.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || (device.starts_with("COM") || device.starts_with("LPT"))
        && device.chars().count() == 4
        && device.ends_with(|c: char| c.is_ascii_digit() || matches!(c, '¹' | '²' | '³'))
    {
        stem.insert(0, '_');
        if stem.chars().count() > PAGE_STEM_LIMIT {
            stem.pop();
            stem.truncate(stem.trim_end_matches(trim).len());
        }
    }
    stem
}

/// Loose PNG and PSD files keep the source stem. Reserve actual names first so
/// a duplicate of `cover` cannot take the name of a later `cover (2)`.
pub fn page_export_stems<'a>(pages: impl IntoIterator<Item = &'a str>) -> Vec<String> {
    let mut stems: Vec<_> = pages
        .into_iter()
        .enumerate()
        .map(|(i, name)| page_stem(name, i))
        .collect();
    let mut reserved: HashSet<_> = stems.iter().map(|stem| stem.to_uppercase()).collect();
    let mut counts = std::collections::HashMap::new();
    for stem in &mut stems {
        let count = counts.entry(stem.to_uppercase()).or_insert(0);
        *count += 1;
        if *count == 1 {
            continue;
        }
        loop {
            let suffix = format!(" ({count})");
            let mut candidate: String = stem.chars().take(PAGE_STEM_LIMIT - suffix.len()).collect();
            candidate.push_str(&suffix);
            if reserved.insert(candidate.to_uppercase()) {
                *stem = candidate;
                break;
            }
            *count += 1;
        }
    }
    stems
}

/// Returns a safe Windows filename stem for a chapter and for each exported page.
/// Ordinals keep names distinct even after trimming, and prevent reserved device names.
pub fn batch_archive_stems<'a>(
    id: usize,
    label: &str,
    pages: impl IntoIterator<Item = &'a str>,
) -> (String, Vec<String>) {
    fn safe_label(name: &str) -> String {
        let trim = |c: char| c.is_whitespace() || c == '.';
        let mut out = String::new();
        for c in name.trim_matches(trim).chars().take(80) {
            let c = filename_char(c);
            // Leave room for the ordinal, extension, and archive format suffix.
            if out.len() + c.len_utf8() > 216 {
                break;
            }
            out.push(c);
        }
        out.truncate(out.trim_end_matches(trim).len());
        out
    }

    let label = safe_label(leaf(label));
    let label = if label.is_empty() { "chapter" } else { &label };
    let chapter = format!("{id:03}-{label}");
    let pages = pages
        .into_iter()
        .enumerate()
        .map(|(index, name)| {
            let stem = safe_label(image_stem(name));
            let number = index + 1;
            if stem.bytes().all(|b| b.is_ascii_digit()) {
                format!("{number:03}")
            } else {
                format!("{number:03}-{stem}")
            }
        })
        .collect();
    (chapter, pages)
}

/// Validates a normalized `[0, 1]` bounding box with positive width and height.
pub fn is_valid_normalized_box(left: f64, top: f64, right: f64, bottom: f64) -> bool {
    [left, top, right, bottom]
        .iter()
        .all(|v| v.is_finite() && (0.0..=1.0).contains(v))
        && right > left
        && bottom > top
}

/// Validates a normalized mask polygon (3..=4096 points in `[0, 1]^2` with positive area).
pub fn is_valid_mask_polygon(points: &[[f64; 2]]) -> bool {
    mask_bounds(points).is_some()
}

/// Keys stripped recursively when serializing a v3 project manifest.
pub fn is_transient_manifest_key(key: &str) -> bool {
    key == "layoutMask" || key == "layoutSource"
}

/// Validates the top-level `project.json` header (`app`, `version`, `pages.length`).
pub fn validate_project_header(
    app: Option<&str>,
    version: Option<f64>,
    page_count: usize,
) -> Result<u32, &'static str> {
    let ver = version.filter(|v| {
        v.is_finite()
            && v.fract() == 0.0
            && *v >= f64::from(MIN_PROJECT_VERSION)
            && *v <= f64::from(MAX_PROJECT_VERSION)
    });
    match (app, ver) {
        (Some("Lilyzono"), Some(v)) if (1..=MAX_PROJECT_PAGES).contains(&page_count) => {
            Ok(v as u32)
        }
        _ => Err("Phiên bản hoặc số trang của dự án LZP không hợp lệ."),
    }
}

pub fn page_base_prefix(index: usize) -> String {
    format!("pages/{index}/")
}

pub fn is_valid_raw_path(raw: &str, base: &str) -> bool {
    raw.starts_with(base)
}

pub fn expected_base_clean_path(base: &str) -> String {
    format!("{base}base-clean.png")
}

pub fn expected_paint_path(base: &str) -> String {
    format!("{base}paint.png")
}

pub fn expected_mask_path(base: &str) -> String {
    format!("{base}mask.png")
}

pub fn expected_legacy_working_path(base: &str) -> String {
    format!("{base}working.png")
}

/// The names and terms saved with a project. A project without any has no field for them.
pub fn is_valid_glossary(text: &str) -> bool {
    utf16_len(text) <= crate::quality::GLOSSARY_MAX_UTF16
}

pub fn normalize_font_name(font: Option<&str>) -> String {
    match font {
        Some(s) if !s.is_empty() => utf16_slice(s, MAX_FONT_NAME_UTF16),
        _ => "Arial".to_owned(),
    }
}

pub fn normalize_studio_frame_name(name: &str) -> Option<String> {
    (!js_trim(name).is_empty()).then(|| utf16_slice(name, MAX_STUDIO_FRAME_NAME_UTF16))
}

pub fn truncate_history_label(label: &str) -> String {
    utf16_slice(label, MAX_HISTORY_LABEL_UTF16)
}

pub fn truncate_history_font(font: &str) -> String {
    utf16_slice(font, MAX_FONT_NAME_UTF16)
}

/// Keep only known stage names, in order of first completion.
pub fn normalize_completed_stages<'a>(stages: impl Iterator<Item = &'a str>) -> Vec<&'a str> {
    let mut completed = Vec::new();
    for stage in stages {
        if matches!(stage, "detect" | "cleanup" | "typeset" | "full") && !completed.contains(&stage)
        {
            completed.push(stage);
        }
    }
    completed
}

pub fn normalize_cleanup_mode(mode: Option<&str>) -> Option<&'static str> {
    match mode {
        Some("all") => Some("all"),
        Some("typeset") => Some("typeset"),
        _ => None,
    }
}

pub fn normalize_cleanup_strategy(strategy: Option<&str>) -> &'static str {
    match strategy {
        Some("safe") => "safe",
        Some("medium") => "medium",
        Some("fast") => "fast",
        _ => "koharu",
    }
}

/// The languages Studio translates into.
pub const TARGET_LANGUAGES: [&str; 8] = ["vi", "en", "es", "pt", "id", "fr", "de", "it"];

pub fn normalize_language(lang: Option<&str>) -> &'static str {
    TARGET_LANGUAGES
        .into_iter()
        .find(|&known| lang == Some(known))
        .unwrap_or("vi")
}

pub fn normalize_source_language(lang: Option<&str>) -> &'static str {
    match lang {
        Some("ko") => "ko",
        Some("zh") => "zh",
        Some("en") => "en",
        Some("auto") => "auto",
        _ => "ja",
    }
}

pub fn normalize_reading_order(order: Option<&str>) -> &'static str {
    if order == Some("ltr") { "ltr" } else { "rtl" }
}

pub fn normalize_sfx_mode(mode: Option<&str>) -> &'static str {
    if mode == Some("keep") {
        "keep"
    } else {
        "remove"
    }
}

/// Validates a 1-based skipped entry index (`1..=entries_len`).
pub fn valid_skipped_index(val: f64, entries_len: usize) -> Option<usize> {
    (val.is_finite() && val.fract() == 0.0 && val > 0.0 && val <= entries_len as f64)
        .then_some(val as usize)
}

/// Validates a history snapshot selection index (`-1..entries_len`).
pub fn valid_history_index(val: f64, entries_len: usize) -> Option<i64> {
    (val.is_finite()
        && val.fract() == 0.0
        && val >= MIN_HISTORY_INDEX as f64
        && val < entries_len as f64)
        .then_some(val as i64)
}

/// Normalizes a legacy v1 layer blend mode to a valid Canvas 2D composite op.
pub fn normalize_legacy_blend(blend: Option<&str>) -> &'static str {
    match blend {
        Some("multiply") => "multiply",
        Some("screen") => "screen",
        Some("darken") => "darken",
        Some("lighten") => "lighten",
        _ => "source-over",
    }
}

/// Clamps a legacy v1 layer opacity to `[0, 1]` (matching `Math.max(0, Math.min(1, v))`).
pub fn clamp_legacy_opacity(opacity: Option<f64>) -> f64 {
    let clamped = opacity.unwrap_or(1.0).clamp(0.0, 1.0);
    if clamped == 0.0 { 0.0 } else { clamped }
}

/// Normalizes pixel bounds `[left, top, right, bottom]` into `[0, 1]` and validates area.
pub fn relative_box(bounds: [f64; 4], width: f64, height: f64) -> Option<[f64; 4]> {
    let edge = |value: f64, size: f64| -> Option<f64> {
        let ratio = value / size;
        if ratio.is_nan() {
            return None;
        }
        let clamped = ratio.clamp(0.0, 1.0);
        Some(if clamped == 0.0 { 0.0 } else { clamped })
    };
    let left = edge(bounds[0], width)?;
    let top = edge(bounds[1], height)?;
    let right = edge(bounds[2], width)?;
    let bottom = edge(bounds[3], height)?;
    is_valid_normalized_box(left, top, right, bottom).then_some([left, top, right, bottom])
}

#[derive(Clone, Debug, PartialEq)]
pub struct LegacyRegionInput {
    pub box_bounds: Option<[f64; 4]>,
    pub room_bounds: Option<[f64; 4]>,
    pub text: Option<String>,
    pub is_sfx: bool,
    pub font_family: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LegacyEntry {
    pub translation: String,
    pub source: [f64; 4],
    pub room: [f64; 4],
    pub kind: &'static str,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LegacyRegionsResult {
    pub entries: Vec<LegacyEntry>,
    pub clean_key: String,
    pub font: String,
}

/// Converts legacy v1 region records into normalized entries, `cleanKey`, and page font.
pub fn convert_legacy_regions(
    regions: &[LegacyRegionInput],
    width: f64,
    height: f64,
) -> LegacyRegionsResult {
    let mut entries = Vec::new();
    let mut keys = Vec::new();
    let mut font: Option<&str> = None;

    for region in regions {
        if font.is_none()
            && let Some(family) = region.font_family.as_deref()
            && !family.is_empty()
        {
            font = Some(family);
        }
        let (Some(box_bounds), Some(room_bounds), Some(text)) = (
            region.box_bounds,
            region.room_bounds,
            region.text.as_deref(),
        ) else {
            continue;
        };
        let (Some(source), Some(room)) = (
            relative_box(box_bounds, width, height),
            relative_box(room_bounds, width, height),
        ) else {
            continue;
        };
        let translation = text.replace('\u{0003}', "\n");
        let idx = entries.len();
        if !js_trim(&translation).is_empty() {
            keys.push(idx.to_string());
        }
        entries.push(LegacyEntry {
            translation,
            source,
            room,
            kind: if region.is_sfx {
                "free_text"
            } else {
                "dialogue"
            },
        });
    }

    LegacyRegionsResult {
        entries,
        clean_key: keys.join(","),
        font: font.unwrap_or("Arial").to_owned(),
    }
}

/// Checks whether a ZIP member path is a supported chapter image (skipping
/// directories, `__MACOSX/`, hidden dotfiles, and unsupported extensions).
pub fn is_supported_archive_image_entry(name: &str) -> bool {
    if name.is_empty()
        || name.ends_with('/')
        || name.starts_with("__MACOSX/")
        || name.contains("/__MACOSX/")
    {
        return false;
    }
    let base = name.rsplit('/').next().unwrap_or("");
    if base.is_empty() || base.starts_with('.') {
        return false;
    }
    let ext = base.rsplit('.').next().unwrap_or("").to_lowercase();
    image_archive_mime(&ext).is_some()
}

/// Filters archive entry names to supported images and enforces `max_pages`.
pub fn filter_image_archive_entries(
    names: &[String],
    file_name: &str,
    max_pages: f64,
) -> Result<Vec<String>, String> {
    if max_pages <= 0.0 {
        return Err("Bộ ảnh đã đạt giới hạn tối đa.".to_owned());
    }
    let entries: Vec<String> = names
        .iter()
        .filter(|name| is_supported_archive_image_entry(name))
        .cloned()
        .collect();
    if entries.is_empty() {
        return Err(format!(
            "Không tìm thấy ảnh PNG, JPG hoặc WEBP trong {file_name}."
        ));
    }
    if (entries.len() as f64) > max_pages {
        return Err(format!(
            "Tệp nén có {} ảnh, vượt quá giới hạn còn lại ({max_pages} trang).",
            entries.len()
        ));
    }
    Ok(entries)
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ArchiveImageName {
    pub unique_name: String,
    pub mime_type: &'static str,
}

/// Assigns collision-free filenames and MIME types to extracted archive image entries.
pub fn assign_image_archive_names(entry_names: &[String]) -> Vec<ArchiveImageName> {
    let mut used = HashSet::with_capacity(entry_names.len());
    entry_names
        .iter()
        .map(|entry_name| {
            let base = entry_name.rsplit('/').next().unwrap_or(entry_name.as_str());
            let unique_name = if used.contains(base) {
                entry_name.replace('/', "_")
            } else {
                base.to_owned()
            };
            used.insert(unique_name.clone());
            let ext = base.rsplit('.').next().unwrap_or("").to_lowercase();
            let mime_type = image_archive_mime(&ext).unwrap_or("image/png");
            ArchiveImageName {
                unique_name,
                mime_type,
            }
        })
        .collect()
}

/// Computes `transform.translate(-orig_left, -orig_top).multiply(old)` for PSD `typeData`.
pub fn layer_type_matrix(t: [f64; 6], orig_left: f64, orig_top: f64, old: [f64; 6]) -> [f64; 6] {
    let tx = -orig_left;
    let ty = -orig_top;
    let te = (t[0] * tx + t[2] * ty) + t[4];
    let tf = (t[1] * tx + t[3] * ty) + t[5];
    [
        t[0] * old[0] + t[2] * old[1],
        t[1] * old[0] + t[3] * old[1],
        t[0] * old[2] + t[2] * old[3],
        t[1] * old[2] + t[3] * old[3],
        (t[0] * old[4] + t[2] * old[5]) + te,
        (t[1] * old[4] + t[3] * old[5]) + tf,
    ]
}

/// Updates the 6 big-endian IEEE-754 `f64` values of a PSD `typeData` affine matrix in place.
pub fn patch_psd_type_matrix_bytes(
    matrix_bytes: &mut [u8; PSD_TYPE_DATA_MATRIX_BYTES],
    t: [f64; 6],
    orig_left: f64,
    orig_top: f64,
) {
    let mut old = [0.0_f64; 6];
    for (i, slot) in old.iter_mut().enumerate() {
        let start = i * 8;
        let bytes: [u8; 8] = matrix_bytes[start..start + 8].try_into().unwrap();
        *slot = f64::from_be_bytes(bytes);
    }
    let next = layer_type_matrix(t, orig_left, orig_top, old);
    for (i, value) in next.into_iter().enumerate() {
        let start = i * 8;
        matrix_bytes[start..start + 8].copy_from_slice(&value.to_be_bytes());
    }
}

/// Patches bytes `2..50` of a PSD `typeData` buffer (`len >= 52`) with the updated affine matrix.
pub fn patch_psd_type_data_matrix(
    type_data: &mut [u8],
    t: [f64; 6],
    orig_left: f64,
    orig_top: f64,
) -> bool {
    if type_data.len() < PSD_TYPE_DATA_MIN_LEN {
        return false;
    }
    let slice = &mut type_data
        [PSD_TYPE_DATA_MATRIX_OFFSET..PSD_TYPE_DATA_MATRIX_OFFSET + PSD_TYPE_DATA_MATRIX_BYTES];
    let matrix_bytes: &mut [u8; PSD_TYPE_DATA_MATRIX_BYTES] = slice.try_into().unwrap();
    patch_psd_type_matrix_bytes(matrix_bytes, t, orig_left, orig_top);
    true
}

#[inline]
fn hex_nibble(b: u8) -> u8 {
    match b {
        b'0'..=b'9' => b - b'0',
        b'a'..=b'f' => b - b'a' + 10,
        b'A'..=b'F' => b - b'A' + 10,
        _ => 0,
    }
}

/// Matches `(color.match(/[\da-f]{2}/gi) ?? ['00', '00', '00']).map(p => parseInt(p, 16))`.
pub fn parse_hex_rgb(color: &str) -> Vec<u8> {
    let bytes = color.as_bytes();
    let mut out = Vec::with_capacity(3);
    let mut i = 0;
    while i + 1 < bytes.len() {
        if bytes[i].is_ascii_hexdigit() && bytes[i + 1].is_ascii_hexdigit() {
            out.push((hex_nibble(bytes[i]) << 4) | hex_nibble(bytes[i + 1]));
            i += 2;
        } else {
            i += 1;
        }
    }
    if out.is_empty() { vec![0, 0, 0] } else { out }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loose_pages_replace_only_the_last_extension_even_for_mime_only_images() {
        assert_eq!(
            page_export_stems([
                "018.jfif",
                "018.png",
                "dir.v1/cover.v2.JFIF",
                "scan.tiff",
                "plain",
                ".cover"
            ]),
            ["018", "018 (2)", "cover.v2", "scan", "plain", ".cover"]
        );
        let (_, pages) = batch_archive_stems(1, "Chapter", ["018.jfif"]);
        assert_eq!(pages, ["001-018.jfif"]);
    }

    #[test]
    fn loose_pages_keep_stems_and_reserve_existing_suffixes() {
        assert_eq!(
            page_export_stems([
                "../0007.PNG",
                "nested\\Chương 1.日本語.jpg",
                "COVER.jpeg",
                "cover.webp",
                "Cover (2).png",
                "cover.bmp",
                "a:b.png",
                "A?B.gif",
                "NUL.txt.png",
                "com¹.jpg",
                "..",
                " . ",
                "name . .png",
            ]),
            [
                "0007",
                "Chương 1.日本語",
                "COVER",
                "cover (3)",
                "Cover (2)",
                "cover (4)",
                "a_b",
                "A_B (2)",
                "_NUL.txt",
                "_com¹",
                "011",
                "012",
                "name",
            ]
        );
        let long = "絵".repeat(130);
        assert_eq!(
            page_export_stems([long.as_str(), &long]),
            ["絵".repeat(120), format!("{} (2)", "絵".repeat(116))]
        );
    }

    #[test]
    fn batch_archive_stems_preserve_unicode_and_sort_by_ordinal() {
        let (chapter, pages) = batch_archive_stems(
            7,
            "../入れ物\\Chương 01 日本語 . ",
            [
                "../01-trang tiếng Việt.PNG",
                "nested\\02-日本語のページ.jpeg",
                "01-trang tiếng Việt.bmp",
                "010.png",
                "..",
                "NUL.jpg",
                "悪:<い>|?*\"\u{0001}.gif",
            ],
        );
        assert_eq!(chapter, "007-Chương 01 日本語");
        assert_eq!(
            pages,
            [
                "001-01-trang tiếng Việt",
                "002-02-日本語のページ",
                "003-01-trang tiếng Việt",
                "004",
                "005",
                "006-NUL",
                "007-悪__い______",
            ],
        );
        let long = "日本語".repeat(100);
        let (chapter, pages) = batch_archive_stems(8, &long, [long.as_str()]);
        assert_eq!(chapter, format!("008-{}", "日本語".repeat(24)));
        assert_eq!(pages, [format!("001-{}", "日本語".repeat(24))]);
        assert_eq!(batch_archive_stems(9, "a/.. ", []).0, "009-chapter");
    }

    #[test]
    fn extension_and_mime_rules_match_js() {
        assert_eq!(file_extension("page.JPG"), "jpg");
        assert_eq!(file_extension("page.12345678"), "12345678");
        assert_eq!(file_extension("page.123456789"), "png");
        assert_eq!(file_extension("page.a-b"), "png");
        assert_eq!(file_extension("noext"), "noext");
        assert_eq!(file_extension(""), "png");
        assert_eq!(file_extension("kelvin.\u{212A}"), "k");
        assert_eq!(stored_mime("bmp"), "image/bmp");
        assert_eq!(stored_mime("unknown"), "image/png");
        assert_eq!(image_archive_mime("bmp"), None);
        assert_eq!(image_archive_mime("avif"), Some("image/avif"));
    }

    #[test]
    fn size_and_page_limits_respect_boundaries_and_nan() {
        assert!(size_within_project_limit(MAX_PROJECT_BYTES as f64));
        assert!(!size_within_project_limit((MAX_PROJECT_BYTES + 1) as f64));
        assert!(size_within_project_limit(f64::NAN));
        assert!(!size_within_project_limit(f64::INFINITY));

        assert!(!max_pages_valid(0.0));
        assert!(!max_pages_valid(-1.0));
        assert!(max_pages_valid(1.0));
        assert!(max_pages_valid(f64::INFINITY));
        assert!(max_pages_valid(f64::NAN));
    }

    #[test]
    fn archive_filtering_and_deduplication_match_js() {
        let names: Vec<String> = [
            "__MACOSX/._001.png",
            "dir/__MACOSX/002.png",
            "dir/x__MACOSX/003.png",
            "ch1/",
            "ch1/.hidden.png",
            "ch1/notes.txt",
            "ch1/001.bmp",
            "ch1/2.JPG",
            "ch2/2.JPG",
            "ch1/png",
        ]
        .into_iter()
        .map(String::from)
        .collect();
        let filtered = filter_image_archive_entries(&names, "chap.cbz", 10.0).unwrap();
        assert_eq!(
            filtered,
            vec!["dir/x__MACOSX/003.png", "ch1/2.JPG", "ch2/2.JPG", "ch1/png"]
        );
        let named = assign_image_archive_names(&filtered);
        assert_eq!(
            named,
            vec![
                ArchiveImageName {
                    unique_name: "003.png".into(),
                    mime_type: "image/png"
                },
                ArchiveImageName {
                    unique_name: "2.JPG".into(),
                    mime_type: "image/jpeg"
                },
                ArchiveImageName {
                    unique_name: "ch2_2.JPG".into(),
                    mime_type: "image/jpeg"
                },
                ArchiveImageName {
                    unique_name: "png".into(),
                    mime_type: "image/png"
                },
            ]
        );
        assert!(filter_image_archive_entries(&names, "chap.cbz", 3.0).is_err());
        assert!(filter_image_archive_entries(&[], "chap.cbz", 10.0).is_err());
    }

    #[test]
    fn legacy_regions_convert_bounds_text_font_and_clean_key() {
        let res = convert_legacy_regions(
            &[
                LegacyRegionInput {
                    box_bounds: None,
                    room_bounds: None,
                    text: None,
                    is_sfx: false,
                    font_family: Some("Comic Sans".into()),
                },
                LegacyRegionInput {
                    box_bounds: Some([10.0, 20.0, 110.0, 220.0]),
                    room_bounds: Some([5.0, 10.0, 120.0, 230.0]),
                    text: Some("Xin\u{0003}chào".into()),
                    is_sfx: true,
                    font_family: Some("Impact".into()),
                },
                LegacyRegionInput {
                    box_bounds: Some([10.0, 20.0, 50.0, 60.0]),
                    room_bounds: Some([10.0, 20.0, 50.0, 60.0]),
                    text: Some("\u{FEFF}  \t ".into()),
                    is_sfx: false,
                    font_family: None,
                },
                LegacyRegionInput {
                    box_bounds: Some([10.0, 20.0, 50.0, 60.0]),
                    room_bounds: Some([10.0, 20.0, 50.0, 60.0]),
                    text: Some("\u{0085}".into()),
                    is_sfx: false,
                    font_family: None,
                },
            ],
            200.0,
            400.0,
        );
        assert_eq!(res.font, "Comic Sans");
        assert_eq!(res.entries.len(), 3);
        assert_eq!(res.entries[0].translation, "Xin\nchào");
        assert_eq!(res.entries[0].kind, "free_text");
        assert_eq!(res.entries[0].source, [0.05, 0.05, 0.55, 0.55]);
        assert_eq!(res.entries[0].room, [0.025, 0.025, 0.6, 0.575]);
        assert_eq!(res.clean_key, "0,2");
    }

    #[test]
    fn psd_type_matrix_and_hex_rgb_match_js() {
        let mut type_data = vec![0u8; 56];
        let old: [f64; 6] = [1.0, 0.0, 0.0, 1.0, 10.0, 20.0];
        for (i, v) in old.iter().enumerate() {
            type_data[2 + i * 8..2 + (i + 1) * 8].copy_from_slice(&v.to_be_bytes());
        }
        assert!(patch_psd_type_data_matrix(
            &mut type_data,
            [2.0, 0.0, 0.0, 3.0, 50.0, 60.0],
            5.0,
            10.0,
        ));
        let mut out = [0.0_f64; 6];
        for (i, slot) in out.iter_mut().enumerate() {
            *slot = f64::from_be_bytes(type_data[2 + i * 8..2 + (i + 1) * 8].try_into().unwrap());
        }
        assert_eq!(out, [2.0, 0.0, 0.0, 3.0, 60.0, 90.0]);
        assert!(!patch_psd_type_data_matrix(
            &mut [0u8; 51],
            [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
            0.0,
            0.0,
        ));

        assert_eq!(parse_hex_rgb("#ff8010"), vec![255, 128, 16]);
        assert_eq!(parse_hex_rgb("#AbCd"), vec![0xab, 0xcd]);
        assert_eq!(parse_hex_rgb("#11223344"), vec![0x11, 0x22, 0x33, 0x44]);
        assert_eq!(parse_hex_rgb("none"), vec![0, 0, 0]);
        assert_eq!(parse_hex_rgb("red"), vec![0xed]);
    }

    #[test]
    fn js_string_to_number_matches_ecmascript() {
        assert_eq!(js_string_to_number(""), 0.0);
        assert_eq!(js_string_to_number(" \u{FEFF}\t "), 0.0);
        assert_eq!(js_string_to_number(" 42.5 "), 42.5);
        assert_eq!(js_string_to_number("0x10"), 16.0);
        assert_eq!(js_string_to_number("0b101"), 5.0);
        assert_eq!(js_string_to_number("0o77"), 63.0);
        assert!(js_string_to_number("inf").is_nan());
        assert!(js_string_to_number("NaN").is_nan());
        assert_eq!(js_string_to_number("Infinity"), f64::INFINITY);
        assert_eq!(js_string_to_number("-Infinity"), f64::NEG_INFINITY);
    }
}
