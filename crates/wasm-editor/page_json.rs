use std::cell::RefCell;

thread_local! { static JSON: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) }; }

#[unsafe(no_mangle)]
pub extern "C" fn prepare_json(len: usize) -> *mut u8 {
    JSON.with_borrow_mut(|buffer| {
        buffer.resize(len, 0);
        buffer.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn json_pointer() -> *const u8 {
    JSON.with_borrow(|buffer| buffer.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn page_json(operation: u32) -> usize {
    JSON.with_borrow_mut(|buffer| {
        let result = serde_json::from_slice(buffer)
            .ok()
            .and_then(|value| match operation {
                2 => super::lettering::layout(&value),
                6 => super::ocr::assign(&value),
                8 => super::imaging::with_rgba(|rgba| super::font_profile::apply(&value, rgba)),
                9 => Some(super::font_profile::definitions()),
                _ => None,
            });
        if let Some(value) = result {
            buffer.clear();
            serde_json::to_writer(&mut *buffer, &value).expect("write into vector");
            buffer.len()
        } else {
            0
        }
    })
}
