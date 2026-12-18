use crate::cleanup::js_round;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CjkRecLang {
    Ko,
    Zh,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SplitTextBox {
    pub left: usize,
    pub top: usize,
    pub right: usize,
    pub bottom: usize,
    pub vertical_chars: Vec<SplitTextBox>,
}

fn is_js_whitespace(ch: char) -> bool {
    matches!(
        ch,
        '\u{0009}'..='\u{000d}'
            | ' '
            | '\u{00a0}'
            | '\u{1680}'
            | '\u{2000}'..='\u{200a}'
            | '\u{2028}'..='\u{2029}'
            | '\u{202f}'
            | '\u{205f}'
            | '\u{3000}'
            | '\u{feff}'
    )
}

/// Parse UTF-8 PP-OCR character dictionary while preserving exact 1-based line alignment.
pub fn parse_pp_ocr_dict(raw: &str) -> Vec<String> {
    let trimmed = raw
        .strip_suffix("\r\n")
        .or_else(|| raw.strip_suffix('\n'))
        .unwrap_or(raw);
    trimmed
        .split('\n')
        .map(|line| line.strip_suffix('\r').unwrap_or(line).to_string())
        .collect()
}

/// Greedy CTC decode for PP-OCR logits or post-softmax outputs.
pub fn decode_pp_ocr_ctc(
    output_data: &[f32],
    time_steps: usize,
    num_classes: usize,
    dict: &[&str],
) -> (String, f64) {
    let mut prev = 0usize;
    let mut raw = String::new();
    let mut conf_sum = 0.0_f64;
    let mut conf_count = 0usize;

    for step in 0..time_steps {
        let offset = step * num_classes;
        if offset + num_classes > output_data.len() {
            break;
        }
        let mut best = 0usize;
        let mut best_val = f64::NEG_INFINITY;
        for c in 0..num_classes {
            let val = f64::from(output_data[offset + c]);
            if val > best_val {
                best_val = val;
                best = c;
            }
        }
        if best != 0 && best != prev {
            let prob = if best_val > 1.001 || best_val < 0.0 {
                let mut exp_sum = 0.0_f64;
                for c in 0..num_classes {
                    exp_sum += (f64::from(output_data[offset + c]) - best_val).exp();
                }
                if exp_sum > 0.0 { 1.0 / exp_sum } else { 0.0 }
            } else {
                best_val.clamp(0.0, 1.0)
            };
            let ch = if best - 1 < dict.len() {
                dict[best - 1]
            } else if best == dict.len() + 1 {
                " "
            } else {
                ""
            };
            if !ch.is_empty() {
                raw.push_str(ch);
                conf_sum += prob;
                conf_count += 1;
            }
        }
        prev = best;
    }

    let mut collapsed = String::with_capacity(raw.len());
    let mut in_ws = false;
    for c in raw.trim_matches(is_js_whitespace).chars() {
        if is_js_whitespace(c) {
            if !in_ws {
                collapsed.push(' ');
                in_ws = true;
            }
        } else {
            collapsed.push(c);
            in_ws = false;
        }
    }
    let confidence = if conf_count > 0 {
        conf_sum / conf_count as f64
    } else {
        0.0
    };
    (collapsed, confidence)
}

fn estimate_background_luminance(rgba: &[u8], width: usize, height: usize) -> i32 {
    let mut hist = [0i32; 256];
    let mut count = 0usize;
    let mut sample = |x: usize, y: usize| {
        let idx = (y * width + x) * 4;
        if rgba[idx + 3] < 16 {
            hist[255] += 1;
            count += 1;
            return;
        }
        let lum = js_round(
            0.299 * f64::from(rgba[idx])
                + 0.587 * f64::from(rgba[idx + 1])
                + 0.114 * f64::from(rgba[idx + 2]),
        )
        .clamp(0.0, 255.0) as usize;
        hist[lum] += 1;
        count += 1;
    };
    for x in 0..width {
        sample(x, 0);
        if height > 1 {
            sample(x, height - 1);
        }
    }
    for y in 1..height.saturating_sub(1) {
        sample(0, y);
        if width > 1 {
            sample(width - 1, y);
        }
    }
    if count == 0 {
        return 255;
    }
    let mid = (count / 2) as i32;
    let mut seen = 0i32;
    for (lum, &h) in hist.iter().enumerate() {
        seen += h;
        if seen > mid {
            return lum as i32;
        }
    }
    255
}

fn find_projection_bands(counts: &[f32], threshold: f64, max_gap: usize) -> Vec<[usize; 2]> {
    let mut raw: Vec<[usize; 2]> = Vec::new();
    let mut start: Option<usize> = None;
    for (i, &c) in counts.iter().enumerate() {
        if f64::from(c) >= threshold {
            if start.is_none() {
                start = Some(i);
            }
        } else if let Some(s) = start.take() {
            raw.push([s, i]);
        }
    }
    if let Some(s) = start {
        raw.push([s, counts.len()]);
    }
    if raw.len() <= 1 {
        return raw;
    }
    let mut merged = vec![raw[0]];
    for curr in raw.into_iter().skip(1) {
        let prev = merged.last_mut().unwrap();
        if curr[0] - prev[1] <= max_gap {
            prev[1] = curr[1];
        } else {
            merged.push(curr);
        }
    }
    merged
}

fn segment_vertical_column_chars(
    ink: &[u8],
    img_width: usize,
    img_height: usize,
    col_left: usize,
    col_right: usize,
    col_top: usize,
    col_bottom: usize,
) -> Vec<SplitTextBox> {
    let col_width = 1.max(col_right - col_left);
    let col_height = 1.max(col_bottom - col_top);
    let mut row_counts = vec![0.0_f32; col_height];
    for y in col_top..col_bottom {
        let mut sum = 0u32;
        let row_off = y * img_width;
        for x in col_left..col_right {
            sum += u32::from(ink[row_off + x]);
        }
        row_counts[y - col_top] = sum as f32;
    }

    let char_bands = find_projection_bands(
        &row_counts,
        1.0,
        1.max(js_round(col_width as f64 * 0.12) as usize),
    );
    if char_bands.len() <= 1 {
        return vec![SplitTextBox {
            left: col_left.saturating_sub(2),
            top: col_top.saturating_sub(2),
            right: img_width.min(col_right + 2),
            bottom: img_height.min(col_bottom + 2),
            vertical_chars: Vec::new(),
        }];
    }

    let max_merged_h = 10.max(js_round(col_width as f64 * 1.28) as usize);
    let min_frag = 4.max(js_round(col_width as f64 * 0.42) as usize);
    let mut combined = vec![[col_top + char_bands[0][0], col_top + char_bands[0][1]]];
    for band in char_bands.into_iter().skip(1) {
        let prev = combined.last_mut().unwrap();
        let next_top = col_top + band[0];
        let next_bottom = col_top + band[1];
        let prev_h = prev[1] - prev[0];
        let next_h = next_bottom - next_top;
        if (prev_h < min_frag || next_h < min_frag) && next_bottom - prev[0] <= max_merged_h {
            prev[1] = next_bottom;
        } else {
            combined.push([next_top, next_bottom]);
        }
    }

    combined
        .into_iter()
        .filter(|[t, b]| b - t >= 4)
        .map(|[t, b]| {
            let mut min_x = col_right;
            let mut max_x = col_left;
            for y in t..b {
                let row_off = y * img_width;
                for x in col_left..col_right {
                    if ink[row_off + x] != 0 {
                        if x < min_x {
                            min_x = x;
                        }
                        if x + 1 > max_x {
                            max_x = x + 1;
                        }
                    }
                }
            }
            if min_x >= max_x {
                min_x = col_left;
                max_x = col_right;
            }
            let pad = 2usize;
            SplitTextBox {
                left: min_x.saturating_sub(pad),
                top: t.saturating_sub(pad),
                right: img_width.min(max_x + pad),
                bottom: img_height.min(b + pad),
                vertical_chars: Vec::new(),
            }
        })
        .collect()
}

pub fn split_bubble_text_lines(
    rgba: &[u8],
    width: usize,
    height: usize,
    lang: CjkRecLang,
) -> (Vec<SplitTextBox>, bool) {
    if width < 4 || height < 4 || rgba.len() < width * height * 4 {
        return (Vec::new(), false);
    }

    let bg_lum = estimate_background_luminance(rgba, width, height);
    let invert_to_dark_on_white = bg_lum < 110;
    let pixel_count = width * height;
    let mut diffs = vec![0.0_f32; pixel_count];
    let mut max_diff = 0.0_f64;

    for (i, diff) in diffs.iter_mut().enumerate() {
        let off = i * 4;
        if rgba[off + 3] < 16 {
            continue;
        }
        let lum = 0.299 * f64::from(rgba[off])
            + 0.587 * f64::from(rgba[off + 1])
            + 0.114 * f64::from(rgba[off + 2]);
        let d = (lum - f64::from(bg_lum)).abs() as f32;
        *diff = d;
        if f64::from(d) > max_diff {
            max_diff = f64::from(d);
        }
    }

    let threshold = 26.0_f64.max(max_diff * 0.30);
    let mut ink = vec![0u8; pixel_count];
    let mut ink_total = 0usize;
    for i in 0..pixel_count {
        if f64::from(diffs[i]) >= threshold {
            ink[i] = 1;
            ink_total += 1;
        }
    }
    if ink_total < 4 {
        return (Vec::new(), invert_to_dark_on_white);
    }

    let mut row_ink = vec![0.0_f32; height];
    let mut col_ink = vec![0.0_f32; width];
    for (y, r_ink) in row_ink.iter_mut().enumerate() {
        let off = y * width;
        let mut sum = 0u32;
        for x in 0..width {
            let v = ink[off + x];
            if v != 0 {
                sum += 1;
                col_ink[x] += 1.0;
            }
        }
        *r_ink = sum as f32;
    }

    let mut smooth_row = vec![0.0_f32; height];
    for y in 0..height {
        let prev = if y > 0 { row_ink[y - 1] } else { row_ink[y] };
        let next = if y + 1 < height {
            row_ink[y + 1]
        } else {
            row_ink[y]
        };
        smooth_row[y] =
            ((f64::from(prev) + 2.0 * f64::from(row_ink[y]) + f64::from(next)) / 4.0) as f32;
    }

    let mut smooth_col = vec![0.0_f32; width];
    for x in 0..width {
        let prev = if x > 0 { col_ink[x - 1] } else { col_ink[x] };
        let next = if x + 1 < width {
            col_ink[x + 1]
        } else {
            col_ink[x]
        };
        smooth_col[x] =
            ((f64::from(prev) + 2.0 * f64::from(col_ink[x]) + f64::from(next)) / 4.0) as f32;
    }

    let row_thresh = 1.0_f64.max(width as f64 * 0.015);
    let h_gap = 2.max(js_round(height as f64 * 0.032) as usize);
    let mut row_bands = find_projection_bands(&smooth_row, row_thresh, h_gap);

    if lang == CjkRecLang::Zh && height as f64 > width as f64 * 1.35 {
        let col_thresh = 1.0_f64.max(height as f64 * 0.018);
        let col_gap = 1.max(js_round(width as f64 * 0.025) as usize);
        let col_bands = find_projection_bands(&smooth_col, col_thresh, col_gap);
        if (1..=4).contains(&col_bands.len()) {
            let mut columns_with_bounds: Vec<SplitTextBox> = col_bands
                .iter()
                .map(|&[l, r]| {
                    let mut top = height;
                    let mut bottom = 0usize;
                    for y in 0..height {
                        let off = y * width;
                        for x in l..r {
                            if ink[off + x] != 0 {
                                if y < top {
                                    top = y;
                                }
                                if y + 1 > bottom {
                                    bottom = y + 1;
                                }
                            }
                        }
                    }
                    SplitTextBox {
                        left: l,
                        top,
                        right: r,
                        bottom,
                        vertical_chars: Vec::new(),
                    }
                })
                .filter(|c| {
                    c.bottom > c.top && (c.bottom - c.top) as f64 > (c.right - c.left) as f64 * 1.55
                })
                .collect();

            let single_tall_horiz_band = row_bands.len() == 1
                && (row_bands[0][1] - row_bands[0][0]) as f64 > width as f64 * 1.35;
            if !columns_with_bounds.is_empty()
                && columns_with_bounds.len() == col_bands.len()
                && (columns_with_bounds.len() >= 2 || single_tall_horiz_band)
            {
                columns_with_bounds.sort_by_key(|a| std::cmp::Reverse(a.left));
                for col in &mut columns_with_bounds {
                    col.vertical_chars = segment_vertical_column_chars(
                        &ink, width, height, col.left, col.right, col.top, col.bottom,
                    );
                }
                return (columns_with_bounds, invert_to_dark_on_white);
            }
        }
    }

    if row_bands.len() > 1 {
        let ref_height = row_bands.iter().map(|[t, b]| b - t).max().unwrap() as f64;
        let max_combo_height = (ref_height * 1.35).max(36.0);
        let mut merged = vec![row_bands[0]];
        for curr in row_bands.into_iter().skip(1) {
            let prev = merged.last_mut().unwrap();
            let prev_h = prev[1] - prev[0];
            let curr_h = curr[1] - curr[0];
            let min_h = prev_h.min(curr_h) as f64;
            if (min_h < ref_height * 0.56 || (lang == CjkRecLang::Ko && min_h < ref_height * 0.65))
                && (curr[1] - prev[0]) as f64 <= max_combo_height
                && curr[0] - prev[1] <= 4.max(js_round(ref_height * 0.35) as usize)
            {
                prev[1] = curr[1];
            } else {
                merged.push(curr);
            }
        }
        row_bands = merged;
    }

    let mut lines = Vec::new();
    for [band_top, band_bottom] in row_bands {
        let band_h = band_bottom - band_top;
        let mut min_x = width;
        let mut max_x = 0usize;
        for y in band_top..band_bottom {
            let off = y * width;
            for x in 0..width {
                if ink[off + x] != 0 {
                    if x < min_x {
                        min_x = x;
                    }
                    if x + 1 > max_x {
                        max_x = x + 1;
                    }
                }
            }
        }
        let band_w = max_x.saturating_sub(min_x);
        if band_h < 5 || band_w < 4 || max_x <= min_x {
            continue;
        }
        let pad_y = 2.max(js_round(band_h as f64 * 0.18) as usize);
        let pad_x = 3.max(js_round(band_h as f64 * 0.25) as usize);
        lines.push(SplitTextBox {
            left: min_x.saturating_sub(pad_x),
            top: band_top.saturating_sub(pad_y),
            right: width.min(max_x + pad_x),
            bottom: height.min(band_bottom + pad_y),
            vertical_chars: Vec::new(),
        });
        if lines.len() >= 14 {
            break;
        }
    }

    if lines.is_empty() && width >= 4 && height >= 5 {
        lines.push(SplitTextBox {
            left: 0,
            top: 0,
            right: width,
            bottom: height,
            vertical_chars: Vec::new(),
        });
    }
    (lines, invert_to_dark_on_white)
}

pub fn build_pp_ocr_line_tensor(
    rgba: &[u8],
    src_width: usize,
    src_height: usize,
    invert_to_dark_on_white: bool,
) -> (Vec<f32>, usize) {
    const H: usize = 48;
    let safe_w = src_width.max(1);
    let safe_h = src_height.max(1);
    let ratio = (safe_w as f64 / safe_h as f64) * H as f64;
    let scaled_w = 1.max(960.min(js_round(ratio) as usize));
    let tensor_width = H.max(960.min(ratio.ceil() as usize));
    let plane = H * tensor_width;
    let mut data = vec![1.0_f32; 3 * plane];

    let scale_x = safe_w as f64 / scaled_w as f64;
    let scale_y = safe_h as f64 / H as f64;

    for y in 0..H {
        let sy = ((y as f64 + 0.5) * scale_y - 0.5)
            .max(0.0)
            .min((safe_h - 1) as f64);
        let y0 = sy.floor() as usize;
        let y1 = (safe_h - 1).min(y0 + 1);
        let fy = sy - y0 as f64;

        for x in 0..scaled_w {
            let sx = ((x as f64 + 0.5) * scale_x - 0.5)
                .max(0.0)
                .min((safe_w - 1) as f64);
            let x0 = sx.floor() as usize;
            let x1 = (safe_w - 1).min(x0 + 1);
            let fx = sx - x0 as f64;

            let i00 = (y0 * safe_w + x0) * 4;
            let i10 = (y0 * safe_w + x1) * 4;
            let i01 = (y1 * safe_w + x0) * 4;
            let i11 = (y1 * safe_w + x1) * 4;

            let w00 = (1.0 - fx) * (1.0 - fy);
            let w10 = fx * (1.0 - fy);
            let w01 = (1.0 - fx) * fy;
            let w11 = fx * fy;

            let a = f64::from(rgba[i00 + 3]) * w00
                + f64::from(rgba[i10 + 3]) * w10
                + f64::from(rgba[i01 + 3]) * w01
                + f64::from(rgba[i11 + 3]) * w11;
            let alpha = a / 255.0;
            let mut r = (f64::from(rgba[i00]) * w00
                + f64::from(rgba[i10]) * w10
                + f64::from(rgba[i01]) * w01
                + f64::from(rgba[i11]) * w11)
                * alpha
                + 255.0 * (1.0 - alpha);
            let mut g = (f64::from(rgba[i00 + 1]) * w00
                + f64::from(rgba[i10 + 1]) * w10
                + f64::from(rgba[i01 + 1]) * w01
                + f64::from(rgba[i11 + 1]) * w11)
                * alpha
                + 255.0 * (1.0 - alpha);
            let mut b = (f64::from(rgba[i00 + 2]) * w00
                + f64::from(rgba[i10 + 2]) * w10
                + f64::from(rgba[i01 + 2]) * w01
                + f64::from(rgba[i11 + 2]) * w11)
                * alpha
                + 255.0 * (1.0 - alpha);

            if invert_to_dark_on_white {
                r = 255.0 - r;
                g = 255.0 - g;
                b = 255.0 - b;
            }

            let dst = y * tensor_width + x;
            data[dst] = ((b / 255.0 - 0.5) / 0.5) as f32;
            data[plane + dst] = ((g / 255.0 - 0.5) / 0.5) as f32;
            data[2 * plane + dst] = ((r / 255.0 - 0.5) / 0.5) as f32;
        }
    }

    (data, tensor_width)
}

pub fn select_auto_lang_indices(regions: &[(bool, f64)]) -> Vec<usize> {
    let mut indices: Vec<usize> = (0..regions.len()).collect();
    indices.sort_by(|&a, &b| {
        let (da, area_a) = regions[a];
        let (db, area_b) = regions[b];
        if da != db {
            if da {
                std::cmp::Ordering::Less
            } else {
                std::cmp::Ordering::Greater
            }
        } else {
            area_b.total_cmp(&area_a)
        }
    });
    indices.truncate(3);
    indices
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ctc_decode_and_line_splitting() {
        let dict_raw = "안\n녕\n하\n세\n요\r\n니\r\n";
        let dict = parse_pp_ocr_dict(dict_raw);
        assert_eq!(dict, vec!["안", "녕", "하", "세", "요", "니"]);
        let dict_refs: Vec<&str> = dict.iter().map(String::as_str).collect();

        let t = 9;
        let c = 8;
        let mut probs = vec![0.0_f32; t * c];
        let picks = [0, 1, 1, 0, 2, 7, 3, 4, 5];
        for (step, &cls) in picks.iter().enumerate() {
            probs[step * c + cls] = 0.95;
        }
        let (text, conf) = decode_pp_ocr_ctc(&probs, t, c, &dict_refs);
        assert_eq!(text, "안녕 하세요");
        assert!(conf > 0.9);

        let (w, h) = (120usize, 90usize);
        let mut dark_buf = vec![0u8; w * h * 4];
        for px in dark_buf.as_chunks_mut::<4>().0 {
            px[0] = 20;
            px[1] = 20;
            px[2] = 20;
            px[3] = 255;
        }
        let paint = |buf: &mut [u8], x0: usize, y0: usize, x1: usize, y1: usize, v: u8| {
            for y in y0..y1 {
                for x in x0..x1 {
                    let i = (y * w + x) * 4;
                    buf[i] = v;
                    buf[i + 1] = v;
                    buf[i + 2] = v;
                }
            }
        };
        paint(&mut dark_buf, 20, 14, 100, 32, 245);
        paint(&mut dark_buf, 24, 54, 96, 72, 245);
        let (lines, invert) = split_bubble_text_lines(&dark_buf, w, h, CjkRecLang::Ko);
        assert!(invert);
        assert_eq!(lines.len(), 2);

        let (data, tensor_w) = build_pp_ocr_line_tensor(&dark_buf, w, h, true);
        assert!(tensor_w >= 48);
        assert!(data[0] > 0.8);

        let (vw, vh) = (80usize, 160usize);
        let mut zh_buf = vec![255u8; vw * vh * 4];
        let paint_zh = |buf: &mut [u8], x0: usize, y0: usize, x1: usize, y1: usize| {
            for y in y0..y1 {
                for x in x0..x1 {
                    let i = (y * vw + x) * 4;
                    buf[i] = 15;
                    buf[i + 1] = 15;
                    buf[i + 2] = 15;
                }
            }
        };
        paint_zh(&mut zh_buf, 50, 15, 68, 42);
        paint_zh(&mut zh_buf, 50, 62, 68, 90);
        paint_zh(&mut zh_buf, 14, 18, 32, 46);
        paint_zh(&mut zh_buf, 14, 65, 32, 95);
        let (zh_lines, invert_zh) = split_bubble_text_lines(&zh_buf, vw, vh, CjkRecLang::Zh);
        assert!(!invert_zh);
        assert_eq!(zh_lines.len(), 2);
        assert!(zh_lines[0].left > zh_lines[1].left);
        assert_eq!(zh_lines[0].vertical_chars.len(), 2);
    }
}
