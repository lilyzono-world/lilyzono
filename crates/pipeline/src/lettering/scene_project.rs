//! Scene serialization manifest construction and strict import validation.

use serde_json::{Map, Value, json};
use std::collections::{HashMap, HashSet};

const SCENE_ERROR: &str = "Dữ liệu khối ảnh trong dự án không hợp lệ.";

fn scene_asset_path(prefix: &str, id: &Value) -> Option<String> {
    id.as_u64().map(|n| format!("{prefix}scene/{n}.png"))
}

fn serialize_raster(value: &Value, prefix: &str) -> Value {
    if !value.is_object() {
        return Value::Null;
    }
    let Some(file) = scene_asset_path(prefix, &value["assetId"]) else {
        return Value::Null;
    };
    json!({
        "box": value["box"],
        "file": file,
    })
}

fn serialize_snapshot(value: &Value, prefix: &str) -> Value {
    let blocks = value["blocks"]
        .as_array()
        .map(|items| {
            items
                .iter()
                .map(|block| {
                    let mut out = block.as_object().cloned().unwrap_or_default();
                    let mask = serialize_raster(&block["mask"], prefix);
                    if mask.is_null() {
                        out.remove("mask");
                    } else {
                        out.insert("mask".to_owned(), mask);
                    }
                    let cleanup = serialize_raster(&block["cleanup"], prefix);
                    if cleanup.is_null() {
                        out.remove("cleanup");
                    } else {
                        out.insert("cleanup".to_owned(), cleanup);
                    }
                    Value::Object(out)
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();

    let mut out = Map::new();
    out.insert("label".to_owned(), value["label"].clone());
    if let Some(retouch) = scene_asset_path(prefix, &value["retouchAssetId"]) {
        out.insert("retouch".to_owned(), json!(retouch));
    }
    if let Some(base) = scene_asset_path(prefix, &value["baseAssetId"]) {
        out.insert("base".to_owned(), json!(base));
    }
    out.insert("blocks".to_owned(), json!(blocks));
    Value::Object(out)
}

/// Build the serialized scene JSON manifest using pre-assigned asset indices.
pub fn serialize_scene_manifest(scene: &Value, prefix: &str) -> Value {
    if !scene.is_object() {
        return Value::Null;
    }
    let mut out = scene.as_object().cloned().unwrap_or_default();
    if let Value::Object(snap) = serialize_snapshot(scene, prefix) {
        for (k, v) in snap {
            out.insert(k, v);
        }
    }
    out.remove("retouchAssetId");
    out.remove("baseAssetId");
    if let Some(base) = scene_asset_path(prefix, &scene["baseAssetId"]) {
        out.insert("base".to_owned(), json!(base));
    } else {
        out.remove("base");
    }
    let past = scene["past"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .map(|s| serialize_snapshot(s, prefix))
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let future = scene["future"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .map(|s| serialize_snapshot(s, prefix))
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    out.insert("past".to_owned(), json!(past));
    out.insert("future".to_owned(), json!(future));
    Value::Object(out)
}

fn is_safe_int(value: &Value) -> Option<i64> {
    value.as_i64().or_else(|| {
        value
            .as_f64()
            .filter(|v| {
                v.is_finite() && v.fract() == 0.0 && *v >= i64::MIN as f64 && *v <= i64::MAX as f64
            })
            .map(|v| v as i64)
    })
}

struct SceneParser<'a> {
    width: i64,
    height: i64,
    scene_prefix: String,
    assets: Vec<String>,
    asset_set: HashMap<String, usize>,
    _phantom: std::marker::PhantomData<&'a ()>,
}

impl SceneParser<'_> {
    fn register_asset(&mut self, path_val: &Value) -> Result<String, &'static str> {
        let path = path_val.as_str().ok_or(SCENE_ERROR)?;
        let Some(rest) = path.strip_prefix(&self.scene_prefix) else {
            return Err(SCENE_ERROR);
        };
        let Some(digits) = rest.strip_suffix(".png") else {
            return Err(SCENE_ERROR);
        };
        if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
            return Err(SCENE_ERROR);
        }
        if !self.asset_set.contains_key(path) {
            self.asset_set.insert(path.to_owned(), self.assets.len());
            self.assets.push(path.to_owned());
        }
        Ok(path.to_owned())
    }

    fn parse_raster(&mut self, val: Option<&Value>) -> Result<Option<Value>, &'static str> {
        let Some(val) = val else {
            return Ok(None);
        };
        if val.is_null() {
            return Ok(None);
        }
        let obj = val.as_object().ok_or(SCENE_ERROR)?;
        let box_obj = obj
            .get("box")
            .and_then(Value::as_object)
            .ok_or(SCENE_ERROR)?;
        let left = box_obj
            .get("left")
            .and_then(is_safe_int)
            .ok_or(SCENE_ERROR)?;
        let top = box_obj
            .get("top")
            .and_then(is_safe_int)
            .ok_or(SCENE_ERROR)?;
        let right = box_obj
            .get("right")
            .and_then(is_safe_int)
            .ok_or(SCENE_ERROR)?;
        let bottom = box_obj
            .get("bottom")
            .and_then(is_safe_int)
            .ok_or(SCENE_ERROR)?;
        if left < 0
            || top < 0
            || right > self.width
            || bottom > self.height
            || right <= left
            || bottom <= top
        {
            return Err(SCENE_ERROR);
        }
        let file = self.register_asset(obj.get("file").unwrap_or(&Value::Null))?;
        Ok(Some(json!({
            "box": { "left": left, "top": top, "right": right, "bottom": bottom },
            "file": file,
        })))
    }

    fn parse_snapshot(&mut self, val: &Value) -> Result<Value, &'static str> {
        let obj = val.as_object().ok_or(SCENE_ERROR)?;
        let label = obj
            .get("label")
            .and_then(Value::as_str)
            .ok_or(SCENE_ERROR)?;
        let blocks = obj
            .get("blocks")
            .and_then(Value::as_array)
            .ok_or(SCENE_ERROR)?;
        if blocks.len() > 1000 {
            return Err(SCENE_ERROR);
        }
        let retouch = match obj.get("retouch") {
            Some(v) if !v.is_null() && v.as_str() != Some("") => Some(self.register_asset(v)?),
            _ => None,
        };
        let base = match obj.get("base") {
            Some(v) if !v.is_null() && v.as_str() != Some("") => Some(self.register_asset(v)?),
            _ => None,
        };
        let mut ids = HashSet::new();
        let mut out_blocks = Vec::with_capacity(blocks.len());
        for block in blocks {
            let b = block.as_object().ok_or(SCENE_ERROR)?;
            let id = b.get("id").and_then(Value::as_str).ok_or(SCENE_ERROR)?;
            if id.is_empty() || id.chars().count() > 128 || !ids.insert(id.to_owned()) {
                return Err(SCENE_ERROR);
            }
            let geometry = b
                .get("geometry")
                .and_then(Value::as_str)
                .ok_or(SCENE_ERROR)?;
            if geometry.chars().count() > 256_000 {
                return Err(SCENE_ERROR);
            }
            let status = b.get("status").and_then(Value::as_str).ok_or(SCENE_ERROR)?;
            if !matches!(status, "detected" | "cleaned" | "needs-mask" | "original") {
                return Err(SCENE_ERROR);
            }
            let mask = self.parse_raster(b.get("mask"))?;
            let cleanup = self.parse_raster(b.get("cleanup"))?;
            if cleanup.is_some() && mask.is_none() {
                return Err(SCENE_ERROR);
            }
            let paper = match b.get("paper") {
                None | Some(Value::Null) => None,
                Some(Value::Array(arr)) => {
                    if arr.len() != 3 {
                        return Err(SCENE_ERROR);
                    }
                    let mut rgb = Vec::with_capacity(3);
                    for v in arr {
                        let n = v
                            .as_f64()
                            .filter(|n| n.is_finite() && (0.0..=255.0).contains(n))
                            .ok_or(SCENE_ERROR)?;
                        rgb.push(n);
                    }
                    Some(json!(rgb))
                }
                Some(_) => return Err(SCENE_ERROR),
            };
            let mut out_block = json!({
                "id": id,
                "geometry": geometry,
                "locked": b.get("locked") == Some(&Value::Bool(true)),
                "status": status,
            });
            if let Some(m) = mask {
                out_block["mask"] = m;
            }
            if let Some(c) = cleanup {
                out_block["cleanup"] = c;
            }
            if let Some(p) = paper {
                out_block["paper"] = p;
            }
            out_blocks.push(out_block);
        }
        let mut snap = json!({
            "label": label.chars().take(160).collect::<String>(),
            "blocks": out_blocks,
        });
        if let Some(r) = retouch {
            snap["retouch"] = json!(r);
        }
        if let Some(b) = base {
            snap["base"] = json!(b);
        }
        Ok(snap)
    }

    fn parse_timeline(
        &mut self,
        data: &Map<String, Value>,
        key: &str,
    ) -> Result<Vec<Value>, &'static str> {
        let list = data.get(key).and_then(Value::as_array).ok_or(SCENE_ERROR)?;
        if list.len() > 10 {
            return Err(SCENE_ERROR);
        }
        list.iter().map(|item| self.parse_snapshot(item)).collect()
    }
}

/// Validate a serialized scene object and collect unique asset paths to hydrate.
pub fn deserialize_scene_manifest(value: &Value, prefix: &str) -> Result<Value, &'static str> {
    if value.is_null() {
        return Ok(json!({ "scene": Value::Null, "assets": [] }));
    }
    let data = value.as_object().ok_or(SCENE_ERROR)?;
    if is_safe_int(data.get("version").unwrap_or(&Value::Null)) != Some(1) {
        return Err(SCENE_ERROR);
    }
    let width = data
        .get("width")
        .and_then(is_safe_int)
        .filter(|&w| w >= 1)
        .ok_or(SCENE_ERROR)?;
    let height = data
        .get("height")
        .and_then(is_safe_int)
        .filter(|&h| h >= 1)
        .ok_or(SCENE_ERROR)?;
    if width.saturating_mul(height) > 64_000_000 {
        return Err(SCENE_ERROR);
    }

    let mut parser = SceneParser {
        width,
        height,
        scene_prefix: format!("{prefix}scene/"),
        assets: Vec::new(),
        asset_set: HashMap::new(),
        _phantom: std::marker::PhantomData,
    };

    let current = parser.parse_snapshot(value)?;
    let past = parser.parse_timeline(data, "past")?;
    let future = parser.parse_timeline(data, "future")?;

    let mut scene = json!({
        "version": 1,
        "width": width,
        "height": height,
        "revision": 0,
        "label": current["label"],
        "blocks": current["blocks"],
        "past": past,
        "future": future,
    });
    if !current["retouch"].is_null() {
        scene["retouch"] = current["retouch"].clone();
    }
    if !current["base"].is_null() {
        scene["base"] = current["base"].clone();
    }
    Ok(json!({ "scene": scene, "assets": parser.assets }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serialize_and_deserialize_scene_round_trip_and_reject_corrupt_inputs() {
        let input = json!({
            "version": 1,
            "width": 100,
            "height": 100,
            "revision": 2,
            "label": "clean",
            "retouchAssetId": 1,
            "blocks": [{
                "id": "b1",
                "geometry": "[{}]",
                "status": "cleaned",
                "mask": { "box": { "left": 10, "top": 10, "right": 20, "bottom": 30 }, "assetId": 0 },
                "cleanup": { "box": { "left": 10, "top": 10, "right": 20, "bottom": 30 }, "assetId": 0 },
            }],
            "past": [{ "label": "detect", "blocks": [] }],
            "future": [],
        });
        let manifest = serialize_scene_manifest(&input, "pages/0/");
        assert_eq!(manifest["blocks"][0]["mask"]["file"], "pages/0/scene/0.png");
        assert_eq!(manifest["retouch"], "pages/0/scene/1.png");

        let parsed = deserialize_scene_manifest(&manifest, "pages/0/").unwrap();
        assert_eq!(
            parsed["assets"],
            json!(["pages/0/scene/1.png", "pages/0/scene/0.png"])
        );

        let mut bad_box = manifest.clone();
        bad_box["blocks"][0]["mask"]["box"]["right"] = json!(101);
        assert!(deserialize_scene_manifest(&bad_box, "pages/0/").is_err());

        let mut foreign_path = manifest.clone();
        foreign_path["blocks"][0]["mask"]["file"] = json!("pages/1/scene/0.png");
        assert!(deserialize_scene_manifest(&foreign_path, "pages/0/").is_err());

        let mut dup_id = manifest.clone();
        let b0 = dup_id["blocks"][0].clone();
        dup_id["blocks"].as_array_mut().unwrap().push(b0);
        assert!(deserialize_scene_manifest(&dup_id, "pages/0/").is_err());

        let mut bad_width = manifest.clone();
        bad_width["width"] = Value::Null;
        assert!(deserialize_scene_manifest(&bad_width, "pages/0/").is_err());
    }
}
