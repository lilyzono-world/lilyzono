use lilyzono_pipeline::pdf::{
    DecodedPdfPage, PdfArchive, PdfImportError, PdfJpegPage, UnreadPdfPages, build_pdf_from_jpegs,
};
use std::cell::RefCell;

// ---------------------------------------------------------------------------
// PDF export (JPEG pages -> PDF 1.4 binary)
// ---------------------------------------------------------------------------

#[derive(Default)]
struct PdfExportState {
    input: Vec<u8>,
    pages: Vec<(Vec<u8>, f64, f64)>,
    output: Vec<u8>,
}

// ---------------------------------------------------------------------------
// PDF import (PDF binary -> ordered JPEG / RGBA page images)
// ---------------------------------------------------------------------------

#[derive(Default)]
struct PdfImportState {
    input: Vec<u8>,
    archive: Option<PdfArchive>,
    candidate_count: usize,
    pad_width: usize,
    width: u32,
    height: u32,
    output: Vec<u8>,
    skipped: Vec<usize>,
    unread: UnreadPdfPages,
}

thread_local! {
    static PDF_EXPORT: RefCell<PdfExportState> = RefCell::default();
    static PDF_IMPORT: RefCell<PdfImportState> = RefCell::default();
}

#[unsafe(no_mangle)]
pub extern "C" fn pdf_reset() {
    PDF_EXPORT.with_borrow_mut(|state| *state = PdfExportState::default());
}

#[unsafe(no_mangle)]
pub extern "C" fn pdf_input(length: usize) -> *mut u8 {
    PDF_EXPORT.with_borrow_mut(|state| {
        state.input.resize(length, 0);
        state.input.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn pdf_add_page(width: f64, height: f64) -> bool {
    PDF_EXPORT.with_borrow_mut(|state| {
        if !width.is_finite() || !height.is_finite() {
            state.input.clear();
            return false;
        }
        let bytes = std::mem::take(&mut state.input);
        state.pages.push((bytes, width, height));
        true
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn pdf_finish() -> usize {
    PDF_EXPORT.with_borrow_mut(|state| {
        let refs: Vec<PdfJpegPage<'_>> = state
            .pages
            .iter()
            .map(|(jpeg, width, height)| PdfJpegPage {
                jpeg,
                width: *width,
                height: *height,
            })
            .collect();
        match build_pdf_from_jpegs(&refs) {
            Ok(bytes) => {
                state.pages.clear();
                state.output = bytes;
                state.output.len()
            }
            Err(_) => {
                state.output.clear();
                0
            }
        }
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn pdf_output() -> *const u8 {
    PDF_EXPORT.with_borrow(|state| state.output.as_ptr())
}

const PDF_READ_OK: i32 = 0;
const PDF_READ_ERR_TOO_LARGE: i32 = 1;
const PDF_READ_ERR_MAX_PAGES_ZERO: i32 = 2;
const PDF_READ_ERR_NOT_PDF: i32 = 3;
const PDF_READ_ERR_ENCRYPTED: i32 = 4;
const PDF_READ_ERR_NO_IMAGES: i32 = 5;
const PDF_READ_ERR_TOO_MANY_PAGES: i32 = 6;
const PDF_READ_ERR_INFLATE_FAILED: i32 = 7;

const PDF_PAGE_ERR_INFLATE: i32 = -1;
const PDF_PAGE_SKIPPED: i32 = 0;
const PDF_PAGE_JPEG: i32 = 1;
const PDF_PAGE_RGBA: i32 = 2;

#[unsafe(no_mangle)]
pub extern "C" fn pdf_read_reset() {
    PDF_IMPORT.with_borrow_mut(|state| *state = PdfImportState::default());
}

#[unsafe(no_mangle)]
pub extern "C" fn pdf_read_input(length: usize) -> *mut u8 {
    PDF_IMPORT.with_borrow_mut(|state| {
        // Room for the text of object streams, which `PdfArchive::open` adds: without it, a
        // few kilobytes of text would move the file and take its size in memory again.
        state.input.reserve_exact(length + (1 << 20));
        state.input.resize(length, 0);
        state.input.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn pdf_read_open(max_pages: f64) -> i32 {
    PDF_IMPORT.with_borrow_mut(|state| {
        state.archive = None;
        state.candidate_count = 0;
        state.pad_width = 0;
        state.width = 0;
        state.height = 0;
        state.output.clear();
        state.skipped.clear();
        state.unread = UnreadPdfPages::default();
        let bytes = std::mem::take(&mut state.input);
        match PdfArchive::open(bytes, max_pages) {
            Ok(archive) => {
                state.candidate_count = archive.candidate_count();
                state.pad_width = archive.pad_width();
                state.archive = Some(archive);
                PDF_READ_OK
            }
            Err(PdfImportError::TooLarge) => PDF_READ_ERR_TOO_LARGE,
            Err(PdfImportError::MaxPagesReached) => PDF_READ_ERR_MAX_PAGES_ZERO,
            Err(PdfImportError::NotPdf) => PDF_READ_ERR_NOT_PDF,
            Err(PdfImportError::Encrypted) => PDF_READ_ERR_ENCRYPTED,
            Err(PdfImportError::NoImages) => PDF_READ_ERR_NO_IMAGES,
            Err(PdfImportError::TooManyPages { count, .. }) => {
                state.candidate_count = count;
                PDF_READ_ERR_TOO_MANY_PAGES
            }
            Err(PdfImportError::InflateFailed) => PDF_READ_ERR_INFLATE_FAILED,
        }
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn pdf_read_candidate_count() -> usize {
    PDF_IMPORT.with_borrow(|state| state.candidate_count)
}

/// False when the pages of the PDF could not be found, so that its pictures come in the
/// order in which the file holds them.
#[unsafe(no_mangle)]
pub extern "C" fn pdf_read_page_order_known() -> bool {
    PDF_IMPORT.with_borrow(|state| {
        state
            .archive
            .as_ref()
            .is_none_or(PdfArchive::page_order_known)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn pdf_read_pad_width() -> usize {
    PDF_IMPORT.with_borrow(|state| state.pad_width)
}

#[unsafe(no_mangle)]
pub extern "C" fn pdf_read_decode_candidate(index: usize) -> i32 {
    PDF_IMPORT.with_borrow_mut(|state| {
        state.output.clear();
        state.width = 0;
        state.height = 0;
        let Some(archive) = &state.archive else {
            return PDF_PAGE_SKIPPED;
        };
        match archive.decode_candidate(index) {
            Ok(Some(DecodedPdfPage::Jpeg(bytes))) => {
                state.output = bytes;
                PDF_PAGE_JPEG
            }
            Ok(Some(DecodedPdfPage::Rgba {
                width,
                height,
                data,
            })) => {
                state.width = width;
                state.height = height;
                state.output = data;
                PDF_PAGE_RGBA
            }
            Err(PdfImportError::InflateFailed) => PDF_PAGE_ERR_INFLATE,
            Ok(None) | Err(_) => {
                state.skipped.push(index);
                PDF_PAGE_SKIPPED
            }
        }
    })
}

/// Call after decoding every candidate. Returns how many page numbers
/// `pdf_read_unread_page` has.
#[unsafe(no_mangle)]
pub extern "C" fn pdf_read_unread_pages() -> usize {
    PDF_IMPORT.with_borrow_mut(|state| {
        state.unread = match &state.archive {
            Some(archive) => archive.unread_pages(&state.skipped),
            None => UnreadPdfPages::default(),
        };
        state.unread.pages.len()
    })
}

/// A page number in the PDF, from 1; 0 past the end of the list.
#[unsafe(no_mangle)]
pub extern "C" fn pdf_read_unread_page(index: usize) -> usize {
    PDF_IMPORT.with_borrow(|state| state.unread.pages.get(index).copied().unwrap_or(0))
}

#[unsafe(no_mangle)]
pub extern "C" fn pdf_read_unread_other_images() -> usize {
    PDF_IMPORT.with_borrow(|state| state.unread.other_images)
}

#[unsafe(no_mangle)]
pub extern "C" fn pdf_read_width() -> u32 {
    PDF_IMPORT.with_borrow(|state| state.width)
}

#[unsafe(no_mangle)]
pub extern "C" fn pdf_read_height() -> u32 {
    PDF_IMPORT.with_borrow(|state| state.height)
}

#[unsafe(no_mangle)]
pub extern "C" fn pdf_read_output_len() -> usize {
    PDF_IMPORT.with_borrow(|state| state.output.len())
}

#[unsafe(no_mangle)]
pub extern "C" fn pdf_read_output_ptr() -> *const u8 {
    PDF_IMPORT.with_borrow(|state| state.output.as_ptr())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wasm_boundary_exports_and_imports_pdf_round_trip() {
        let jpeg = [
            0xffu8, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9,
        ];
        pdf_reset();
        unsafe {
            let ptr = pdf_input(jpeg.len());
            std::ptr::copy_nonoverlapping(jpeg.as_ptr(), ptr, jpeg.len());
        }
        assert!(pdf_add_page(800.0, 1200.0));
        let pdf_len = pdf_finish();
        assert!(pdf_len > 0);
        let pdf_bytes = unsafe { std::slice::from_raw_parts(pdf_output(), pdf_len).to_vec() };
        pdf_reset();

        pdf_read_reset();
        unsafe {
            let ptr = pdf_read_input(pdf_bytes.len());
            std::ptr::copy_nonoverlapping(pdf_bytes.as_ptr(), ptr, pdf_bytes.len());
        }
        assert_eq!(pdf_read_open(10.0), PDF_READ_OK);
        assert_eq!(pdf_read_candidate_count(), 1);
        assert_eq!(pdf_read_pad_width(), 3);
        assert_eq!(pdf_read_decode_candidate(0), PDF_PAGE_JPEG);
        let out_len = pdf_read_output_len();
        let out = unsafe { std::slice::from_raw_parts(pdf_read_output_ptr(), out_len).to_vec() };
        assert_eq!(out, jpeg);
        pdf_read_reset();
    }
}
