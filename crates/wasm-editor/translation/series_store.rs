pub fn page_json(operation: u32, buffer: &mut Vec<u8>) -> usize {
    let Some(out) = lilyzono_translation::series_store::dispatch_raw(operation, buffer) else {
        return 0;
    };
    *buffer = out;
    buffer.len()
}
