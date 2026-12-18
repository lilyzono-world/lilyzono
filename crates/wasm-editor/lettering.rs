use serde_json::Value;

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "canvas")]
unsafe extern "C" {
    fn measure(ptr: *const u8, len: usize, size: u32, region: usize) -> f64;
}

#[cfg(target_arch = "wasm32")]
pub(crate) fn advance(text: &str, size: u32, region: usize) -> f64 {
    unsafe { measure(text.as_ptr(), text.len(), size, region) }
}

#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn advance(text: &str, size: u32, _region: usize) -> f64 {
    text.chars().count() as f64 * f64::from(size) * 0.5
}

pub fn layout(input: &Value) -> Option<Value> {
    lilyzono_pipeline::lettering::layout::layout(input, &advance)
}
