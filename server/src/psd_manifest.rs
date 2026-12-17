use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
struct Region {
    index: usize,
    text: String,
    scene_text: bool,
    spec: Spec,
}

#[derive(Deserialize)]
struct Spec {
    contents: String,
    font: Option<String>,
    size: f64,
    leading: f64,
    left: f64,
    width: f64,
    first_baseline: f64,
    ascent: f64,
    block_height: f64,
    justification: Option<String>,
    color: Option<String>,
    stroke_color: Option<String>,
    stroke: Option<f64>,
    #[serde(default)]
    faux_italic: bool,
    #[serde(default)]
    redraw: bool,
}

fn color(hex: Option<&str>) -> Value {
    let text = hex.unwrap_or("").trim_start_matches('#');
    let rgb = if text.len() == 6 && text.bytes().all(|b| b.is_ascii_hexdigit()) {
        u32::from_str_radix(text, 16).unwrap_or(0)
    } else {
        0
    };
    json!({"r": rgb >> 16, "g": (rgb >> 8) & 255, "b": rgb & 255})
}

fn tenth(value: f64) -> f64 {
    // Decimal formatting rounds the original float directly, including ties.
    format!("{value:.1}").parse().expect("formatted number")
}

fn layer(region: Region) -> Value {
    let s = region.spec;
    let id = format!("R{:02}", region.index + 1);
    let title: String = region
        .text
        .trim()
        .replace('\n', " ")
        .chars()
        .take(28)
        .collect();
    let align = match s.justification.as_deref() {
        Some("LEFT") => "left",
        Some("RIGHT") => "right",
        Some("LEFTJUSTIFIED") => "justifyLeft",
        Some("CENTERJUSTIFIED") => "justifyCenter",
        Some("RIGHTJUSTIFIED") => "justifyRight",
        Some("FULLYJUSTIFIED") => "justifyAll",
        _ => "center",
    };
    let mut result = json!({
        "id":id,"name":format!("{id} · {title}"), "text":s.contents.replace('\r',"\n"),
        "font":s.font.as_deref().filter(|f| !f.is_empty()).unwrap_or("ArialMT"),
        "faux_italic":s.faux_italic,"font_size":tenth(s.size).max(8.0),"leading":tenth(s.leading).max(10.0),
        "left":tenth(s.left.max(0.0)), "top":tenth((s.first_baseline-s.ascent).max(0.0)),
        "width":tenth(s.width.max(24.0)), "height":tenth((s.block_height+s.size*0.5).max(24.0)),
        "justification":align, "color":color(s.color.as_deref()), "visible":!s.redraw
    });
    if let Some(stroke) = s.stroke.filter(|v| region.scene_text && *v != 0.0) {
        result["stroke"] = json!(stroke);
        result["stroke_color"] = color(s.stroke_color.as_deref());
    }
    result
}

pub fn format(data: &mut Value) -> Result<(), serde_json::Error> {
    let regions: Vec<Region> = serde_json::from_value(data["regions"].take())?;
    data.as_object_mut()
        .expect("manifest object")
        .remove("regions");
    data["layers"] = Value::Array(regions.into_iter().map(layer).collect());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_fastapi_layer_manifest() {
        let fixture: Value =
            serde_json::from_str(include_str!("../../tests/fixtures/psd-manifest.json")).unwrap();
        let mut actual = fixture["input"].clone();
        format(&mut actual).unwrap();
        // Compare numeric JSON values as numbers (24 and 24.0 are equivalent).
        fn equivalent(a: &Value, b: &Value) -> bool {
            match (a, b) {
                (Value::Number(x), Value::Number(y)) => x.as_f64() == y.as_f64(),
                (Value::Object(x), Value::Object(y)) => {
                    x.len() == y.len()
                        && x.iter()
                            .all(|(k, v)| y.get(k).is_some_and(|w| equivalent(v, w)))
                }
                (Value::Array(x), Value::Array(y)) => {
                    x.len() == y.len() && x.iter().zip(y).all(|(v, w)| equivalent(v, w))
                }
                _ => a == b,
            }
        }
        assert!(equivalent(&actual, &fixture["expected"]), "{actual}");
    }
}
