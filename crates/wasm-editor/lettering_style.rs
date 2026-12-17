use serde_json::Value;

pub struct LetteringStyle<'a> {
    pub font: &'a str,
    pub size: Option<u32>,
    pub leading: f64,
    pub bold: bool,
    pub italic: bool,
    pub align: &'a str,
    pub fill: [u8; 3],
    pub stroke: Option<f64>,
    pub stroke_fill: [u8; 3],
}

impl<'a> LetteringStyle<'a> {
    pub fn new(value: &'a Value, font: &'a str) -> Self {
        Self {
            font: value["font"]
                .as_str()
                .map(str::trim)
                .filter(|name| !name.is_empty())
                .unwrap_or(font),
            size: value["size"]
                .as_u64()
                .filter(|&size| (5..=300).contains(&size))
                .map(|size| size as u32),
            leading: value["leading"].as_f64().unwrap_or(1.19).clamp(1.0, 2.5),
            bold: value["bold"].as_bool().unwrap_or(false),
            italic: value["italic"].as_bool().unwrap_or(false),
            align: match value["align"].as_str() {
                Some("left") => "left",
                Some("right") => "right",
                _ => "center",
            },
            fill: rgb(&value["fill"], [0; 3]),
            stroke: value["stroke"].as_f64().map(|value| value.clamp(0.0, 24.0)),
            stroke_fill: rgb(&value["strokeFill"], [255; 3]),
        }
    }
}

fn rgb(value: &Value, default: [u8; 3]) -> [u8; 3] {
    // Browser EntryStyle uses RGB tuples; imported Studio presets can use #rrggbb.
    if value.is_array() {
        return serde_json::from_value(value.clone()).unwrap_or(default);
    }
    let Some(hex) = value.as_str().and_then(|text| text.strip_prefix('#')) else {
        return default;
    };
    if hex.len() != 6 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return default;
    }
    std::array::from_fn(|i| u8::from_str_radix(&hex[2 * i..2 * i + 2], 16).unwrap_or_default())
}
