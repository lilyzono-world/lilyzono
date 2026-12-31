use lilyzono_pipeline::lettering::balloon_role::balloon_role;
use lilyzono_pipeline::lettering::entry_fonts::DIALOGUE_FONT;
use serde_json::{Value, json};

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
                    // Outside text must not inherit the shape of the surrounding panel.
                    // If the detector also found a balloon, check its outline first.
                    let outside = region["kind"] == "free_text" || region["outlinedEffect"] == true;
                    let kind = if outside && box_at(&region["balloon"], w, h).is_none() {
                        "sfx"
                    } else {
                        source_bounds
                            .and_then(|bounds| balloon_role(rgba, w, h, bounds))
                            .unwrap_or(if outside { "sfx" } else { "normal" })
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
