use lilyzono_pipeline::ocr::native::{
    NativeAssignOutput, NativeBox, RegionBox, SourceLang, assign_multilang_native_text,
};
use std::cell::RefCell;

thread_local! {
    static F64_IN: RefCell<Vec<f64>> = const { RefCell::new(Vec::new()) };
    static LENS: RefCell<Vec<u32>> = const { RefCell::new(Vec::new()) };
    static U16_BUF: RefCell<Vec<u16>> = const { RefCell::new(Vec::new()) };
}

#[unsafe(no_mangle)]
pub extern "C" fn native_ocr_f64_input(len: usize) -> *mut f64 {
    F64_IN.with_borrow_mut(|buf| {
        buf.resize(len, 0.0);
        buf.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn native_ocr_lens_input(len: usize) -> *mut u32 {
    LENS.with_borrow_mut(|buf| {
        buf.resize(len, 0);
        buf.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn native_ocr_u16_input(len: usize) -> *mut u16 {
    U16_BUF.with_borrow_mut(|buf| {
        buf.resize(len, 0);
        buf.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn native_ocr_assign(
    n_detected: usize,
    n_regions: usize,
    rtl: u32,
    lang: u32,
) -> usize {
    let Some(source_lang) = SourceLang::from_code(lang) else {
        return usize::MAX;
    };
    F64_IN.with_borrow(|coords| {
        LENS.with_borrow_mut(|lens| {
            U16_BUF.with_borrow_mut(|u16s| {
                let Some(expected_coords) = n_detected
                    .checked_add(n_regions)
                    .and_then(|total| total.checked_mul(4))
                else {
                    return usize::MAX;
                };
                if coords.len() != expected_coords || lens.len() != n_detected {
                    return usize::MAX;
                }
                let mut offset = 0usize;
                let mut detected = Vec::with_capacity(n_detected);
                for (i, &len_u32) in lens.iter().enumerate() {
                    let text_len = len_u32 as usize;
                    let Some(end) = offset.checked_add(text_len) else {
                        return usize::MAX;
                    };
                    let Some(text) = u16s.get(offset..end) else {
                        return usize::MAX;
                    };
                    let base = i * 4;
                    detected.push(NativeBox {
                        text,
                        left: coords[base],
                        top: coords[base + 1],
                        right: coords[base + 2],
                        bottom: coords[base + 3],
                    });
                    offset = end;
                }
                if offset != u16s.len() {
                    return usize::MAX;
                }

                let reg_base = n_detected * 4;
                let mut regions = Vec::with_capacity(n_regions);
                for i in 0..n_regions {
                    let base = reg_base + i * 4;
                    regions.push(RegionBox {
                        left: coords[base],
                        top: coords[base + 1],
                        right: coords[base + 2],
                        bottom: coords[base + 3],
                    });
                }

                let output =
                    assign_multilang_native_text(&detected, &regions, rtl != 0, source_lang);
                lens.clear();
                let mut out_u16 = Vec::new();
                match output {
                    NativeAssignOutput::Native(items) => {
                        let count = items.len();
                        for (idx, text) in items {
                            lens.push(idx as u32);
                            lens.push(text.len() as u32);
                            out_u16.extend_from_slice(&text);
                        }
                        *u16s = out_u16;
                        count
                    }
                    NativeAssignOutput::Texts(texts) => {
                        let count = texts.len();
                        for text in texts {
                            lens.push(text.len() as u32);
                            out_u16.extend_from_slice(&text);
                        }
                        *u16s = out_u16;
                        count
                    }
                }
            })
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn native_ocr_lens_output() -> *const u32 {
    LENS.with_borrow(|buf| buf.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn native_ocr_u16_output() -> *const u16 {
    U16_BUF.with_borrow(|buf| buf.as_ptr())
}
