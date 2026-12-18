use std::cell::RefCell;

thread_local! {
    static JSON: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

#[unsafe(no_mangle)]
pub extern "C" fn reader_abi_version() -> u32 {
    lilyzono_reader::ABI_VERSION
}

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
pub extern "C" fn reader_json(operation: u32) -> usize {
    JSON.with_borrow_mut(|buffer| {
        let result = serde_json::from_slice::<serde_json::Value>(buffer)
            .ok()
            .and_then(|value| {
                let _ = (operation, value);
                None::<serde_json::Value>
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn json_channel_handles_unknown_operation() {
        assert_eq!(reader_abi_version(), 1);
        let input = br#"{}"#;
        let ptr = prepare_json(input.len());
        unsafe {
            std::ptr::copy_nonoverlapping(input.as_ptr(), ptr, input.len());
        }
        assert_eq!(reader_json(u32::MAX), 0);
        assert!(!json_pointer().is_null());
    }
}
