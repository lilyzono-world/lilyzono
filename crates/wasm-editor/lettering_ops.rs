//! JSON dispatch for lettering and project ops (`70..=99`) via `page_json`.

pub fn dispatch(_op: u32, _value: &serde_json::Value) -> Option<serde_json::Value> {
    None
}
