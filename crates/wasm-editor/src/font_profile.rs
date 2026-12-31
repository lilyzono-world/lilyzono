use lilyzono_pipeline::lettering::entry_fonts::DIALOGUE_FONT;
use serde_json::{Value, json};
use std::f64::consts::TAU;

const FONTS: [(&str, &str, &str); 4] = [
    ("normal", DIALOGUE_FONT, "000WildWords2TB-Roman"),
    (
        "thought",
        "000 AnimeAce3 [TeddyBear]",
        "000AnimeAce3TeddyBear",
    ),
    (
        "square",
        "00 CE Scriptorama Markdown JF",
        "00CEScriptoramaMarkdownJF-Reg",
    ),
    ("sfx", "MTO augie", "MTOaugie-Regular"),
];

/// Large text outside balloons. No entry has this as its role: the size of the
/// print decides, see `is_display_lettering`.
const DISPLAY: (&str, &str, &str) = ("display", "000 ObelixPro TB", "000ObelixProTB");

/// The font among those of this computer whose name starts with `start`, for
/// the font that the profile calls `profile`.
///
/// The same font goes by several names, such as "000 Wildword" or "000 WildWords
/// TB". Names without the 000 are left out: those fonts may lack the Vietnamese
/// letters. The one that the profile names comes first, then upright faces, then
/// version 2.
fn under_any_name<'a>(
    families: impl Iterator<Item = &'a str>,
    profile: &str,
    start: &str,
) -> Option<&'a str> {
    families
        .map(|family| {
            let name: String = family.chars().filter(|c| c.is_alphanumeric()).collect();
            (name.to_lowercase(), family)
        })
        .filter(|(name, _)| name.starts_with(start))
        .min_by_key(|(name, family)| {
            let styled = ["bold", "ital", "lower"].iter().any(|s| name.contains(s));
            (
                !family.eq_ignore_ascii_case(profile),
                styled,
                !name.contains('2'),
                name.len(),
                name.clone(),
            )
        })
        .map(|(_, family)| family)
}

/// The font of each role, then the one for large text outside balloons.
/// `families` names the fonts of this computer; plain dialogue and that large
/// text tell which of them is their `installed` font.
pub fn definitions(value: &Value) -> Value {
    let installed = |family: &str, start: &str| {
        let families = value["families"].as_array().into_iter().flatten();
        under_any_name(families.filter_map(Value::as_str), family, start)
    };
    json!(
        FONTS
            .iter()
            .chain([&DISPLAY])
            .map(|&(role, family, postscript)| {
                let mut font = json!({ "role": role, "family": family, "postscript": postscript });
                let found = match role {
                    "normal" => installed(family, "000wildword"),
                    "display" => installed(family, "000obelix"),
                    _ => None,
                };
                if let Some(found) = found {
                    font["installed"] = json!(found);
                }
                font
            })
            .collect::<Vec<_>>()
    )
}

pub fn postscript(family: &str) -> &str {
    if family == "Arial" {
        return "ArialMT";
    }
    if family == "Comic Neue" {
        return "ComicNeue-Bold";
    }
    if family == "Bangers" {
        return "Bangers-Regular";
    }
    if family == "Shantell Sans" {
        return "ShantellSans-SemiBold";
    }
    if family == "Patrick Hand" {
        return "PatrickHand-Regular";
    }
    FONTS
        .iter()
        .chain([&DISPLAY])
        .find(|(_, name, _)| *name == family)
        .map_or(family, |(_, _, ps)| *ps)
}

fn box_at(value: &Value, width: usize, height: usize) -> Option<[usize; 4]> {
    let read = |key: &str, extent: usize| {
        Some((value[key].as_f64()?.clamp(0.0, 1.0) * extent as f64).round() as usize)
    };
    let bounds = [
        read("left", width)?,
        read("top", height)?,
        read("right", width)?,
        read("bottom", height)?,
    ];
    (bounds[0] < bounds[2] && bounds[1] < bounds[3]).then_some(bounds)
}

fn balloon(
    rgba: &[u8],
    width: usize,
    height: usize,
    [x1, y1, x2, y2]: [usize; 4],
) -> Option<&'static str> {
    let margin = 2 * (x2 - x1).max(y2 - y1);
    let left = x1.saturating_sub(margin);
    let top = y1.saturating_sub(margin);
    let right = (x2 + margin).min(width);
    let bottom = (y2 + margin).min(height);
    let step = (right - left).max(bottom - top).div_ceil(320).max(1);
    let w = (right - left).div_ceil(step);
    let h = (bottom - top).div_ceil(step);
    if w < 5 || h < 5 {
        return None;
    }
    let mut mask = vec![false; w * h];
    for y in 0..h {
        for x in 0..w {
            let px = left + x * step;
            let py = top + y * step;
            let p = 4 * (py * width + px);
            let text = (x1..x2).contains(&px) && (y1..y2).contains(&py);
            mask[y * w + x] = !text
                && rgba[p + 3] >= 128
                && 3 * u16::from(rgba[p]) + 6 * u16::from(rgba[p + 1]) + u16::from(rgba[p + 2])
                    < 1900;
        }
    }
    // Close small gaps in scanned outlines, then flood the interior from the OCR box.
    let mut barrier = mask.clone();
    for y in 1..h - 1 {
        for x in 1..w - 1 {
            let i = y * w + x;
            barrier[i] |= (mask[i - 1] && mask[i + 1]) || (mask[i - w] && mask[i + w]);
        }
    }
    let cx = ((x1 + x2) / 2 - left) / step;
    let cy = ((y1 + y2) / 2 - top) / step;
    let seed = cy * w + cx;
    if barrier[seed] {
        return None;
    }
    let mut inside = vec![false; w * h];
    inside[seed] = true;
    let mut queue = vec![seed];
    let mut bounds = [cx, cy, cx, cy];
    let mut next = 0;
    while let Some(&pixel) = queue.get(next) {
        next += 1;
        let x = pixel % w;
        let y = pixel / w;
        if x == 0 || y == 0 || x + 1 == w || y + 1 == h {
            return None;
        }
        bounds = [
            bounds[0].min(x),
            bounds[1].min(y),
            bounds[2].max(x),
            bounds[3].max(y),
        ];
        for neighbor in [pixel - 1, pixel + 1, pixel - w, pixel + w] {
            if !barrier[neighbor] && !inside[neighbor] {
                inside[neighbor] = true;
                queue.push(neighbor);
            }
        }
    }
    let frame_w = bounds[2] + 1 - bounds[0];
    let frame_h = bounds[3] + 1 - bounds[1];
    let text_area = ((x2 - x1) * (y2 - y1)) as f64 / (step * step) as f64;
    let area = queue.len() as f64;
    if area <= text_area * 1.15 || area > text_area * 25.0 {
        return None;
    }
    if area >= (frame_w * frame_h) as f64 * 0.88 {
        return Some("square");
    }
    // Count the repeated inward scallops that distinguish a cloud from a smooth ellipse.
    let mut radii = [0.0; 72];
    for (i, radius) in radii.iter_mut().enumerate() {
        let (dy, dx) = (TAU * i as f64 / 72.0).sin_cos();
        for distance in 1..w.max(h) {
            let x = (cx as f64 + dx * distance as f64).round() as usize;
            let y = (cy as f64 + dy * distance as f64).round() as usize;
            if x >= w || y >= h || !inside[y * w + x] {
                break;
            }
            *radius = distance as f64;
        }
    }
    let mut dents = 0;
    let mut last = None;
    let threshold = (frame_w.min(frame_h) as f64 * 0.025).max(2.0);
    for (i, r) in radii.into_iter().enumerate() {
        let before = radii[(i + 68) % 72];
        let after = radii[(i + 4) % 72];
        if before.min(after) - r > threshold && last.is_none_or(|index| i - index >= 5) {
            dents += 1;
            last = Some(i);
        }
    }
    Some(if dents >= 4 { "thought" } else { "normal" })
}

fn background_is_dark(
    rgba: &[u8],
    width: usize,
    height: usize,
    [x1, y1, x2, y2]: [usize; 4],
    is_sfx: bool,
) -> bool {
    let luma = |x: usize, y: usize| -> u16 {
        let p = 4 * (y * width + x);
        if rgba[p + 3] < 128 {
            return 255;
        }
        (3 * u16::from(rgba[p]) + 6 * u16::from(rgba[p + 1]) + u16::from(rgba[p + 2])) / 10
    };
    let rx0 = x1.saturating_sub(3);
    let ry0 = y1.saturating_sub(3);
    let rx1 = (x2 + 3).min(width);
    let ry1 = (y2 + 3).min(height);
    let mut ring = Vec::new();
    let mut ring_dark = 0usize;
    for y in ry0..ry1 {
        for x in rx0..rx1 {
            if (x1..x2).contains(&x) && (y1..y2).contains(&y) {
                continue;
            }
            let lum = luma(x, y);
            ring.push(lum);
            ring_dark += usize::from(lum < 75);
        }
    }
    if ring.len() < 12 || ring_dark * 100 < ring.len() * 65 {
        return false;
    }
    ring.sort_unstable();
    if ring[ring.len() / 2] >= 70 {
        return false;
    }
    let mut inside_total = 0usize;
    let mut inside_dark = 0usize;
    for y in y1..y2 {
        for x in x1..x2 {
            inside_total += 1;
            inside_dark += usize::from(luma(x, y) < 75);
        }
    }
    let min_inside_pct = if is_sfx { 35 } else { 45 };
    inside_total > 0 && inside_dark * 100 >= inside_total * min_inside_pct
}

/// Gives each entry the font of its role, and white letters where it was printed on black.
/// With `inkOnly` the fonts and roles are left alone. A fill that is already set is kept.
/// `dialogueFont` is what the user chose for plain dialogue in place of the profile's font;
/// that one draws small letters as capitals, so lines in the other are set in capitals.
pub fn apply(value: &Value, rgba: &[u8]) -> Option<Value> {
    let [w, h] = [
        value["width"].as_u64()? as usize,
        value["height"].as_u64()? as usize,
    ];
    if w.checked_mul(h)?.checked_mul(4)? != rgba.len() || w > 1000 || h > 1000 {
        return None;
    }
    let regions = value["entries"].as_array()?;
    let ink_only = value["inkOnly"] == true;
    let chosen = value["dialogueFont"].as_str();
    Some(json!(
        regions
            .iter()
            .map(|region| {
                let mut output = region.clone();
                let source_bounds = box_at(&region["source"], w, h);
                let declared = region["fontRole"]
                    .as_str()
                    .and_then(|role| FONTS.iter().find(|font| font.0 == role));
                let &(role, font, _) = declared.unwrap_or_else(|| {
                    let kind = if region["kind"] == "free_text" {
                        "sfx"
                    } else {
                        source_bounds
                            .and_then(|bounds| balloon(rgba, w, h, bounds))
                            .unwrap_or("normal")
                    };
                    FONTS
                        .iter()
                        .find(|entry| entry.0 == kind)
                        .unwrap_or(&FONTS[0])
                });
                let dark_bg = source_bounds
                    .is_some_and(|bounds| background_is_dark(rgba, w, h, bounds, role == "sfx"));
                if ink_only && !dark_bg {
                    return output;
                }
                if !output["style"].is_object() {
                    output["style"] = json!({});
                }
                let style = output["style"].as_object_mut().expect("style object");
                if !ink_only {
                    let chosen = chosen.filter(|_| role == "normal" && !style.contains_key("font"));
                    if chosen.is_some() {
                        style.entry("uppercase").or_insert(json!(true));
                    }
                    style.entry("font").or_insert(json!(chosen.unwrap_or(font)));
                    style.entry("italic").or_insert(json!(role == "thought"));
                }
                if dark_bg && !style.contains_key("fill") {
                    style.insert("fill".to_owned(), json!("#ffffff"));
                    style.entry("strokeFill").or_insert(json!("#000000"));
                }
                if !ink_only {
                    output["fontRole"] = json!(role);
                }
                output
            })
            .collect::<Vec<_>>()
    ))
}
