//! Live-tab frame luma, dHash64, stability/change diffing, auto comic crop,
//! strip overlap, zoom stepping, and edge-clipped dialogue filtering (`live-tab-helpers.ts`).

use crate::bubble_geometry::RawBox;
use crate::text_norm::parse_json;
use serde::{Deserialize, Serialize};

pub const LIVE_STRIP_WIDTH: usize = 24;
pub const LIVE_STRIP_HEIGHT: usize = 240;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct LiveTabCropRegion {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureCropRect {
    pub sx: i32,
    pub sy: i32,
    pub sw: i32,
    pub sh: i32,
    pub out_w: i32,
    pub out_h: i32,
}

#[inline]
fn js_round(x: f64) -> f64 {
    (x + 0.5).floor()
}

pub fn compute_luma_grid_from_rgba(rgba: &[u8], width: f64, height: f64) -> Vec<u8> {
    let total = (js_round(width) * js_round(height)).max(0.0) as usize;
    let mut out = vec![0u8; total];
    for (i, slot) in out.iter_mut().enumerate() {
        let i4 = i * 4;
        if i4 + 2 >= rgba.len() {
            break;
        }
        let y = 0.299 * rgba[i4] as f64 + 0.587 * rgba[i4 + 1] as f64 + 0.114 * rgba[i4 + 2] as f64;
        *slot = (js_round(y) as i32).clamp(0, 255) as u8;
    }
    out
}

pub fn compute_dhash64_from_luma_grid(grid: &[u8], width: usize, height: usize) -> String {
    if grid.is_empty() || width < 2 || height < 1 || grid.len() < width * height {
        return "0000000000000000".to_string();
    }
    const GW: usize = 9;
    const GH: usize = 8;
    let mut sampled = [0.0f64; GW * GH];
    for y in 0..GH {
        let sy =
            (height - 1).min((((y as f64 + 0.5) / GH as f64) * height as f64).floor() as usize);
        for x in 0..GW {
            let sx =
                (width - 1).min((((x as f64 + 0.5) / GW as f64) * width as f64).floor() as usize);
            sampled[y * GW + x] = grid[sy * width + sx] as f64;
        }
    }
    let mut hex = String::with_capacity(16);
    for row in 0..GH {
        let mut byte_val = 0u8;
        for col in 0..8 {
            let idx = row * GW + col;
            if sampled[idx] > sampled[idx + 1] {
                byte_val |= 1 << (7 - col);
            }
        }
        hex.push_str(&format!("{byte_val:02x}"));
    }
    hex
}

pub fn hamming_distance_hex64(a: &str, b: &str) -> u32 {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != 16 || bb.len() != 16 {
        return 64;
    }
    let mut dist = 0u32;
    for i in 0..16 {
        let Some(na) = (ab[i] as char).to_digit(16) else {
            return 64;
        };
        let Some(nb) = (bb[i] as char).to_digit(16) else {
            return 64;
        };
        dist += ((na ^ nb) & 0xf).count_ones();
    }
    dist
}

pub fn compute_frame_diff_score(a: &[u8], b: &[u8]) -> f64 {
    if a.is_empty() || a.len() != b.len() {
        return 1.0;
    }
    let mut sum_delta = 0.0f64;
    let mut changed_cells = 0usize;
    for (&va, &vb) in a.iter().zip(b.iter()) {
        let delta = (va as i32 - vb as i32).abs();
        sum_delta += delta as f64;
        if delta >= 16 {
            changed_cells += 1;
        }
    }
    let mean_norm = sum_delta / (a.len() as f64 * 255.0);
    let changed_ratio = changed_cells as f64 / a.len() as f64;
    0.5 * mean_norm + 0.5 * changed_ratio
}

pub fn is_blank_sample_grid(grid: &[u8]) -> bool {
    if grid.is_empty() {
        return true;
    }
    let mut min_v = 255u8;
    let mut max_v = 0u8;
    for &v in grid {
        min_v = min_v.min(v);
        max_v = max_v.max(v);
    }
    max_v - min_v <= 8
}

pub fn detect_auto_comic_crop_rect(rgba: &[u8], width: f64, height: f64) -> LiveTabCropRegion {
    let w = js_round(width).max(1.0) as usize;
    let h = js_round(height).max(1.0) as usize;
    if w < 8 || h < 8 || rgba.len() < w * h * 4 {
        return LiveTabCropRegion {
            x: 0.0,
            y: 0.0,
            w: 1.0,
            h: 1.0,
        };
    }
    let luma = compute_luma_grid_from_rgba(rgba, w as f64, h as f64);

    let col_uniform = |x: usize| -> bool {
        let mut sum_grad = 0.0f64;
        let mut min_l = 255u8;
        let mut max_l = 0u8;
        let y_start = (h as f64 * 0.08).floor() as usize;
        let y_end = (h as f64 * 0.92).ceil() as usize;
        for y in y_start..y_end {
            let v = luma[y * w + x];
            min_l = min_l.min(v);
            max_l = max_l.max(v);
            if y > y_start {
                sum_grad += (v as i32 - luma[(y - 1) * w + x] as i32).abs() as f64;
            }
        }
        let span = y_end.saturating_sub(y_start).saturating_sub(1).max(1);
        let avg_grad = sum_grad / span as f64;
        avg_grad <= 4.5 && (max_l - min_l) <= 24
    };

    let row_uniform = |y: usize, x_start: usize, x_end: usize| -> bool {
        let mut sum_grad = 0.0f64;
        let mut min_l = 255u8;
        let mut max_l = 0u8;
        for x in x_start..x_end {
            let v = luma[y * w + x];
            min_l = min_l.min(v);
            max_l = max_l.max(v);
            if x > x_start {
                sum_grad += (v as i32 - luma[y * w + (x - 1)] as i32).abs() as f64;
            }
        }
        let span = x_end.saturating_sub(x_start).saturating_sub(1).max(1);
        let avg_grad = sum_grad / span as f64;
        avg_grad <= 5.5 && (max_l - min_l) <= 28
    };

    let max_left_cols = (w as f64 * 0.28).floor() as usize;
    let max_right_cols = (w as f64 * 0.28).floor() as usize;
    let max_top_rows = (h as f64 * 0.14).floor() as usize;
    let max_bot_rows = (h as f64 * 0.08).floor() as usize;

    let mut left_cols = 0usize;
    while left_cols < max_left_cols && col_uniform(left_cols) {
        left_cols += 1;
    }
    let mut right_cols = 0usize;
    while right_cols < max_right_cols && col_uniform(w - 1 - right_cols) {
        right_cols += 1;
    }
    if left_cols < 2 {
        left_cols = 0;
    }
    if right_cols < 2 {
        right_cols = 0;
    }

    let mut left_ratio = (left_cols as f64 / w as f64).min(0.28);
    let mut right_ratio = (right_cols as f64 / w as f64).min(0.28);
    if 1.0 - left_ratio - right_ratio < 0.44 {
        let scale = 0.56 / (left_ratio + right_ratio).max(0.01);
        left_ratio *= scale;
        right_ratio *= scale;
    }

    let x0 = (left_ratio * w as f64).floor().min((w - 2) as f64).max(0.0) as usize;
    let x1 = ((1.0 - right_ratio) * w as f64)
        .ceil()
        .min(w as f64)
        .max((x0 + 2) as f64) as usize;

    let mut top_rows = 0usize;
    while top_rows < max_top_rows && row_uniform(top_rows, x0, x1) {
        top_rows += 1;
    }
    let mut bot_rows = 0usize;
    while bot_rows < max_bot_rows && row_uniform(h - 1 - bot_rows, x0, x1) {
        bot_rows += 1;
    }

    let mut top_ratio = (top_rows as f64 / h as f64).min(0.14);
    let mut bot_ratio = (bot_rows as f64 / h as f64).min(0.08);
    if 1.0 - top_ratio - bot_ratio < 0.72 {
        let scale = 0.28 / (top_ratio + bot_ratio).max(0.01);
        top_ratio *= scale;
        bot_ratio *= scale;
    }

    LiveTabCropRegion {
        x: js_round(left_ratio * 1000.0) / 1000.0,
        y: js_round(top_ratio * 1000.0) / 1000.0,
        w: js_round((1.0 - left_ratio - right_ratio) * 1000.0) / 1000.0,
        h: js_round((1.0 - top_ratio - bot_ratio) * 1000.0) / 1000.0,
    }
}

pub fn compute_capture_crop_rect(
    video_w: f64,
    video_h: f64,
    trim_margins: bool,
    custom_region: Option<LiveTabCropRegion>,
    auto_region: Option<LiveTabCropRegion>,
) -> CaptureCropRect {
    let vw = js_round(video_w).max(1.0);
    let vh = js_round(video_h).max(1.0);
    const MAX_SIDE: f64 = 1600.0;

    let finish = |sx: f64, sy: f64, sw: f64, sh: f64| -> CaptureCropRect {
        let scale = (MAX_SIDE / sw.max(sh)).min(1.0);
        CaptureCropRect {
            sx: sx as i32,
            sy: sy as i32,
            sw: sw as i32,
            sh: sh as i32,
            out_w: js_round(sw * scale).max(1.0) as i32,
            out_h: js_round(sh * scale).max(1.0) as i32,
        }
    };

    if let Some(custom) = custom_region
        && custom.w >= 0.08
        && custom.h >= 0.08
    {
        let cx = custom.x.clamp(0.0, 0.92);
        let cy = custom.y.clamp(0.0, 0.92);
        let cw = custom.w.min(1.0 - cx).max(0.08);
        let ch = custom.h.min(1.0 - cy).max(0.08);
        return finish(
            js_round(vw * cx),
            js_round(vh * cy),
            js_round(vw * cw).max(1.0),
            js_round(vh * ch).max(1.0),
        );
    }

    if trim_margins && let Some(auto) = auto_region {
        let ax = auto.x.clamp(0.0, 0.45);
        let ay = auto.y.clamp(0.0, 0.25);
        let aw = auto.w.min(1.0 - ax).max(0.44);
        let ah = auto.h.min(1.0 - ay).max(0.7);
        return finish(
            js_round(vw * ax),
            js_round(vh * ay),
            js_round(vw * aw).max(1.0),
            js_round(vh * ah).max(1.0),
        );
    }

    let wide = trim_margins && vw / vh >= 1.15;
    let sx = if wide { js_round(vw * 0.11) } else { 0.0 };
    let sy = if wide { js_round(vh * 0.02) } else { 0.0 };
    let sw = if wide {
        js_round(vw * 0.78).max(1.0)
    } else {
        vw
    };
    let sh = if wide {
        js_round(vh * 0.96).max(1.0)
    } else {
        vh
    };
    finish(sx, sy, sw, sh)
}

pub fn find_live_strip_overlap(previous: &[u8], next: &[u8], width: usize) -> usize {
    if width <= 4 || previous.len() != next.len() || !next.len().is_multiple_of(width) {
        return 0;
    }
    let height = next.len() / width;
    let min_rows = (height as f64 * 0.08).ceil() as usize;
    let max_rows = (height as f64 * 0.96).floor() as usize;
    let mut matches: Vec<(usize, f64)> = Vec::new();
    for rows in min_rows..=max_rows {
        let offset = (height - rows) * width;
        let mut error = 0usize;
        let mut textured_rows = 0usize;
        let samples = rows.div_ceil(2) * (width - 4);
        let max_error = 13 * samples;
        let mut y = 0usize;
        while y < rows && error < max_error {
            let mut min_v = 255u8;
            let mut max_v = 0u8;
            for x in 2..(width - 2) {
                let i = y * width + x;
                let value = next[i];
                error += (previous[offset + i] as i32 - value as i32).unsigned_abs() as usize;
                min_v = min_v.min(value);
                max_v = max_v.max(value);
            }
            if max_v - min_v >= 28 {
                textured_rows += 1;
            }
            y += 2;
        }
        if samples > 0
            && (textured_rows as f64) >= (3.0f64).max(rows as f64 / 10.0)
            && error < max_error
        {
            matches.push((rows, error as f64 / samples as f64));
        }
    }
    matches.sort_by(|a, b| a.1.total_cmp(&b.1));
    let Some(&(best_rows, best_err)) = matches.first() else {
        return 0;
    };
    if matches
        .iter()
        .any(|&(r, err)| r.abs_diff(best_rows) > 3 && err <= best_err + 2.0)
    {
        return 0;
    }
    best_rows
}

pub fn step_live_tab_zoom_index(current: usize, step: isize, wrap: bool, len: usize) -> usize {
    if len == 0 {
        return 0;
    }
    let idx = current as isize + step;
    if wrap {
        idx.rem_euclid(len as isize) as usize
    } else {
        idx.clamp(0, (len - 1) as isize) as usize
    }
}

pub fn parse_saved_live_crop(raw: &str) -> Option<LiveTabCropRegion> {
    let crop: LiveTabCropRegion = parse_json(raw)?;
    if [crop.x, crop.y, crop.w, crop.h]
        .iter()
        .all(|v| v.is_finite())
        && crop.x >= 0.0
        && crop.y >= 0.0
        && crop.w >= 0.12
        && crop.h >= 0.12
        && crop.x + crop.w <= 1.001
        && crop.y + crop.h <= 1.001
    {
        Some(crop)
    } else {
        None
    }
}

pub fn is_clipped_live_dialogue(source: RawBox, balloon: Option<RawBox>) -> bool {
    let width = source.right - source.left;
    let height = source.bottom - source.top;
    let at_top = source.top < 0.015;
    let at_bottom = source.bottom > 0.985;
    let small_or_distorted =
        height < 0.06 || width < 0.035 || width > 5.0 * height || height > 8.0 * width;
    ((at_top || at_bottom) && small_or_distorted)
        || balloon.is_some_and(|b| {
            (b.top < 0.015 && source.top < 0.035) || (b.bottom > 0.985 && source.bottom > 0.965)
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dhash_hamming_crop_and_strip_overlap() {
        let dark = vec![0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255];
        let bright = vec![255u8; 16];
        let g_dark = compute_luma_grid_from_rgba(&dark, 2.0, 2.0);
        let g_bright = compute_luma_grid_from_rgba(&bright, 2.0, 2.0);
        assert_eq!(compute_frame_diff_score(&g_dark, &g_dark), 0.0);
        assert_eq!(compute_frame_diff_score(&g_dark, &g_bright), 1.0);
        assert!(is_blank_sample_grid(&g_dark));

        let w = 24usize;
        let h = 240usize;
        let comic: Vec<u8> = (0..w * 500)
            .map(|i| {
                let x = i % w;
                let y = i / w;
                (((x + 17) * (y + 31) * 53) % 256) as u8
            })
            .collect();
        let a = &comic[..w * h];
        let b: Vec<u8> = comic[143 * w..(143 + h) * w]
            .iter()
            .map(|&v| v.saturating_add(4))
            .collect();
        assert_eq!(find_live_strip_overlap(a, &b, w), 97);

        assert!(is_clipped_live_dialogue(
            RawBox {
                left: 0.3,
                top: 0.001,
                right: 0.5,
                bottom: 0.031
            },
            None,
        ));
        assert!(!is_clipped_live_dialogue(
            RawBox {
                left: 0.005,
                top: 0.2,
                right: 0.04,
                bottom: 0.5
            },
            None,
        ));
    }
}
