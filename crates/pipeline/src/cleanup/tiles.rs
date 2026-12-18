//! Splitting tall pages (webtoon strips, high-DPI scans) into overlapping
//! bands for the glyph segmentation model, so small text and furigana keep
//! their resolution instead of the whole page shrinking to one input.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Band {
    pub top: usize,
    pub height: usize,
}

/// Pages no taller than 1.65 × their width or 1600 px stay whole. Taller
/// pages get bands of `max(width, max_side, 1280)` px overlapping by 160 px,
/// at most six; the last band always reaches the bottom.
pub fn vertical_bands(width: usize, height: usize, max_side: usize) -> Vec<Band> {
    if width == 0 || height == 0 {
        return Vec::new();
    }
    let whole = vec![Band { top: 0, height }];
    if height as f64 <= width as f64 * 1.65 || height <= 1600 {
        return whole;
    }
    let band = height.min(width.max(max_side.max(1280)));
    if band >= height {
        return whole;
    }
    let last = Band {
        top: height - band,
        height: band,
    };
    let step = (band - 160).max(256);
    let mut bands = Vec::new();
    let mut top = 0;
    while bands.len() < 6 {
        if top + band >= height {
            bands.push(last);
            break;
        }
        bands.push(Band { top, height: band });
        top += step;
    }
    if bands.len() == 6 {
        let end = bands[5];
        if end.top + end.height < height {
            bands[5] = last;
        }
    }
    bands
}

#[cfg(test)]
mod tests {
    use super::{Band, vertical_bands};

    #[test]
    fn manga_pages_stay_whole_and_webtoons_are_covered() {
        assert_eq!(
            vertical_bands(1000, 1400, 1024),
            vec![Band {
                top: 0,
                height: 1400
            }]
        );
        let strip = vertical_bands(800, 3600, 1024);
        assert!(strip.len() >= 3);
        assert_eq!(strip[0].top, 0);
        let end = strip[strip.len() - 1];
        assert_eq!(end.top + end.height, 3600);
        let long = vertical_bands(800, 40_000, 1024);
        assert_eq!(long.len(), 6);
        assert_eq!(
            long[5],
            Band {
                top: 40_000 - 1280,
                height: 1280
            }
        );
        assert!(vertical_bands(0, 10, 1024).is_empty());
    }
}
