//! JSON dispatch for translation ops (`10..=39`) via `page_json`.

pub fn dispatch(op: u32, value: &serde_json::Value) -> Option<serde_json::Value> {
    lilyzono_translation::dispatch(op, value)
}
