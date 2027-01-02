//! PDF 1.4 export (embedding full-bleed JPEG pages) and unencrypted image-PDF
//! import (extracting JPEG and FlateDecode raster pages in reading order).
//!
//! Ported from `frontend/project/pdf-export.ts` and
//! `frontend/project/pdf-import.ts`, keeping their JavaScript rounding,
//! Latin-1 byte classes, thresholds, and traversal order.

use std::borrow::Cow;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::io::Read;

use flate2::read::{DeflateDecoder, ZlibDecoder};

use crate::cleanup::js_round;

// ---------------------------------------------------------------------------
// Export constants & types
// ---------------------------------------------------------------------------

/// A4 page width in PDF points (72 dpi), matching `pdf-export.ts`.
pub const PDF_PAGE_WIDTH_PT: f64 = 595.28;
/// Minimum page height in PDF points (1 inch).
pub const PDF_MIN_PAGE_HEIGHT_PT: f64 = 72.0;
/// Minimum page dimension in pixels after rounding.
pub const PDF_MIN_PAGE_PX: f64 = 1.0;

/// Single JPEG page input for [`build_pdf_from_jpegs`].
pub struct PdfJpegPage<'a> {
    pub jpeg: &'a [u8],
    pub width: f64,
    pub height: f64,
}

/// Errors returned by [`build_pdf_from_jpegs`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PdfExportError {
    EmptyPages,
    InvalidDimensions,
}

/// Build a valid PDF 1.4 document with one full-bleed DCTDecode JPEG image per
/// page, reproducing `pdf-export.ts`'s `buildPdfFromJpegs` byte-for-byte.
pub fn build_pdf_from_jpegs(pages: &[PdfJpegPage<'_>]) -> Result<Vec<u8>, PdfExportError> {
    if pages.is_empty() {
        return Err(PdfExportError::EmptyPages);
    }

    let mut objects: Vec<Vec<u8>> = Vec::with_capacity(2 + pages.len() * 3);
    // Reserve 1 (Catalog) and 2 (Pages root).
    objects.push(Vec::new());
    objects.push(Vec::new());

    let push_text_obj = |objects: &mut Vec<Vec<u8>>, body: &str| -> usize {
        let id = objects.len() + 1;
        objects.push(format!("{id} 0 obj\n{body}\nendobj\n").into_bytes());
        id
    };
    let push_binary_obj =
        |objects: &mut Vec<Vec<u8>>, header: &str, payload: &[u8], footer: &str| -> usize {
            let id = objects.len() + 1;
            let head = format!("{id} 0 obj\n{header}").into_bytes();
            let tail = format!("{footer}\nendobj\n").into_bytes();
            let mut out = Vec::with_capacity(head.len() + payload.len() + tail.len());
            out.extend_from_slice(&head);
            out.extend_from_slice(payload);
            out.extend_from_slice(&tail);
            objects.push(out);
            id
        };

    let mut page_obj_ids = Vec::with_capacity(pages.len());
    for (i, page) in pages.iter().enumerate() {
        if !page.width.is_finite() || !page.height.is_finite() {
            return Err(PdfExportError::InvalidDimensions);
        }
        let rounded_w = js_round(page.width).max(PDF_MIN_PAGE_PX);
        let rounded_h = js_round(page.height).max(PDF_MIN_PAGE_PX);
        if rounded_w > u64::MAX as f64 || rounded_h > u64::MAX as f64 {
            return Err(PdfExportError::InvalidDimensions);
        }
        let px_w = rounded_w as u64;
        let px_h = rounded_h as u64;
        let w_pt = PDF_PAGE_WIDTH_PT;
        let h_pt = PDF_MIN_PAGE_HEIGHT_PT
            .max(js_round(((w_pt * px_h as f64) / px_w as f64) * 100.0) / 100.0);
        if !h_pt.is_finite() {
            return Err(PdfExportError::InvalidDimensions);
        }
        let img_name = format!("Im{}", i + 1);

        let img_id = push_binary_obj(
            &mut objects,
            &format!(
                "<< /Type /XObject /Subtype /Image /Width {px_w} /Height {px_h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length {} >>\nstream\n",
                page.jpeg.len()
            ),
            page.jpeg,
            "\nendstream",
        );
        let stream_cmd = format!("q {w_pt:.2} 0 0 {h_pt:.2} 0 0 cm /{img_name} Do Q");
        let content_id = push_text_obj(
            &mut objects,
            &format!(
                "<< /Length {} >>\nstream\n{stream_cmd}\nendstream",
                stream_cmd.len()
            ),
        );
        let page_id = push_text_obj(
            &mut objects,
            &format!(
                "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {w_pt:.2} {h_pt:.2}] /Resources << /XObject << /{img_name} {img_id} 0 R >> >> /Contents {content_id} 0 R >>"
            ),
        );
        page_obj_ids.push(page_id);
    }

    objects[0] = b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n".to_vec();
    let kids: Vec<String> = page_obj_ids.iter().map(|id| format!("{id} 0 R")).collect();
    objects[1] = format!(
        "2 0 obj\n<< /Type /Pages /Count {} /Kids [{}] >>\nendobj\n",
        page_obj_ids.len(),
        kids.join(" ")
    )
    .into_bytes();

    let header: [u8; 15] = [
        0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, // %PDF-1.4\n
        0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a, // %binary comment\n
    ];

    let mut offsets = Vec::with_capacity(objects.len());
    let mut cursor = header.len();
    for obj in &objects {
        offsets.push(cursor);
        cursor += obj.len();
    }

    let xref_start = cursor;
    let mut xref = format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1);
    for off in &offsets {
        xref.push_str(&format!("{off:010} 00000 n \n"));
    }
    let trailer = format!(
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref_start}\n%%EOF\n",
        objects.len() + 1
    );

    let total_len = cursor + xref.len() + trailer.len();
    let mut out = Vec::with_capacity(total_len);
    out.extend_from_slice(&header);
    for obj in &objects {
        out.extend_from_slice(obj);
    }
    out.extend_from_slice(xref.as_bytes());
    out.extend_from_slice(trailer.as_bytes());
    Ok(out)
}

// ---------------------------------------------------------------------------
// Import constants & types
// ---------------------------------------------------------------------------

pub const MAX_PDF_BYTES: usize = 250 * 1024 * 1024;
pub const MAX_IMAGE_DIM: u64 = 16_384;
pub const MAX_IMAGE_PIXELS: u64 = 64_000_000;
pub const PDF_HEADER_SCAN_LIMIT: usize = 1024;
pub const STREAM_END_PROBE_LEN: usize = 32;
pub const MAX_FORM_XOBJECT_DEPTH: usize = 1;
/// Page-to-image entries kept to name unread pages. Pages can share one long list of
/// images, so a small file can describe far more; its page numbers are then not known.
const MAX_PAGE_IMAGE_ENTRIES: usize = 1_000_000;
pub const JPEG_MARKER_SCAN_LIMIT: usize = 64;
pub const FULL_PAGE_MIN_SIDE: u64 = 200;
pub const TINY_ICON_MAX_SIDE: u64 = 120;
pub const MIN_PAGE_PAD_WIDTH: usize = 3;
/// Cap inflated FlateDecode output to protect against decompression bombs while
/// allowing the largest valid CMYK PNG-predicted raster (64M * 4 + 16384 bytes).
pub const MAX_INFLATE_BYTES: usize = 256 * 1024 * 1024;
/// Limit for the text of all object streams of a file. They hold no pictures, so a comic
/// needs some kilobytes, but a small file can unpack to more objects than fit in memory.
const MAX_OBJECT_STREAM_BYTES: usize = 32 * 1024 * 1024;

/// Parsed indirect PDF object (`dict` and `stream` byte ranges into the input slice).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PdfObject {
    pub id: u64,
    pub dict_start: usize,
    pub dict_end: usize,
    pub stream_start: Option<usize>,
    pub stream_end: Option<usize>,
}

impl PdfObject {
    #[inline]
    pub fn dict<'a>(&self, data: &'a [u8]) -> &'a [u8] {
        &data[self.dict_start..self.dict_end]
    }
}

/// Result of [`parse_pdf_objects`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedPdf {
    pub objects: HashMap<u64, PdfObject>,
    pub order: Vec<u64>,
    pub encrypted: bool,
}

/// Errors produced when opening or decoding an image PDF.
#[derive(Debug, Clone, PartialEq)]
pub enum PdfImportError {
    TooLarge,
    MaxPagesReached,
    NotPdf,
    Encrypted,
    NoImages,
    TooManyPages { count: usize, max_pages: f64 },
    InflateFailed,
}

/// Candidate image object discovered in reading order.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PdfImageCandidate {
    pub id: u64,
    pub width: u64,
    pub height: u64,
}

/// Single decoded page image returned from [`PdfArchive::decode_candidate`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DecodedPdfPage {
    Jpeg(Vec<u8>),
    Rgba {
        width: u32,
        height: u32,
        data: Vec<u8>,
    },
}

/// Extracted page with its sequential page filename (`page-001.jpg` / `page-001.png`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExtractedPdfPage {
    pub filename: String,
    pub content: DecodedPdfPage,
}

// ---------------------------------------------------------------------------
// Byte-level Latin-1 / JS regex helpers
// ---------------------------------------------------------------------------

/// Bytes that match JS `\s` after `new TextDecoder('latin1').decode(bytes)`
/// (WHATWG `windows-1252` maps every byte 0x00..=0xFF to 1 UTF-16 code unit;
/// only these 7 byte values match ECMAScript `\s`).
#[inline]
fn is_js_latin1_ws(b: u8) -> bool {
    matches!(b, 0x09 | 0x0a | 0x0b | 0x0c | 0x0d | 0x20 | 0xa0)
}

/// Bytes matched by JS `\w` (`[A-Za-z0-9_]`) after Latin-1 decoding.
#[inline]
fn is_js_word(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

/// Bytes skipped by `pdf-import.ts`'s `skipWs` (PDF whitespace: SP, HT, LF, CR, FF).
#[inline]
fn is_pdf_skip_ws(b: u8) -> bool {
    matches!(b, 0x20 | 0x09 | 0x0a | 0x0d | 0x0c)
}

#[inline]
fn word_boundary_after(bytes: &[u8], end: usize) -> bool {
    !bytes.get(end).copied().is_some_and(is_js_word)
}

fn find_subslice(haystack: &[u8], needle: &[u8], from: usize) -> Option<usize> {
    if needle.is_empty() {
        return (from <= haystack.len()).then_some(from);
    }
    if from >= haystack.len() || needle.len() > haystack.len() - from {
        return None;
    }
    let first = needle[0];
    let last_start = haystack.len() - needle.len();
    let mut i = from;
    while i <= last_start {
        if let Some(rel) = haystack[i..=last_start].iter().position(|&b| b == first) {
            let pos = i + rel;
            if &haystack[pos..pos + needle.len()] == needle {
                return Some(pos);
            }
            i = pos + 1;
        } else {
            break;
        }
    }
    None
}

fn rfind_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() {
        return Some(haystack.len());
    }
    if needle.len() > haystack.len() {
        return None;
    }
    let first = needle[0];
    let last_start = haystack.len() - needle.len();
    let mut i = last_start + 1;
    while i > 0 {
        if let Some(pos) = haystack[..i].iter().rposition(|&b| b == first) {
            if &haystack[pos..pos + needle.len()] == needle {
                return Some(pos);
            }
            i = pos;
        } else {
            break;
        }
    }
    None
}

fn parse_ascii_u64(digits: &[u8]) -> Option<u64> {
    std::str::from_utf8(digits).ok()?.parse::<u64>().ok()
}

/// Match `/<name>\b` anywhere in `bytes`.
fn has_pdf_name(bytes: &[u8], name: &[u8]) -> bool {
    let mut i = 0;
    while let Some(pos) = find_subslice(bytes, b"/", i) {
        let start = pos + 1;
        let end = start + name.len();
        if end <= bytes.len() && &bytes[start..end] == name && word_boundary_after(bytes, end) {
            return true;
        }
        i = pos + 1;
    }
    false
}

/// Match `/<key>\s*\/<value>\b` anywhere in `bytes`.
fn has_key_name(bytes: &[u8], key: &[u8], value: &[u8]) -> bool {
    let mut i = 0;
    while let Some(pos) = find_subslice(bytes, b"/", i) {
        let mut p = pos + 1;
        if bytes.get(p..p + key.len()) == Some(key) {
            p += key.len();
            while p < bytes.len() && is_js_latin1_ws(bytes[p]) {
                p += 1;
            }
            if bytes.get(p) == Some(&b'/') {
                let v_start = p + 1;
                let v_end = v_start + value.len();
                if v_end <= bytes.len()
                    && &bytes[v_start..v_end] == value
                    && word_boundary_after(bytes, v_end)
                {
                    return true;
                }
            }
        }
        i = pos + 1;
    }
    false
}

/// Match `/ImageMask\s+true\b`.
fn is_image_mask_true(bytes: &[u8]) -> bool {
    let mut i = 0;
    while let Some(pos) = find_subslice(bytes, b"/ImageMask", i) {
        let mut p = pos + b"/ImageMask".len();
        let ws_start = p;
        while p < bytes.len() && is_js_latin1_ws(bytes[p]) {
            p += 1;
        }
        if p > ws_start && bytes.get(p..p + 4) == Some(b"true") && word_boundary_after(bytes, p + 4)
        {
            return true;
        }
        i = pos + 1;
    }
    false
}

/// Check whether `bytes[start..]` starts with `\s+\d+\s+R\b`.
fn matches_indirect_ref_tail(bytes: &[u8], start: usize) -> bool {
    let mut p = start;
    let ws1 = p;
    while p < bytes.len() && is_js_latin1_ws(bytes[p]) {
        p += 1;
    }
    if p == ws1 {
        return false;
    }
    let gen_start = p;
    while p < bytes.len() && bytes[p].is_ascii_digit() {
        p += 1;
    }
    if p == gen_start {
        return false;
    }
    let ws2 = p;
    while p < bytes.len() && is_js_latin1_ws(bytes[p]) {
        p += 1;
    }
    if p == ws2 {
        return false;
    }
    bytes.get(p) == Some(&b'R') && word_boundary_after(bytes, p + 1)
}

/// Match every `(\d+)\s+\d+\s+R\b` in `slice`, mirroring JS `matchAll`.
fn find_all_refs(slice: &[u8]) -> Vec<u64> {
    let mut refs = Vec::new();
    let mut i = 0;
    while i < slice.len() {
        if !slice[i].is_ascii_digit() {
            i += 1;
            continue;
        }
        let id_start = i;
        let mut p = i;
        while p < slice.len() && slice[p].is_ascii_digit() {
            p += 1;
        }
        let id_end = p;
        let ws1 = p;
        while p < slice.len() && is_js_latin1_ws(slice[p]) {
            p += 1;
        }
        if p == ws1 {
            i += 1;
            continue;
        }
        let gen_start = p;
        while p < slice.len() && slice[p].is_ascii_digit() {
            p += 1;
        }
        if p == gen_start {
            i += 1;
            continue;
        }
        let ws2 = p;
        while p < slice.len() && is_js_latin1_ws(slice[p]) {
            p += 1;
        }
        if p > ws2 && slice.get(p) == Some(&b'R') && word_boundary_after(slice, p + 1) {
            if let Some(id) = parse_ascii_u64(&slice[id_start..id_end]) {
                refs.push(id);
            }
            i = p + 1;
        } else {
            i += 1;
        }
    }
    refs
}

/// Match `/<key>\s*\[([^\]]*)\]` and return the inner `[...]` slice.
fn extract_bracket_array<'a>(dict: &'a [u8], key: &[u8]) -> Option<&'a [u8]> {
    let mut i = 0;
    while let Some(pos) = find_subslice(dict, b"/", i) {
        let mut p = pos + 1;
        if dict.get(p..p + key.len()) == Some(key) {
            p += key.len();
            while p < dict.len() && is_js_latin1_ws(dict[p]) {
                p += 1;
            }
            if dict.get(p) == Some(&b'[') {
                let inner_start = p + 1;
                if let Some(rel_close) = dict[inner_start..].iter().position(|&b| b == b']') {
                    return Some(&dict[inner_start..inner_start + rel_close]);
                }
            }
        }
        i = pos + 1;
    }
    None
}

// ---------------------------------------------------------------------------
// Ported PDF import functions
// ---------------------------------------------------------------------------

/// Find the closing `>>` matching an opening `<<` at `start`, skipping string literals.
pub fn find_dict_end(bytes: &[u8], start: usize, limit: usize) -> Option<usize> {
    let limit = limit.min(bytes.len());
    let mut depth: i32 = 0;
    let mut in_parens: i32 = 0;
    let mut i = start;
    while i < limit {
        let ch = bytes[i];
        if in_parens > 0 {
            if ch == 0x5c {
                i += 2; // escaped char
                continue;
            } else if ch == 0x28 {
                in_parens += 1;
            } else if ch == 0x29 {
                in_parens -= 1;
            }
            i += 1;
            continue;
        }
        if ch == 0x28 {
            in_parens = 1;
            i += 1;
            continue;
        }
        if ch == 0x3c && bytes.get(i + 1) == Some(&0x3c) {
            depth += 1;
            i += 2;
            continue;
        }
        if ch == 0x3e && bytes.get(i + 1) == Some(&0x3e) {
            depth -= 1;
            i += 1;
            if depth == 0 {
                return Some(i + 1);
            }
            i += 1;
            continue;
        }
        i += 1;
    }
    None
}

/// Advance past PDF whitespace (`SP`, `HT`, `LF`, `CR`, `FF`).
pub fn skip_ws(bytes: &[u8], mut pos: usize, limit: usize) -> usize {
    let limit = limit.min(bytes.len());
    while pos < limit && is_pdf_skip_ws(bytes[pos]) {
        pos += 1;
    }
    pos
}

/// Extract an inline `<< ... >>` sub-dictionary for the first `/<key>\b`.
pub fn extract_sub_dict<'a>(dict: &'a [u8], key: &[u8]) -> Option<&'a [u8]> {
    let mut i = 0;
    let key_end = loop {
        let pos = find_subslice(dict, b"/", i)?;
        let start = pos + 1;
        let end = start + key.len();
        if end <= dict.len() && &dict[start..end] == key && word_boundary_after(dict, end) {
            break end;
        }
        i = pos + 1;
    };
    let after = skip_ws(dict, key_end, dict.len());
    if dict.get(after..after + 2) == Some(b"<<") {
        let end = find_dict_end(dict, after, dict.len())?;
        if end > after {
            return Some(&dict[after..end]);
        }
    }
    None
}

/// Extract an indirect object reference `/<key>\s+(\d+)\s+\d+\s+R\b`.
pub fn extract_ref(dict: &[u8], key: &[u8]) -> Option<u64> {
    let mut i = 0;
    while let Some(pos) = find_subslice(dict, b"/", i) {
        let mut p = pos + 1;
        if dict.get(p..p + key.len()) == Some(key) {
            p += key.len();
            let ws1 = p;
            while p < dict.len() && is_js_latin1_ws(dict[p]) {
                p += 1;
            }
            if p > ws1 {
                let id_start = p;
                while p < dict.len() && dict[p].is_ascii_digit() {
                    p += 1;
                }
                let id_end = p;
                if id_end > id_start
                    && matches_indirect_ref_tail(dict, id_end)
                    && let Some(id) = parse_ascii_u64(&dict[id_start..id_end])
                {
                    return Some(id);
                }
            }
        }
        i = pos + 1;
    }
    None
}

/// Extract a direct non-negative integer `/<key>\s+(\d+)` that is NOT an
/// indirect object reference `N M R`.
///
/// Deliberate bug fix vs original TS: `pdf-import.ts` used
/// `/\/<key>\s+(\d+)(?!\s+\d+\s+R\b)/` without a digit boundary before the
/// negative lookahead, so multi-digit indirect references such as `/Length 12 0 R`
/// backtracked `(\d+)` from `12` to `1` and falsely returned `1`. Here we consume
/// the full greedy digit sequence first before checking for `\s+\d+\s+R\b`.
pub fn extract_direct_int(dict: &[u8], key: &[u8]) -> Option<u64> {
    let mut i = 0;
    while let Some(pos) = find_subslice(dict, b"/", i) {
        let mut p = pos + 1;
        if dict.get(p..p + key.len()) == Some(key) {
            p += key.len();
            let ws = p;
            while p < dict.len() && is_js_latin1_ws(dict[p]) {
                p += 1;
            }
            if p > ws {
                let num_start = p;
                while p < dict.len() && dict[p].is_ascii_digit() {
                    p += 1;
                }
                let num_end = p;
                if num_end > num_start
                    && !matches_indirect_ref_tail(dict, num_end)
                    && let Some(value) = parse_ascii_u64(&dict[num_start..num_end])
                {
                    return Some(value);
                }
            }
        }
        i = pos + 1;
    }
    None
}

/// Find the next indirect object header matching
/// `/(?:^|[\r\n\s])(\d+)\s+(\d+)\s+obj(?:\s|<<|\[|\/)/g` starting at `cursor`.
/// Returns `(id, body_start)`.
fn next_obj_header(bytes: &[u8], cursor: usize) -> Option<(u64, usize)> {
    let try_at = |digits_start: usize| -> Option<(u64, usize)> {
        let mut p = digits_start;
        while p < bytes.len() && bytes[p].is_ascii_digit() {
            p += 1;
        }
        if p == digits_start {
            return None;
        }
        let id = parse_ascii_u64(&bytes[digits_start..p])?;
        let ws1 = p;
        while p < bytes.len() && is_js_latin1_ws(bytes[p]) {
            p += 1;
        }
        if p == ws1 {
            return None;
        }
        let gen_start = p;
        while p < bytes.len() && bytes[p].is_ascii_digit() {
            p += 1;
        }
        if p == gen_start {
            return None;
        }
        let ws2 = p;
        while p < bytes.len() && is_js_latin1_ws(bytes[p]) {
            p += 1;
        }
        if p == ws2 || bytes.get(p..p + 3) != Some(b"obj") {
            return None;
        }
        let after_obj = p + 3;
        let next = *bytes.get(after_obj)?;
        if is_js_latin1_ws(next) {
            Some((id, after_obj + 1))
        } else if bytes.get(after_obj..after_obj + 2) == Some(b"<<") || next == b'[' || next == b'/'
        {
            Some((id, after_obj))
        } else {
            None
        }
    };

    let mut pos = cursor;
    while pos < bytes.len() {
        if pos == 0
            && let Some(hit) = try_at(0)
        {
            return Some(hit);
        }
        if is_js_latin1_ws(bytes[pos])
            && let Some(hit) = try_at(pos + 1)
        {
            return Some(hit);
        }
        pos += 1;
    }
    None
}

/// Check `/^\s*endstream\b/` on a sliced probe buffer.
fn probe_starts_with_endstream(probe: &[u8]) -> bool {
    let mut p = 0;
    while p < probe.len() && is_js_latin1_ws(probe[p]) {
        p += 1;
    }
    probe.get(p..p + 9) == Some(b"endstream") && word_boundary_after(probe, p + 9)
}

/// Scan indirect PDF objects (`N M obj ... endobj`), stream byte spans, and `/Encrypt`.
pub fn parse_pdf_objects(bytes: &[u8]) -> ParsedPdf {
    let mut objects: HashMap<u64, PdfObject> = HashMap::new();
    let mut order: Vec<u64> = Vec::new();
    let mut encrypted = false;
    let mut cursor = 0usize;

    while cursor < bytes.len() {
        let Some((id, body_start)) = next_obj_header(bytes, cursor) else {
            break;
        };

        let dict_start = skip_ws(bytes, body_start, bytes.len());
        let mut dict_span = (dict_start, dict_start);
        let mut after_dict = dict_start;
        if bytes.get(dict_start..dict_start + 2) == Some(b"<<")
            && let Some(dict_end) = find_dict_end(bytes, dict_start, bytes.len())
            && dict_end > dict_start
        {
            dict_span = (dict_start, dict_end);
            after_dict = dict_end;
        }
        let has_dict = dict_span.1 > dict_span.0;
        let dict = &bytes[dict_span.0..dict_span.1];
        if has_dict && has_pdf_name(dict, b"Encrypt") {
            encrypted = true;
        }

        let mut stream_start = None;
        let mut stream_end = None;
        let next_token = skip_ws(bytes, after_dict, bytes.len());
        if has_dict && bytes.get(next_token..next_token + 6) == Some(b"stream") {
            let mut s_start = next_token + 6;
            if bytes.get(s_start) == Some(&0x0d) && bytes.get(s_start + 1) == Some(&0x0a) {
                s_start += 2;
            } else if matches!(bytes.get(s_start), Some(&0x0a | &0x0d)) {
                s_start += 1;
            }

            let direct_len = extract_direct_int(dict, b"Length");
            let mut s_end: Option<usize> = None;
            if let Some(len) = direct_len.and_then(|v| usize::try_from(v).ok())
                && let Some(candidate_end) = s_start.checked_add(len)
                && candidate_end <= bytes.len()
            {
                let probe_end = bytes
                    .len()
                    .min(candidate_end.saturating_add(STREAM_END_PROBE_LEN));
                if probe_starts_with_endstream(&bytes[candidate_end..probe_end]) {
                    s_end = Some(candidate_end);
                }
            }
            if s_end.is_none()
                && let Some(end_idx) = find_subslice(bytes, b"endstream", s_start)
            {
                let mut end = end_idx;
                if end > s_start && bytes[end - 1] == 0x0a {
                    end -= 1;
                }
                if end > s_start && bytes[end - 1] == 0x0d {
                    end -= 1;
                }
                s_end = Some(end);
            }
            if let Some(end) = s_end {
                stream_start = Some(s_start);
                stream_end = Some(end);
                cursor = find_subslice(bytes, b"endstream", end)
                    .map(|pos| pos + 9)
                    .unwrap_or(end);
            } else {
                cursor = after_dict.saturating_add(1);
            }
        } else {
            cursor = find_subslice(bytes, b"endobj", after_dict)
                .map(|pos| pos + 6)
                .unwrap_or_else(|| after_dict.saturating_add(1));
        }

        if !objects.contains_key(&id) {
            order.push(id);
        }
        objects.insert(
            id,
            PdfObject {
                id,
                dict_start: dict_span.0,
                dict_end: dict_span.1,
                stream_start,
                stream_end,
            },
        );
    }

    if let Some(trailer_idx) = rfind_subslice(bytes, b"trailer")
        && has_pdf_name(&bytes[trailer_idx..], b"Encrypt")
    {
        encrypted = true;
    }

    ParsedPdf {
        objects,
        order,
        encrypted,
    }
}

/// Unpack the object streams (`/Type /ObjStm`) in which a PDF 1.5 file can keep the objects
/// that have no stream of their own, such as the page tree. Returns their text and the
/// objects in it, whose byte ranges count from the start of `bytes` with the text after it.
///
/// `None` if one of them cannot be read: it may hold a newer version of an object that
/// another one holds too.
fn read_object_streams(
    bytes: &[u8],
    objects: &HashMap<u64, PdfObject>,
) -> Option<(Vec<u8>, Vec<PdfObject>)> {
    let mut containers: Vec<&PdfObject> = objects
        .values()
        .filter(|obj| has_key_name(obj.dict(bytes), b"Type", b"ObjStm"))
        .collect();
    // As with plain objects, the last version in the file counts.
    containers.sort_by_key(|obj| obj.dict_start);

    let mut unpacked = Vec::new();
    let mut found = Vec::new();
    for container in containers {
        let dict = container.dict(bytes);
        let (start, end) = (container.stream_start?, container.stream_end?);
        let text = match parse_filters(dict).as_slice() {
            [] => Cow::Borrowed(&bytes[start..end]),
            [b"FlateDecode"] => {
                // Flate data says itself where it ends. `end` can be one byte short: when `/Length`
                // is a reference, as cairo writes it, a last 0x0d is taken for a line break.
                let mut text = Vec::new();
                ZlibDecoder::new(&bytes[start..])
                    .take(MAX_OBJECT_STREAM_BYTES as u64 + 1)
                    .read_to_end(&mut text)
                    .ok()?;
                Cow::Owned(text)
            }
            _ => return None,
        };
        if unpacked.len() + text.len() > MAX_OBJECT_STREAM_BYTES {
            return None;
        }

        // The text begins with a pair for each object: its number, and its offset from `/First`.
        let first = usize::try_from(extract_direct_int(dict, b"First")?).ok()?;
        let header = text
            .get(..first)?
            .split(u8::is_ascii_whitespace)
            .filter(|number| !number.is_empty())
            .map(parse_ascii_u64)
            .collect::<Option<Vec<u64>>>()?;
        let position = |offset: u64| first.checked_add(usize::try_from(offset).ok()?);
        let base = bytes.len() + unpacked.len();
        let (entries, _) = header.as_chunks::<2>();
        for (index, &[id, offset]) in entries.iter().enumerate() {
            let end = match entries.get(index + 1) {
                Some(&[_, next]) => position(next)?,
                None => text.len(),
            };
            let start = skip_ws(&text, position(offset)?, end);
            let body = text.get(start..end).filter(|body| !body.is_empty())?;
            let dict_len = if body.starts_with(b"<<") {
                find_dict_end(body, 0, body.len())?
            } else {
                0
            };
            if objects
                .get(&id)
                .is_none_or(|plain| plain.dict_start < container.dict_start)
            {
                found.push(PdfObject {
                    id,
                    dict_start: base + start,
                    dict_end: base + start + dict_len,
                    stream_start: None,
                    stream_end: None,
                });
            }
        }
        unpacked.extend_from_slice(&text);
    }
    Some((unpacked, found))
}

/// Traverse the `/Catalog -> /Pages -> /Kids` tree to collect page IDs in document order,
/// and tell whether every entry of the tree was read. If not, a position in the list
/// is not a page number.
pub fn collect_page_ids(
    bytes: &[u8],
    objects: &HashMap<u64, PdfObject>,
    order: &[u64],
) -> (Vec<u64>, bool) {
    let mut root_pages_id: Option<u64> = None;
    for &id in order {
        if let Some(obj) = objects.get(&id) {
            let dict = obj.dict(bytes);
            if has_key_name(dict, b"Type", b"Catalog") {
                root_pages_id = extract_ref(dict, b"Pages");
                if root_pages_id.is_some() {
                    break;
                }
            }
        }
    }
    if root_pages_id.is_none() {
        for &id in order {
            if let Some(obj) = objects.get(&id) {
                let dict = obj.dict(bytes);
                if has_key_name(dict, b"Type", b"Pages") && !has_pdf_name(dict, b"Parent") {
                    root_pages_id = Some(obj.id);
                    break;
                }
            }
        }
    }
    let Some(root_id) = root_pages_id else {
        return (Vec::new(), false);
    };

    let mut page_ids = Vec::new();
    let mut complete = true;
    let mut visited = HashSet::new();
    let mut stack = vec![root_id];
    while let Some(id) = stack.pop() {
        if !visited.insert(id) {
            complete = false;
            continue;
        }
        let Some(obj) = objects.get(&id) else {
            complete = false;
            continue;
        };
        let dict = obj.dict(bytes);
        if let Some(kids) = extract_bracket_array(dict, b"Kids") {
            let refs = find_all_refs(kids);
            for &child in refs.iter().rev() {
                stack.push(child);
            }
            continue;
        }
        if has_key_name(dict, b"Type", b"Page") {
            page_ids.push(id);
        } else {
            complete = false;
        }
    }
    (page_ids, complete)
}

/// Resolve the `/Resources -> /XObject` dictionary slice (inline or indirect).
pub fn resolve_xobject_dict<'a>(
    bytes: &'a [u8],
    dict: &'a [u8],
    objects: &HashMap<u64, PdfObject>,
) -> Option<&'a [u8]> {
    let resources = extract_sub_dict(dict, b"Resources").or_else(|| {
        let res_id = extract_ref(dict, b"Resources")?;
        objects.get(&res_id).map(|obj| obj.dict(bytes))
    })?;
    if resources.is_empty() {
        return None;
    }
    let xobj = extract_sub_dict(resources, b"XObject").or_else(|| {
        let xobj_id = extract_ref(resources, b"XObject")?;
        objects.get(&xobj_id).map(|obj| obj.dict(bytes))
    })?;
    (!xobj.is_empty()).then_some(xobj)
}

fn is_image_object(bytes: &[u8], objects: &HashMap<u64, PdfObject>, id: u64) -> bool {
    objects.get(&id).is_some_and(|obj| {
        obj.stream_start.is_some() && has_key_name(obj.dict(bytes), b"Subtype", b"Image")
    })
}

/// The images of a PDF, as its pages list them.
#[derive(Debug, Default)]
pub struct PageImages {
    /// Image XObject IDs in `/Kids` page order, each once, or in object discovery
    /// order when no page lists an image.
    pub ordered: Vec<u64>,
    /// Images listed by each page. Empty when the page numbers are not known.
    pub pages: Vec<Vec<u64>>,
    /// Whether `ordered` follows the pages.
    pub in_page_order: bool,
}

/// Collect image XObject IDs page by page, descending into Form XObjects up to
/// [`MAX_FORM_XOBJECT_DEPTH`].
pub fn collect_page_images(
    bytes: &[u8],
    objects: &HashMap<u64, PdfObject>,
    order: &[u64],
) -> PageImages {
    /// Adds each image and descends into each Form once per page.
    fn collect_from_xobj(
        bytes: &[u8],
        xobj_dict: &[u8],
        depth: usize,
        objects: &HashMap<u64, PdfObject>,
        seen: &mut HashSet<u64>,
        images: &mut Vec<u64>,
    ) {
        for ref_id in find_all_refs(xobj_dict) {
            if is_image_object(bytes, objects, ref_id) {
                if seen.insert(ref_id) {
                    images.push(ref_id);
                }
            } else if depth < MAX_FORM_XOBJECT_DEPTH
                && let Some(sub_obj) = objects.get(&ref_id)
            {
                let sub_dict = sub_obj.dict(bytes);
                if has_key_name(sub_dict, b"Subtype", b"Form")
                    && seen.insert(ref_id)
                    && let Some(sub_xobj) = resolve_xobject_dict(bytes, sub_dict, objects)
                {
                    collect_from_xobj(bytes, sub_xobj, depth + 1, objects, seen, images);
                }
            }
        }
    }

    let (page_ids, mut numbered) = collect_page_ids(bytes, objects, order);
    let mut found = PageImages::default();
    let mut seen = HashSet::new();
    let mut listed = 0;
    for page_id in page_ids {
        let mut images = Vec::new();
        if let Some(page_obj) = objects.get(&page_id)
            && let Some(xobj_dict) = resolve_xobject_dict(bytes, page_obj.dict(bytes), objects)
        {
            collect_from_xobj(
                bytes,
                xobj_dict,
                0,
                objects,
                &mut HashSet::new(),
                &mut images,
            );
        }
        found
            .ordered
            .extend(images.iter().copied().filter(|&id| seen.insert(id)));
        listed += images.len();
        numbered &= listed <= MAX_PAGE_IMAGE_ENTRIES;
        if numbered {
            found.pages.push(images);
        } else {
            found.pages = Vec::new();
        }
    }

    found.in_page_order = !found.ordered.is_empty();
    if !found.in_page_order {
        found.pages = Vec::new();
        found.ordered = order
            .iter()
            .copied()
            .filter(|&id| is_image_object(bytes, objects, id) && seen.insert(id))
            .collect();
    }
    found
}

/// Parse `/Filter` (array `[ /A /B ]` or single `/A`) into filter name slices.
pub fn parse_filters(dict: &[u8]) -> Vec<&[u8]> {
    if let Some(arr) = extract_bracket_array(dict, b"Filter") {
        let mut out = Vec::new();
        let mut i = 0;
        while i < arr.len() {
            if arr[i] == b'/' {
                let start = i + 1;
                let mut end = start;
                while end < arr.len() && arr[end].is_ascii_alphanumeric() {
                    end += 1;
                }
                if end > start {
                    out.push(&arr[start..end]);
                    i = end;
                    continue;
                }
            }
            i += 1;
        }
        return out;
    }
    let mut i = 0;
    while let Some(pos) = find_subslice(dict, b"/Filter", i) {
        let mut p = pos + b"/Filter".len();
        while p < dict.len() && is_js_latin1_ws(dict[p]) {
            p += 1;
        }
        if dict.get(p) == Some(&b'/') {
            let start = p + 1;
            let mut end = start;
            while end < dict.len() && dict[end].is_ascii_alphanumeric() {
                end += 1;
            }
            if end > start {
                return vec![&dict[start..end]];
            }
        }
        i = pos + 1;
    }
    Vec::new()
}

/// Inflate a PDF `FlateDecode` stream via `flate2` (`zlib-rs`), trying zlib
/// wrapper first and falling back to raw RFC 1951 deflate if omitted.
pub fn inflate_bytes(compressed: &[u8]) -> Result<Vec<u8>, PdfImportError> {
    fn read_limited<R: Read>(reader: R, limit: usize) -> Option<(Vec<u8>, R)> {
        let mut out = Vec::new();
        let mut limited = reader.take((limit as u64).saturating_add(1));
        limited.read_to_end(&mut out).ok()?;
        if out.len() > limit {
            return None;
        }
        Some((out, limited.into_inner()))
    }

    let expected_in = compressed.len() as u64;
    if let Some((data, decoder)) = read_limited(ZlibDecoder::new(compressed), MAX_INFLATE_BYTES)
        && decoder.total_in() == expected_in
    {
        return Ok(data);
    }
    if let Some((data, decoder)) = read_limited(DeflateDecoder::new(compressed), MAX_INFLATE_BYTES)
        && decoder.total_in() == expected_in
    {
        return Ok(data);
    }
    Err(PdfImportError::InflateFailed)
}

/// PNG Paeth predictor (`paethPredictor` in `pdf-import.ts`).
#[inline]
pub fn paeth_predictor(a: u8, b: u8, c: u8) -> u8 {
    let a_i = i32::from(a);
    let b_i = i32::from(b);
    let c_i = i32::from(c);
    let p = a_i + b_i - c_i;
    let pa = (p - a_i).abs();
    let pb = (p - b_i).abs();
    let pc = (p - c_i).abs();
    if pa <= pb && pa <= pc {
        a
    } else if pb <= pc {
        b
    } else {
        c
    }
}

/// Reverse PNG (`10..=15`) or TIFF horizontal differencing (`2`) predictor rows.
///
/// Deliberate safety fix vs original TS: for `predictor == 2`, `pdf-import.ts`
/// did not guard `raw.byteLength < rowBytes * height`, reading `undefined` as `0`
/// and silently returning a zero-padded buffer. Here we return `raw` unchanged so
/// the caller's length check skips the truncated raster cleanly.
pub fn unfilter_raster(
    raw: &[u8],
    width: usize,
    height: usize,
    channels: usize,
    predictor: u64,
) -> Cow<'_, [u8]> {
    let Some(row_bytes) = width.checked_mul(channels) else {
        return Cow::Borrowed(raw);
    };
    let Some(total_bytes) = row_bytes.checked_mul(height) else {
        return Cow::Borrowed(raw);
    };
    if (10..=15).contains(&predictor) {
        let Some(stride) = row_bytes.checked_add(1) else {
            return Cow::Borrowed(raw);
        };
        let Some(min_in) = stride.checked_mul(height) else {
            return Cow::Borrowed(raw);
        };
        if raw.len() < min_in {
            return Cow::Borrowed(raw);
        }
        let mut out = vec![0u8; total_bytes];
        for y in 0..height {
            let filter_type = raw[y * stride];
            let src_row = y * stride + 1;
            let dst_row = y * row_bytes;
            let prev_row = y.wrapping_sub(1).wrapping_mul(row_bytes);
            for x in 0..row_bytes {
                let val = raw[src_row + x];
                let left = if x >= channels {
                    out[dst_row + x - channels]
                } else {
                    0
                };
                let up = if y > 0 { out[prev_row + x] } else { 0 };
                let up_left = if y > 0 && x >= channels {
                    out[prev_row + x - channels]
                } else {
                    0
                };
                let recon = match filter_type {
                    1 => val.wrapping_add(left),
                    2 => val.wrapping_add(up),
                    3 => val.wrapping_add(((u16::from(left) + u16::from(up)) >> 1) as u8),
                    4 => val.wrapping_add(paeth_predictor(left, up, up_left)),
                    _ => val,
                };
                out[dst_row + x] = recon;
            }
        }
        return Cow::Owned(out);
    }
    if predictor == 2 {
        if raw.len() < total_bytes {
            return Cow::Borrowed(raw);
        }
        let mut out = vec![0u8; total_bytes];
        for y in 0..height {
            let base = y * row_bytes;
            for x in 0..row_bytes {
                let left = if x >= channels {
                    out[base + x - channels]
                } else {
                    0
                };
                out[base + x] = raw[base + x].wrapping_add(left);
            }
        }
        return Cow::Owned(out);
    }
    Cow::Borrowed(raw)
}

/// The profile stream of an `[/ICCBased N 0 R]` colour space, written in the image
/// dictionary or, as PyMuPDF does, as an object of its own.
fn icc_profile<'a>(
    bytes: &[u8],
    dict: &[u8],
    objects: &'a HashMap<u64, PdfObject>,
) -> Option<&'a PdfObject> {
    let array = if let Some(cs_ref) = extract_ref(dict, b"ColorSpace") {
        // An object that is an array has no dictionary: `dict_start` is where it begins.
        let body = &bytes[objects.get(&cs_ref)?.dict_start..];
        let inner = body.strip_prefix(b"[")?;
        &inner[..inner.iter().position(|&b| b == b']')?]
    } else {
        extract_bracket_array(dict, b"ColorSpace")?
    };
    // Only when it comes first: an `/Indexed` colour space can have a profile inside.
    let array = &array[skip_ws(array, 0, array.len())..];
    if !array.starts_with(b"/ICCBased") {
        return None;
    }
    objects.get(&extract_ref(array, b"ICCBased")?)
}

/// Resolve channel count (`3` RGB, `1` Gray, `4` CMYK) from `/ColorSpace`. A colour
/// profile is not applied: its pixels are read as the device colours of as many channels.
pub fn resolve_color_channels(
    bytes: &[u8],
    dict: &[u8],
    objects: &HashMap<u64, PdfObject>,
) -> Option<usize> {
    if let Some(profile) = icc_profile(bytes, dict, objects) {
        return match extract_direct_int(profile.dict(bytes), b"N") {
            Some(channels @ (1 | 3 | 4)) => Some(channels as usize),
            _ => None,
        };
    }
    let cs = if let Some(cs_ref) = extract_ref(dict, b"ColorSpace") {
        objects
            .get(&cs_ref)
            .map(|obj| obj.dict(bytes))
            .unwrap_or(&[])
    } else {
        dict
    };
    if has_pdf_name(cs, b"DeviceRGB") {
        return Some(3);
    }
    if has_pdf_name(cs, b"DeviceGray") {
        return Some(1);
    }
    if has_pdf_name(cs, b"DeviceCMYK") {
        return Some(4);
    }
    None
}

/// Trim a JPEG stream to its SOI (`FF D8`) .. EOI (`FF D9`) markers within the
/// first and last [`JPEG_MARKER_SCAN_LIMIT`] bytes.
pub fn trim_jpeg_stream(data: &[u8]) -> Option<&[u8]> {
    let soi_limit = data.len().saturating_sub(1).min(JPEG_MARKER_SCAN_LIMIT);
    let mut start: Option<usize> = None;
    for i in 0..soi_limit {
        if data[i] == 0xff && data[i + 1] == 0xd8 {
            start = Some(i);
            break;
        }
    }
    let start = start?;
    let mut end = data.len();
    let eoi_min = (start + 2).max(data.len().saturating_sub(JPEG_MARKER_SCAN_LIMIT));
    if data.len() >= 2 && eoi_min <= data.len() - 2 {
        for i in (eoi_min..=data.len() - 2).rev() {
            if data[i] == 0xff && data[i + 1] == 0xd9 {
                end = i + 2;
                break;
            }
        }
    }
    Some(&data[start..end])
}

/// Convert raw DeviceRGB (3), DeviceGray (1), or DeviceCMYK (4) pixels to RGBA.
pub fn pixels_to_rgba(
    pixels: &[u8],
    width: usize,
    height: usize,
    channels: usize,
) -> Option<Vec<u8>> {
    let pixel_count = width.checked_mul(height)?;
    let expected = pixel_count.checked_mul(channels)?;
    if pixels.len() < expected {
        return None;
    }
    let rgba_len = pixel_count.checked_mul(4)?;
    let mut rgba = vec![0u8; rgba_len];
    match channels {
        3 => {
            for (src, dst) in pixels[..expected]
                .as_chunks::<3>()
                .0
                .iter()
                .zip(rgba.as_chunks_mut::<4>().0.iter_mut())
            {
                dst[0] = src[0];
                dst[1] = src[1];
                dst[2] = src[2];
                dst[3] = 255;
            }
        }
        1 => {
            for (&v, dst) in pixels[..expected]
                .iter()
                .zip(rgba.as_chunks_mut::<4>().0.iter_mut())
            {
                dst[0] = v;
                dst[1] = v;
                dst[2] = v;
                dst[3] = 255;
            }
        }
        4 => {
            for (src, dst) in pixels[..expected]
                .as_chunks::<4>()
                .0
                .iter()
                .zip(rgba.as_chunks_mut::<4>().0.iter_mut())
            {
                let c = f64::from(255 - src[0]);
                let m = f64::from(255 - src[1]);
                let y = f64::from(255 - src[2]);
                let k = f64::from(255 - src[3]);
                dst[0] = js_round((c * k) / 255.0) as u8;
                dst[1] = js_round((m * k) / 255.0) as u8;
                dst[2] = js_round((y * k) / 255.0) as u8;
                dst[3] = 255;
            }
        }
        _ => return None,
    }
    Some(rgba)
}

/// Open, validated image-PDF archive that streams candidate decoding one page at a time.
pub struct PdfArchive {
    bytes: Vec<u8>,
    objects: HashMap<u64, PdfObject>,
    candidates: Vec<PdfImageCandidate>,
    /// Images listed by each page. Empty when the page numbers are not known.
    pages: Vec<Vec<u64>>,
    in_page_order: bool,
}

/// What an import leaves out of a PDF.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct UnreadPdfPages {
    /// Page numbers in the PDF, from 1.
    pub pages: Vec<usize>,
    /// Images that could not be read and cannot be tied to one page.
    pub other_images: usize,
}

impl PdfArchive {
    /// Validate header, encryption, page limits, and collect ordered image candidates.
    pub fn open(mut bytes: Vec<u8>, max_pages: f64) -> Result<Self, PdfImportError> {
        if bytes.len() > MAX_PDF_BYTES {
            return Err(PdfImportError::TooLarge);
        }
        if max_pages <= 0.0 || max_pages.is_nan() {
            return Err(PdfImportError::MaxPagesReached);
        }
        let header_end = bytes.len().min(PDF_HEADER_SCAN_LIMIT);
        if find_subslice(&bytes[..header_end], b"%PDF-", 0).is_none() {
            return Err(PdfImportError::NotPdf);
        }

        let mut parsed = parse_pdf_objects(&bytes);
        if parsed.encrypted {
            return Err(PdfImportError::Encrypted);
        }
        if let Some((text, objects)) = read_object_streams(&bytes, &parsed.objects) {
            // `extend_from_slice` alone can double a buffer that already holds 250 MB.
            bytes.reserve_exact(text.len());
            bytes.extend_from_slice(&text);
            for obj in objects {
                if !parsed.objects.contains_key(&obj.id) {
                    parsed.order.push(obj.id);
                }
                parsed.objects.insert(obj.id, obj);
            }
        }

        let mut smask_ids = HashSet::new();
        for &id in &parsed.order {
            if let Some(obj) = parsed.objects.get(&id)
                && let Some(smask) = extract_ref(obj.dict(&bytes), b"SMask")
            {
                smask_ids.insert(smask);
            }
        }

        let PageImages {
            ordered,
            pages,
            in_page_order,
        } = collect_page_images(&bytes, &parsed.objects, &parsed.order);
        let raw_candidates: Vec<PdfImageCandidate> = ordered
            .into_iter()
            .filter(|id| {
                if smask_ids.contains(id) {
                    return false;
                }
                let Some(obj) = parsed.objects.get(id) else {
                    return false;
                };
                let (Some(start), Some(end)) = (obj.stream_start, obj.stream_end) else {
                    return false;
                };
                if end <= start {
                    return false;
                }
                !is_image_mask_true(obj.dict(&bytes))
            })
            .map(|id| {
                let dict = parsed.objects[&id].dict(&bytes);
                PdfImageCandidate {
                    id,
                    width: extract_direct_int(dict, b"Width").unwrap_or(0),
                    height: extract_direct_int(dict, b"Height").unwrap_or(0),
                }
            })
            .collect();

        let has_full_page = raw_candidates
            .iter()
            .any(|item| item.width.max(item.height) >= FULL_PAGE_MIN_SIDE);
        let candidates: Vec<PdfImageCandidate> = if has_full_page {
            raw_candidates
                .into_iter()
                .filter(|item| {
                    !(item.width > 0
                        && item.height > 0
                        && item.width < TINY_ICON_MAX_SIDE
                        && item.height < TINY_ICON_MAX_SIDE)
                })
                .collect()
        } else {
            raw_candidates
        };

        if candidates.is_empty() {
            return Err(PdfImportError::NoImages);
        }
        if (candidates.len() as f64) > max_pages {
            return Err(PdfImportError::TooManyPages {
                count: candidates.len(),
                max_pages,
            });
        }

        Ok(Self {
            bytes,
            objects: parsed.objects,
            candidates,
            pages,
            in_page_order,
        })
    }

    pub fn candidate_count(&self) -> usize {
        self.candidates.len()
    }

    /// Whether the candidates are in the order of the pages. If not, they are in the order
    /// in which the file holds them.
    pub fn page_order_known(&self) -> bool {
        self.in_page_order || self.candidates.len() == 1
    }

    /// Zero-padding width used for `page-001.jpg` / `page-0001.png` filenames.
    pub fn pad_width(&self) -> usize {
        MIN_PAGE_PAD_WIDTH.max(self.candidates.len().to_string().len())
    }

    /// Decode a single candidate by index. Returns `Ok(None)` when the candidate
    /// uses an unsupported filter/colorspace/BPC or has truncated pixel data, and
    /// `Err(PdfImportError::InflateFailed)` if FlateDecode decompression fails.
    pub fn decode_candidate(&self, index: usize) -> Result<Option<DecodedPdfPage>, PdfImportError> {
        let Some(candidate) = self.candidates.get(index) else {
            return Ok(None);
        };
        let Some(obj) = self.objects.get(&candidate.id) else {
            return Ok(None);
        };
        let (Some(start), Some(end)) = (obj.stream_start, obj.stream_end) else {
            return Ok(None);
        };
        if end <= start || end > self.bytes.len() {
            return Ok(None);
        }
        let dict = obj.dict(&self.bytes);
        let filters = parse_filters(dict);
        let stream_slice = &self.bytes[start..end];

        let is_jpeg = (filters.len() == 1 && filters[0] == b"DCTDecode")
            || (filters.len() == 2 && filters[0] == b"FlateDecode" && filters[1] == b"DCTDecode");
        if is_jpeg {
            let raw_jpeg: Cow<'_, [u8]> = if filters[0] == b"FlateDecode" {
                Cow::Owned(inflate_bytes(stream_slice)?)
            } else {
                Cow::Borrowed(stream_slice)
            };
            return Ok(trim_jpeg_stream(&raw_jpeg).map(|s| DecodedPdfPage::Jpeg(s.to_vec())));
        }

        let is_flate = filters.len() == 1 && filters[0] == b"FlateDecode";
        let width = candidate.width;
        let height = candidate.height;
        if is_flate
            && width >= 1
            && height >= 1
            && width <= MAX_IMAGE_DIM
            && height <= MAX_IMAGE_DIM
            && width
                .checked_mul(height)
                .is_some_and(|p| p <= MAX_IMAGE_PIXELS)
        {
            let bpc = extract_direct_int(dict, b"BitsPerComponent").unwrap_or(8);
            let Some(channels) = resolve_color_channels(&self.bytes, dict, &self.objects) else {
                return Ok(None);
            };
            if bpc != 8 {
                return Ok(None);
            }
            let decoded = inflate_bytes(stream_slice)?;
            let parms = extract_sub_dict(dict, b"DecodeParms").unwrap_or(&[]);
            let predictor = extract_direct_int(parms, b"Predictor").unwrap_or(1);
            let w = width as usize;
            let h = height as usize;
            let pixels = unfilter_raster(&decoded, w, h, channels, predictor);
            if let Some(rgba) = pixels_to_rgba(&pixels, w, h, channels) {
                return Ok(Some(DecodedPdfPage::Rgba {
                    width: width as u32,
                    height: height as u32,
                    data: rgba,
                }));
            }
        }
        Ok(None)
    }

    /// The pages missing from an import in which the candidates `skipped` could not be
    /// decoded: those with such an image, and those with no candidate at all.
    pub fn unread_pages(&self, skipped: &[usize]) -> UnreadPdfPages {
        let candidate_ids: HashSet<u64> = self.candidates.iter().map(|item| item.id).collect();
        let mut unread: BTreeSet<usize> = (1..)
            .zip(&self.pages)
            .filter(|(_, images)| !images.iter().any(|id| candidate_ids.contains(id)))
            .map(|(number, _)| number)
            .collect();
        let mut other_images = 0;
        for candidate in skipped
            .iter()
            .filter_map(|&index| self.candidates.get(index))
        {
            let mut listed = (1..)
                .zip(&self.pages)
                .filter(|(_, images)| images.contains(&candidate.id))
                .map(|(number, _)| number);
            // Some PDFs list every image on every page; the page that shows it is not known then.
            match (listed.next(), listed.next()) {
                (Some(number), None) => {
                    unread.insert(number);
                }
                _ => other_images += 1,
            }
        }
        UnreadPdfPages {
            pages: unread.into_iter().collect(),
            other_images,
        }
    }
}

/// Extract all comic page images from an unencrypted PDF buffer.
pub fn extract_pdf_images(
    bytes: &[u8],
    max_pages: f64,
) -> Result<Vec<ExtractedPdfPage>, PdfImportError> {
    let archive = PdfArchive::open(bytes.to_vec(), max_pages)?;
    let pad_width = archive.pad_width();
    let mut pages = Vec::new();
    for i in 0..archive.candidate_count() {
        let Some(content) = archive.decode_candidate(i)? else {
            continue;
        };
        let ext = match content {
            DecodedPdfPage::Jpeg(_) => "jpg",
            DecodedPdfPage::Rgba { .. } => "png",
        };
        let filename = format!("page-{:0width$}.{ext}", pages.len() + 1, width = pad_width);
        pages.push(ExtractedPdfPage { filename, content });
    }
    if pages.is_empty() {
        return Err(PdfImportError::NoImages);
    }
    Ok(pages)
}

// ---------------------------------------------------------------------------
// Unit tests (ported from tests/unit/pdf_import.test.cts + edge-case coverage)
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::Compression;
    use flate2::write::{DeflateEncoder, ZlibEncoder};
    use std::io::Write;

    fn fake_jpeg(tag: u8) -> Vec<u8> {
        vec![
            0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, tag, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9,
        ]
    }

    fn zlib_compress(data: &[u8]) -> Vec<u8> {
        let mut enc = ZlibEncoder::new(Vec::new(), Compression::default());
        enc.write_all(data).unwrap();
        enc.finish().unwrap()
    }

    fn raw_deflate_compress(data: &[u8]) -> Vec<u8> {
        let mut enc = DeflateEncoder::new(Vec::new(), Compression::default());
        enc.write_all(data).unwrap();
        enc.finish().unwrap()
    }

    #[test]
    fn build_pdf_from_jpegs_valid_header_xref_and_round_trip() {
        assert_eq!(build_pdf_from_jpegs(&[]), Err(PdfExportError::EmptyPages));
        assert_eq!(
            build_pdf_from_jpegs(&[PdfJpegPage {
                jpeg: &fake_jpeg(1),
                width: f64::NAN,
                height: 100.0,
            }]),
            Err(PdfExportError::InvalidDimensions)
        );

        let jpegs = [fake_jpeg(0x11), fake_jpeg(0x22), fake_jpeg(0x33)];
        let pdf = build_pdf_from_jpegs(&[
            PdfJpegPage {
                jpeg: &jpegs[0],
                width: 800.0,
                height: 1200.0,
            },
            PdfJpegPage {
                jpeg: &jpegs[1],
                width: 800.0,
                height: 1200.0,
            },
            PdfJpegPage {
                jpeg: &jpegs[2],
                width: 800.0,
                height: 1200.0,
            },
        ])
        .unwrap();

        let text = String::from_utf8_lossy(&pdf);
        assert!(text.starts_with("%PDF-1.4\n"));
        assert!(text.contains("/Type /Catalog /Pages 2 0 R"));
        assert!(text.contains("/Count 3 /Kids [5 0 R 8 0 R 11 0 R]"));
        assert!(text.contains("/MediaBox [0 0 595.28 892.92]"));
        assert!(text.contains("xref\n0 12\n"));
        assert!(text.ends_with("%%EOF\n"));

        let extracted = extract_pdf_images(&pdf, 10.0).unwrap();
        assert_eq!(extracted.len(), 3);
        let names: Vec<&str> = extracted.iter().map(|p| p.filename.as_str()).collect();
        assert_eq!(names, vec!["page-001.jpg", "page-002.jpg", "page-003.jpg"]);
        for (i, page) in extracted.iter().enumerate() {
            assert_eq!(page.content, DecodedPdfPage::Jpeg(jpegs[i].clone()));
        }
    }

    #[test]
    fn follows_kids_order_skips_smask_and_tiny_icons_and_decodes_flate_up_predictor() {
        let page_two_jpeg = fake_jpeg(0xaa);
        let tiny_icon_jpeg = fake_jpeg(0xbb);
        let smask_jpeg = fake_jpeg(0xcc);

        // 2x2 RGB image with PNG Up predictor (filter byte = 2 per row):
        // Row 0: (10,20,30), (40,50,60)
        // Row 1 diff: (+5,+5,+5), (+10,+10,+10) => recon (15,25,35), (50,60,70)
        let raw_filtered = [2u8, 10, 20, 30, 40, 50, 60, 2, 5, 5, 5, 10, 10, 10];
        let flate_stream = zlib_compress(&raw_filtered);

        let mut pdf = Vec::new();
        pdf.extend_from_slice(b"%PDF-1.4\n");
        pdf.extend_from_slice(b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
        pdf.extend_from_slice(
            b"2 0 obj\n<< /Type /Pages /Count 2 /Kids [4 0 R 3 0 R] >>\nendobj\n",
        );
        pdf.extend_from_slice(
            b"3 0 obj\n<< /Type /Page /Parent 2 0 R /Resources << /XObject << /Im2 5 0 R >> >> >>\nendobj\n",
        );
        pdf.extend_from_slice(
            b"4 0 obj\n<< /Type /Page /Parent 2 0 R /Resources << /XObject << /Logo 8 0 R /Im1 6 0 R >> >> >>\nendobj\n",
        );
        pdf.extend_from_slice(
            format!(
                "5 0 obj\n<< /Type /XObject /Subtype /Image /Width 800 /Height 1200 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length {} >>\nstream\n",
                page_two_jpeg.len()
            )
            .as_bytes(),
        );
        pdf.extend_from_slice(&page_two_jpeg);
        pdf.extend_from_slice(b"\nendstream\nendobj\n");
        pdf.extend_from_slice(
            format!(
                "6 0 obj\n<< /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /DecodeParms << /Predictor 12 /Colors 3 /Columns 2 >> /SMask 7 0 R /Length {} >>\nstream\n",
                flate_stream.len()
            )
            .as_bytes(),
        );
        pdf.extend_from_slice(&flate_stream);
        pdf.extend_from_slice(b"\nendstream\nendobj\n");
        pdf.extend_from_slice(
            format!(
                "7 0 obj\n<< /Type /XObject /Subtype /Image /Width 800 /Height 1200 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /DCTDecode /Length {} >>\nstream\n",
                smask_jpeg.len()
            )
            .as_bytes(),
        );
        pdf.extend_from_slice(&smask_jpeg);
        pdf.extend_from_slice(b"\nendstream\nendobj\n");
        pdf.extend_from_slice(
            format!(
                "8 0 obj\n<< /Type /XObject /Subtype /Image /Width 32 /Height 32 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length {} >>\nstream\n",
                tiny_icon_jpeg.len()
            )
            .as_bytes(),
        );
        pdf.extend_from_slice(&tiny_icon_jpeg);
        pdf.extend_from_slice(b"\nendstream\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n");

        // Both 2x2 and 32x32 are <120x120 when an 800x1200 page exists, and SMask 7 is excluded.
        let only_big = extract_pdf_images(&pdf, 10.0).unwrap();
        assert_eq!(only_big.len(), 1);
        assert_eq!(only_big[0].content, DecodedPdfPage::Jpeg(page_two_jpeg));

        // Pure FlateDecode PDF (2x2 with PNG Up predictor) -> exact reconstructed RGBA.
        let mut flate_pdf = Vec::new();
        flate_pdf.extend_from_slice(
            b"%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n\
              2 0 obj\n<< /Type /Pages /Count 1 /Kids [3 0 R] >>\nendobj\n\
              3 0 obj\n<< /Type /Page /Parent 2 0 R /Resources << /XObject << /Im1 4 0 R >> >> >>\nendobj\n",
        );
        flate_pdf.extend_from_slice(
            format!(
                "4 0 obj\n<< /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /DecodeParms << /Predictor 12 /Colors 3 /Columns 2 >> /Length {} >>\nstream\n",
                flate_stream.len()
            )
            .as_bytes(),
        );
        flate_pdf.extend_from_slice(&flate_stream);
        flate_pdf.extend_from_slice(b"\nendstream\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n");

        let png_pages = extract_pdf_images(&flate_pdf, 10.0).unwrap();
        assert_eq!(png_pages.len(), 1);
        assert_eq!(png_pages[0].filename, "page-001.png");
        assert_eq!(
            png_pages[0].content,
            DecodedPdfPage::Rgba {
                width: 2,
                height: 2,
                data: vec![
                    10, 20, 30, 255, 40, 50, 60, 255, 15, 25, 35, 255, 50, 60, 70, 255
                ],
            }
        );
    }

    #[test]
    fn rejects_invalid_encrypted_empty_and_max_pages_overflow() {
        assert_eq!(
            extract_pdf_images(b"not a pdf", 10.0),
            Err(PdfImportError::NotPdf)
        );
        assert_eq!(
            extract_pdf_images(b"%PDF-1.4", 0.0),
            Err(PdfImportError::MaxPagesReached)
        );

        let encrypted = b"%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R /Encrypt 2 0 R >>\n%%EOF\n";
        assert_eq!(
            extract_pdf_images(encrypted, 10.0),
            Err(PdfImportError::Encrypted)
        );

        let empty = b"%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Count 0 /Kids [] >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n";
        assert_eq!(
            extract_pdf_images(empty, 10.0),
            Err(PdfImportError::NoImages)
        );

        let two_page = build_pdf_from_jpegs(&[
            PdfJpegPage {
                jpeg: &fake_jpeg(1),
                width: 400.0,
                height: 600.0,
            },
            PdfJpegPage {
                jpeg: &fake_jpeg(2),
                width: 400.0,
                height: 600.0,
            },
        ])
        .unwrap();
        assert_eq!(
            extract_pdf_images(&two_page, 1.0),
            Err(PdfImportError::TooManyPages {
                count: 2,
                max_pages: 1.0,
            })
        );
    }

    #[test]
    fn handles_corrupt_truncated_and_unknown_filter_pdfs() {
        // 1. Truncated dict (`<<` never closed)
        let unclosed_dict = b"%PDF-1.4\n1 0 obj\n<< /Type /XObject /Subtype /Image /Width 400";
        assert_eq!(
            extract_pdf_images(unclosed_dict, 10.0),
            Err(PdfImportError::NoImages)
        );

        // 2. Truncated stream (missing endstream)
        let truncated_stream = b"%PDF-1.4\n1 0 obj\n<< /Type /XObject /Subtype /Image /Width 400 /Height 600 /Filter /DCTDecode /Length 9999 >>\nstream\n\xff\xd8\xff\xe0";
        assert_eq!(
            extract_pdf_images(truncated_stream, 10.0),
            Err(PdfImportError::NoImages)
        );

        // 3. Truncated xref/trailer still recovers complete preceding image objects
        let mut no_trailer = build_pdf_from_jpegs(&[PdfJpegPage {
            jpeg: &fake_jpeg(0x55),
            width: 300.0,
            height: 400.0,
        }])
        .unwrap();
        let xref_pos = find_subslice(&no_trailer, b"xref\n", 0).unwrap();
        no_trailer.truncate(xref_pos + 3);
        let recovered = extract_pdf_images(&no_trailer, 10.0).unwrap();
        assert_eq!(recovered.len(), 1);
        assert_eq!(recovered[0].content, DecodedPdfPage::Jpeg(fake_jpeg(0x55)));

        // 4. Unknown / unsupported filters only -> NoImages
        let unknown_filter = b"%PDF-1.4\n1 0 obj\n<< /Type /XObject /Subtype /Image /Width 500 /Height 700 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /JPXDecode /Length 4 >>\nstream\n1234\nendstream\nendobj\n%%EOF\n";
        assert_eq!(
            extract_pdf_images(unknown_filter, 10.0),
            Err(PdfImportError::NoImages)
        );

        // 5. Corrupt FlateDecode stream -> InflateFailed
        let corrupt_flate = b"%PDF-1.4\n1 0 obj\n<< /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length 5 >>\nstream\n\x78\x9c\xff\xff\xff\nendstream\nendobj\n%%EOF\n";
        assert_eq!(
            extract_pdf_images(corrupt_flate, 10.0),
            Err(PdfImportError::InflateFailed)
        );
        // Trailing junk after an accidental 2-byte empty raw-deflate block is rejected
        assert_eq!(
            inflate_bytes(&[0x03, 0x00, 0xde, 0xad]),
            Err(PdfImportError::InflateFailed)
        );

        // 6. Truncated FlateDecode stream (valid prefix missing Adler32) -> InflateFailed
        let valid_zlib = zlib_compress(&[10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120]);
        let truncated_zlib = &valid_zlib[..valid_zlib.len() - 2];
        let mut trunc_flate_pdf = Vec::new();
        trunc_flate_pdf.extend_from_slice(
            format!(
                "%PDF-1.4\n1 0 obj\n<< /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length {} >>\nstream\n",
                truncated_zlib.len()
            )
            .as_bytes(),
        );
        trunc_flate_pdf.extend_from_slice(truncated_zlib);
        trunc_flate_pdf.extend_from_slice(b"\nendstream\nendobj\n%%EOF\n");
        assert_eq!(
            extract_pdf_images(&trunc_flate_pdf, 10.0),
            Err(PdfImportError::InflateFailed)
        );

        // 7. Raw deflate fallback (no zlib header) works for FlateDecode + DCTDecode
        let raw_jpeg_flate = raw_deflate_compress(&fake_jpeg(0x77));
        let mut raw_pdf = Vec::new();
        raw_pdf.extend_from_slice(
            format!(
                "%PDF-1.4\n1 0 obj\n<< /Type /XObject /Subtype /Image /Width 400 /Height 600 /Filter [/FlateDecode /DCTDecode] /Length {} >>\nstream\n",
                raw_jpeg_flate.len()
            )
            .as_bytes(),
        );
        raw_pdf.extend_from_slice(&raw_jpeg_flate);
        raw_pdf.extend_from_slice(b"\nendstream\nendobj\n%%EOF\n");
        let pages = extract_pdf_images(&raw_pdf, 10.0).unwrap();
        assert_eq!(pages.len(), 1);
        assert_eq!(pages[0].content, DecodedPdfPage::Jpeg(fake_jpeg(0x77)));

        // 8. Truncated TIFF predictor=2 stream does not panic and is skipped safely
        let short_tiff = zlib_compress(&[10, 20, 30]); // needs 12 bytes for 2x2 RGB
        let mut tiff_pdf = Vec::new();
        tiff_pdf.extend_from_slice(
            format!(
                "%PDF-1.4\n1 0 obj\n<< /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /DecodeParms << /Predictor 2 >> /Length {} >>\nstream\n",
                short_tiff.len()
            )
            .as_bytes(),
        );
        tiff_pdf.extend_from_slice(&short_tiff);
        tiff_pdf.extend_from_slice(b"\nendstream\nendobj\n%%EOF\n");
        assert_eq!(
            extract_pdf_images(&tiff_pdf, 10.0),
            Err(PdfImportError::NoImages)
        );

        // 9. Cyclic /Pages tree terminates cleanly
        let cyclic = b"%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] >>\nendobj\n3 0 obj\n<< /Type /Pages /Kids [2 0 R] >>\nendobj\n%%EOF\n";
        assert_eq!(
            extract_pdf_images(cyclic, 10.0),
            Err(PdfImportError::NoImages)
        );
    }

    #[test]
    fn extract_direct_int_does_not_backtrack_multi_digit_indirect_refs() {
        assert_eq!(extract_direct_int(b"<< /Length 12 0 R >>", b"Length"), None);
        assert_eq!(extract_direct_int(b"<< /Width 120 0 R >>", b"Width"), None);
        assert_eq!(extract_direct_int(b"<< /Length 5 0 R >>", b"Length"), None);
        assert_eq!(
            extract_direct_int(b"<< /Length 12 0 R /Length 42 >>", b"Length"),
            Some(42)
        );
        assert_eq!(extract_direct_int(b"<< /Width 800 >>", b"Width"), Some(800));
    }

    #[test]
    fn all_predictors_and_color_spaces_decode_correctly() {
        // Test DeviceGray with TIFF predictor=2
        let gray_diff = [100u8, 10, 246, 50, 20, 236]; // 3x2: [100,110,100], [50,70,50]
        let out = unfilter_raster(&gray_diff, 3, 2, 1, 2);
        assert_eq!(out.as_ref(), &[100, 110, 100, 50, 70, 50]);
        let rgba = pixels_to_rgba(&out, 3, 2, 1).unwrap();
        assert_eq!(&rgba[..8], &[100, 100, 100, 255, 110, 110, 110, 255]);

        // Test DeviceCMYK -> RGBA rounding
        let cmyk = [0u8, 255, 128, 0, 10, 20, 30, 40];
        let rgba_cmyk = pixels_to_rgba(&cmyk, 2, 1, 4).unwrap();
        // Pixel 0: c=0,m=255,y=128,k=0 -> R=255, G=0, B=127, A=255
        // Pixel 1: (245*215)/255 = 206.568 -> 207; (235*215)/255 = 198.137 -> 198; (225*215)/255 = 189.706 -> 190
        assert_eq!(rgba_cmyk, vec![255, 0, 127, 255, 207, 198, 190, 255]);

        // Test PNG filters 0 (None), 1 (Sub), 2 (Up), 3 (Average), 4 (Paeth) on 2x5 Gray
        let raw = [
            0u8, 10, 20, // row 0: [10, 20]
            1, 5, 7, // row 1: [5, 12]
            2, 3, 4, // row 2: [8, 16]
            3, 1, 2, // row 3: [1 + (0+8)/2 = 5, 2 + (5+16)/2 = 12]
            4, 2, 3, // row 4: paeth(0,5,0)=5 -> 7; paeth(7,12,5)=12 -> 15
        ];
        let recon = unfilter_raster(&raw, 2, 5, 1, 15);
        assert_eq!(recon.as_ref(), &[10, 20, 5, 12, 8, 16, 5, 12, 7, 15]);
    }

    #[test]
    fn form_xobject_recursion_respects_depth_limit_and_trim_jpeg_boundaries() {
        // Trim JPEG: SOI at index 63 succeeds, at index 64 fails.
        let mut ok_soi = vec![0u8; 63];
        ok_soi.extend_from_slice(&[0xff, 0xd8, 0x01, 0xff, 0xd9]);
        assert_eq!(
            trim_jpeg_stream(&ok_soi),
            Some(&[0xff, 0xd8, 0x01, 0xff, 0xd9][..])
        );

        let mut miss_soi = vec![0u8; 64];
        miss_soi.extend_from_slice(&[0xff, 0xd8, 0x01, 0xff, 0xd9]);
        assert_eq!(trim_jpeg_stream(&miss_soi), None);

        // Form XObject at depth 1 is included; nested Form XObject at depth 2 is excluded.
        let img1 = fake_jpeg(0x01);
        let img2 = fake_jpeg(0x02);
        let mut pdf = Vec::new();
        pdf.extend_from_slice(
            b"%PDF-1.4\n\
              1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n\
              2 0 obj\n<< /Type /Pages /Kids [3 0 R] >>\nendobj\n\
              3 0 obj\n<< /Type /Page /Resources << /XObject << /Fm1 4 0 R >> >> >>\nendobj\n\
              4 0 obj\n<< /Type /XObject /Subtype /Form /Resources << /XObject << /Im1 6 0 R /Fm2 5 0 R >> >> >>\nstream\nQ\nendstream\nendobj\n\
              5 0 obj\n<< /Type /XObject /Subtype /Form /Resources << /XObject << /Im2 7 0 R >> >> >>\nstream\nQ\nendstream\nendobj\n",
        );
        pdf.extend_from_slice(
            format!(
                "6 0 obj\n<< /Type /XObject /Subtype /Image /Width 400 /Height 600 /Filter /DCTDecode /Length {} >>\nstream\n",
                img1.len()
            )
            .as_bytes(),
        );
        pdf.extend_from_slice(&img1);
        pdf.extend_from_slice(b"\nendstream\nendobj\n");
        pdf.extend_from_slice(
            format!(
                "7 0 obj\n<< /Type /XObject /Subtype /Image /Width 400 /Height 600 /Filter /DCTDecode /Length {} >>\nstream\n",
                img2.len()
            )
            .as_bytes(),
        );
        pdf.extend_from_slice(&img2);
        pdf.extend_from_slice(b"\nendstream\nendobj\n%%EOF\n");

        let extracted = extract_pdf_images(&pdf, 10.0).unwrap();
        assert_eq!(extracted.len(), 1);
        assert_eq!(extracted[0].content, DecodedPdfPage::Jpeg(img1));
    }

    /// A PDF of `(dictionary or value, stream)` objects, numbered from 1.
    fn pdf_of(objects: &[(&str, Option<&[u8]>)]) -> Vec<u8> {
        let mut pdf = b"%PDF-1.7\n".to_vec();
        for (index, (body, stream)) in objects.iter().enumerate() {
            pdf.extend_from_slice(format!("{} 0 obj\n{body}", index + 1).as_bytes());
            if let Some(stream) = stream {
                pdf.extend_from_slice(b"\nstream\n");
                pdf.extend_from_slice(stream);
                pdf.extend_from_slice(b"\nendstream");
            }
            pdf.extend_from_slice(b"\nendobj\n");
        }
        pdf.extend_from_slice(b"trailer\n<< /Root 1 0 R >>\n%%EOF\n");
        pdf
    }

    #[test]
    fn icc_based_images_are_read_by_their_number_of_components() {
        let decode = |color_space: &str, components: u8, samples: &[u8]| {
            let image = format!(
                "<</Subtype/Image/Width 2/Height 1/BitsPerComponent 8/ColorSpace {color_space}/Filter/FlateDecode>>"
            );
            let profile = format!("<</N {components}/Alternate/DeviceRGB>>");
            let pdf = pdf_of(&[
                (&image, Some(&zlib_compress(samples))),
                ("[/ICCBased 3 0 R]", None),
                (&profile, Some(b"profile")),
            ]);
            PdfArchive::open(pdf, 10.0)
                .unwrap()
                .decode_candidate(0)
                .unwrap()
        };
        let rgba = |data: Vec<u8>| {
            Some(DecodedPdfPage::Rgba {
                width: 2,
                height: 1,
                data,
            })
        };

        let rgb = rgba(vec![1, 2, 3, 255, 4, 5, 6, 255]);
        assert_eq!(decode("2 0 R", 3, &[1, 2, 3, 4, 5, 6]), rgb);
        assert_eq!(decode("[/ICCBased 3 0 R]", 3, &[1, 2, 3, 4, 5, 6]), rgb);
        assert_eq!(decode("[ /ICCBased 3 0 R ]", 3, &[1, 2, 3, 4, 5, 6]), rgb);
        assert_eq!(
            decode("2 0 R", 1, &[7, 9]),
            rgba(vec![7, 7, 7, 255, 9, 9, 9, 255])
        );
        assert_eq!(
            decode("2 0 R", 4, &[0, 0, 0, 0, 0, 0, 0, 255]),
            rgba(vec![255, 255, 255, 255, 0, 0, 0, 255])
        );

        // Palette indexes are not samples of the profile, and no profile has two components.
        let palette = "[/Indexed [/ICCBased 3 0 R] 1 <000000FFFFFF>]";
        assert_eq!(decode(palette, 3, &[0, 1, 0, 1, 0, 1]), None);
        assert_eq!(decode("2 0 R", 2, &[0; 8]), None);
    }

    #[test]
    fn pages_left_out_of_an_import_are_listed() {
        let jpeg = fake_jpeg(1);
        let bits = zlib_compress(&[0; 4]);
        let pages = "<</Type/Pages/Kids[3 0 R 4 0 R 5 0 R 6 0 R]>>";
        let jpeg_image = "<</Subtype/Image/Width 8/Height 4/Filter/DCTDecode>>";
        let one_bit = "<</Subtype/Image/Width 8/Height 4/BitsPerComponent 1/ColorSpace/DeviceGray/Filter/FlateDecode>>";
        let unread = |page_resources: [&str; 4]| {
            let page = page_resources.map(|resources| format!("<</Type/Page{resources}>>"));
            let archive = PdfArchive::open(
                pdf_of(&[
                    ("<</Type/Catalog/Pages 2 0 R>>", None),
                    (pages, None),
                    (&page[0], None),
                    (&page[1], None),
                    (&page[2], None),
                    (&page[3], None),
                    (jpeg_image, Some(&jpeg)),
                    (one_bit, Some(&bits)),
                ]),
                10.0,
            )
            .unwrap();
            let skipped: Vec<usize> = (0..archive.candidate_count())
                .filter(|&index| archive.decode_candidate(index).unwrap().is_none())
                .collect();
            assert_eq!(skipped.len(), 1);
            archive.unread_pages(&skipped)
        };

        // Page 2 has an unsupported picture, page 3 only text; page 4 shows the picture of page 1.
        let first = "/Resources<</XObject<</A 7 0 R>>>>";
        assert_eq!(
            unread([first, "/Resources<</XObject<</A 8 0 R>>>>", "", first]),
            UnreadPdfPages {
                pages: vec![2, 3],
                other_images: 0,
            }
        );
        // With every picture listed on every page, or no pictures found through the pages,
        // the page of the unsupported one is not known.
        let all = "/Resources<</XObject<</A 7 0 R/B 8 0 R>>>>";
        for resources in [all, ""] {
            assert_eq!(
                unread([resources; 4]),
                UnreadPdfPages {
                    pages: vec![],
                    other_images: 1,
                }
            );
        }
    }

    #[test]
    fn an_image_is_kept_once_per_page_however_often_it_is_listed() {
        let jpeg = fake_jpeg(1);
        let many = |id: u64| {
            (0..50)
                .map(|n| format!("/X{n} {id} 0 R"))
                .collect::<String>()
        };
        let page = format!("<</Type/Page/Resources<</XObject<<{}>>>>>>", many(4));
        let form = format!("<</Subtype/Form/Resources<</XObject<<{}>>>>>>", many(5));
        let pdf = pdf_of(&[
            ("<</Type/Catalog/Pages 2 0 R>>", None),
            ("<</Type/Pages/Kids[3 0 R 6 0 R]>>", None),
            (&page, None),
            (&form, Some(b"q Q")),
            (
                "<</Subtype/Image/Width 8/Height 4/Filter/DCTDecode>>",
                Some(&jpeg),
            ),
            (&page, None),
        ]);
        let parsed = parse_pdf_objects(&pdf);
        let found = collect_page_images(&pdf, &parsed.objects, &parsed.order);
        assert_eq!(found.ordered, [5]);
        assert_eq!(found.pages, [[5], [5]]);
    }

    #[test]
    fn no_page_is_named_when_part_of_the_page_tree_is_missing() {
        let jpeg = fake_jpeg(1);
        let bits = zlib_compress(&[0; 4]);
        // Page 1 (object 9) is not in the file.
        let archive = PdfArchive::open(
            pdf_of(&[
                ("<</Type/Catalog/Pages 2 0 R>>", None),
                ("<</Type/Pages/Kids[9 0 R 3 0 R 4 0 R]>>", None),
                ("<</Type/Page/Resources<</XObject<</A 5 0 R>>>>>>", None),
                ("<</Type/Page/Resources<</XObject<</A 6 0 R>>>>>>", None),
                ("<</Subtype/Image/Width 8/Height 4/BitsPerComponent 1/ColorSpace/DeviceGray/Filter/FlateDecode>>", Some(&bits)),
                ("<</Subtype/Image/Width 8/Height 4/Filter/DCTDecode>>", Some(&jpeg)),
            ]),
            10.0,
        )
        .unwrap();
        assert_eq!(archive.decode_candidate(0).unwrap(), None);
        assert_eq!(
            archive.unread_pages(&[0]),
            UnreadPdfPages {
                pages: vec![],
                other_images: 1,
            }
        );
    }

    /// The dictionary and the text of an object stream with these objects.
    fn object_stream(filter: &str, objects: &[(u64, &str)]) -> (String, Vec<u8>) {
        let (mut header, mut bodies) = (String::new(), String::new());
        for (id, body) in objects {
            header += &format!("{id} {} ", bodies.len());
            bodies += &format!("{body} ");
        }
        let dict = format!("<</Type/ObjStm/First {}{filter}>>", header.len());
        (dict, (header + &bodies).into_bytes())
    }

    /// The first sample, or the tag of the JPEG, of each picture in the order they are read,
    /// and whether that is the order of the pages.
    fn picture_order(pdf: Vec<u8>) -> (Vec<u8>, bool) {
        let archive = PdfArchive::open(pdf, 10.0).unwrap();
        let tags = (0..archive.candidate_count())
            .map(|index| match archive.decode_candidate(index).unwrap() {
                Some(DecodedPdfPage::Jpeg(jpeg)) => jpeg[6],
                Some(DecodedPdfPage::Rgba { data, .. }) => data[0],
                None => 0,
            })
            .collect();
        (tags, archive.page_order_known())
    }

    #[test]
    fn pages_come_in_order_when_their_list_is_in_an_object_stream() {
        // The file holds the picture of page 2 first. That of page 1 has its colour space, an
        // array, in the object stream.
        let (dict, text) = object_stream(
            "/Filter/FlateDecode",
            &[
                (10, "<</Type/Catalog/Pages 11 0 R>>"),
                (11, "<</Type/Pages/Kids[13 0 R 12 0 R]>>"),
                (12, "<</Type/Page/Resources<</XObject<</A 1 0 R>>>>>>"),
                (13, "<</Type/Page/Resources<</XObject<</A 2 0 R>>>>>>"),
                (14, "[/ICCBased 3 0 R]"),
            ],
        );
        let order = |updated: &str, stream: &[u8]| {
            picture_order(pdf_of(&[
                ("<</Subtype/Image/Filter/DCTDecode>>", Some(&fake_jpeg(1))),
                (
                    "<</Subtype/Image/Width 1/Height 1/ColorSpace 14 0 R/Filter/FlateDecode>>",
                    Some(&zlib_compress(&[2, 2, 2])),
                ),
                ("<</N 3>>", Some(b"profile")),
                (&dict, Some(&zlib_compress(&text))),
                (updated, Some(stream)),
            ]))
        };
        let flate = "<</Type/ObjStm/First 5/Filter/FlateDecode>>";
        // Without a `/Length`, the last byte of this stream is taken for a line break.
        let ends_in_cr = zlib_compress(b"20 0 :");
        assert!(ends_in_cr.ends_with(b"\r"));
        assert_eq!(order(flate, &ends_in_cr), (vec![2, 1], true));

        // A stream that cannot be read may have a newer page list, so the other is not used either.
        let too_long = format!("20 0 null{}", " ".repeat(MAX_OBJECT_STREAM_BYTES));
        for (updated, stream) in [
            (flate, &b"20 0 null"[..]),
            ("<</Type/ObjStm/First 5>>", too_long.as_bytes()),
            ("<</Type/ObjStm/First 5/Filter/LZWDecode>>", b"20 0 null"),
            ("<</Type/ObjStm/First 50>>", b"20 0 null"),
            ("<</Type/ObjStm/First 5>>", b"20 9 null"),
        ] {
            assert_eq!(order(updated, stream), (vec![1, 0], false), "{updated}");
        }

        // One picture has no order that could be wrong.
        let single = pdf_of(&[("<</Subtype/Image/Filter/DCTDecode>>", Some(&fake_jpeg(1)))]);
        assert_eq!(picture_order(single), (vec![1], true));
    }

    #[test]
    fn the_last_version_of_an_object_counts_in_and_out_of_object_streams() {
        let (forward, backward) = (
            "<</Type/Pages/Kids[3 0 R 4 0 R]>>",
            "<</Type/Pages/Kids[4 0 R 3 0 R]>>",
        );
        let (old_dict, old) = object_stream("", &[(7, forward)]);
        let (new_dict, new) = object_stream("", &[(7, backward)]);
        let old = (old_dict.as_str(), Some(old.as_slice()));
        let new = (new_dict.as_str(), Some(new.as_slice()));
        let order = |page_lists: &[(&str, Option<&[u8]>)]| {
            let (first, second) = (fake_jpeg(1), fake_jpeg(2));
            let image = "<</Subtype/Image/Filter/DCTDecode>>";
            let mut objects: Vec<(&str, Option<&[u8]>)> = vec![
                (image, Some(&first)),
                (image, Some(&second)),
                ("<</Type/Page/Resources<</XObject<</A 1 0 R>>>>>>", None),
                ("<</Type/Page/Resources<</XObject<</A 2 0 R>>>>>>", None),
                ("<</Type/Catalog/Pages 7 0 R>>", None),
            ];
            objects.extend_from_slice(page_lists);
            picture_order(pdf_of(&objects))
        };
        // Object 7 is the page list. The second of these is a plain one.
        let plain = (forward, None);
        assert_eq!(order(&[new, plain]), (vec![1, 2], true));
        // With this many streams, one read out of turn is seen.
        let mut versions = vec![old; 30];
        versions[1] = plain;
        versions.push(new);
        assert_eq!(order(&versions), (vec![2, 1], true));
    }
}
