use lilyzono_psd::{Document, read::OpenDocument};
use serde_json::Value;
use std::cell::RefCell;

#[derive(Default)]
struct Export {
    document: Option<Document>,
    input: Vec<u8>,
    output: Vec<u8>,
}

thread_local! {
    static EXPORT: RefCell<Export> = RefCell::default();
    static IMPORT: RefCell<Import> = RefCell::default();
}

#[derive(Default)]
struct Import {
    document: Option<OpenDocument>,
    input: Vec<u8>,
    output: Vec<u8>,
}

#[unsafe(no_mangle)]
pub extern "C" fn psd_begin(width: u32, height: u32) -> bool {
    EXPORT.with_borrow_mut(|state| {
        *state = Export {
            document: Document::new(width, height).ok(),
            ..Default::default()
        };
        state.document.is_some()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn psd_prepare(length: usize) -> *mut u8 {
    EXPORT.with_borrow_mut(|state| {
        state.input.resize(length, 0);
        state.input.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn psd_operation(operation: u32, metadata_len: usize) -> bool {
    EXPORT.with_borrow_mut(|state| {
        let Some(document) = &mut state.document else {
            return false;
        };
        match operation {
            0 if metadata_len <= state.input.len() => {
                let (metadata, pixels) = state.input.split_at(metadata_len);
                serde_json::from_slice(metadata)
                    .is_ok_and(|layer| document.layer(layer, pixels.to_vec()).is_ok())
            }
            1 => serde_json::from_slice(&state.input).is_ok_and(|name| {
                document.begin_group(name);
                true
            }),
            2 => document.end_group().is_ok(),
            3 => {
                let document = state.document.take().unwrap();
                match document.finish(std::mem::take(&mut state.input)) {
                    Ok(output) => {
                        state.output = output;
                        true
                    }
                    Err(_) => false,
                }
            }
            4 => serde_json::from_slice::<Value>(&state.input).is_ok_and(|group| {
                let Some(name) = group["name"].as_str() else {
                    return false;
                };
                let Some(opacity) = group["opacity"]
                    .as_u64()
                    .and_then(|value| u8::try_from(value).ok())
                else {
                    return false;
                };
                document.group(
                    name.to_owned(),
                    group["visible"].as_bool().unwrap_or(true),
                    opacity,
                    group["blend"].as_str().unwrap_or_default(),
                );
                true
            }),
            _ => false,
        }
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn psd_output_len() -> usize {
    EXPORT.with_borrow(|state| state.output.len())
}

#[unsafe(no_mangle)]
pub extern "C" fn psd_output_ptr() -> *const u8 {
    EXPORT.with_borrow(|state| state.output.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn psd_clear() {
    EXPORT.with_borrow_mut(|state| *state = Export::default());
}

#[unsafe(no_mangle)]
pub extern "C" fn psd_read_input(length: usize) -> *mut u8 {
    IMPORT.with_borrow_mut(|state| {
        state.input.resize(length, 0);
        state.input.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn psd_read_open() -> bool {
    IMPORT.with_borrow_mut(|state| {
        let input = std::mem::take(&mut state.input);
        match OpenDocument::read(&input) {
            Ok(document) => {
                state.output = serde_json::to_vec(&document.info()).unwrap_or_default();
                state.document = Some(document);
                true
            }
            Err(error) => {
                state.output = error.to_string().into_bytes();
                false
            }
        }
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn psd_read_layer(index: i32, type_data: bool) -> bool {
    IMPORT.with_borrow_mut(|state| {
        let Some(document) = &state.document else {
            return false;
        };
        let index = usize::try_from(index).ok();
        if type_data {
            state.output = index
                .and_then(|index| document.type_data(index))
                .unwrap_or_default()
                .to_vec();
            return true;
        }
        let Ok(image) = document.pixels(index) else {
            return false;
        };
        state.output = image.data;
        true
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn psd_read_length() -> usize {
    IMPORT.with_borrow(|state| state.output.len())
}

#[unsafe(no_mangle)]
pub extern "C" fn psd_read_pointer() -> *const u8 {
    IMPORT.with_borrow(|state| state.output.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn psd_read_clear() {
    IMPORT.with_borrow_mut(|state| *state = Import::default());
}
