//! Balloon interior scanline contour extraction (`contour_rows`).

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct BalloonContour {
    pub top: f64,
    pub rows: Vec<[f64; 2]>,
}

/// Keep one contiguous interior span per raster row (`alpha >= 128`).
pub fn contour_rows(mask: &[u8], width: usize, height: usize, x: f64, y: f64) -> BalloonContour {
    let mut rows = Vec::with_capacity(height);
    for row in 0..height {
        let mut best_left = 0usize;
        let mut best_right = 0usize;
        let mut start: Option<usize> = None;
        for col in 0..=width {
            let inside = col < width
                && mask
                    .get((row * width + col) * 4 + 3)
                    .is_some_and(|&a| a >= 128);
            if inside && start.is_none() {
                start = Some(col);
            }
            if !inside && let Some(s) = start {
                if col - s > best_right - best_left {
                    best_left = s;
                    best_right = col;
                }
                start = None;
            }
        }
        rows.push([x + best_left as f64, x + best_right as f64]);
    }
    BalloonContour { top: y, rows }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn contour_rows_keeps_longest_contiguous_span_without_bridging() {
        let width = 12;
        let height = 3;
        let mut mask = vec![0u8; width * height * 4];
        for (row, left, right) in [(0, 1, 5), (0, 7, 10), (1, 2, 11)] {
            for x in left..right {
                mask[(row * width + x) * 4 + 3] = 255;
            }
        }
        let result = contour_rows(&mask, width, height, 30.0, 40.0);
        assert_eq!(result.top, 40.0);
        assert_eq!(result.rows, vec![[31.0, 35.0], [32.0, 41.0], [30.0, 30.0]]);
    }
}
