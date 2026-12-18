//! Pure affine placement, bounds, type-matrix, color, and paint-rect helpers (`layer-editor/pixels.ts`).

use serde::{Deserialize, Serialize};

#[inline]
fn js_round(x: f64) -> f64 {
    (x + 0.5).floor()
}

/// Computes the 2D affine matrix `[a, b, c, d, e, f]` matching `DOMMatrix` placement.
pub fn layer_placement_matrix(
    angle_deg: f64,
    width: f64,
    height: f64,
    ink_width: f64,
    ink_height: f64,
    left: f64,
    top: f64,
) -> [f64; 6] {
    let radians = (angle_deg * std::f64::consts::PI) / 180.0;
    let cos = radians.cos();
    let sin = radians.sin();
    let x = width / if ink_width != 0.0 { ink_width } else { 1.0 };
    let y = height / if ink_height != 0.0 { ink_height } else { 1.0 };
    [cos * x, sin * x, -sin * y, cos * y, left, top]
}

/// Computes clipped pixel bounds `[x, y, width, height]` of a transformed ink canvas.
pub fn layer_transformed_bounds(
    m: [f64; 6],
    ink_width: f64,
    ink_height: f64,
    page_width: f64,
    page_height: f64,
) -> [f64; 4] {
    let corners = [
        (0.0, 0.0),
        (ink_width, 0.0),
        (0.0, ink_height),
        (ink_width, ink_height),
    ];
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for (cx, cy) in corners {
        let tx = m[0] * cx + m[2] * cy + m[4];
        let ty = m[1] * cx + m[3] * cy + m[5];
        min_x = min_x.min(tx);
        min_y = min_y.min(ty);
        max_x = max_x.max(tx);
        max_y = max_y.max(ty);
    }
    let x = min_x.floor().max(0.0);
    let y = min_y.floor().max(0.0);
    let right = max_x.ceil().min(page_width);
    let bottom = max_y.ceil().min(page_height);
    [x, y, (right - x).max(0.0), (bottom - y).max(0.0)]
}

/// Computes `transform.translate(-orig_left, -orig_top).multiply(old)` for PSD typeData.
pub fn layer_type_matrix(t: [f64; 6], orig_left: f64, orig_top: f64, old: [f64; 6]) -> [f64; 6] {
    // T_translated = T * Translate(-orig_left, -orig_top)
    let te = t[0] * (-orig_left) + t[2] * (-orig_top) + t[4];
    let tf = t[1] * (-orig_left) + t[3] * (-orig_top) + t[5];
    let tt = [t[0], t[1], t[2], t[3], te, tf];
    [
        tt[0] * old[0] + tt[2] * old[1],
        tt[1] * old[0] + tt[3] * old[1],
        tt[0] * old[2] + tt[2] * old[3],
        tt[1] * old[2] + tt[3] * old[3],
        tt[0] * old[4] + tt[2] * old[5] + tt[4],
        tt[1] * old[4] + tt[3] * old[5] + tt[5],
    ]
}

/// Parses `#rrggbb` hex pairs from a CSS color string, defaulting to `[0, 0, 0]`.
pub fn parse_hex_rgb(color: &str) -> [u8; 3] {
    let bytes = color.as_bytes();
    let mut pairs = [0u8; 3];
    let mut count = 0usize;
    let mut i = 0usize;
    while i + 1 < bytes.len() && count < 3 {
        if bytes[i].is_ascii_hexdigit()
            && bytes[i + 1].is_ascii_hexdigit()
            && let Ok(val) = u8::from_str_radix(&color[i..i + 2], 16)
        {
            pairs[count] = val;
            count += 1;
            i += 2;
            continue;
        }
        i += 1;
    }
    if count == 3 { pairs } else { [0, 0, 0] }
}

pub fn layer_default_font_size(height: f64, text: Option<&str>) -> f64 {
    let lines = text
        .filter(|s| !s.is_empty())
        .map_or(1usize, |s| s.split('\n').count());
    js_round((height / lines as f64) * 0.85).clamp(8.0, 160.0)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PaintBounds {
    pub left: u32,
    pub top: u32,
    pub width: u32,
    pub height: u32,
}

pub fn paint_segment_bounds(
    from_x: f64,
    from_y: f64,
    to_x: f64,
    to_y: f64,
    radius: f64,
    canvas_width: f64,
    canvas_height: f64,
) -> Option<PaintBounds> {
    let left = (from_x.min(to_x) - radius - 1.0).floor().max(0.0);
    let top = (from_y.min(to_y) - radius - 1.0).floor().max(0.0);
    let right = (from_x.max(to_x) + radius + 1.0).ceil().min(canvas_width);
    let bottom = (from_y.max(to_y) + radius + 1.0).ceil().min(canvas_height);
    if right <= left || bottom <= top {
        return None;
    }
    Some(PaintBounds {
        left: left as u32,
        top: top as u32,
        width: (right - left) as u32,
        height: (bottom - top) as u32,
    })
}

pub fn paint_selection_bounds(
    points: &[(f64, f64)],
    canvas_width: f64,
    canvas_height: f64,
) -> Option<PaintBounds> {
    if points.is_empty() {
        return None;
    }
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for &(x, y) in points {
        min_x = min_x.min(x);
        min_y = min_y.min(y);
        max_x = max_x.max(x);
        max_y = max_y.max(y);
    }
    let left = min_x.floor().max(0.0);
    let top = min_y.floor().max(0.0);
    let right = max_x.ceil().min(canvas_width);
    let bottom = max_y.ceil().min(canvas_height);
    if right <= left || bottom <= top {
        return None;
    }
    Some(PaintBounds {
        left: left as u32,
        top: top as u32,
        width: (right - left) as u32,
        height: (bottom - top) as u32,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn placement_bounds_and_paint_rects() {
        let m = layer_placement_matrix(90.0, 100.0, 50.0, 100.0, 50.0, 10.0, 20.0);
        assert!(m[0].abs() < 1e-12 && (m[1] - 1.0).abs() < 1e-12);
        let b = layer_transformed_bounds([1.0, 0.0, 0.0, 1.0, 5.0, 10.0], 20.0, 30.0, 100.0, 100.0);
        assert_eq!(b, [5.0, 10.0, 20.0, 30.0]);
        assert_eq!(parse_hex_rgb("#ff8010"), [255, 128, 16]);
        assert_eq!(layer_default_font_size(100.0, Some("a\nb")), 43.0);
        assert_eq!(
            paint_segment_bounds(10.0, 10.0, 20.0, 15.0, 4.0, 100.0, 100.0),
            Some(PaintBounds {
                left: 5,
                top: 5,
                width: 20,
                height: 15
            })
        );
    }
}
