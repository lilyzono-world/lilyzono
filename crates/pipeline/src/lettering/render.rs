//! Pure lettering, vertical/horizontal paint geometry, curved-arc parameter,
//! layer ink-bounds, glyph-metric reduction, SFX room expansion decision,
//! render entry style classification, and binary mask alpha normalization logic.
//!
//! All arithmetic preserves ECMAScript `f64` semantics (including `Math.round`
//! half-up rounding, `Math.min`/`Math.max` NaN propagation, and `-0.0` sign
//! preservation) so WebAssembly and native builds produce identical outputs to
//! the original TypeScript implementation.

use crate::cleanup::windows::Rect;

#[derive(Default)]
pub struct LetteringBackground {
    pub dark: bool,
    pub on_artwork: bool,
}

/// Sample outside the source letters, so the original ink cannot turn a clean
/// white balloon into a textured background. A mostly black surround also
/// needs a dark interior before we switch to white ink.
pub fn lettering_background(
    rgba: &[u8],
    width: usize,
    height: usize,
    [x1, y1, x2, y2]: [usize; 4],
    is_sfx: bool,
) -> LetteringBackground {
    if x1 >= x2
        || y1 >= y2
        || x2 > width
        || y2 > height
        || width.checked_mul(height).and_then(|n| n.checked_mul(4)) != Some(rgba.len())
    {
        return LetteringBackground::default();
    }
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
    // Even a light screentone can have dark hatching across the glyphs.
    // Ignore isolated specks and the occasional stroke of a nearby border.
    let mut background = LetteringBackground {
        dark: false,
        on_artwork: ring.len() >= 12 && ring.iter().filter(|&&l| l < 190).count() * 5 >= ring.len(),
    };
    if ring.len() < 12 || ring_dark * 100 < ring.len() * 65 {
        return background;
    }
    ring.sort_unstable();
    if ring[ring.len() / 2] >= 70 {
        return background;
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
    background.dark = inside_total > 0 && inside_dark * 100 >= inside_total * min_inside_pct;
    background
}

/// Stroke settings and layout evidence for a line at its final size.
pub struct OutlineInput<'a> {
    pub kind: &'a str,
    pub display: bool,
    pub effect: bool,
    pub on_artwork: bool,
    pub outside: bool,
    pub balloon: Option<Rect>,
    /// The final shifted frame and measured text extent for an edited line.
    pub edited: Option<(Rect, f64, f64)>,
    pub align: &'a str,
    pub size: f64,
    pub fill: [u8; 3],
    pub stroke: Option<f64>,
    pub stroke_fill: Option<[u8; 3]>,
}

impl OutlineInput<'_> {
    /// The box can straddle the edge even with its centre inside. Only outline
    /// the letters if their aligned, shifted extent actually crosses the edge.
    fn over_artwork(&self) -> bool {
        let Some(balloon) = self.balloon else {
            return true;
        };
        if self.on_artwork || self.outside || self.effect {
            return true;
        }
        let Some((frame, width, height)) = self.edited else {
            return false;
        };
        let left = match self.align {
            "left" => frame.left,
            "right" => frame.right - width,
            _ => (frame.left + frame.right - width) / 2.0,
        };
        let top = (frame.top + frame.bottom - height) / 2.0;
        left < balloon.left
            || left + width > balloon.right
            || top < balloon.top
            || top + height > balloon.bottom
    }

    pub fn width(&self) -> Option<f64> {
        self.stroke
            .or_else(|| {
                if self.display {
                    Some((self.size * 0.16).clamp(2.0, 12.0))
                } else if self.kind == "free_text" {
                    Some((self.size * 0.25).clamp(3.0, 12.0))
                } else if self.over_artwork() {
                    // The fill covers the inner half of a centred canvas stroke.
                    Some((self.size * 0.22).clamp(3.0, 12.0))
                } else {
                    (self.kind != "dialogue").then_some((self.size * 0.13).max(1.0))
                }
            })
            .filter(|&width| width > 0.0)
    }

    pub fn colour(&self) -> [u8; 3] {
        self.stroke_fill.unwrap_or_else(|| {
            let [r, g, b] = self.fill.map(u16::from);
            if 3 * r + 6 * g + b > 1600 {
                [0; 3]
            } else {
                [255; 3]
            }
        })
    }
}

pub const SPACING_MIN: f64 = -4.0;
pub const SPACING_MAX: f64 = 20.0;
pub const VERTICAL_MIN_CHARS_PER_COL: f64 = 1.0;
pub const VERTICAL_BOX_MIN_EXTENT: f64 = 12.0;
pub const VERTICAL_AVAIL_W_RATIO: f64 = 0.92;
pub const VERTICAL_AVAIL_W_FALLBACK_MULT: f64 = 2.0;
pub const VERTICAL_AVAIL_W_FALLBACK_MIN: f64 = 48.0;
pub const VERTICAL_AVAIL_H_RATIO: f64 = 0.9;
pub const VERTICAL_AVAIL_H_FALLBACK_MULT: f64 = 3.0;
pub const VERTICAL_AVAIL_H_FALLBACK_MIN: f64 = 72.0;
pub const VERTICAL_DRAW_SIZE_MIN: f64 = 6.0;
pub const VERTICAL_STEP_Y_RATIO: f64 = 1.05;
pub const VERTICAL_STEP_Y_MIN_INITIAL: f64 = 8.0;
pub const VERTICAL_STEP_Y_MIN_SHRUNK: f64 = 7.0;
pub const VERTICAL_COL_PITCH_RATIO: f64 = 1.24;
pub const VERTICAL_SHRINK_MIN: f64 = 0.45;
pub const DARK_INK_LUMA_THRESHOLD: f64 = 140.0;
pub const SHADOW_BLUR_MIN: f64 = 2.0;
pub const SHADOW_BLUR_RATIO: f64 = 0.14;
pub const SHADOW_OFFSET_Y_MIN: f64 = 1.0;
pub const SHADOW_OFFSET_Y_RATIO: f64 = 0.06;
pub const ROTATE_MIN_DEG: f64 = -45.0;
pub const ROTATE_MAX_DEG: f64 = 45.0;
pub const CURVE_MIN: f64 = -100.0;
pub const CURVE_MAX: f64 = 100.0;
pub const CURVE_MIN_ABS: f64 = 2.0;
pub const ARC_SWEEP_FACTOR: f64 = 0.85;
pub const ARCH_EXTRA_DIVISOR: f64 = 45.0;
pub const ARCH_EXTRA_BASE_RATIO: f64 = 0.35;
pub const LAYER_PAD_BASE: f64 = 2.0;
pub const GLYPH_ABOVE_MIN: f64 = 0.5;
pub const GLYPH_BELOW_MIN: f64 = 0.5;
pub const GLYPH_MEASURE_SIZE: f64 = 100.0;
pub const SFX_SCALE_VI: f64 = 1.2;
pub const SFX_SCALE_OTHER: f64 = 1.5;
/// Air between the lowest mark of one line and the highest of the next, in ems.
const LINE_AIR: f64 = 0.05;
pub const MASK_ALPHA_MIN: u8 = 1;

/// ECMAScript `Math.min(a, b)` with exact `NaN` propagation and `-0.0` handling.
#[inline]
pub fn js_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a == 0.0 && b == 0.0 {
        if a.is_sign_negative() || b.is_sign_negative() {
            -0.0
        } else {
            0.0
        }
    } else if a < b {
        a
    } else {
        b
    }
}

/// ECMAScript `Math.max(a, b)` with exact `NaN` propagation and `-0.0` handling.
#[inline]
pub fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a == 0.0 && b == 0.0 {
        if a.is_sign_positive() || b.is_sign_positive() {
            0.0
        } else {
            -0.0
        }
    } else if a > b {
        a
    } else {
        b
    }
}

/// ECMAScript `Math.round`: halves go toward +infinity and values in
/// `[-0.5, -0.0]` round to `-0.0`.
#[inline]
pub fn js_round(value: f64) -> f64 {
    let rounded = crate::cleanup::js_round(value);
    if rounded == 0.0 && value.is_sign_negative() {
        -0.0
    } else {
        rounded
    }
}

#[inline]
fn is_js_truthy_f64(value: f64) -> bool {
    !value.is_nan() && value != 0.0
}

#[inline]
fn or_zero(value: f64) -> f64 {
    if is_js_truthy_f64(value) { value } else { 0.0 }
}

/// Horizontal text alignment encoded across the WASM boundary.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum TextAlign {
    Center = 0,
    Left = 1,
    Right = 2,
}

impl TextAlign {
    pub fn from_code(code: u32) -> Self {
        match code {
            1 => Self::Left,
            2 => Self::Right,
            _ => Self::Center,
        }
    }
}

/// Clamps per-grapheme tracking to `[-4, 20]`, mapping non-finite values to `0`.
pub fn clamp_spacing(px: f64) -> f64 {
    if px.is_finite() {
        js_max(SPACING_MIN, js_min(SPACING_MAX, px))
    } else {
        0.0
    }
}

/// Computes horizontal spaced text width from the sum of individual grapheme widths.
pub fn spaced_text_width(glyph_width_sum: f64, glyph_count: usize, spacing: f64) -> f64 {
    js_max(
        0.0,
        glyph_width_sum + glyph_count.saturating_sub(1) as f64 * spacing,
    )
}

/// Leftmost drawing cursor for `drawTextWithSpacing`.
pub fn aligned_text_start_x(x: f64, total_width: f64, align: TextAlign) -> f64 {
    match align {
        TextAlign::Left => x,
        TextAlign::Right => x - total_width,
        TextAlign::Center => x - total_width / 2.0,
    }
}

/// Center anchor X for `drawCurvedLine`.
pub fn curved_line_anchor_x(x: f64, total_width: f64, align: TextAlign) -> f64 {
    match align {
        TextAlign::Left => x + total_width / 2.0,
        TextAlign::Right => x - total_width / 2.0,
        TextAlign::Center => x,
    }
}

/// A single column slice `(line, start..end)` in a pre-segmented line list.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ColumnSpan {
    pub line: usize,
    pub start: usize,
    pub end: usize,
}

/// Splits pre-segmented grapheme lines (by their grapheme counts) into vertical
/// top-to-bottom columns ordered right-to-left.
pub fn layout_vertical_column_spans(
    line_lengths: &[usize],
    max_chars_per_col: f64,
) -> Vec<ColumnSpan> {
    let cap = js_max(VERTICAL_MIN_CHARS_PER_COL, js_round(max_chars_per_col));
    let mut columns = Vec::new();
    for (line_idx, &len) in line_lengths.iter().enumerate() {
        if len == 0 {
            columns.push(ColumnSpan {
                line: line_idx,
                start: 0,
                end: 0,
            });
            continue;
        }
        if cap.is_nan() {
            // Matches JS `for (let i = 0; i < glyphs.length; i += NaN)` pushing one empty slice.
            columns.push(ColumnSpan {
                line: line_idx,
                start: 0,
                end: 0,
            });
            continue;
        }
        if !cap.is_finite() || cap >= len as f64 {
            columns.push(ColumnSpan {
                line: line_idx,
                start: 0,
                end: len,
            });
            continue;
        }
        let step = cap as usize;
        let mut i = 0;
        while i < len {
            let end = (i + step).min(len);
            columns.push(ColumnSpan {
                line: line_idx,
                start: i,
                end,
            });
            i += step;
        }
    }
    if columns.is_empty() {
        columns.push(ColumnSpan {
            line: 0,
            start: 0,
            end: 0,
        });
    }
    columns
}

/// Matches `VERTICAL_ROTATE_RE = /^[\u2014\u2013\u2026()[\]{}「」『』（）【】〈〉《》\-~〜]$/`.
/// All 24 characters are BMP code points, so callers check `glyph.length === 1`
/// and pass `glyph.charCodeAt(0)`.
pub fn is_vertical_rotate_codepoint(cp: u32) -> bool {
    matches!(
        cp,
        0x2014 // —
            | 0x2013 // –
            | 0x2026 // …
            | 0x0028 // (
            | 0x0029 // )
            | 0x005B // [
            | 0x005D // ]
            | 0x007B // {
            | 0x007D // }
            | 0x300C // 「
            | 0x300D // 」
            | 0x300E // 『
            | 0x300F // 』
            | 0xFF08 // （
            | 0xFF09 // ）
            | 0x3010 // 【
            | 0x3011 // 】
            | 0x3008 // 〈
            | 0x3009 // 〉
            | 0x300A // 《
            | 0x300B // 》
            | 0x002D // -
            | 0x007E // ~
            | 0x301C // 〜
    )
}

#[inline]
fn is_dark_ink(fill: Option<[f64; 3]>) -> bool {
    match fill {
        None => true,
        Some([r, g, b]) => r * 0.299 + g * 0.587 + b * 0.114 < DARK_INK_LUMA_THRESHOLD,
    }
}

#[inline]
fn clamp_rotate_deg(rotate: f64) -> f64 {
    if rotate.is_finite() {
        js_max(ROTATE_MIN_DEG, js_min(ROTATE_MAX_DEG, rotate))
    } else {
        0.0
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct VerticalPaintInput {
    pub size: f64,
    pub x: f64,
    pub y: f64,
    pub has_box: bool,
    pub box_left: f64,
    pub box_top: f64,
    pub box_width: f64,
    pub box_height: f64,
    pub letter_spacing: f64,
    pub rotate: f64,
    pub fill: Option<[f64; 3]>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct VerticalGlyphPlacement {
    pub line: usize,
    pub glyph: usize,
    pub x: f64,
    pub y: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct VerticalPaintPlan {
    pub draw_size: f64,
    pub cx: f64,
    pub cy: f64,
    pub top_y: f64,
    pub bottom_y: f64,
    pub dark_ink: bool,
    pub shadow_blur: f64,
    pub shadow_offset_y: f64,
    pub rotate_deg: f64,
    pub rotate_rad: f64,
    pub glyphs: Vec<VerticalGlyphPlacement>,
}

/// Computes vertical lettering column geometry, shrinkage, shadow, rotation,
/// and per-glyph coordinates from pre-segmented line grapheme counts.
pub fn plan_vertical_paint(line_lengths: &[usize], input: VerticalPaintInput) -> VerticalPaintPlan {
    let spacing = clamp_spacing(input.letter_spacing);
    let avail_w = if input.has_box
        && is_js_truthy_f64(input.box_width)
        && input.box_width > VERTICAL_BOX_MIN_EXTENT
    {
        input.box_width * VERTICAL_AVAIL_W_RATIO
    } else {
        js_max(
            input.size * VERTICAL_AVAIL_W_FALLBACK_MULT,
            VERTICAL_AVAIL_W_FALLBACK_MIN,
        )
    };
    let avail_h = if input.has_box
        && is_js_truthy_f64(input.box_height)
        && input.box_height > VERTICAL_BOX_MIN_EXTENT
    {
        input.box_height * VERTICAL_AVAIL_H_RATIO
    } else {
        js_max(
            input.size * VERTICAL_AVAIL_H_FALLBACK_MULT,
            VERTICAL_AVAIL_H_FALLBACK_MIN,
        )
    };

    let mut draw_size = js_max(VERTICAL_DRAW_SIZE_MIN, input.size);
    let mut step_y = js_max(
        VERTICAL_STEP_Y_MIN_INITIAL,
        draw_size * VERTICAL_STEP_Y_RATIO + spacing,
    );
    let mut cols = layout_vertical_column_spans(line_lengths, (avail_h / step_y).floor());
    let mut col_pitch = draw_size * VERTICAL_COL_PITCH_RATIO;

    if cols.len() as f64 * col_pitch > avail_w && !cols.is_empty() {
        let shrink = js_max(
            VERTICAL_SHRINK_MIN,
            avail_w / (cols.len() as f64 * col_pitch),
        );
        draw_size = js_max(VERTICAL_DRAW_SIZE_MIN, draw_size * shrink);
        step_y = js_max(
            VERTICAL_STEP_Y_MIN_SHRUNK,
            draw_size * VERTICAL_STEP_Y_RATIO + spacing,
        );
        cols = layout_vertical_column_spans(line_lengths, (avail_h / step_y).floor());
        col_pitch = draw_size * VERTICAL_COL_PITCH_RATIO;
    }

    let cx = if input.has_box && is_js_truthy_f64(input.box_width) {
        input.box_left + input.box_width / 2.0
    } else {
        input.x
    };
    let cy = if input.has_box && is_js_truthy_f64(input.box_height) {
        input.box_top + input.box_height / 2.0
    } else {
        input.y
    };

    let max_col_len = cols
        .iter()
        .map(|c| c.end - c.start)
        .fold(1usize, usize::max);
    let total_h = (max_col_len - 1) as f64 * step_y;
    let top_y = cy - total_h / 2.0 - draw_size * 0.5;
    let bottom_y = cy + total_h / 2.0 + draw_size * 0.5;

    let dark_ink = is_dark_ink(input.fill);
    let shadow_blur = js_max(SHADOW_BLUR_MIN, js_round(draw_size * SHADOW_BLUR_RATIO));
    let shadow_offset_y = js_max(
        SHADOW_OFFSET_Y_MIN,
        js_round(draw_size * SHADOW_OFFSET_Y_RATIO),
    );
    let rotate_deg = clamp_rotate_deg(input.rotate);
    let rotate_rad = (rotate_deg * std::f64::consts::PI) / 180.0;

    let start_col_x = cx + ((cols.len() - 1) as f64 * col_pitch) / 2.0;
    let total_glyphs: usize = cols.iter().map(|c| c.end - c.start).sum();
    let mut glyphs = Vec::with_capacity(total_glyphs);
    for (col_idx, span) in cols.iter().enumerate() {
        let gx = start_col_x - col_idx as f64 * col_pitch;
        let col_len = span.end - span.start;
        let col_start_y = cy - ((col_len.max(1) - 1) as f64 * step_y) / 2.0;
        for row_idx in 0..col_len {
            let gy = col_start_y + row_idx as f64 * step_y;
            glyphs.push(VerticalGlyphPlacement {
                line: span.line,
                glyph: span.start + row_idx,
                x: gx,
                y: gy,
            });
        }
    }

    VerticalPaintPlan {
        draw_size,
        cx,
        cy,
        top_y,
        bottom_y,
        dark_ink,
        shadow_blur,
        shadow_offset_y,
        rotate_deg,
        rotate_rad,
        glyphs,
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct HorizontalPaintInput {
    pub line_count: usize,
    pub size: f64,
    pub leading: f64,
    pub y: f64,
    pub fill: Option<[f64; 3]>,
    pub rotate: f64,
    pub curve: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct HorizontalPaintPlan {
    pub top_y: f64,
    pub bottom_y: f64,
    pub dark_ink: bool,
    pub shadow_blur: f64,
    pub shadow_offset_y: f64,
    pub rotate_deg: f64,
    pub rotate_rad: f64,
    pub rotate_cy: f64,
    pub curved: bool,
}

/// Computes horizontal lettering fill gradient bounds, shadow, rotation, and
/// curve activation flag.
pub fn plan_horizontal_paint(input: HorizontalPaintInput) -> HorizontalPaintPlan {
    let top_y = input.y - input.leading * 0.5;
    let bottom_y =
        input.y + input.line_count.saturating_sub(1) as f64 * input.leading + input.leading * 0.5;
    let dark_ink = is_dark_ink(input.fill);
    let shadow_blur = js_max(SHADOW_BLUR_MIN, js_round(input.size * SHADOW_BLUR_RATIO));
    let shadow_offset_y = js_max(
        SHADOW_OFFSET_Y_MIN,
        js_round(input.size * SHADOW_OFFSET_Y_RATIO),
    );
    let rotate_deg = clamp_rotate_deg(input.rotate);
    let rotate_rad = (rotate_deg * std::f64::consts::PI) / 180.0;
    let rotate_cy = input.y + ((input.line_count as f64 - 1.0) * input.leading) / 2.0;
    let curved = input.curve.is_finite() && input.curve.abs() >= CURVE_MIN_ABS;
    HorizontalPaintPlan {
        top_y,
        bottom_y,
        dark_ink,
        shadow_blur,
        shadow_offset_y,
        rotate_deg,
        rotate_rad,
        rotate_cy,
        curved,
    }
}

/// Non-transcendental parameters for circular-arc glyph placement.
///
/// Transcendental calls (`Math.sin`, `Math.cos`) remain in TypeScript so that
/// V8/browser libm bits are preserved identically.
#[derive(Clone, Debug, PartialEq)]
pub struct ArcGlyphParams {
    pub total_w: f64,
    pub curved: bool,
    pub sign: f64,
    pub sweep: f64,
    pub radius: f64,
    /// When `curved == false`: `[dx, 0.0, 0.0]`.
    /// When `curved == true`: `[theta, dir, angle]`.
    pub items: Vec<[f64; 3]>,
}

/// Computes pure arithmetic arc geometry parameters for `computeArcGlyphPlacements`.
pub fn compute_arc_glyph_params(widths: &[f64], spacing: f64, curve: f64) -> ArcGlyphParams {
    if widths.is_empty() {
        return ArcGlyphParams {
            total_w: 0.0,
            curved: false,
            sign: 0.0,
            sweep: 0.0,
            radius: 0.0,
            items: Vec::new(),
        };
    }
    let total_widths = widths.iter().copied().fold(0.0_f64, |sum, w| sum + w);
    let total_w = js_max(
        0.0,
        total_widths + widths.len().saturating_sub(1) as f64 * spacing,
    );
    let bend = if curve.is_finite() {
        js_max(CURVE_MIN, js_min(CURVE_MAX, curve))
    } else {
        0.0
    };
    let mut cursor = -total_w / 2.0;
    let mut items = Vec::with_capacity(widths.len());
    if bend.abs() < CURVE_MIN_ABS || total_w <= 0.0 {
        for &w in widths {
            items.push([cursor + w / 2.0, 0.0, 0.0]);
            cursor += w + spacing;
        }
        return ArcGlyphParams {
            total_w,
            curved: false,
            sign: 0.0,
            sweep: 0.0,
            radius: 0.0,
            items,
        };
    }
    let sign = if bend > 0.0 { 1.0 } else { -1.0 };
    let sweep = (bend.abs() / 100.0) * std::f64::consts::PI * ARC_SWEEP_FACTOR;
    let radius = total_w / sweep;
    for &w in widths {
        let s = cursor + w / 2.0;
        let theta = s.abs() / radius;
        let dir = if s < 0.0 {
            -1.0
        } else if s > 0.0 {
            1.0
        } else {
            0.0
        };
        let angle = (s / radius) * sign;
        items.push([theta, dir, angle]);
        cursor += w + spacing;
    }
    ArcGlyphParams {
        total_w,
        curved: true,
        sign,
        sweep,
        radius,
        items,
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LineMetric {
    pub width: f64,
    pub spaced_width: f64,
    pub actual_left: f64,
    pub actual_right: f64,
    pub actual_ascent: f64,
    pub actual_descent: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LayerBoundsInput {
    pub vertical: bool,
    pub size: f64,
    pub leading: f64,
    pub x: f64,
    pub y: f64,
    pub has_box: bool,
    pub box_left: f64,
    pub box_top: f64,
    pub box_width: f64,
    pub box_height: f64,
    pub align: TextAlign,
    pub curve: f64,
    pub stroke: f64,
    pub letter_spacing: f64,
    pub shadow: bool,
    pub has_fill_end: bool,
    pub layer_left: f64,
    pub layer_top: f64,
    pub layer_right: f64,
    pub layer_bottom: f64,
    pub page_width: f64,
    pub page_height: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LayerCanvasBounds {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
    pub width: f64,
    pub height: f64,
    pub has_text_spec: bool,
}

/// Computes tight text ink bounds combined with the PSD layer bounds and
/// stroke padding, plus whether extra styling requires `layer.textSpec`.
pub fn plan_layer_canvas_bounds(
    input: LayerBoundsInput,
    line_metrics: &[LineMetric],
) -> LayerCanvasBounds {
    let (ink_left, ink_top, ink_right, ink_bottom) = if input.vertical
        && input.has_box
        && is_js_truthy_f64(input.box_width)
        && is_js_truthy_f64(input.box_height)
    {
        (
            input.box_left,
            input.box_top,
            input.box_left + input.box_width,
            input.box_top + input.box_height,
        )
    } else {
        let arch_extra =
            if !input.vertical && input.curve.is_finite() && input.curve.abs() >= CURVE_MIN_ABS {
                js_round(
                    input.size * (input.curve.abs() / ARCH_EXTRA_DIVISOR)
                        + input.size * ARCH_EXTRA_BASE_RATIO,
                )
            } else {
                0.0
            };
        let mut left = f64::INFINITY;
        let mut top = f64::INFINITY;
        let mut right = f64::NEG_INFINITY;
        let mut bottom = f64::NEG_INFINITY;
        for (index, m) in line_metrics.iter().enumerate() {
            let baseline = input.y + index as f64 * input.leading;
            let extra_w = js_max(0.0, m.spaced_width - m.width);
            match input.align {
                TextAlign::Left => {
                    left = js_min(left, input.x - m.actual_left);
                    right = js_max(right, input.x + m.actual_right + extra_w);
                }
                TextAlign::Right => {
                    left = js_min(left, input.x - m.actual_left - extra_w);
                    right = js_max(right, input.x + m.actual_right);
                }
                TextAlign::Center => {
                    left = js_min(left, input.x - m.actual_left - extra_w / 2.0);
                    right = js_max(right, input.x + m.actual_right + extra_w / 2.0);
                }
            }
            top = js_min(top, baseline - m.actual_ascent - arch_extra);
            bottom = js_max(bottom, baseline + m.actual_descent + arch_extra);
        }
        (left, top, right, bottom)
    };

    let pad = or_zero(input.stroke).ceil() + LAYER_PAD_BASE;
    let left = js_max(0.0, (js_min(input.layer_left, ink_left) - pad).floor());
    let top = js_max(0.0, (js_min(input.layer_top, ink_top) - pad).floor());
    let right = js_min(
        input.page_width,
        (js_max(input.layer_right, ink_right) + pad).ceil(),
    );
    let bottom = js_min(
        input.page_height,
        (js_max(input.layer_bottom, ink_bottom) + pad).ceil(),
    );

    let has_text_spec = is_js_truthy_f64(input.letter_spacing)
        || input.vertical
        || input.shadow
        || input.has_fill_end
        || is_js_truthy_f64(input.curve);

    LayerCanvasBounds {
        left,
        top,
        right,
        bottom,
        width: right - left,
        height: bottom - top,
        has_text_spec,
    }
}

/// Reduces per-word Canvas 100px text metrics `[width, ascent, descent, left, right]`
/// into normalized `{ above, below, side }` bounds for balloon containment, and
/// the distance between lines, `pitch`: as close as the marks of these words
/// allow. Vietnamese capitals carry marks above and below, how far is up to
/// the font, so one figure for all fonts is too loose for most.
pub fn reduce_glyph_metrics(samples: &[[f64; 5]]) -> [f64; 4] {
    let (mut top, mut bottom) = (0.0_f64, 0.0_f64);
    let mut above = GLYPH_ABOVE_MIN;
    let mut below = GLYPH_BELOW_MIN;
    let mut side = 0.0_f64;
    for &[width, ascent, descent, left, right] in samples {
        top = js_max(top, or_zero(ascent) / GLYPH_MEASURE_SIZE);
        bottom = js_max(bottom, or_zero(descent) / GLYPH_MEASURE_SIZE);
        above = js_max(above, or_zero(ascent) / GLYPH_MEASURE_SIZE);
        below = js_max(below, or_zero(descent) / GLYPH_MEASURE_SIZE);
        side = js_max(
            js_max(side, or_zero(left) / GLYPH_MEASURE_SIZE),
            (or_zero(right) - width) / GLYPH_MEASURE_SIZE,
        );
    }
    [
        above,
        below,
        side,
        (top + bottom + LINE_AIR).clamp(1.0, 1.5),
    ]
}

/// Scale multiplier used when probing larger single-line SFX rooms.
pub fn sfx_scale(is_vi: bool) -> f64 {
    if is_vi { SFX_SCALE_VI } else { SFX_SCALE_OTHER }
}

/// Selects expanded nominal SFX rooms that fitted on a single line and reports
/// whether a re-layout is needed to drop rejected expansions.
pub fn sfx_select_nominal(
    changed: &[bool],
    nominal_positions: &[(usize, usize)],
) -> (Vec<bool>, bool) {
    let mut keep = vec![false; changed.len()];
    for &(index, line_count) in nominal_positions {
        if index < changed.len() && changed[index] && line_count == 1 {
            keep[index] = true;
        }
    }
    let needs_refit = changed.iter().zip(&keep).any(|(&c, &k)| c != k);
    (keep, needs_refit)
}

/// Computes trial font-size caps for expanded single-line SFX entries.
pub fn sfx_trial_limits(
    changed: &[bool],
    base_positions: &[(usize, f64, usize)],
    scale: f64,
) -> Vec<Option<f64>> {
    let mut before: Vec<Option<(f64, usize)>> = vec![None; changed.len()];
    for &(index, size, line_count) in base_positions {
        if index < before.len() {
            before[index] = Some((size, line_count));
        }
    }
    let mut limits = vec![None; changed.len()];
    for (index, &is_changed) in changed.iter().enumerate() {
        if is_changed
            && let Some((size, line_count)) = before[index]
            && line_count == 1
        {
            limits[index] = Some(js_round(size * scale));
        }
    }
    limits
}

/// Accepts trial SFX rooms that stayed single-line and grew larger than their
/// base size, filtering `limits` and reporting whether a final re-layout is needed.
pub fn sfx_select_trial(
    limits: &[Option<f64>],
    base_positions: &[(usize, f64)],
    trial_positions: &[(usize, f64, usize)],
) -> (Vec<bool>, Vec<Option<f64>>, bool) {
    let n = limits.len();
    let mut base_size: Vec<Option<f64>> = vec![None; n];
    for &(index, size) in base_positions {
        if index < n {
            base_size[index] = Some(size);
        }
    }
    let mut fitted = vec![false; n];
    for &(index, size, line_count) in trial_positions {
        if index < n
            && let Some(limit) = limits[index]
            && is_js_truthy_f64(limit)
            && line_count == 1
            && let Some(prev_size) = base_size[index]
            && size > prev_size
        {
            fitted[index] = true;
        }
    }
    let final_limits: Vec<Option<f64>> = limits
        .iter()
        .enumerate()
        .map(|(i, &lim)| if fitted[i] { lim } else { None })
        .collect();
    let needs_refit = limits
        .iter()
        .enumerate()
        .any(|(i, &lim)| lim.is_some_and(is_js_truthy_f64) && !fitted[i]);
    (fitted, final_limits, needs_refit)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum RenderEntryStyleKind {
    None = 0,
    Display = 1,
    AutoMangaVi = 2,
}

#[derive(Clone, Copy, Debug)]
pub struct RenderEntryMeta<'a> {
    pub kind: &'a str,
    pub manual: bool,
    pub room_edited: bool,
    pub has_balloon: bool,
    pub has_shape: bool,
    pub has_style_keys: bool,
    pub font_role: Option<&'a str>,
    pub label: Option<u64>,
    pub outlined_effect: bool,
    pub ja: &'a str,
    /// Size of the printed characters in pixels, when it was read from the
    /// picture because `ja` is empty.
    pub printed: Option<f64>,
    pub source_box: Option<Rect>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct RenderEntryClassification {
    pub kinds: Vec<RenderEntryStyleKind>,
    pub needs_display_font: bool,
}

/// Classifies original entries for `renderPage` into display lettering,
/// automatic Koharu Vietnamese dialogue, or untouched styling.
pub fn classify_render_entries(
    entries: &[RenderEntryMeta<'_>],
    width: f64,
    height: f64,
    family: &str,
    default_font: &str,
    language: &str,
    cleanup_strategy: Option<&str>,
) -> RenderEntryClassification {
    let is_default = family == default_font;
    let automatic_vi = language == "vi" && cleanup_strategy == Some("koharu") && is_default;
    let mut kinds = Vec::with_capacity(entries.len());
    let mut needs_display_font = false;
    for entry in entries {
        let is_display = is_default
            && !entry.has_balloon
            && !entry.manual
            && !entry.has_shape
            && !entry.has_style_keys
            && entry
                .font_role
                .is_none_or(|role| role == "normal" || role == "sfx")
            && entry
                .printed
                .is_none_or(|size| crate::studio::is_display_size(size, width, height))
            && entry.source_box.is_some_and(|box_norm| {
                let force_sfx = entry.kind == "free_text"
                    || entry.label == Some(1)
                    || entry.outlined_effect
                    || entry.font_role == Some("sfx");
                crate::studio::is_display_lettering(box_norm, width, height, entry.ja, force_sfx)
            });
        if is_display {
            needs_display_font = true;
            kinds.push(RenderEntryStyleKind::Display);
            continue;
        }
        let is_auto_vi = automatic_vi
            && entry.kind == "dialogue"
            && !entry.manual
            && !entry.room_edited
            && !entry.has_shape
            && entry
                .font_role
                .is_none_or(|role| role.is_empty() || role == "normal")
            && !entry.has_style_keys;
        kinds.push(if is_auto_vi {
            RenderEntryStyleKind::AutoMangaVi
        } else {
            RenderEntryStyleKind::None
        });
    }
    RenderEntryClassification {
        kinds,
        needs_display_font,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spacing_and_width_clamp_and_track_like_js() {
        assert_eq!(clamp_spacing(0.0), 0.0);
        assert_eq!(clamp_spacing(-10.0), -4.0);
        assert_eq!(clamp_spacing(50.0), 20.0);
        assert_eq!(clamp_spacing(f64::NAN), 0.0);
        assert_eq!(clamp_spacing(f64::INFINITY), 0.0);
        assert_eq!(spaced_text_width(40.0, 4, 0.0), 40.0);
        assert_eq!(spaced_text_width(40.0, 4, 3.0), 49.0);
        assert_eq!(spaced_text_width(5.0, 4, -4.0), 0.0);
        assert_eq!(aligned_text_start_x(100.0, 40.0, TextAlign::Left), 100.0);
        assert_eq!(aligned_text_start_x(100.0, 40.0, TextAlign::Right), 60.0);
        assert_eq!(aligned_text_start_x(100.0, 40.0, TextAlign::Center), 80.0);
        assert_eq!(curved_line_anchor_x(100.0, 40.0, TextAlign::Left), 120.0);
        assert_eq!(curved_line_anchor_x(100.0, 40.0, TextAlign::Right), 80.0);
        assert_eq!(curved_line_anchor_x(100.0, 40.0, TextAlign::Center), 100.0);
    }

    #[test]
    fn vertical_columns_preserve_grapheme_spans_and_edge_cases() {
        assert_eq!(
            layout_vertical_column_spans(&[5, 2], 3.0),
            vec![
                ColumnSpan {
                    line: 0,
                    start: 0,
                    end: 3
                },
                ColumnSpan {
                    line: 0,
                    start: 3,
                    end: 5
                },
                ColumnSpan {
                    line: 1,
                    start: 0,
                    end: 2
                },
            ]
        );
        assert_eq!(
            layout_vertical_column_spans(&[2], 1.0),
            vec![
                ColumnSpan {
                    line: 0,
                    start: 0,
                    end: 1
                },
                ColumnSpan {
                    line: 0,
                    start: 1,
                    end: 2
                },
            ]
        );
        assert_eq!(
            layout_vertical_column_spans(&[4], f64::INFINITY),
            vec![ColumnSpan {
                line: 0,
                start: 0,
                end: 4
            }]
        );
        assert_eq!(
            layout_vertical_column_spans(&[4], f64::NAN),
            vec![ColumnSpan {
                line: 0,
                start: 0,
                end: 0
            }]
        );
        assert_eq!(
            layout_vertical_column_spans(&[0], 3.0),
            vec![ColumnSpan {
                line: 0,
                start: 0,
                end: 0
            }]
        );
    }

    #[test]
    fn arc_glyph_params_stay_flat_below_threshold_and_curve_above() {
        let flat = compute_arc_glyph_params(&[20.0, 20.0, 20.0], 0.0, 0.0);
        assert!(!flat.curved);
        assert_eq!(flat.total_w, 60.0);
        assert_eq!(
            flat.items,
            vec![[-20.0, 0.0, 0.0], [0.0, 0.0, 0.0], [20.0, 0.0, 0.0]]
        );

        let arch_up = compute_arc_glyph_params(&[20.0, 20.0, 20.0, 20.0, 20.0], 2.0, 60.0);
        assert!(arch_up.curved);
        assert_eq!(arch_up.sign, 1.0);
        assert!(arch_up.items[0][2] < 0.0 && arch_up.items[4][2] > 0.0);
        let sagitta = arch_up.radius * (1.0 - (arch_up.sweep / 2.0).cos());
        let center_dy =
            arch_up.sign * (-sagitta * 0.5 + arch_up.radius * (1.0 - arch_up.items[2][0].cos()));
        assert!(center_dy < 0.0);

        let dip_down = compute_arc_glyph_params(&[20.0, 20.0, 20.0, 20.0, 20.0], 2.0, -60.0);
        assert!(dip_down.curved);
        assert_eq!(dip_down.sign, -1.0);
        assert!(dip_down.items[0][2] > 0.0 && dip_down.items[4][2] < 0.0);
        let dip_dy =
            dip_down.sign * (-sagitta * 0.5 + dip_down.radius * (1.0 - dip_down.items[2][0].cos()));
        assert!(dip_dy > 0.0);
    }

    #[test]
    fn vertical_and_horizontal_paint_plans_compute_geometry_shadow_and_rotation() {
        let plan = plan_vertical_paint(
            &[6],
            VerticalPaintInput {
                size: 24.0,
                x: 100.0,
                y: 200.0,
                has_box: true,
                box_left: 50.0,
                box_top: 100.0,
                box_width: 40.0,
                box_height: 120.0,
                letter_spacing: 2.0,
                rotate: 90.0,
                fill: Some([10.0, 20.0, 30.0]),
            },
        );
        assert!(plan.draw_size < 24.0);
        assert_eq!(plan.rotate_deg, 45.0);
        assert!(plan.dark_ink);
        assert_eq!(plan.glyphs.len(), 6);
        assert!(is_vertical_rotate_codepoint('—' as u32));
        assert!(is_vertical_rotate_codepoint('「' as u32));
        assert!(!is_vertical_rotate_codepoint('A' as u32));

        let horiz = plan_horizontal_paint(HorizontalPaintInput {
            line_count: 3,
            size: 20.0,
            leading: 26.0,
            y: 100.0,
            fill: Some([250.0, 250.0, 250.0]),
            rotate: -60.0,
            curve: 1.9,
        });
        assert!(!horiz.dark_ink);
        assert_eq!(horiz.rotate_deg, -45.0);
        assert!(!horiz.curved);
        assert_eq!(horiz.top_y, 87.0);
        assert_eq!(horiz.bottom_y, 165.0);
        assert_eq!(horiz.shadow_blur, 3.0);
        assert_eq!(horiz.shadow_offset_y, 1.0);
    }

    #[test]
    fn layer_bounds_and_glyph_metrics_handle_arch_vertical_and_padding() {
        let bounds = plan_layer_canvas_bounds(
            LayerBoundsInput {
                vertical: false,
                size: 20.0,
                leading: 24.0,
                x: 100.0,
                y: 100.0,
                has_box: false,
                box_left: 0.0,
                box_top: 0.0,
                box_width: 0.0,
                box_height: 0.0,
                align: TextAlign::Center,
                curve: 45.0,
                stroke: 2.5,
                letter_spacing: 2.0,
                shadow: false,
                has_fill_end: false,
                layer_left: 80.0,
                layer_top: 90.0,
                layer_right: 120.0,
                layer_bottom: 110.0,
                page_width: 500.0,
                page_height: 500.0,
            },
            &[LineMetric {
                width: 40.0,
                spaced_width: 46.0,
                actual_left: 20.0,
                actual_right: 20.0,
                actual_ascent: 10.0,
                actual_descent: 10.0,
            }],
        );
        // pad = ceil(2.5) + 2 = 5, arch_extra = round(20 * 1 + 7) = 27
        assert_eq!(bounds.left, 72.0);
        assert_eq!(bounds.top, 58.0);
        assert_eq!(bounds.right, 128.0);
        assert_eq!(bounds.bottom, 142.0);
        assert!(bounds.has_text_spec);

        let reduced = reduce_glyph_metrics(&[[30.0, 62.0, 20.0, 5.0, 34.0]]);
        assert_eq!(reduced, [0.62, 0.5, 0.05, 1.0]);
        // Marks above and below, as in WildWords2: the lines stand just clear of them.
        let [.., pitch] = reduce_glyph_metrics(&[
            [50.0, 57.0, -14.0, 0.0, 50.0],
            [50.0, 25.0, 46.0, 0.0, 50.0],
        ]);
        assert!((pitch - 1.08).abs() < 1e-9, "{pitch}");
    }

    #[test]
    fn sfx_expansion_decisions_hold() {
        assert_eq!(sfx_scale(true), 1.2);
        assert_eq!(sfx_scale(false), 1.5);

        let (keep, refit) = sfx_select_nominal(&[true, true, false], &[(0, 1), (1, 2)]);
        assert_eq!(keep, vec![true, false, false]);
        assert!(refit);

        let limits = sfx_trial_limits(&[true, true], &[(0, 25.0, 1), (1, 20.0, 2)], 1.5);
        assert_eq!(limits, vec![Some(38.0), None]);

        let (fitted, final_limits, need_refit) = sfx_select_trial(
            &[Some(38.0), Some(30.0)],
            &[(0, 25.0), (1, 20.0)],
            &[(0, 32.0, 1), (1, 20.0, 1)],
        );
        assert_eq!(fitted, vec![true, false]);
        assert_eq!(final_limits, vec![Some(38.0), None]);
        assert!(need_refit);
    }

    #[test]
    fn render_entry_classification_distinguishes_display_and_auto_vi() {
        let col = Rect::new(0.0, 0.0, 0.07, 0.24);
        let small = Rect::new(0.1, 0.1, 0.2, 0.2);
        let entries = [
            RenderEntryMeta {
                kind: "dialogue",
                manual: false,
                room_edited: false,
                has_balloon: false,
                has_shape: false,
                has_style_keys: false,
                font_role: None,
                label: None,
                outlined_effect: false,
                ja: "大発見！！",
                printed: None,
                source_box: Some(col),
            },
            RenderEntryMeta {
                kind: "dialogue",
                manual: false,
                room_edited: false,
                has_balloon: true,
                has_shape: false,
                has_style_keys: false,
                font_role: Some("normal"),
                label: None,
                outlined_effect: false,
                ja: "こんにちは",
                printed: None,
                source_box: Some(small),
            },
        ];
        let res = classify_render_entries(
            &entries,
            1000.0,
            1500.0,
            "Arial",
            "Arial",
            "vi",
            Some("koharu"),
        );
        assert!(res.needs_display_font);
        assert_eq!(
            res.kinds,
            vec![
                RenderEntryStyleKind::Display,
                RenderEntryStyleKind::AutoMangaVi,
            ]
        );
    }

    /// Whether an entry on a page of the given size is drawn as display lettering.
    fn display(width: f64, height: f64, change: impl FnOnce(&mut RenderEntryMeta)) -> bool {
        let mut entry = RenderEntryMeta {
            kind: "dialogue",
            manual: false,
            room_edited: false,
            has_balloon: false,
            has_shape: false,
            has_style_keys: false,
            font_role: None,
            label: None,
            outlined_effect: false,
            ja: "大発見！！",
            printed: None,
            source_box: Some(Rect::new(0.0, 0.0, 0.07, 0.24)),
        };
        change(&mut entry);
        classify_render_entries(&[entry], width, height, "Arial", "Arial", "en", None)
            .needs_display_font
    }

    #[test]
    fn explicit_effects_can_be_square_but_must_be_large() {
        let page = |change: fn(&mut RenderEntryMeta), right, bottom| {
            display(1000.0, 1500.0, |entry| {
                change(entry);
                entry.source_box = Some(Rect::new(0.0, 0.0, right, bottom));
            })
        };
        assert!(!page(|_| {}, 0.15, 0.1));
        let hints: [fn(&mut RenderEntryMeta); 4] = [
            |entry| entry.kind = "free_text",
            |entry| entry.font_role = Some("sfx"),
            |entry| entry.label = Some(1),
            |entry| entry.outlined_effect = true,
        ];
        for hint in hints {
            assert!(page(hint, 0.15, 0.1));
            assert!(!page(hint, 0.041, 0.2));
            assert!(!page(hint, 0.119, 0.07));
        }
        // The shape is judged in pixels, so it also depends on the page.
        assert!(display(2000.0, 1000.0, |entry| {
            entry.source_box = Some(Rect::new(0.0, 0.0, 0.09, 0.07));
        }));
    }

    #[test]
    fn balloons_edits_other_roles_and_bad_boxes_are_not_display_lettering() {
        assert!(display(1000.0, 1500.0, |entry| entry.font_role = Some("normal")));
        assert!(display(1000.0, 1500.0, |entry| entry.room_edited = true));
        let changes: [fn(&mut RenderEntryMeta); 10] = [
            |entry| entry.has_balloon = true,
            |entry| entry.manual = true,
            |entry| entry.has_shape = true,
            |entry| entry.has_style_keys = true,
            |entry| entry.font_role = Some("square"),
            |entry| entry.font_role = Some("thought"),
            |entry| entry.source_box = None,
            |entry| entry.source_box = Some(Rect::new(0.0, 0.0, f64::NAN, 0.24)),
            |entry| entry.source_box = Some(Rect::new(0.0, 0.0, 1.2, 0.05)),
            |entry| entry.source_box = Some(Rect::new(0.0, 0.6, 0.07, 0.24)),
        ];
        for change in changes {
            assert!(!display(1000.0, 1500.0, change));
        }
        assert!(!display(0.0, 1500.0, |_| {}));
        assert!(!display(1000.0, f64::INFINITY, |_| {}));
    }
}
