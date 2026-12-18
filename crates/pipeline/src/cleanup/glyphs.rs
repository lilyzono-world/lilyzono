//! Reading the glyph segmentation model's mask: merging the bands of a tall
//! page, finding where in a box the glyphs are, splitting a block into lines
//! or columns, choosing the text blocks the model proposes, and trimming a
//! drawn mask to its pixels.
//!
//! These were `frontend/local-typeset/automatic-mask.ts`. Masks are RGBA at
//! the model's scale (`sx`, `sy` from page pixels); boxes are page pixels
//! unless a function says otherwise. Arithmetic and rounding follow the old
//! code.

use super::js_round;
use super::windows::Rect;

/// Side of the glyph model's square input.
pub const MODEL_SIDE: f64 = 1024.0;
const SLOT: f64 = MODEL_SIDE / 2.0;

fn area(r: Rect) -> f64 {
    (r.right - r.left) * (r.bottom - r.top)
}

fn shared_area(a: Rect, b: Rect) -> f64 {
    (a.right.min(b.right) - a.left.max(b.left)).max(0.0)
        * (a.bottom.min(b.bottom) - a.top.max(b.top)).max(0.0)
}

/// Halo kept around glyphs of a given size: `span / 14` px, 3 to 6.
pub fn rim(span: f64) -> f64 {
    js_round(span / 14.0).clamp(3.0, 6.0)
}

/// Merges per-band glyph masks of a tall page into one mask scaled to
/// `width` px. Each band is sampled nearest-neighbour onto its rows; where
/// bands overlap the stronger alpha wins, for the mask and for its seeds
/// (the mask before outlined glyphs were completed).
pub struct BandMerge {
    pub width: usize,
    pub height: usize,
    pub rgba: Vec<u8>,
    pub seeds: Vec<u8>,
}

impl BandMerge {
    pub fn new(width: usize, height: usize) -> Self {
        Self {
            width,
            height,
            rgba: vec![0; width * height * 4],
            seeds: vec![0; width * height * 4],
        }
    }

    /// Adds one band's mask and seeds (`band_width` × `band_height` RGBA)
    /// that covers `top..top + span` of a page `page_height` px tall.
    #[allow(clippy::too_many_arguments)]
    pub fn add(
        &mut self,
        rgba: &[u8],
        seeds: &[u8],
        band_width: usize,
        band_height: usize,
        top: f64,
        span: f64,
        page_height: f64,
    ) {
        let (out_w, out_h) = (self.width as f64, self.height as f64);
        if band_width == 0 || band_height == 0 || rgba.len() < band_width * band_height * 4 {
            return;
        }
        let (tw, th) = (band_width as f64, band_height as f64);
        let first = ((top / page_height) * out_h).floor();
        let end = out_h.min((((top + span) / page_height) * out_h).ceil());
        let rows = (end - first).max(1.0);
        let mut oy = first;
        while oy < end {
            let sy = ((((oy - first) / rows) * th).floor()).clamp(0.0, th - 1.0) as usize;
            let row = oy as usize * self.width;
            for ox in 0..self.width {
                let sx = (((ox as f64 / out_w) * tw).floor()).clamp(0.0, tw - 1.0) as usize;
                let from = (sy * band_width + sx) * 4;
                let to = (row + ox) * 4;
                if rgba[from + 3] > self.rgba[to + 3] {
                    self.rgba[to..to + 4].copy_from_slice(&rgba[from..from + 4]);
                }
                if seeds[from + 3] > self.seeds[to + 3] {
                    self.seeds[to..to + 4].copy_from_slice(&seeds[from..from + 4]);
                }
            }
            oy += 1.0;
        }
    }
}

/// Where `page_box` falls on a mask `width` × `height` at scale `sx`, `sy`:
/// `[x0, y0, x1, y1]`, the far edges kept on the mask.
pub fn mask_window(page_box: Rect, sx: f64, sy: f64, width: usize, height: usize) -> [f64; 4] {
    [
        (page_box.left * sx).floor(),
        (page_box.top * sy).floor(),
        (width as f64).min((page_box.right * sx).ceil()),
        (height as f64).min((page_box.bottom * sy).ceil()),
    ]
}

/// The mask window over `page_box` when it holds glyphs: at least 4 masked
/// pixels and 1.5 % of the window, and for free text (lettering on art) no
/// more than 80 %, which would be art rather than glyphs.
pub fn glyph_window(
    mask: &[u8],
    width: usize,
    height: usize,
    page_box: Rect,
    sx: f64,
    sy: f64,
    free_text: bool,
) -> Option<[f64; 4]> {
    let window @ [x0, y0, x1, y1] = mask_window(page_box, sx, sy, width, height);
    let mut ink = 0.0;
    let mut y = y0;
    while y < y1 {
        let mut x = x0;
        while x < x1 {
            if mask[((y as usize) * width + x as usize) * 4 + 3] != 0 {
                ink += 1.0;
            }
            x += 1.0;
        }
        y += 1.0;
    }
    let window_area = (x1 - x0) * (y1 - y0);
    if ink < (window_area * 0.015).max(4.0) || (free_text && ink > 0.8 * window_area) {
        return None;
    }
    Some(window)
}

/// Splits a wide caption into its two to four lines of horizontal text,
/// each as wide as `source`. Returns nothing for narrow boxes or when the
/// rows of ink do not form 2 to 4 lines.
pub fn horizontal_lines(
    mask: &[u8],
    width: usize,
    height: usize,
    source: Rect,
    sx: f64,
    sy: f64,
) -> Vec<Rect> {
    if source.right - source.left < (1.15 * (source.bottom - source.top)).max(110.0) {
        return Vec::new();
    }
    let [x0, y0, x1, y1] = mask_window(source, sx, sy, width, height);
    let min_ink = js_round((x1 - x0) * 0.018).max(2.0);
    let min_gap = js_round((y1 - y0) * 0.045).max(3.0);
    let min_height = js_round((y1 - y0) * 0.12).max(7.0);
    let mut lines = Vec::new();
    let (mut start, mut last) = (y0, y0 - min_gap);
    let mut y = y0;
    while y < y1 {
        let mut ink = 0.0;
        let mut x = x0;
        while x < x1 && ink < min_ink {
            if mask[((y as usize) * width + x as usize) * 4 + 3] >= 128 {
                ink += 1.0;
            }
            x += 1.0;
        }
        if ink >= min_ink {
            if y - last >= min_gap {
                if last - start + 1.0 >= min_height {
                    lines.push((start, last + 1.0));
                }
                start = y;
            }
            last = y;
        }
        y += 1.0;
    }
    if last - start + 1.0 >= min_height {
        lines.push((start, last + 1.0));
    }
    if !(2..=4).contains(&lines.len()) {
        return Vec::new();
    }
    lines
        .into_iter()
        .map(|(first, end)| {
            Rect::new(
                source.left,
                source.top.max(((first - 1.0) / sy).floor()),
                source.right,
                source.bottom.min(((end + 1.0) / sy).ceil()),
            )
        })
        .collect()
}

/// Splits a wide glyph group (mask pixels) in two at its widest empty
/// column of at least 8 px, away from the outer 22 % on each side. Columns
/// with up to two pixels of ink count as empty.
pub fn glyph_columns(mask: &[u8], stride: usize, group: Rect) -> Vec<Rect> {
    let Rect {
        left,
        top,
        right,
        bottom,
    } = group;
    let (width, height) = (right - left, bottom - top);
    if width < 65.0 || width < height * 0.65 {
        return Vec::new();
    }
    let shoulder = (width * 0.22).ceil().max(24.0);
    let mut start: Option<f64> = None;
    let mut gap: Option<(f64, f64)> = None;
    let mut x = left + shoulder;
    while x <= right - shoulder {
        let mut ink = 0;
        let mut y = top;
        while y < bottom && ink <= 2 {
            if mask[((y as usize) * stride + x as usize) * 4 + 3] >= 128 {
                ink += 1;
            }
            y += 1.0;
        }
        if ink <= 2 && x < right - shoulder {
            start.get_or_insert(x);
        } else if let Some(from) = start.take()
            && x - from >= 8.0
            && gap.is_none_or(|(a, b)| x - from > b - a)
        {
            gap = Some((from, x));
        }
        x += 1.0;
    }
    match gap {
        Some((a, b)) => vec![
            Rect::new(left, top, a, bottom),
            Rect::new(b, top, right, bottom),
        ],
        None => Vec::new(),
    }
}

/// A glyph group found outside the detector's boxes: `source` is its page
/// box, `padded` the box its mask is drawn in, `rim` the halo kept.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Candidate {
    pub source: Rect,
    pub padded: Rect,
    pub rim: f64,
}

/// Page boxes for a glyph group given in mask pixels. Parts of a split
/// group keep their sides unpadded so the halves do not overlap.
pub fn candidate(
    group: Rect,
    split: bool,
    sx: f64,
    sy: f64,
    page_width: f64,
    page_height: f64,
) -> Candidate {
    let Rect {
        left,
        top,
        right,
        bottom,
    } = group;
    let source = Rect::new(
        (left / sx).floor(),
        (top / sy).floor(),
        page_width.min((right / sx).ceil()),
        page_height.min((bottom / sy).ceil()),
    );
    let rim = rim((right - left).min(bottom - top));
    let padding = rim + 1.0;
    let padded = Rect::new(
        if split {
            source.left
        } else {
            ((left - padding) / sx).floor().max(0.0)
        },
        ((top - padding) / sy).floor().max(0.0),
        if split {
            source.right
        } else {
            page_width.min(((right + padding) / sx).ceil())
        },
        page_height.min(((bottom + padding) / sy).ceil()),
    );
    Candidate {
        source,
        padded,
        rim,
    }
}

/// A text block the glyph model proposes, in page pixels.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct BlockProposal {
    pub source: Rect,
    pub score: f64,
}

/// The glyph model's block head returned something other than rows of
/// seven finite numbers.
#[derive(Debug, PartialEq, Eq)]
pub struct InvalidBlocks;

/// Japanese text blocks from the model's block head (rows of x, y, w, h
/// at model scale, objectness, English and Japanese scores) that no
/// `claimed` box already covers, best first, without near duplicates, at
/// most `limit` (0 for no limit).
///
/// The old code accepted NaN scores and then sorted them unpredictably; a
/// non-finite value is now an error.
#[allow(clippy::too_many_arguments)]
pub fn block_proposals(
    blocks: &[f32],
    sx: f64,
    sy: f64,
    claimed: &[Rect],
    page_width: f64,
    page_height: f64,
    limit: usize,
) -> Result<Vec<BlockProposal>, InvalidBlocks> {
    if !blocks.len().is_multiple_of(7) {
        return Ok(Vec::new());
    }
    if blocks.iter().any(|v| !v.is_finite()) {
        return Err(InvalidBlocks);
    }
    let mut proposals = Vec::new();
    for row in blocks.as_chunks::<7>().0 {
        let v = |i: usize| f64::from(row[i]);
        let (x, y, w, h) = (v(0), v(1), v(2), v(3));
        let (objectness, english, japanese) = (v(4), v(5), v(6));
        let score = objectness * japanese;
        if score < 0.30 || japanese <= english || w < 9.0 || h < 9.0 {
            continue;
        }
        let source = Rect::new(
            ((x - w / 2.0) / sx).floor().max(0.0),
            ((y - h / 2.0) / sy).floor().max(0.0),
            page_width.min(((x + w / 2.0) / sx).ceil()),
            page_height.min(((y + h / 2.0) / sy).ceil()),
        );
        if source.right <= source.left
            || source.bottom <= source.top
            || area(source) > 0.16 * page_width * page_height
        {
            continue;
        }
        if claimed
            .iter()
            .any(|&b| shared_area(b, source) >= 0.65 * area(source).min(area(b)))
        {
            continue;
        }
        proposals.push(BlockProposal { source, score });
    }
    // Stable, like Array.prototype.sort.
    proposals.sort_by(|a, b| b.score.total_cmp(&a.score));
    let mut unique: Vec<BlockProposal> = Vec::new();
    for candidate in proposals {
        if unique.iter().any(|u| {
            shared_area(u.source, candidate.source)
                >= 0.52 * area(u.source).min(area(candidate.source))
        }) {
            continue;
        }
        unique.push(candidate);
        if unique.len() == limit {
            break;
        }
    }
    Ok(unique)
}

/// The first block whose overlap with `page_box` is at least 60 % of their
/// union.
pub fn matching_block(blocks: &[Rect], page_box: Rect) -> Option<usize> {
    blocks.iter().position(|&source| {
        let shared = shared_area(source, page_box);
        shared >= 0.60 * (area(source) + area(page_box) - shared)
    })
}

/// The page box a glyph mask is read from around `source`: padded by the
/// rim at mask scale, kept on the page.
pub fn region_box(
    source: Rect,
    sx: f64,
    sy: f64,
    page_width: f64,
    page_height: f64,
    rim: f64,
) -> Rect {
    let padding = ((rim + 1.0) / sx.min(sy)).ceil();
    Rect::new(
        (source.left - padding).max(0.0),
        (source.top - padding).max(0.0),
        page_width.min(source.right + padding),
        page_height.min(source.bottom + padding),
    )
}

/// Where up to four page boxes sit in the model's square input: one per
/// quarter, centred.
pub fn atlas_slots(boxes: &[Rect]) -> Vec<Rect> {
    boxes
        .iter()
        .enumerate()
        .map(|(index, b)| {
            let (width, height) = (b.right - b.left, b.bottom - b.top);
            let x = (index % 2) as f64 * SLOT + ((SLOT - width) / 2.0).floor();
            let y = (index / 2) as f64 * SLOT + ((SLOT - height) / 2.0).floor();
            Rect::new(x, y, x + width, y + height)
        })
        .collect()
}

/// Crops of up to 512 px for reading a large caption again at the page's
/// own scale, at most four. `None` when the page fits the model already, the
/// box is over 1600 px, or it covers less than 28 % of the page each way.
pub fn caption_crops(page_box: Rect, page_width: f64, page_height: f64) -> Option<Vec<Rect>> {
    let Rect {
        left,
        top,
        right,
        bottom,
    } = page_box;
    let (w, h) = (right - left, bottom - top);
    if page_width.max(page_height) <= MODEL_SIDE
        || w.max(h) > 1600.0
        || (w / page_width).max(h / page_height) < 0.28
    {
        return None;
    }
    let steps = |start: f64, span: f64| -> Vec<f64> {
        if span <= SLOT {
            return vec![start];
        }
        let count = (span / SLOT).ceil().min(4.0) as usize;
        (0..count)
            .map(|i| {
                if i == count - 1 {
                    start + span - SLOT
                } else {
                    start + js_round((i as f64 * (span - SLOT)) / (count - 1) as f64)
                }
            })
            .collect()
    };
    let mut xs = steps(left, w);
    let mut ys = steps(top, h);
    if xs.len() * ys.len() > 4 {
        if xs.len() >= 2 {
            xs = vec![left, right - SLOT];
        }
        if ys.len() >= 2 && xs.len() * ys.len() > 4 {
            ys = vec![top, bottom - SLOT];
        }
    }
    Some(
        xs.iter()
            .flat_map(|&x| {
                ys.iter()
                    .map(move |&y| Rect::new(x, y, right.min(x + SLOT), bottom.min(y + SLOT)))
            })
            .collect(),
    )
}

/// Sets each alpha to 255 from 128 up and to 0 below.
pub fn threshold_alpha(mask: &mut [u8]) {
    for alpha in mask.iter_mut().skip(3).step_by(4) {
        *alpha = if *alpha >= 128 { 255 } else { 0 };
    }
}

/// Bounds `[x0, y0, x1, y1)` of pixels with alpha 128 or more.
pub fn alpha_bounds(mask: &[u8], width: usize, height: usize) -> Option<[usize; 4]> {
    let (mut x0, mut y0, mut x1, mut y1) = (width, height, 0, 0);
    let mut any = false;
    for y in 0..height {
        for x in 0..width {
            if mask[(y * width + x) * 4 + 3] < 128 {
                continue;
            }
            any = true;
            x0 = x0.min(x);
            y0 = y0.min(y);
            x1 = x1.max(x + 1);
            y1 = y1.max(y + 1);
        }
    }
    any.then_some([x0, y0, x1, y1])
}

/// Copies `[x0, y0, x1, y1)` out of an RGBA image `width` px wide.
pub fn crop(rgba: &[u8], width: usize, [x0, y0, x1, y1]: [usize; 4]) -> Vec<u8> {
    let mut out = Vec::with_capacity((x1 - x0) * (y1 - y0) * 4);
    for y in y0..y1 {
        out.extend_from_slice(&rgba[(y * width + x0) * 4..(y * width + x1) * 4]);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn block(x: f32, y: f32, w: f32, h: f32, obj: f32, jp: f32, en: f32) -> [f32; 7] {
        [x, y, w, h, obj, en, jp]
    }

    #[test]
    fn proposals_skip_claimed_and_weak_blocks() {
        let mut blocks = Vec::new();
        blocks.extend(block(15.0, 25.0, 30.0, 50.0, 0.95, 0.9, 0.1));
        blocks.extend(block(75.0, 90.0, 40.0, 60.0, 0.97, 0.92, 0.51));
        blocks.extend(block(150.0, 150.0, 20.0, 20.0, 0.07, 0.9, 0.0));
        let claimed = [Rect::new(50.0, 60.0, 91.0, 121.0)];
        let found = block_proposals(&blocks, 1.0, 1.0, &claimed, 200.0, 200.0, 12).unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].source, Rect::new(0.0, 0.0, 30.0, 50.0));
        assert_eq!(
            block_proposals(&[f32::NAN; 7], 1.0, 1.0, &[], 200.0, 200.0, 12),
            Err(InvalidBlocks)
        );
    }

    #[test]
    fn caption_lines_split_on_blank_rows() {
        let (w, h) = (200, 60);
        let mut mask = vec![0u8; w * h * 4];
        for y in (5..15).chain(30..40) {
            for x in 10..190 {
                mask[(y * w + x) * 4 + 3] = 255;
            }
        }
        let lines = horizontal_lines(&mask, w, h, Rect::new(0.0, 0.0, 200.0, 60.0), 1.0, 1.0);
        assert_eq!(
            lines,
            vec![
                Rect::new(0.0, 4.0, 200.0, 16.0),
                Rect::new(0.0, 29.0, 200.0, 41.0)
            ]
        );
    }

    #[test]
    fn wide_groups_split_at_the_widest_gap() {
        let (w, h) = (120, 30);
        let mut mask = vec![0u8; w * h * 4];
        for y in 0..h {
            for x in (0..50).chain(70..120) {
                mask[(y * w + x) * 4 + 3] = 255;
            }
        }
        assert_eq!(
            glyph_columns(&mask, w, Rect::new(0.0, 0.0, 120.0, 30.0)),
            vec![
                Rect::new(0.0, 0.0, 50.0, 30.0),
                Rect::new(70.0, 0.0, 120.0, 30.0)
            ]
        );
    }

    #[test]
    fn bands_merge_by_stronger_alpha() {
        let mut merge = BandMerge::new(2, 4);
        merge.add(
            &[9, 9, 9, 100].repeat(4),
            &[1, 1, 1, 50].repeat(4),
            2,
            2,
            0.0,
            2.0,
            4.0,
        );
        merge.add(
            &[7, 7, 7, 200].repeat(4),
            &[2, 2, 2, 10].repeat(4),
            2,
            2,
            1.0,
            3.0,
            4.0,
        );
        assert_eq!(merge.rgba[3], 100);
        assert_eq!(&merge.rgba[8..12], &[7, 7, 7, 200]);
        assert_eq!(merge.seeds[11], 50);
        assert_eq!(merge.rgba[31], 200);
    }

    #[test]
    fn large_captions_get_at_most_four_crops() {
        let crops = caption_crops(Rect::new(0.0, 0.0, 1500.0, 1500.0), 2000.0, 3000.0).unwrap();
        assert_eq!(crops.len(), 4);
        assert_eq!(crops[3], Rect::new(988.0, 988.0, 1500.0, 1500.0));
        assert!(caption_crops(Rect::new(0.0, 0.0, 100.0, 100.0), 900.0, 900.0).is_none());
    }
}
