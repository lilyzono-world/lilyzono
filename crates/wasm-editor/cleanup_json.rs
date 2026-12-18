//! JSON dispatch for cleanup and quality ops (`40..=69`) via `page_json`.

pub fn dispatch(_op: u32, _value: &serde_json::Value) -> Option<serde_json::Value> {
    None
}
