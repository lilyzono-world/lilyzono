use lilyzono_pipeline::lettering::pdf::{PdfJpegPage, build_pdf_from_jpegs};
use std::cell::RefCell;

#[derive(Default)]
struct PdfState {
    input: Vec<u8>,
    pages: Vec<(Vec<u8>, f64, f64)>,
    output: Vec<u8>,
}

thread_local! { static PDF: RefCell<PdfState> = RefCell::default(); }

#[unsafe(no_mangle)]
pub extern "C" fn pdf_reset() {
    PDF.with_borrow_mut(|state| *state = PdfState::default());
}

#[unsafe(no_mangle)]
pub extern "C" fn pdf_input(length: usize) -> *mut u8 {
    PDF.with_borrow_mut(|state| {
        state.input.resize(length, 0);
        state.input.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn pdf_add_page(width: f64, height: f64) -> bool {
    PDF.with_borrow_mut(|state| {
        if state.input.is_empty() {
            return false;
        }
        let bytes = std::mem::take(&mut state.input);
        state.pages.push((bytes, width, height));
        true
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn pdf_finish() -> usize {
    PDF.with_borrow_mut(|state| {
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
            Err(_) => 0,
        }
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn pdf_output() -> *const u8 {
    PDF.with_borrow(|state| state.output.as_ptr())
}
