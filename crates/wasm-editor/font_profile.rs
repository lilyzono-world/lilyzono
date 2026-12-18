use serde_json::Value;

pub fn definitions() -> Value {
    lilyzono_pipeline::lettering::font_profile::definitions()
}

pub fn apply(value: &Value, rgba: &[u8]) -> Option<Value> {
    lilyzono_pipeline::lettering::font_profile::apply(value, rgba)
}
