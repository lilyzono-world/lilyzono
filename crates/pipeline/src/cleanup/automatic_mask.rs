//! Pure glyph segmentation post-processing: column splitting, block proposal
//! NMS, horizontal line splitting, and multi-tile merging.

use super::js_round;

pub fn split_glyph_columns(
    rgba: &[u8],
    stride: usize,
    left: usize,
    top: usize,
    right: usize,
    bottom: usize,
) -> Vec<[usize; 4]> {
    if right <= left || bottom <= top || stride == 0 {
        return Vec::new();
    }
    let width = right - left;
    let height = bottom - top;
    if width < 65 || (width as f64) < (height as f64) * 0.65 {
        return Vec::new();
    }
    if ((bottom - 1) * stride + right) * 4 > rgba.len() {
        return Vec::new();
    }
    let shoulder = 24usize.max((width as f64 * 0.22).ceil() as usize);
    let mut start: Option<usize> = None;
    let mut gap: Option<[usize; 2]> = None;
    let x_start = left + shoulder;
    let x_end = right.saturating_sub(shoulder);
    for x in x_start..=x_end {
        let mut ink = 0usize;
        for y in top..bottom {
            if ink > 2 {
                break;
            }
            if rgba[(y * stride + x) * 4 + 3] >= 128 {
                ink += 1;
            }
        }
        if ink <= 2 && x < x_end {
            if start.is_none() {
                start = Some(x);
            }
        } else if let Some(s) = start {
            if x - s >= 8 && gap.is_none_or(|g| x - s > g[1] - g[0]) {
                gap = Some([s, x]);
            }
            start = None;
        }
    }
    let Some([g0, g1]) = gap else {
        return Vec::new();
    };
    vec![[left, top, g0, bottom], [g1, top, right, bottom]]
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct GlyphBlockProposal {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
    pub score: f64,
}

fn box_area(b: [i32; 4]) -> f64 {
    f64::from(b[2] - b[0]) * f64::from(b[3] - b[1])
}

fn shared_area(a: [i32; 4], b: [i32; 4]) -> f64 {
    let w = (a[2].min(b[2]) - a[0].max(b[0])).max(0);
    let h = (a[3].min(b[3]) - a[1].max(b[1])).max(0);
    f64::from(w) * f64::from(h)
}

pub fn detected_glyph_blocks(
    blocks: &[f32],
    sx: f64,
    sy: f64,
    claimed: &[[i32; 4]],
    image_width: i32,
    image_height: i32,
    limit: usize,
) -> Vec<GlyphBlockProposal> {
    if blocks.is_empty() || !blocks.len().is_multiple_of(7) {
        return Vec::new();
    }
    let max_area = 0.16 * f64::from(image_width) * f64::from(image_height);
    let mut proposals: Vec<GlyphBlockProposal> = Vec::new();
    for chunk in blocks.as_chunks::<7>().0 {
        let x = f64::from(chunk[0]);
        let y = f64::from(chunk[1]);
        let w = f64::from(chunk[2]);
        let h = f64::from(chunk[3]);
        let english = f64::from(chunk[5]);
        let japanese = f64::from(chunk[6]);
        let score = f64::from(chunk[4]) * japanese;
        if score < 0.30 || japanese <= english || w < 9.0 || h < 9.0 {
            continue;
        }
        let left = 0.max(((x - w / 2.0) / sx).floor() as i32);
        let top = 0.max(((y - h / 2.0) / sy).floor() as i32);
        let right = image_width.min(((x + w / 2.0) / sx).ceil() as i32);
        let bottom = image_height.min(((y + h / 2.0) / sy).ceil() as i32);
        if right <= left || bottom <= top {
            continue;
        }
        let src = [left, top, right, bottom];
        let src_area = box_area(src);
        if src_area > max_area {
            continue;
        }
        if claimed
            .iter()
            .any(|&box_rect| shared_area(box_rect, src) >= 0.65 * src_area.min(box_area(box_rect)))
        {
            continue;
        }
        proposals.push(GlyphBlockProposal {
            left,
            top,
            right,
            bottom,
            score,
        });
    }
    proposals.sort_by(|a, b| b.score.total_cmp(&a.score));
    let mut unique: Vec<GlyphBlockProposal> = Vec::new();
    for candidate in proposals {
        let cand_box = [
            candidate.left,
            candidate.top,
            candidate.right,
            candidate.bottom,
        ];
        if unique.iter().any(|u| {
            let u_box = [u.left, u.top, u.right, u.bottom];
            shared_area(u_box, cand_box) >= 0.52 * box_area(u_box).min(box_area(cand_box))
        }) {
            continue;
        }
        unique.push(candidate);
        if unique.len() == limit {
            break;
        }
    }
    unique
}

pub fn matching_glyph_block(blocks: &[[i32; 4]], target: [i32; 4]) -> Option<usize> {
    let target_area = box_area(target);
    blocks.iter().position(|&source| {
        let shared = shared_area(source, target);
        shared >= 0.60 * (box_area(source) + target_area - shared)
    })
}

pub fn horizontal_glyph_lines(
    rgba: &[u8],
    canvas_width: usize,
    canvas_height: usize,
    sx: f64,
    sy: f64,
    source: [i32; 4],
) -> Vec<[i32; 4]> {
    let [left, top, right, bottom] = source;
    if f64::from(right - left) < 110.0_f64.max(1.15 * f64::from(bottom - top)) {
        return Vec::new();
    }
    let x0 = (f64::from(left) * sx).floor().max(0.0) as usize;
    let x1 = canvas_width.min((f64::from(right) * sx).ceil().max(0.0) as usize);
    let y0 = (f64::from(top) * sy).floor().max(0.0) as usize;
    let y1 = canvas_height.min((f64::from(bottom) * sy).ceil().max(0.0) as usize);
    if x1 <= x0 || y1 <= y0 || canvas_width * canvas_height * 4 != rgba.len() {
        return Vec::new();
    }
    let min_ink = 2usize.max(js_round((x1 - x0) as f64 * 0.018) as usize);
    let min_gap = 3usize.max(js_round((y1 - y0) as f64 * 0.045) as usize);
    let min_height = 7usize.max(js_round((y1 - y0) as f64 * 0.12) as usize);
    let mut lines: Vec<[usize; 2]> = Vec::new();
    let mut start = y0;
    let mut last = y0 as isize - min_gap as isize;
    for y in y0..y1 {
        let mut ink = 0usize;
        for x in x0..x1 {
            if ink >= min_ink {
                break;
            }
            if rgba[(y * canvas_width + x) * 4 + 3] >= 128 {
                ink += 1;
            }
        }
        if ink < min_ink {
            continue;
        }
        if (y as isize) - last >= min_gap as isize {
            if last - (start as isize) + 1 >= min_height as isize {
                lines.push([start, (last + 1) as usize]);
            }
            start = y;
        }
        last = y as isize;
    }
    if last - (start as isize) + 1 >= min_height as isize {
        lines.push([start, (last + 1) as usize]);
    }
    if lines.len() < 2 || lines.len() > 4 {
        return Vec::new();
    }
    lines
        .into_iter()
        .map(|[first, end]| {
            [
                left,
                top.max((((first as f64) - 1.0) / sy).floor() as i32),
                right,
                bottom.min((((end as f64) + 1.0) / sy).ceil() as i32),
            ]
        })
        .collect()
}

pub struct GlyphTileGeometry {
    pub tile_width: usize,
    pub tile_height_px: usize,
    pub out_width: usize,
    pub out_height: usize,
    pub tile_top: f64,
    pub tile_height: f64,
    pub image_height: f64,
}

pub fn merge_glyph_tile(
    tile_rgba: &[u8],
    tile_seeds: &[u8],
    merged_rgba: &mut [u8],
    merged_seeds: &mut [u8],
    geom: &GlyphTileGeometry,
) -> bool {
    let t_w = geom.tile_width;
    let t_h = geom.tile_height_px;
    let out_w = geom.out_width;
    let out_h = geom.out_height;
    let tile_top = geom.tile_top;
    let tile_height = geom.tile_height;
    let image_height = geom.image_height;
    let Some(t_len) = t_w.checked_mul(t_h).and_then(|a| a.checked_mul(4)) else {
        return false;
    };
    let Some(out_len) = out_w.checked_mul(out_h).and_then(|a| a.checked_mul(4)) else {
        return false;
    };
    if t_w == 0
        || t_h == 0
        || out_w == 0
        || out_h == 0
        || image_height <= 0.0
        || tile_rgba.len() != t_len
        || tile_seeds.len() != t_len
        || merged_rgba.len() != out_len
        || merged_seeds.len() != out_len
    {
        return false;
    }
    let out_top = ((tile_top / image_height) * out_h as f64).floor().max(0.0) as usize;
    let out_bottom = out_h.min(
        (((tile_top + tile_height) / image_height) * out_h as f64)
            .ceil()
            .max(0.0) as usize,
    );
    let span_y = 1usize.max(out_bottom.saturating_sub(out_top)) as f64;
    for oy in out_top..out_bottom {
        let sy = (t_h - 1).min(
            (((oy - out_top) as f64 / span_y) * t_h as f64)
                .floor()
                .max(0.0) as usize,
        );
        for ox in 0..out_w {
            let sx =
                (t_w - 1).min(((ox as f64 / out_w as f64) * t_w as f64).floor().max(0.0) as usize);
            let src4 = (sy * t_w + sx) * 4;
            let dst4 = (oy * out_w + ox) * 4;
            let src_a = tile_rgba[src4 + 3];
            if src_a > merged_rgba[dst4 + 3] {
                merged_rgba[dst4..dst4 + 4].copy_from_slice(&tile_rgba[src4..src4 + 4]);
            }
            let seed_a = tile_seeds[src4 + 3];
            if seed_a > merged_seeds[dst4 + 3] {
                merged_seeds[dst4..dst4 + 4].copy_from_slice(&tile_seeds[src4..src4 + 4]);
            }
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_two_columns_with_clear_vertical_gap() {
        let stride = 120usize;
        let h = 100usize;
        let mut rgba = vec![0u8; stride * h * 4];
        for y in 10..90 {
            for x in (15..40).chain(70..95) {
                rgba[(y * stride + x) * 4 + 3] = 255;
            }
        }
        let cols = split_glyph_columns(&rgba, stride, 10, 10, 100, 90);
        assert_eq!(cols, vec![[10, 10, 40, 90], [70, 10, 100, 90]]);
    }

    #[test]
    fn detects_japanese_blocks_with_nms_and_claimed_suppression() {
        let blocks: [f32; 21] = [
            // English > Japanese -> skipped
            100.0, 100.0, 40.0, 40.0, 0.9, 0.8, 0.7, // Strong Japanese block
            200.0, 200.0, 60.0, 40.0, 0.9, 0.1, 0.8,
            // Overlapping weaker duplicate -> suppressed by NMS
            202.0, 202.0, 60.0, 40.0, 0.7, 0.1, 0.8,
        ];
        let out = detected_glyph_blocks(&blocks, 1.0, 1.0, &[], 500, 500, 12);
        assert_eq!(out.len(), 1);
        assert_eq!(
            [out[0].left, out[0].top, out[0].right, out[0].bottom],
            [170, 180, 230, 220]
        );
    }

    #[test]
    fn horizontal_lines_detects_two_bands() {
        let w = 200usize;
        let h = 80usize;
        let mut rgba = vec![0u8; w * h * 4];
        for y in (10..25).chain(45..60) {
            for x in 10..180 {
                rgba[(y * w + x) * 4 + 3] = 255;
            }
        }
        let lines = horizontal_glyph_lines(&rgba, w, h, 1.0, 1.0, [0, 0, 200, 80]);
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0], [0, 9, 200, 26]);
        assert_eq!(lines[1], [0, 44, 200, 61]);
    }
}
