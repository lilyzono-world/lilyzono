use lilyzono_pipeline::font_names::{family_name_from_font, postscript_name};
use std::cell::RefCell;

thread_local! {
    static FONT_BYTES_IN: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static FILE_U16_IN: RefCell<Vec<u16>> = const { RefCell::new(Vec::new()) };
    static U16_OUT: RefCell<Vec<u16>> = const { RefCell::new(Vec::new()) };
}

#[unsafe(no_mangle)]
pub extern "C" fn font_names_u8_input(len: usize) -> *mut u8 {
    FONT_BYTES_IN.with_borrow_mut(|buf| {
        buf.resize(len, 0);
        buf.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn font_names_u16_input(len: usize) -> *mut u16 {
    FILE_U16_IN.with_borrow_mut(|buf| {
        buf.resize(len, 0);
        buf.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn font_names_u16_output() -> *const u16 {
    U16_OUT.with_borrow(|buf| buf.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn font_names(font_len: usize, file_units: usize) -> usize {
    FONT_BYTES_IN.with_borrow(|font| {
        FILE_U16_IN.with_borrow(|filename| {
            U16_OUT.with_borrow_mut(|out| {
                if font.len() != font_len || filename.len() != file_units {
                    return usize::MAX;
                }
                let ps = postscript_name(font);
                let fam = family_name_from_font(font, filename);
                let Ok(ps_len) = u16::try_from(ps.len()) else {
                    return usize::MAX;
                };
                out.clear();
                out.reserve(1 + ps.len() + fam.len());
                out.push(ps_len);
                out.extend_from_slice(&ps);
                out.extend_from_slice(&fam);
                out.len()
            })
        })
    })
}
