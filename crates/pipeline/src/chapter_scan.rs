//! Assemble downward window captures without retaining a whole chapter. A scroll
//! is committed only if the previous and current view have a unique overlap.

use image::{RgbaImage, imageops};
use std::ops::Range;

#[derive(Copy, Debug, Clone, PartialEq, Eq)]
pub enum ScanStatus {
    Added,
    Duplicate,
    /// No reliable overlap. Retry from the last accepted view with a smaller step.
    Gap,
}

#[derive(Debug)]
pub struct ScanPage {
    pub image: RgbaImage,
    /// At least one boundary may cut through artwork.
    pub review: bool,
}

pub struct ChapterScan {
    paged: bool,
    split: bool,
    rtl: bool,
    previous: Option<RgbaImage>,
    viewport: Option<Range<usize>>,
    strip: Strip,
}

impl ChapterScan {
    /// In paged mode each distinct capture is a page turn. Only landscape
    /// turns are split, and the middle column of an odd spread stays on the right.
    pub fn new(paged: bool, split: bool, rtl: bool) -> Self {
        Self {
            paged,
            split,
            rtl,
            previous: None,
            viewport: None,
            strip: Strip::default(),
        }
    }

    pub fn push(&mut self, frame: RgbaImage) -> Result<(ScanStatus, Vec<ScanPage>), String> {
        let (w, h) = frame.dimensions();
        if w == 0 || h == 0 {
            return Err("Select a non-empty capture area.".into());
        }
        if self.previous.as_ref().is_some_and(|previous| {
            previous.dimensions() == frame.dimensions()
                && unchanged(
                    previous,
                    &frame,
                    self.viewport.clone().unwrap_or(0..h as usize),
                )
        }) {
            return Ok((ScanStatus::Duplicate, Vec::new()));
        }
        let mut pages = Vec::new();
        if self.paged {
            if self.split && w > h {
                let mid = w / 2;
                for (x, width) in [(0, mid), (mid, w - mid)] {
                    pages.push(ScanPage {
                        image: imageops::crop_imm(&frame, x, 0, width, h).to_image(),
                        review: false,
                    });
                }
                if self.rtl {
                    pages.reverse();
                }
            } else {
                pages.push(ScanPage {
                    image: frame.clone(),
                    review: false,
                });
            }
        } else if let Some(prev) = &self.previous {
            if prev.dimensions() != frame.dimensions() {
                return Err(
                    "Capture size changed. Restore the original area or start a new scan.".into(),
                );
            }
            // Delay the first strip until movement distinguishes fixed chrome
            // from content. Keep the same viewport across later blank gutters.
            let mut view = self
                .viewport
                .clone()
                .unwrap_or_else(|| moving_rows(prev, &frame));
            let Some(step) = displacement(prev, &frame, view.clone()) else {
                return Ok((ScanStatus::Gap, pages));
            };
            if self.viewport.is_none() {
                // A stationary edge can extend into a white margin. Keep rows
                // that also agree in *document* coordinates, not just on screen.
                while view.start > 0
                    && row(prev, view.start - 1 + step) == row(&frame, view.start - 1)
                {
                    view.start -= 1;
                }
                while view.end < h as usize && row(prev, view.end) == row(&frame, view.end - step) {
                    view.end += 1;
                }
                self.strip.append(prev, view.clone(), &mut pages);
                self.viewport = Some(view.clone());
            }
            self.strip
                .append(&frame, view.end - step..view.end, &mut pages);
        }
        self.previous = Some(frame);
        Ok((ScanStatus::Added, pages))
    }

    /// Drain the tail once. A single capture has no evidence of fixed bars.
    pub fn finish(&mut self) -> Vec<ScanPage> {
        let mut pages = Vec::new();
        let Some(last) = self.previous.take() else {
            return pages;
        };
        if !self.paged {
            if self.viewport.take().is_none() {
                self.strip
                    .append(&last, 0..last.height() as usize, &mut pages);
            }
            pages.push(self.strip.take(last.width(), self.strip.bytes.len(), false));
        }
        pages
    }
}

fn row(frame: &RgbaImage, y: usize) -> &[u8] {
    let stride = frame.width() as usize * 4;
    &frame.as_raw()[y * stride..(y + 1) * stride]
}

// Ignore isolated capture specks, but not small scrolls: count changed pixels,
// not their mean intensity, and never replace the accepted reference on a tie.
fn unchanged(a: &RgbaImage, b: &RgbaImage, view: Range<usize>) -> bool {
    let mut budget = view.len() * a.width() as usize / 2000;
    for y in view {
        let (old, new) = (row(a, y), row(b, y));
        if old != new {
            for (p, q) in old.as_chunks::<4>().0.iter().zip(new.as_chunks::<4>().0) {
                if p[..3] != q[..3] {
                    if budget == 0 {
                        return false;
                    }
                    budget -= 1;
                }
            }
        }
    }
    true
}

fn moving_rows(a: &RgbaImage, b: &RgbaImage) -> Range<usize> {
    let height = a.height() as usize;
    let fixed = |&y: &usize| row(a, y) == row(b, y);
    let top = (0..height / 4).take_while(fixed).count();
    let bottom = (0..height).rev().take(height / 4).take_while(fixed).count();
    top..height - bottom
}

// Sample columns, not rows: a one-pixel vertical step must be distinguishable.
// Keep RGB so equal-luma artwork can still establish a match.
const SAMPLES: usize = 48;
type Profile = [u8; SAMPLES * 3];

fn profiles(frame: &RgbaImage, view: Range<usize>) -> Vec<Profile> {
    let w = frame.width() as usize;
    view.map(|y| {
        let line = row(frame, y);
        let mut profile = [0; SAMPLES * 3];
        for (i, sample) in profile.as_chunks_mut::<3>().0.iter_mut().enumerate() {
            let x = (2 * i + 1) * w / (2 * SAMPLES);
            sample.copy_from_slice(&line[x * 4..x * 4 + 3]);
        }
        profile
    })
    .collect()
}

fn distance(a: &Profile, b: &Profile) -> u64 {
    if a == b {
        return 0;
    }
    a.iter().zip(b).map(|(&x, &y)| x.abs_diff(y) as u64).sum()
}

/// Compare every suffix/prefix alignment, scoring residual error relative to
/// vertical contrast. A nearly blank match must not win just because it has
/// little ink. Accumulate contrast as the overlap grows to reject bad offsets
/// early, without constructing an image or a score matrix for each offset.
fn displacement(prev: &RgbaImage, next: &RgbaImage, view: Range<usize>) -> Option<usize> {
    let h = view.len();
    let a = profiles(prev, view.clone());
    let b = profiles(next, view.clone());
    let mut energy = [0u64; 2];
    let mut changes = [0; 2];
    let mut best = f64::INFINITY;
    let mut second = f64::INFINITY;
    let mut step = 0;
    for len in 2..h {
        let start = h - len;
        let deltas = [
            distance(&a[start], &a[start + 1]),
            distance(&b[len - 2], &b[len - 1]),
        ];
        for i in 0..2 {
            energy[i] += deltas[i];
            changes[i] += usize::from(deltas[i] != 0);
        }
        if len < (h / 8).max(6) || changes[0].min(changes[1]) < 3 {
            continue;
        }
        let contrast = energy[0].min(energy[1]);
        // At most four intensity levels on average and less than half the
        // cost of moving a row. Keep marginal runners-up for the tie check.
        let limit = (contrast / 2).min(4 * len as u64 * (SAMPLES * 3) as u64);
        let mut error = 0;
        for (old, new) in a[start..].iter().zip(&b) {
            error += distance(old, new);
            if error > limit {
                break;
            }
        }
        if error > limit {
            continue;
        }
        let score = error as f64 / contrast as f64;
        if score < best {
            second = best;
            best = score;
            step = start;
        } else {
            second = second.min(score);
        }
        if second == 0.0 {
            return None; // Repeating pattern: even two perfect matches disagree.
        }
    }
    if best >= 0.30 || second <= best * 1.4 + 0.04 {
        return None;
    }
    // Validate the winner across the full width. Repeated linework or a
    // grid can otherwise align at every sampled column but nowhere else.
    let mut budget = (h - step) as u64 * prev.width() as u64 * 3 * 4;
    for y in view.start..view.end - step {
        let (old, new) = (row(prev, y + step), row(next, y));
        if old != new {
            for (p, q) in old.as_chunks::<4>().0.iter().zip(new.as_chunks::<4>().0) {
                for c in 0..3 {
                    budget = budget.checked_sub(p[c].abs_diff(q[c]) as u64)?;
                }
            }
        }
    }
    Some(step)
}

#[derive(Default)]
struct Strip {
    bytes: Vec<u8>,
    review_top: bool,
}

impl Strip {
    fn append(&mut self, frame: &RgbaImage, rows: Range<usize>, pages: &mut Vec<ScanPage>) {
        let w = frame.width() as usize;
        let stride = w * 4;
        // Aim for a portrait page. Limit the search window to 6 MP even on
        // wide displays; stream tall inputs in chunks rather than buffering all.
        let target = (w * 3 / 2).clamp(64, 4096).min((4_000_000 / w).max(2));
        let capacity = (target + target / 2) * stride;
        let mut src = &frame.as_raw()[rows.start * stride..rows.end * stride];
        while !src.is_empty() {
            let count = src.len().min(capacity - self.bytes.len());
            self.bytes.extend_from_slice(&src[..count]);
            src = &src[count..];
            if self.bytes.len() == capacity {
                let (y, review) = choose_cut(&self.bytes, stride, target);
                pages.push(self.take(frame.width(), y * stride, review));
            }
        }
    }

    fn take(&mut self, width: u32, end: usize, review_bottom: bool) -> ScanPage {
        let rest = self.bytes.split_off(end);
        let pixels = std::mem::replace(&mut self.bytes, rest);
        let height = end / (width as usize * 4);
        let review = self.review_top || review_bottom;
        self.review_top = review_bottom;
        ScanPage {
            image: RgbaImage::from_raw(width, height as u32, pixels).expect("whole RGBA rows"),
            review,
        }
    }
}

/// Evaluate both sides of the seam. A flat gap beats even a faint edge;
/// otherwise minimize horizontal and vertical detail and flag both pages.
fn choose_cut(bytes: &[u8], stride: usize, target: usize) -> (usize, bool) {
    let mut best = (true, u64::MAX, usize::MAX);
    let mut cut = target;
    for y in target - target / 3..=target + target / 3 {
        let above = &bytes[(y - 1) * stride..y * stride];
        let below = &bytes[y * stride..(y + 1) * stride];
        let mut detail = 0u64;
        let mut flat = true;
        for x in (0..stride).step_by(4) {
            for c in 0..3 {
                let i = x + c;
                flat &= above[i].abs_diff(above[c]) <= 8 && below[i].abs_diff(above[c]) <= 8;
                detail += above[i].abs_diff(below[i]) as u64;
                if x > 0 {
                    detail += above[i].abs_diff(above[i - 4]) as u64;
                    detail += below[i].abs_diff(below[i - 4]) as u64;
                }
            }
        }
        let score = (!flat, detail, y.abs_diff(target));
        if score < best {
            best = score;
            cut = y;
        }
    }
    (cut, best.0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgba;

    fn art(x: u32, y: u32) -> Rgba<u8> {
        let n = (y * 7777 + x).wrapping_mul(0x9e37_79b9);
        Rgba([(n >> 24) as u8, (n >> 13) as u8, (n >> 6) as u8, 255])
    }

    fn capture(offset: u32) -> RgbaImage {
        RgbaImage::from_fn(73, 100, |x, y| match y {
            0..=6 | 91.. => Rgba([x as u8, y as u8, 0, 255]),
            _ => art(x, offset + y - 7),
        })
    }

    fn assert_rows(pages: &[ScanPage], expected: &RgbaImage) {
        let mut y = 0;
        for page in pages {
            assert_eq!(page.image.width(), expected.width());
            assert_ne!(page.image.height(), 0);
            for i in 0..page.image.height() as usize {
                assert_eq!(row(&page.image, i), row(expected, y), "document row {y}");
                y += 1;
            }
        }
        assert_eq!(y, expected.height() as usize);
    }

    #[test]
    fn streams_every_row_once_despite_fixed_bars_duplicates_and_retry() {
        let mut scan = ChapterScan::new(false, false, false);
        let mut pages = Vec::new();
        for offset in [0, 1, 53, 120, 185, 235, 251, 299, 357, 422] {
            let (status, ready) = scan.push(capture(offset)).unwrap();
            assert_eq!(status, ScanStatus::Added, "offset {offset}");
            pages.extend(ready);
            assert!(scan.strip.bytes.len() < 73 * 4 * 163);
            for (pos, expected) in [
                (offset, ScanStatus::Duplicate),
                (offset + 200, ScanStatus::Gap),
            ] {
                let (status, ready) = scan.push(capture(pos)).unwrap();
                assert_eq!(status, expected);
                assert!(ready.is_empty());
            }
        }
        assert!(pages.len() >= 3);
        pages.extend(scan.finish());
        assert_rows(&pages, &RgbaImage::from_fn(73, 422 + 84, art));
        assert!(scan.finish().is_empty());
    }

    #[test]
    fn checks_pixels_between_sampled_columns_and_ignores_isolated_specks() {
        let mut scan = ChapterScan::new(false, false, false);
        let first = RgbaImage::from_fn(96, 84, art);
        scan.push(first.clone()).unwrap();
        let mut speck = first.clone();
        speck.put_pixel(19, 50, Rgba([255; 4]));
        assert_eq!(scan.push(speck).unwrap().0, ScanStatus::Duplicate);
        // Sampled odd columns suggest a perfect 30px scroll. The rest disagree.
        let false_match = RgbaImage::from_fn(96, 84, |x, y| {
            if x % 2 == 1 {
                art(x, y + 30)
            } else {
                Rgba([0; 4])
            }
        });
        assert_eq!(scan.push(false_match).unwrap().0, ScanStatus::Gap);
        assert_rows(&scan.finish(), &first);
    }

    #[test]
    fn accepts_small_rendering_noise_but_not_a_tiny_overlap() {
        let mut scan = ChapterScan::new(false, false, false);
        let frame = |offset| RgbaImage::from_fn(60, 100, |x, y| art(x, y + offset));
        scan.push(frame(0)).unwrap();
        assert_eq!(scan.push(frame(95)).unwrap().0, ScanStatus::Gap);
        let mut next = frame(64);
        for p in next.pixels_mut() {
            p[0] = p[0].saturating_add(2);
        }
        let (_, mut pages) = scan.push(next).unwrap();
        pages.extend(scan.finish());
        assert_eq!(pages.iter().map(|p| p.image.height()).sum::<u32>(), 164);
    }

    #[test]
    fn periodic_and_featureless_overlaps_do_not_establish_a_step() {
        let mut scan = ChapterScan::new(false, false, false);
        let stripes = |phase| RgbaImage::from_fn(48, 84, |x, y| art(x, (y + phase) % 11));
        scan.push(stripes(0)).unwrap();
        assert_eq!(scan.push(stripes(3)).unwrap().0, ScanStatus::Gap);
        assert_rows(&scan.finish(), &stripes(0));

        let white = Rgba([255; 4]);
        let first = RgbaImage::from_fn(48, 84, |x, y| if y < 40 { art(x, y) } else { white });
        let next = RgbaImage::from_fn(48, 84, |x, y| if y < 44 { white } else { art(x, y) });
        scan.push(first.clone()).unwrap();
        assert_eq!(scan.push(next).unwrap().0, ScanStatus::Gap);
        assert_rows(&scan.finish(), &first);
    }

    #[test]
    fn chooses_whitespace_or_lowest_detail_and_marks_both_sides_of_art() {
        for gutter in [true, false] {
            let image = RgbaImage::from_fn(80, 185, |x, y| match y {
                98 | 99 if gutter => Rgba([255; 4]),
                98 | 99 => Rgba([x as u8, 0, 0, 255]),
                _ => art(x, y),
            });
            let mut scan = ChapterScan::new(false, false, false);
            scan.push(image.clone()).unwrap();
            let pages = scan.finish();
            assert_eq!(pages.len(), 2);
            assert_eq!(pages[0].image.height(), 99);
            assert!(pages.iter().all(|p| p.review != gutter));
            assert_rows(&pages, &image);
        }
    }

    #[test]
    fn manual_turns_do_not_need_overlap_or_flush_twice() {
        let mut scan = ChapterScan::new(true, false, true);
        for offset in [0, 200, 0] {
            let frame = capture(offset);
            let (status, pages) = scan.push(frame.clone()).unwrap();
            assert_eq!(status, ScanStatus::Added);
            assert_eq!(pages.len(), 1);
            assert_eq!(pages[0].image, frame);
            assert!(!pages[0].review);
            assert_eq!(scan.push(frame).unwrap().0, ScanStatus::Duplicate);
        }
        assert!(scan.finish().is_empty());
    }

    #[test]
    fn split_spread_preserves_odd_column_and_reading_order() {
        let spread = RgbaImage::from_fn(101, 70, art);
        for rtl in [false, true] {
            let mut scan = ChapterScan::new(true, true, rtl);
            let (_, pages) = scan.push(spread.clone()).unwrap();
            assert_eq!(pages.len(), 2);
            let left = &pages[usize::from(rtl)].image;
            let right = &pages[usize::from(!rtl)].image;
            assert_eq!(left, &imageops::crop_imm(&spread, 0, 0, 50, 70).to_image());
            assert_eq!(
                right,
                &imageops::crop_imm(&spread, 50, 0, 51, 70).to_image()
            );
            assert_eq!(scan.push(capture(0)).unwrap().1.len(), 1);
        }
    }

    #[test]
    fn invalid_sizes_do_not_damage_single_frame_or_next_scan() {
        let mut scan = ChapterScan::new(false, false, false);
        assert!(scan.finish().is_empty());
        assert!(scan.push(RgbaImage::new(0, 1)).is_err());
        scan.push(capture(0)).unwrap();
        assert!(scan.push(RgbaImage::new(1, 1)).is_err());
        assert_rows(&scan.finish(), &capture(0));
        let tiny = RgbaImage::new(1, 1);
        scan.push(tiny.clone()).unwrap();
        assert_rows(&scan.finish(), &tiny);
    }
}
