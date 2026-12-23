//! Lettering on art (scene text and sound effects) from the YOLO26
//! segmentation model by JustANormalTinkerer (`hayai-yolo26l-segmentation`,
//! AGPL-3.0, revision b9e00a9d): reading its boxes, joining what the
//! different scans of a page found, and turning a box's prototype mix into
//! a mask seed.
//!
//! These were `frontend/local-typeset/scene-regions.ts` and
//! `spread-split.ts`. Arithmetic and rounding follow the old code; the
//! model's output keeps its f32 values, and sums run in f64 as before.

use crate::cleanup::js_round;
use crate::cleanup::windows::Rect;

/// Prototype planes per mask.
pub const PROTOTYPES: usize = 32;
const CHANNELS: usize = 8 + PROTOTYPES;

fn area(r: Rect) -> f64 {
    (r.right - r.left) * (r.bottom - r.top)
}

fn shared_area(a: Rect, b: Rect) -> f64 {
    (a.right.min(b.right) - a.left.max(b.left)).max(0.0)
        * (a.bottom.min(b.bottom) - a.top.max(b.top)).max(0.0)
}

/// Share of `source` that `other` covers.
pub fn coverage(source: Rect, other: Rect) -> f64 {
    shared_area(source, other) / area(source)
}

/// Intersection over union.
pub fn overlap(a: Rect, b: Rect) -> f64 {
    let shared = shared_area(a, b);
    shared / (area(a) + area(b) - shared)
}

/// One half of a double-page spread, or the whole page.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Slice {
    pub left: f64,
    pub top: f64,
    pub width: f64,
    pub height: f64,
}

/// Splits a spread wider than 1.25 × its height (and at least 480 px) into
/// overlapping halves so detectors see each page at its own resolution.
pub fn spread_slices(width: f64, height: f64, overlap_ratio: f64, min_overlap: f64) -> Vec<Slice> {
    if width <= height * 1.25 || width < 480.0 {
        return vec![Slice {
            left: 0.0,
            top: 0.0,
            width,
            height,
        }];
    }
    let mid = js_round(width / 2.0);
    let pad = (width * 0.08)
        .floor()
        .min(min_overlap.max(js_round(width * overlap_ratio)));
    let left_width = width.min(mid + pad);
    let right_left = (mid - pad).max(0.0);
    vec![
        Slice {
            left: 0.0,
            top: 0.0,
            width: left_width,
            height,
        },
        Slice {
            left: right_left,
            top: 0.0,
            width: width - right_left,
            height,
        },
    ]
}

/// How a crop of the page sits in the model's square input: drawn at
/// `x`, `y` with scale `sx`, `sy`, from page point `left`, `top`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct View {
    pub x: f64,
    pub y: f64,
    pub left: f64,
    pub top: f64,
    pub side: f64,
    pub sx: f64,
    pub sy: f64,
}

/// The view for a crop, and the size it is drawn at. A stretched view
/// fills the square; otherwise the crop keeps its shape, centred.
pub fn view(
    crop_width: f64,
    crop_height: f64,
    left: f64,
    top: f64,
    side: f64,
    stretch: bool,
) -> (View, f64, f64) {
    let scale = side / crop_width.max(crop_height);
    let width = if stretch {
        side
    } else {
        js_round(crop_width * scale).max(1.0)
    };
    let height = if stretch {
        side
    } else {
        js_round(crop_height * scale).max(1.0)
    };
    let view = View {
        x: ((side - width) / 2.0).floor(),
        y: ((side - height) / 2.0).floor(),
        left,
        top,
        side,
        sx: width / crop_width,
        sy: height / crop_height,
    };
    (view, width, height)
}

/// A box the model found, with the prototype weights of its mask.
#[derive(Clone, Debug, PartialEq)]
pub struct Proposal {
    pub source: Rect,
    pub score: f64,
    pub sfx: bool,
    pub weights: [f32; PROTOTYPES],
}

/// The model's output does not have the expected shape or holds a value
/// that is not a finite number.
#[derive(Debug, PartialEq, Eq)]
pub struct InvalidOutput;

/// Boxes from the detection head (`1 × 40 × anchors`: centre, size, text,
/// effect, two other classes, 32 mask weights) scoring at least 0.23 for
/// text or effects and above the other classes, at least 6 px on the page,
/// best first, dropping those overlapping a better one by 52 % or more.
///
/// The old code let NaN scores through; they are now an error.
pub fn proposals(
    output: &[f32],
    channels: usize,
    anchors: usize,
    view: &View,
    width: f64,
    height: f64,
) -> Result<Vec<Proposal>, InvalidOutput> {
    if channels != CHANNELS || output.len() < CHANNELS * anchors {
        return Err(InvalidOutput);
    }
    let at = |channel: usize, anchor: usize| f64::from(output[channel * anchors + anchor]);
    let mut found = Vec::new();
    for i in 0..anchors {
        if (0..8).any(|c| !at(c, i).is_finite()) {
            return Err(InvalidOutput);
        }
        let (text, sound) = (at(4, i), at(5, i));
        let score = text.max(sound);
        if score < 0.23 || score < at(6, i) || score < at(7, i) {
            continue;
        }
        let (w, h) = (at(2, i), at(3, i));
        if w <= 3.0 || h <= 3.0 {
            continue;
        }
        let (x, y) = (at(0, i) - view.x, at(1, i) - view.y);
        let source = Rect::new(
            (view.left + (x - w / 2.0) / view.sx).floor().max(0.0),
            (view.top + (y - h / 2.0) / view.sy).floor().max(0.0),
            width.min((view.left + (x + w / 2.0) / view.sx).ceil()),
            height.min((view.top + (y + h / 2.0) / view.sy).ceil()),
        );
        if source.right - source.left < 6.0 || source.bottom - source.top < 6.0 {
            continue;
        }
        found.push((source, score, sound > text, i));
    }
    // Stable, like Array.prototype.sort.
    found.sort_by(|a, b| b.1.total_cmp(&a.1));
    let mut kept: Vec<Proposal> = Vec::new();
    for (source, score, sfx, anchor) in found {
        if kept.iter().any(|k| overlap(k.source, source) >= 0.52) {
            continue;
        }
        let weights = std::array::from_fn(|k| output[(k + 8) * anchors + anchor]);
        kept.push(Proposal {
            source,
            score,
            sfx,
            weights,
        });
    }
    Ok(kept)
}

/// Whether a box found on one half of a spread stays: boxes within 5 px of
/// the seam between halves are left to the other half.
pub fn clear_of_seam(source: Rect, slice: Slice, page_width: f64) -> bool {
    !((slice.left > 0.0 && source.left < slice.left + 5.0)
        || (slice.left + slice.width < page_width && source.right > slice.left + slice.width - 5.0))
}

/// One box from one scan of the page.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Found {
    pub source: Rect,
    pub score: f64,
    /// Found on the white-ink view (white lettering on dark art).
    pub inverse: bool,
    /// Found on the stretched view.
    pub stretch: bool,
    /// Which scan's prototypes the mask comes from.
    pub prototype: usize,
    /// Page pixels per prototype cell; finer masks are preferred.
    pub cell_span: f64,
}

/// A box kept after joining the scans. Its box, effect flag, weights,
/// prototypes and stretch come from `found[from]`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Joined {
    pub from: usize,
    pub score: f64,
    pub inverse: bool,
    /// Two different scans found it.
    pub corroborated: bool,
}

/// Joins boxes from all scans, best first. A box overlapping a kept one by
/// 54 % or more adds to it instead: between normal scans the finer mask is
/// kept and the box counts as corroborated when it came from another scan;
/// a normal box replaces one found only on the white-ink view.
pub fn join_scans(found: &[Found]) -> Vec<Joined> {
    let mut order: Vec<usize> = (0..found.len()).collect();
    order.sort_by(|&a, &b| found[b].score.total_cmp(&found[a].score));
    let mut kept: Vec<Joined> = Vec::new();
    for i in order {
        let candidate = found[i];
        let Some(previous) = kept
            .iter_mut()
            .find(|k| overlap(found[k.from].source, candidate.source) >= 0.54)
        else {
            kept.push(Joined {
                from: i,
                score: candidate.score,
                inverse: candidate.inverse,
                corroborated: false,
            });
            continue;
        };
        let current = found[previous.from];
        if !previous.inverse && !candidate.inverse {
            let corroborated =
                current.stretch != candidate.stretch || current.prototype != candidate.prototype;
            if candidate.cell_span < current.cell_span {
                previous.from = i;
            }
            previous.score = previous.score.max(candidate.score);
            if corroborated {
                previous.corroborated = true;
            }
        } else if previous.inverse && !candidate.inverse {
            previous.from = i;
            previous.score = previous.score.max(candidate.score);
            previous.inverse = false;
            previous.corroborated = false;
        }
    }
    kept
}

/// The crop `[left, top, width, height]` for looking again at a small
/// effect: three times as wide and 2.55 times as tall, at least 192 px,
/// centred and kept on the page.
pub fn zoom_crop(source: Rect, page_width: f64, page_height: f64) -> [f64; 4] {
    let (w, h) = (source.right - source.left, source.bottom - source.top);
    let crop_width = page_width.min(js_round(w * 3.0).max(192.0));
    let crop_height = page_height.min(js_round(h * 2.55).max(192.0));
    let left = (page_width - crop_width)
        .min(js_round((source.left + source.right - crop_width) / 2.0))
        .max(0.0);
    let top = (page_height - crop_height)
        .min(js_round((source.top + source.bottom - crop_height) / 2.0))
        .max(0.0);
    [left, top, crop_width, crop_height]
}

/// The first proposal from a zoomed look that is an effect scoring 0.36 or
/// more and overlaps `source` by 42 % or more.
pub fn zoom_match(found: &[Proposal], source: Rect) -> Option<usize> {
    found
        .iter()
        .position(|p| p.sfx && p.score >= 0.36 && overlap(p.source, source) >= 0.42)
}

/// Where a mask may start (`seed`) and how far it may grow (`grow` px more).
/// Vertical text reaches a little past its ends but not sideways, and
/// horizontal text the other way; squarish boxes get 2 px all round.
pub fn directional_bounds(
    source: Rect,
    page_width: f64,
    page_height: f64,
    grow: f64,
) -> (Rect, Rect) {
    let (sw, sh) = (source.right - source.left, source.bottom - source.top);
    let seed = if sh > sw * 1.25 {
        let reach = js_round(sw * 0.25).min(8.0);
        Rect::new(
            source.left.max(0.0),
            (source.top - reach).max(0.0),
            page_width.min(source.right),
            page_height.min(source.bottom + reach),
        )
    } else if sw > sh * 1.25 {
        let reach = js_round(sh * 0.25).min(8.0);
        Rect::new(
            (source.left - reach).max(0.0),
            source.top.max(0.0),
            page_width.min(source.right + reach),
            page_height.min(source.bottom),
        )
    } else {
        Rect::new(
            (source.left - 2.0).max(0.0),
            (source.top - 2.0).max(0.0),
            page_width.min(source.right + 2.0),
            page_height.min(source.bottom + 2.0),
        )
    };
    let limit = Rect::new(
        (seed.left - grow).max(0.0),
        (seed.top - grow).max(0.0),
        page_width.min(seed.right + grow),
        page_height.min(seed.bottom + grow),
    );
    (seed, limit)
}

/// Prototype cells `[x0, y0, x1, y1)` under `source`, with one cell to
/// spare, on a `width` × `height` prototype grid seen through `view`.
pub fn prototype_window(source: Rect, view: &View, width: usize, height: usize) -> [usize; 4] {
    let step_x = view.side / width as f64;
    let step_y = view.side / height as f64;
    let x0 = (((source.left - view.left) * view.sx + view.x) / step_x).floor() - 1.0;
    let x1 = (((source.right - view.left) * view.sx + view.x) / step_x).ceil() + 1.0;
    let y0 = (((source.top - view.top) * view.sy + view.y) / step_y).floor() - 1.0;
    let y1 = (((source.bottom - view.top) * view.sy + view.y) / step_y).ceil() + 1.0;
    [
        x0.max(0.0) as usize,
        y0.max(0.0) as usize,
        x1.min(width as f64).max(0.0) as usize,
        y1.min(height as f64).max(0.0) as usize,
    ]
}

/// The mask logits over a window: each cell is the weighted sum of the 32
/// prototype planes (`width` × `height` each), summed in f64 and stored as
/// f32.
pub fn mix_prototypes(
    planes: &[f32],
    width: usize,
    height: usize,
    weights: &[f32; PROTOTYPES],
    [x0, y0, x1, y1]: [usize; 4],
) -> Vec<f32> {
    let plane = width * height;
    let mut out = Vec::with_capacity(x1.saturating_sub(x0) * y1.saturating_sub(y0));
    for y in y0..y1 {
        for x in x0..x1 {
            let index = y * width + x;
            let mut total = 0.0f64;
            for (k, &weight) in weights.iter().enumerate() {
                total += f64::from(planes[plane * k + index]) * f64::from(weight);
            }
            out.push(total as f32);
        }
    }
    out
}

/// Where the window's mask lands on the page: `[left, top, width, height]`.
pub fn window_on_page(
    [x0, y0, x1, y1]: [usize; 4],
    view: &View,
    width: usize,
    height: usize,
) -> [f64; 4] {
    let step_x = view.side / width as f64;
    let step_y = view.side / height as f64;
    [
        view.left + (x0 as f64 * step_x - view.x) / view.sx,
        view.top + (y0 as f64 * step_y - view.y) / view.sy,
        ((x1 - x0) as f64 * step_x) / view.sx,
        ((y1 - y0) as f64 * step_y) / view.sy,
    ]
}

/// Keeps the scaled mask (RGBA over `limit`) where its alpha is 128 or more
/// inside `seed`, as alpha 255, and clears the rest. Returns the seed cells
/// (1 or 0) and how many are set.
pub fn seed_cells(rgba: &mut [u8], limit: Rect, seed: Rect) -> (Vec<u8>, usize) {
    let width = (limit.right - limit.left) as usize;
    let height = (limit.bottom - limit.top) as usize;
    let mut cells = vec![0u8; width * height];
    let mut count = 0;
    for row in 0..height {
        let py = limit.top + row as f64;
        let in_y = py >= seed.top && py < seed.bottom;
        for col in 0..width {
            let px = limit.left + col as f64;
            let i = row * width + col;
            let on = in_y && px >= seed.left && px < seed.right && rgba[i * 4 + 3] >= 128;
            if on {
                cells[i] = 1;
                count += 1;
            }
            rgba[i * 4 + 3] = if on { 255 } else { 0 };
        }
    }
    (cells, count)
}

/// A text entry the page already has, as seen by scene recovery.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Existing {
    pub index: usize,
    pub source: Rect,
    pub free_text: bool,
    /// Drawn by hand (it has a polygon).
    pub manual: bool,
    pub preserve_caption: bool,
    /// Its cleanup was rejected.
    pub rejected: bool,
}

/// Whether an existing entry already covers `source`: 88 % of it, or an
/// effect entry holding it. An effect entry that holds only part of a loose
/// box blocks it even when rejected, so the tight box is read on its own.
pub fn covered_by_existing(source: Rect, existing: &[Existing]) -> bool {
    existing.iter().any(|region| {
        let covered = coverage(source, region.source);
        let holds_effect =
            region.free_text && covered >= 0.23 && coverage(region.source, source) >= 0.67;
        if holds_effect && overlap(region.source, source) < 0.42 {
            return true;
        }
        !region.rejected && (covered >= 0.88 || holds_effect)
    })
}

/// Which of the boxes a user put on the page a fresh scan did not find: those where no found box
/// holds half of theirs or lies half inside it. Returns indices into `own`.
pub fn not_found(own: &[Rect], found: &[Rect]) -> Vec<usize> {
    let same = |a: Rect, b: Rect| coverage(a, b) >= 0.5 || coverage(b, a) >= 0.5;
    (0..own.len())
        .filter(|&i| !found.iter().any(|&other| same(own[i], other)))
        .collect()
}

/// Whether `source` lies inside a rejected caption without being most of it.
/// Cleaning a few readable words would punch holes in the caption; effects
/// are exempt unless the caption is to be kept.
pub fn fragment_of_rejected_caption(source: Rect, sfx: bool, existing: &[Existing]) -> bool {
    existing.iter().any(|region| {
        (!sfx || region.preserve_caption)
            && region.rejected
            && region.free_text
            && coverage(source, region.source) >= 0.95
            && coverage(region.source, source) < 0.60
    })
}

/// The existing entry overlapping `source` most, by 42 % or more; the
/// first on a tie. Returns its position in `existing`.
pub fn nearest_existing(source: Rect, existing: &[Existing]) -> Option<usize> {
    let mut best: Option<(usize, f64)> = None;
    for (i, region) in existing.iter().enumerate() {
        let o = overlap(region.source, source);
        if o >= 0.42 && best.is_none_or(|(_, b)| o > b) {
            best = Some((i, o));
        }
    }
    best.map(|(i, _)| i)
}

/// The entry a recovered box stands for: the nearest one, when the box
/// covers 95 % of it. A fragment leaves the rest of the entry to be read.
pub fn recovered_entry(source: Rect, nearest: Option<&Existing>) -> Option<usize> {
    nearest
        .filter(|n| coverage(n.source, source) >= 0.95)
        .map(|n| n.index)
}

/// Whether a box is worth reading at all: boxes found only on the
/// white-ink view need a score of 0.40.
pub fn worth_reading(score: f64, inverse: bool) -> bool {
    !(inverse && score < 0.40)
}

/// Whether a weakly scored, large effect deserves a closer look: at least
/// 65 px on its short side and 15 % of the page on its long one.
pub fn wants_closer_look(
    source: Rect,
    score: f64,
    sfx: bool,
    inverse: bool,
    page_width: f64,
    page_height: f64,
) -> bool {
    let (w, h) = (source.right - source.left, source.bottom - source.top);
    !inverse
        && sfx
        && score < 0.55
        && w.min(h) >= 65.0
        && (w / page_width).max(h / page_height) >= 0.15
}

/// Which readings of a box may follow the plain ones.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Readings {
    /// Large enough to read at all.
    pub any: bool,
    /// The dark and the white-ink readings may confirm it together.
    pub together: bool,
    /// With only the ink inside its mask.
    pub isolated: bool,
    /// Once more with a margin around that ink.
    pub padded: bool,
}

/// `support` is the detector's score and `matched` whether another model
/// found text at the same place.
pub fn readings(source: Rect, support: f64, matched: bool, sfx: bool) -> Readings {
    let short = (source.right - source.left).min(source.bottom - source.top);
    let effect = sfx && matched;
    Readings {
        any: short >= 9.0,
        together: effect && support >= 0.75,
        isolated: matched || support >= 0.5,
        padded: effect && short >= 60.0,
    }
}

/// Whether two masks drawn at the same size agree: at least 22 shared
/// pixels (alpha 128 or more) and 27 % of the larger mask.
pub fn masks_agree(first: &[u8], second: &[u8]) -> bool {
    let (mut own, mut other, mut shared) = (0u32, 0u32, 0u32);
    for (a, b) in first
        .iter()
        .skip(3)
        .step_by(4)
        .zip(second.iter().skip(3).step_by(4))
    {
        let (a, b) = (*a >= 128, *b >= 128);
        own += u32::from(a);
        other += u32::from(b);
        shared += u32::from(a && b);
    }
    shared >= 22 && f64::from(shared) >= 0.27 * f64::from(own.max(other))
}

/// A box widened by 6 % of its short side (at least 3 px) for reading it
/// again with a little margin.
pub fn widened(source: Rect, page_width: f64, page_height: f64) -> Rect {
    let short = (source.right - source.left).min(source.bottom - source.top);
    let padding = js_round(short * 0.06).max(3.0);
    Rect::new(
        (source.left - padding).max(0.0),
        (source.top - padding).max(0.0),
        page_width.min(source.right + padding),
        page_height.min(source.bottom + padding),
    )
}

/// The crop for segmenting a caption's glyphs at the page's own scale:
/// its box plus 16 px, when the page is larger than the model and the crop
/// fits in 512 px.
pub fn caption_crop(region_box: Rect, page_width: f64, page_height: f64) -> Option<Rect> {
    let crop = Rect::new(
        (region_box.left - 16.0).max(0.0),
        (region_box.top - 16.0).max(0.0),
        page_width.min(region_box.right + 16.0),
        page_height.min(region_box.bottom + 16.0),
    );
    (page_width.max(page_height) > 1024.0
        && crop.right - crop.left <= 512.0
        && crop.bottom - crop.top <= 512.0)
        .then_some(crop)
}

/// `inner` moved into `outer`'s pixels and kept inside it.
pub fn within(inner: Rect, outer: Rect) -> Rect {
    let (w, h) = (outer.right - outer.left, outer.bottom - outer.top);
    Rect::new(
        (inner.left - outer.left).max(0.0),
        (inner.top - outer.top).max(0.0),
        w.min(inner.right - outer.left),
        h.min(inner.bottom - outer.top),
    )
}

/// Where to look for the rest of a verified effect's strokes: past its
/// ends along the text (12 % of its length, 16 to 128 px) and a little to
/// the sides (2 to 6 px); squarish effects get 12 to 48 px all round.
pub fn effect_probe(source: Rect, region_box: Rect, page_width: f64, page_height: f64) -> Rect {
    let (sw, sh) = (source.right - source.left, source.bottom - source.top);
    let along = |span: f64| (span * 0.12).ceil().clamp(16.0, 128.0);
    let across = |span: f64| (span * 0.12).ceil().clamp(2.0, 6.0);
    let (pad_x, pad_y) = if sh > sw * 1.25 {
        (across(sw), along(sh))
    } else if sw > sh * 1.25 {
        (along(sw), across(sh))
    } else {
        let pad = (sw.max(sh) * 0.12).ceil().clamp(12.0, 48.0);
        (pad, pad)
    };
    Rect::new(
        (region_box.left - pad_x).max(0.0),
        (region_box.top - pad_y).max(0.0),
        page_width.min(region_box.right + pad_x),
        page_height.min(region_box.bottom + pad_y),
    )
}

/// The trailing band of an elongated effect, where small kana or dakuten
/// can sit just past the last stroke: the last 48 px and 16 px beyond.
/// None for squarish effects.
pub fn effect_tail(source: Rect, page_width: f64, page_height: f64) -> Option<Rect> {
    let (sw, sh) = (source.right - source.left, source.bottom - source.top);
    if sh > sw * 1.25 {
        Some(Rect::new(
            source.left,
            source.top.max(source.bottom - 48.0),
            source.right,
            page_height.min(source.bottom + 16.0),
        ))
    } else if sw > sh * 1.25 {
        Some(Rect::new(
            source.left.max(source.right - 48.0),
            source.top,
            page_width.min(source.right + 16.0),
            source.bottom,
        ))
    } else {
        None
    }
}

/// The smallest box holding both.
pub fn union(a: Rect, b: Rect) -> Rect {
    Rect::new(
        a.left.min(b.left),
        a.top.min(b.top),
        a.right.max(b.right),
        a.bottom.max(b.bottom),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn further_readings_need_support_and_size() {
        let of = |side: f64, support, matched, sfx| {
            let r = readings(Rect::new(0.0, 0.0, side, 200.0), support, matched, sfx);
            [r.any, r.together, r.isolated, r.padded]
        };
        assert_eq!(of(9.0, 0.0, false, false), [true, false, false, false]);
        assert!(!of(8.9, 1.0, true, true)[0]);
        assert_eq!(of(60.0, 0.75, true, true), [true; 4]);
        assert_eq!(of(59.0, 0.74, true, true), [true, false, true, false]);
        assert_eq!(of(60.0, 0.9, true, false), [true, false, true, false]);
        assert_eq!(of(60.0, 0.5, false, true), [true, false, true, false]);
        assert!(!of(60.0, 0.49, false, true)[2]);
    }

    #[test]
    fn spreads_split_with_overlap() {
        assert_eq!(spread_slices(700.0, 1000.0, 0.04, 16.0).len(), 1);
        let halves = spread_slices(966.0, 692.0, 0.04, 16.0);
        assert_eq!(halves.len(), 2);
        assert_eq!(halves[0].width, 483.0 + 39.0);
        assert_eq!(halves[1].left, 483.0 - 39.0);
    }

    #[test]
    fn directional_bounds_do_not_spill_sideways() {
        let (seed, limit) =
            directional_bounds(Rect::new(100.0, 100.0, 140.0, 300.0), 800.0, 900.0, 3.0);
        assert_eq!(seed, Rect::new(100.0, 92.0, 140.0, 308.0));
        assert_eq!(limit, Rect::new(97.0, 89.0, 143.0, 311.0));
        let (seed, _) =
            directional_bounds(Rect::new(100.0, 100.0, 300.0, 140.0), 800.0, 900.0, 3.0);
        assert_eq!(seed, Rect::new(92.0, 100.0, 308.0, 140.0));
    }

    fn found(left: f64, score: f64, prototype: usize, cell_span: f64, inverse: bool) -> Found {
        Found {
            source: Rect::new(left, 0.0, left + 50.0, 50.0),
            score,
            inverse,
            stretch: false,
            prototype,
            cell_span,
        }
    }

    #[test]
    fn joined_scans_keep_the_finer_mask_and_the_best_score() {
        let all = [
            found(0.0, 0.5, 0, 4.0, false),
            found(2.0, 0.9, 1, 8.0, false),
            found(200.0, 0.8, 2, 4.0, true),
            found(201.0, 0.3, 0, 4.0, false),
        ];
        let joined = join_scans(&all);
        assert_eq!(joined.len(), 2);
        assert_eq!(
            joined[0],
            Joined {
                from: 0,
                score: 0.9,
                inverse: false,
                corroborated: true
            }
        );
        assert_eq!(
            joined[1],
            Joined {
                from: 3,
                score: 0.8,
                inverse: false,
                corroborated: false
            }
        );
    }

    fn entry(index: usize, source: Rect, rejected: bool) -> Existing {
        Existing {
            index,
            source,
            free_text: true,
            manual: false,
            preserve_caption: false,
            rejected,
        }
    }

    #[test]
    fn existing_entries_block_loose_and_covered_boxes() {
        let verified = [entry(0, Rect::new(30.0, 15.0, 85.0, 84.0), false)];
        let loose = Rect::new(33.0, 20.0, 142.0, 109.0);
        assert!(covered_by_existing(loose, &verified));
        let rejected = [entry(0, verified[0].source, true)];
        assert!(covered_by_existing(loose, &rejected));
        assert!(!covered_by_existing(verified[0].source, &rejected));
        assert!(!covered_by_existing(
            Rect::new(101.0, 20.0, 142.0, 109.0),
            &verified
        ));
    }

    #[test]
    fn a_scan_finds_a_box_it_holds_half_of() {
        let own = [
            Rect::new(0.0, 0.0, 100.0, 100.0),
            Rect::new(200.0, 0.0, 300.0, 100.0),
            Rect::new(0.0, 200.0, 100.0, 300.0),
            Rect::new(200.0, 200.0, 300.0, 300.0),
        ];
        let found = [
            // Text inside a room drawn around it.
            Rect::new(40.0, 40.0, 60.0, 60.0),
            // Exactly half of the second, and a corner of the third.
            Rect::new(250.0, 0.0, 400.0, 100.0),
            Rect::new(60.0, 260.0, 160.0, 360.0),
        ];
        assert_eq!(not_found(&own, &found), [2, 3]);
        assert_eq!(not_found(&own, &[]), [0, 1, 2, 3]);
        assert!(not_found(&[], &found).is_empty());
    }

    #[test]
    fn fragments_leave_the_caption_open() {
        let original = entry(4, Rect::new(40.0, 60.0, 340.0, 180.0), false);
        let fragment = Rect::new(40.0, 60.0, 220.0, 180.0);
        assert_eq!(recovered_entry(fragment, Some(&original)), None);
        assert_eq!(
            recovered_entry(Rect::new(40.0, 60.0, 320.0, 180.0), Some(&original)),
            None
        );
        assert_eq!(recovered_entry(original.source, Some(&original)), Some(4));
        assert_eq!(
            recovered_entry(Rect::new(38.0, 59.0, 345.0, 185.0), Some(&original)),
            Some(4)
        );
        assert_eq!(recovered_entry(fragment, None), None);
    }

    #[test]
    fn proposals_reject_nan() {
        let view = View {
            x: 0.0,
            y: 0.0,
            left: 0.0,
            top: 0.0,
            side: 960.0,
            sx: 1.0,
            sy: 1.0,
        };
        let mut output = vec![0.0f32; CHANNELS];
        assert_eq!(
            proposals(&output, CHANNELS, 1, &view, 960.0, 960.0),
            Ok(Vec::new())
        );
        output[4] = f32::NAN;
        assert_eq!(
            proposals(&output, CHANNELS, 1, &view, 960.0, 960.0),
            Err(InvalidOutput)
        );
    }
}
