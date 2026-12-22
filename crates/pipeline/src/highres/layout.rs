//! What follows Koharu Layout HighRes on a page: from the model's class
//! logits, boxes and per-query mask logits to the page's lettering, each with
//! its balloon, panel and clean-up mask.
//!
//! Query selection, mask projection, suppression and dilation follow Koharu
//! 3fb220a6 processor.rs, suppress.rs and detect/layers.rs (MIT). Recovering
//! weak lettering, merging effects and keeping artwork out of the masks are
//! Lilyzono's. The arithmetic is f64 throughout, as it was in Studio's
//! TypeScript, so the browser and the app produce the same masks.

mod artwork;
mod recovery;
mod strokes;

use super::fit::{Mask, glyph_mask};
use crate::cleanup::windows;
use crate::reading_order;
use image::{GrayImage, RgbImage};
use std::collections::{HashMap, HashSet};

/// The model's input side.
pub const SIDE: usize = 1920;
/// The side of each query's mask logits.
pub const MASK_SIDE: usize = 480;
pub const QUERIES: usize = 300;
/// Dialogue, effect (onomatopoeia), balloon, panel, and an unused class.
pub const CLASSES: usize = 5;
const DILATION: i64 = 10;
const THRESHOLDS: [f64; CLASSES] = [0.25, 0.3, 0.5, 0.4, f64::INFINITY];
const DIALOGUE: u8 = 0;
const EFFECT: u8 = 1;
const BALLOON: u8 = 2;
const PANEL: u8 = 3;

/// A box in page pixels; edges may fall between pixels.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Rect {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
}

impl Rect {
    pub fn new(left: f64, top: f64, right: f64, bottom: f64) -> Rect {
        Rect {
            left,
            top,
            right,
            bottom,
        }
    }

    fn area(&self) -> f64 {
        (self.right - self.left).max(0.0) * (self.bottom - self.top).max(0.0)
    }

    fn union(&self, other: &Rect) -> Rect {
        Rect::new(
            self.left.min(other.left),
            self.top.min(other.top),
            self.right.max(other.right),
            self.bottom.max(other.bottom),
        )
    }
}

fn intersection(a: &Rect, b: &Rect) -> f64 {
    (a.right.min(b.right) - a.left.max(b.left)).max(0.0)
        * (a.bottom.min(b.bottom) - a.top.max(b.top)).max(0.0)
}

/// Intersection over union, and over the smaller box.
fn overlap(a: &Rect, b: &Rect) -> (f64, f64) {
    let shared = intersection(a, b);
    let (area_a, area_b) = (a.area(), b.area());
    (
        shared / (area_a + area_b - shared).max(1.0),
        shared / area_a.min(area_b).max(1.0),
    )
}

fn sigmoid(value: f32) -> f64 {
    1.0 / (1.0 + (-f64::from(value)).exp())
}

/// `Math.round`: halves go up.
fn round(value: f64) -> f64 {
    (value + 0.5).floor()
}

/// A mask over whole page pixels from (`left`, `top`) to (`right`,
/// `bottom`), row by row, nonzero where set. Empty when `pixels` is.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct InstanceMask {
    pub left: i64,
    pub top: i64,
    pub right: i64,
    pub bottom: i64,
    pub pixels: Vec<u8>,
}

impl InstanceMask {
    pub fn new(left: i64, top: i64, right: i64, bottom: i64, pixels: Vec<u8>) -> InstanceMask {
        InstanceMask {
            left,
            top,
            right,
            bottom,
            pixels,
        }
    }

    fn width(&self) -> i64 {
        self.right - self.left
    }

    pub fn rect(&self) -> Rect {
        Rect::new(
            self.left as f64,
            self.top as f64,
            self.right as f64,
            self.bottom as f64,
        )
    }

    /// The value at page pixel (`x`, `y`), 0 outside.
    pub fn at(&self, x: i64, y: i64) -> u8 {
        if x < self.left || x >= self.right || y < self.top || y >= self.bottom {
            return 0;
        }
        let index = ((y - self.top) * self.width() + x - self.left) as usize;
        self.pixels.get(index).copied().unwrap_or(0)
    }

    fn set(&mut self, x: i64, y: i64, value: u8) {
        let index = ((y - self.top) * self.width() + x - self.left) as usize;
        self.pixels[index] = value;
    }

    fn count(&self) -> usize {
        self.pixels.iter().filter(|&&value| value != 0).count()
    }
}

/// A query the model is confident about, with its best class.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Query {
    pub query: u32,
    pub label: u8,
    pub score: f64,
}

/// The 160 best (query, class) scores above their class's threshold, one per
/// query, preferring dialogue for a query that is also something else.
pub fn selected_queries(logits: &[f32]) -> Vec<Query> {
    let mut ranked: Vec<Query> = logits
        .iter()
        .enumerate()
        .map(|(index, &value)| Query {
            query: (index / CLASSES) as u32,
            label: (index % CLASSES) as u8,
            score: sigmoid(value),
        })
        .collect();
    ranked.sort_by(|a, b| b.score.total_cmp(&a.score));
    ranked.truncate(160);
    ranked.retain(|d| d.score > THRESHOLDS[d.label as usize]);
    let mut chosen: HashMap<u32, usize> = HashMap::new();
    for (index, d) in ranked.iter().enumerate() {
        if !chosen.contains_key(&d.query) || d.label == DIALOGUE {
            chosen.insert(d.query, index);
        }
    }
    ranked
        .iter()
        .enumerate()
        .filter(|(index, d)| chosen[&d.query] == *index)
        .map(|(_, d)| *d)
        .collect()
}

fn query_rect(boxes: &[f32], query: usize, side: f64) -> (Rect, f64, f64) {
    let [x, y, w, h] = [0, 1, 2, 3].map(|i| f64::from(boxes[query * 4 + i]));
    (
        Rect::new(
            (x - w / 2.0) * side,
            (y - h / 2.0) * side,
            (x + w / 2.0) * side,
            (y + h / 2.0) * side,
        ),
        w * side,
        h * side,
    )
}

/// A short trailing mark may contain too little ink for the general recovery
/// rule. It must extend an existing effect along its reading axis, not start a
/// new one. Reject lines that continue into the drawing beyond the proposal.
fn isolated_tail(anchor: &InstanceMask, proposal: &InstanceMask, page: &RgbImage) -> bool {
    // Fitting can leave empty rows at the ends after the five-pixel clip.
    let (mut left, mut top, mut right, mut bottom) =
        (anchor.right, anchor.bottom, anchor.left, anchor.top);
    for (i, &pixel) in anchor.pixels.iter().enumerate() {
        if pixel != 0 {
            let x = anchor.left + i as i64 % anchor.width();
            let y = anchor.top + i as i64 / anchor.width();
            left = left.min(x);
            top = top.min(y);
            right = right.max(x + 1);
            bottom = bottom.max(y + 1);
        }
    }
    let (w, h) = (right - left, bottom - top);
    let vertical = h > w;
    let reach = w.min(h).clamp(8, 48);
    let mut added = 0;
    let mut solid = false;
    let dark = |x: i64, y: i64| {
        page.get_pixel_checked(x as u32, y as u32)
            .is_some_and(|p| p.0.into_iter().max().unwrap() < 128)
    };
    for y in proposal.top..proposal.bottom {
        for x in proposal.left..proposal.right {
            if proposal.at(x, y) == 0 || anchor.at(x, y) != 0 || !dark(x, y) {
                continue;
            }
            let aligned = if vertical {
                (left..right).contains(&x) && (bottom..bottom + reach).contains(&y)
            } else {
                (top..bottom).contains(&y) && (right..right + reach).contains(&x)
            };
            if !aligned {
                return false;
            }
            added += 1;
            for yy in y - 1..=y + 1 {
                for xx in x - 1..=x + 1 {
                    if proposal.at(xx, yy) == 0 && anchor.at(xx, yy) == 0 && dark(xx, yy) {
                        return false;
                    }
                }
            }
            solid |= dark(x + 1, y) && dark(x, y + 1) && dark(x + 1, y + 1);
        }
    }
    solid && (8..40).contains(&added)
}

/// Compact lettering the model missed, kept only where a second query
/// agrees on its location: at most six, each with up to three agreeing
/// dialogue queries whose masks complete it.
///
/// An effect only completes one the model is sure of, so one of the queries
/// that agree must be `retained`. Weak queries also agree on thick lines of the
/// drawing, such as the frame of a pair of glasses.
pub fn corroborated_lettering(
    logits: &[f32],
    boxes: &[f32],
    width: u32,
    height: u32,
    retained: &HashSet<u32>,
) -> Vec<(Query, Vec<u32>)> {
    let side = f64::from(width.max(height));
    let page = f64::from(width) * f64::from(height);
    struct Option_ {
        query: usize,
        rect: Rect,
        scores: [f64; 2],
        w: f64,
        h: f64,
    }
    let options: Vec<Option_> = (0..boxes.len() / 4)
        .map(|query| {
            let (rect, w, h) = query_rect(boxes, query, side);
            let scores = [0, 1].map(|label| sigmoid(logits[query * CLASSES + label]));
            Option_ {
                query,
                rect,
                scores,
                w,
                h,
            }
        })
        .collect();
    let agrees = |a: &Rect, b: &Rect| {
        let (iou, nested) = overlap(a, b);
        iou >= 0.42 || nested >= 0.8 && iou >= 0.26
    };
    let mut weak: Vec<(Query, Rect, Vec<u32>)> = Vec::new();
    for candidate in &options {
        let Option_ {
            query,
            rect,
            scores,
            w,
            h,
        } = *candidate;
        let label = if scores[0] >= scores[1] { 0 } else { 1 };
        let score = scores[label];
        if retained.contains(&(query as u32))
            || score < if label == 0 { 0.18 } else { 0.19 }
            || w.min(h) < side * 0.023
            || w.max(h) > side * 0.34
            || w * h > page * 0.055
            || w.max(h) > w.min(h) * 4.0
        {
            continue;
        }
        let mut support: Vec<&Option_> = options
            .iter()
            .filter(|other| {
                other.query != query && other.scores[label] >= 0.135 && agrees(&rect, &other.rect)
            })
            .collect();
        let sure = |other: &&Option_| retained.contains(&(other.query as u32));
        if support.is_empty() || label == 1 && !support.iter().any(sure) {
            continue;
        }
        support.sort_by(|a, b| b.scores[label].total_cmp(&a.scores[label]));
        let support = if label == 0 {
            support
                .into_iter()
                .filter(|other| {
                    let centers = if h >= w {
                        [rect.top + rect.bottom, other.rect.top + other.rect.bottom]
                    } else {
                        [rect.left + rect.right, other.rect.left + other.rect.right]
                    };
                    other.scores[label] >= 0.15
                        && (centers[0] - centers[1]).abs() <= w.max(h) * 0.28
                })
                .take(3)
                .map(|other| other.query as u32)
                .collect()
        } else {
            Vec::new()
        };
        weak.push((
            Query {
                query: query as u32,
                label: label as u8,
                score,
            },
            rect,
            support,
        ));
    }
    weak.sort_by(|a, b| b.0.score.total_cmp(&a.0.score));
    let mut chosen: Vec<(Query, Rect, Vec<u32>)> = Vec::new();
    for candidate in weak {
        if !chosen.iter().any(|other| agrees(&candidate.1, &other.1)) {
            chosen.push(candidate);
        }
        if chosen.len() == 6 {
            break;
        }
    }
    chosen
        .into_iter()
        .map(|(query, _, support)| (query, support))
        .collect()
}

/// A query's mask logits (`side` x `side`, over the page's top-left
/// letterbox) projected onto the page by bilinear interpolation, set where
/// the interpolated logit is positive. Thresholding before interpolating
/// would change the thin strokes the model was trained to segment.
pub fn project_mask(logits: &[f32], width: u32, height: u32, side: usize) -> InstanceMask {
    let (width, height) = (i64::from(width), i64::from(height));
    let scale = side as f64 / width.max(height) as f64;
    let (mut min_x, mut min_y, mut max_x, mut max_y) = (side as i64, side as i64, -1i64, -1i64);
    for y in 0..side {
        for x in 0..side {
            if logits[y * side + x] > 0.0 {
                min_x = min_x.min(x as i64);
                max_x = max_x.max(x as i64);
                min_y = min_y.min(y as i64);
                max_y = max_y.max(y as i64);
            }
        }
    }
    if max_x < 0 {
        return InstanceMask::default();
    }
    // Bilinear interpolation can only be positive within one grid cell of
    // positive logits. Keep that border and use the same arithmetic inside.
    let from_x = 0.max(((min_x as f64 - 0.5) / scale - 0.5).floor() as i64);
    let from_y = 0.max(((min_y as f64 - 0.5) / scale - 0.5).floor() as i64);
    let until_x = width.min(((max_x as f64 + 1.5) / scale - 0.5).ceil() as i64 + 1);
    let until_y = height.min(((max_y as f64 + 1.5) / scale - 0.5).ceil() as i64 + 1);
    if until_x <= from_x || until_y <= from_y {
        return InstanceMask::default();
    }
    let stride = (until_x - from_x) as usize;
    let mut projected = vec![0u8; stride * (until_y - from_y) as usize];
    let columns: Vec<(usize, f64)> = (from_x..until_x)
        .map(|x| {
            let fx = ((x as f64 + 0.5) * scale - 0.5).max(0.0);
            let column = fx.floor();
            (column as usize, fx - column)
        })
        .collect();
    let value = |at: usize| f64::from(logits[at]);
    let (mut l, mut t, mut r, mut b) = (width, height, 0, 0);
    for y in from_y..until_y {
        let fy = ((y as f64 + 0.5) * scale - 0.5).max(0.0);
        let y0 = fy.floor() as usize;
        let y1 = (side - 1).min(y0 + 1);
        let wy = fy - y0 as f64;
        for x in from_x..until_x {
            let (x0, wx) = columns[(x - from_x) as usize];
            let x1 = (side - 1).min(x0 + 1);
            let v = (1.0 - wy) * ((1.0 - wx) * value(y0 * side + x0) + wx * value(y0 * side + x1))
                + wy * ((1.0 - wx) * value(y1 * side + x0) + wx * value(y1 * side + x1));
            if v <= 0.0 || v.is_nan() {
                continue;
            }
            projected[(y - from_y) as usize * stride + (x - from_x) as usize] = 255;
            l = l.min(x);
            t = t.min(y);
            r = r.max(x + 1);
            b = y + 1;
        }
    }
    if r <= l {
        return InstanceMask::default();
    }
    let mut pixels = Vec::with_capacity(((r - l) * (b - t)) as usize);
    for y in t..b {
        let offset = (y - from_y) as usize * stride;
        pixels.extend_from_slice(
            &projected[offset + (l - from_x) as usize..offset + (r - from_x) as usize],
        );
    }
    InstanceMask::new(l, t, r, b, pixels)
}

/// `mask` within the given edges. An empty result keeps `mask`'s box.
fn clip(mask: &InstanceMask, [left, top, right, bottom]: [i64; 4]) -> InstanceMask {
    let (l, t) = (left.max(mask.left), top.max(mask.top));
    let (r, b) = (right.min(mask.right), bottom.min(mask.bottom));
    if r <= l || b <= t || mask.pixels.is_empty() {
        return InstanceMask::new(mask.left, mask.top, mask.right, mask.bottom, Vec::new());
    }
    let mut pixels = Vec::with_capacity(((r - l) * (b - t)) as usize);
    for y in t..b {
        let offset = ((y - mask.top) * mask.width() + l - mask.left) as usize;
        pixels.extend_from_slice(&mask.pixels[offset..offset + (r - l) as usize]);
    }
    InstanceMask::new(l, t, r, b, pixels)
}

/// The box around the pixels of `mask` that are set.
fn inked(mask: &InstanceMask) -> Option<Rect> {
    let mut found: Option<Rect> = None;
    for (i, _) in (mask.pixels.iter().enumerate()).filter(|(_, v)| **v != 0) {
        let (x, y) = (
            (mask.left + i as i64 % mask.width()) as f64,
            (mask.top + i as i64 / mask.width()) as f64,
        );
        let pixel = Rect::new(x, y, x + 1.0, y + 1.0);
        found = Some(found.map_or(pixel, |r| r.union(&pixel)));
    }
    found
}

/// Drops the empty rows and columns around what `mask` covers.
fn trim(mask: &mut InstanceMask) {
    if let Some(rect) = inked(mask) {
        let edges = [rect.left, rect.top, rect.right, rect.bottom];
        *mask = clip(mask, edges.map(|v| v as i64));
    }
}

/// Both masks over their union.
fn combine(a: &InstanceMask, b: &InstanceMask) -> InstanceMask {
    if b.pixels.is_empty() {
        return a.clone();
    }
    if a.pixels.is_empty() {
        return b.clone();
    }
    let (left, top) = (a.left.min(b.left), a.top.min(b.top));
    let (right, bottom) = (a.right.max(b.right), a.bottom.max(b.bottom));
    let mut pixels = Vec::with_capacity(((right - left) * (bottom - top)) as usize);
    for y in top..bottom {
        for x in left..right {
            let value = a.at(x, y);
            pixels.push(if value != 0 { value } else { b.at(x, y) });
        }
    }
    InstanceMask::new(left, top, right, bottom, pixels)
}

/// The share of the smaller mask that both cover.
fn shared(a: &InstanceMask, b: &InstanceMask) -> f64 {
    let (mut both, mut in_a) = (0usize, 0usize);
    for y in a.top..a.bottom {
        for x in a.left..a.right {
            if a.at(x, y) != 0 {
                in_a += 1;
                if b.at(x, y) != 0 {
                    both += 1;
                }
            }
        }
    }
    both as f64 / in_a.min(b.count()).max(1) as f64
}

/// Koharu detect/layers.rs: the mask within `source`, grown by a square
/// (L-infinity) kernel of `radius` and cut to the page.
pub fn grow_mask(
    mask: &InstanceMask,
    source: &Rect,
    width: u32,
    height: u32,
    radius: i64,
) -> InstanceMask {
    let (width, height) = (i64::from(width), i64::from(height));
    let (left, top) = ((mask.left - radius).max(0), (mask.top - radius).max(0));
    let (right, bottom) = (
        (mask.right + radius).min(width),
        (mask.bottom + radius).min(height),
    );
    let (w, h) = ((right - left).max(0), (bottom - top).max(0));
    let (wu, hu) = (w as usize, h as usize);
    let mut horizontal = vec![0u8; wu * hu];
    let mut pixels = vec![0u8; wu * hu];
    // Two sliding windows give the square kernel in linear time.
    for y in top..bottom {
        let on = |x: i64| -> i64 {
            let (px, py) = (x as f64 + 0.5, y as f64 + 0.5);
            i64::from(
                px >= source.left
                    && px <= source.right
                    && py >= source.top
                    && py <= source.bottom
                    && mask.at(x, y) != 0,
            )
        };
        let mut count: i64 = (left - radius..=left + radius).map(on).sum();
        for x in 0..w {
            horizontal[(y - top) as usize * wu + x as usize] = if count != 0 { 255 } else { 0 };
            count += on(left + x + radius + 1) - on(left + x - radius);
        }
    }
    for x in 0..wu {
        let mut count = 0;
        for y in 0..=(radius as usize).min(hu.saturating_sub(1)) {
            if hu > 0 && horizontal[y * wu + x] != 0 {
                count += 1;
            }
        }
        for y in 0..hu {
            pixels[y * wu + x] = if count != 0 { 255 } else { 0 };
            let below = y + radius as usize + 1;
            if below < hu && horizontal[below * wu + x] != 0 {
                count += 1;
            }
            if y >= radius as usize && horizontal[(y - radius as usize) * wu + x] != 0 {
                count -= 1;
            }
        }
    }
    InstanceMask::new(left, top, right, bottom, pixels)
}

/// Keeps a broad effect's large glyphs and the marks near them, dropping
/// small islands of artwork far from every glyph.
pub fn trim_large_effect_islands(mask: &mut InstanceMask, width: u32, height: u32) {
    let (w, h) = (mask.width() as usize, (mask.bottom - mask.top) as usize);
    let (width, height) = (f64::from(width), f64::from(height));
    if ((w * h) as f64) < width * height * 0.035
        || mask.pixels.is_empty()
        || mask.pixels.len() > 4_000_000
    {
        return;
    }
    let pixels = &mut mask.pixels;
    let mut labels = vec![0u32; pixels.len()];
    let mut queue = vec![0usize; pixels.len()];
    // area, left, top, right, bottom
    let mut components: Vec<[usize; 5]> = Vec::new();
    for start in 0..pixels.len() {
        if pixels[start] == 0 || labels[start] != 0 {
            continue;
        }
        let id = components.len() as u32 + 1;
        let mut bounds = [1, w, h, 0, 0];
        labels[start] = id;
        queue[0] = start;
        let mut head = 0;
        while head < bounds[0] {
            let index = queue[head];
            let (x, y) = (index % w, index / w);
            bounds[1] = bounds[1].min(x);
            bounds[3] = bounds[3].max(x + 1);
            bounds[2] = bounds[2].min(y);
            bounds[4] = bounds[4].max(y + 1);
            for yy in y.saturating_sub(1)..=(y + 1).min(h - 1) {
                for xx in x.saturating_sub(1)..=(x + 1).min(w - 1) {
                    let next = yy * w + xx;
                    if pixels[next] != 0 && labels[next] == 0 {
                        labels[next] = id;
                        queue[bounds[0]] = next;
                        bounds[0] += 1;
                    }
                }
            }
            head += 1;
        }
        components.push(bounds);
    }
    let largest = components.iter().map(|part| part[0]).max().unwrap_or(0);
    let glyphs: Vec<&[usize; 5]> = components
        .iter()
        .filter(|part| part[0] as f64 >= largest as f64 * 0.3)
        .collect();
    // Don't guess at the structure of one large glyph with small marks.
    if glyphs.len() < 2 {
        return;
    }
    let near = 8i64.max(round(width.max(height) * 0.008) as i64);
    let keep: Vec<bool> = components
        .iter()
        .map(|part| {
            let [_, left, top, right, bottom] = part.map(|v| v as i64);
            glyphs.iter().any(|glyph| {
                let [_, gl, gt, gr, gb] = glyph.map(|v| v as i64);
                left <= gr + near && right >= gl - near && top <= gb + near && bottom >= gt - near
            })
        })
        .collect();
    for (pixel, &label) in pixels.iter_mut().zip(&labels) {
        if label != 0 && !keep[label as usize - 1] {
            *pixel = 0;
        }
    }
}

/// Takes dark artwork that runs through the mask and on past it, such as a
/// panel border or a balloon's tail, out of the mask with its antialiased
/// rim, sparing `glyphs` where given.
pub fn protect_connected_artwork(
    mask: &mut InstanceMask,
    page: &RgbImage,
    glyphs: Option<&InstanceMask>,
) {
    let (width, height) = (i64::from(page.width()), i64::from(page.height()));
    let context = 24;
    let (left, top) = ((mask.left - context).max(0), (mask.top - context).max(0));
    let (w, h) = (
        width.min(mask.right + context) - left,
        height.min(mask.bottom + context) - top,
    );
    if mask.pixels.is_empty() || w <= 0 || h <= 0 || w * h > 4_000_000 {
        return;
    }
    let (wu, hu) = (w as usize, h as usize);
    let mut ink = vec![false; wu * hu];
    for y in 0..hu {
        for x in 0..wu {
            let [r, g, b] = page
                .get_pixel((left as usize + x) as u32, (top as usize + y) as u32)
                .0
                .map(u32::from);
            ink[y * wu + x] = r * 77 + g * 150 + b * 29 < 96 * 256;
        }
    }
    let mut queue = vec![0usize; ink.len()];
    let (mask_left, mask_top, mask_right, mask_bottom) =
        (mask.left, mask.top, mask.right, mask.bottom);
    for start in 0..ink.len() {
        if !ink[start] {
            continue;
        }
        ink[start] = false;
        queue[0] = start;
        let (mut count, mut inside) = (1, 0);
        let (mut min_x, mut max_x, mut min_y, mut max_y) = (wu, 0, hu, 0);
        let mut head = 0;
        while head < count {
            let index = queue[head];
            let (x, y) = (index % wu, index / wu);
            if mask.at(left + x as i64, top + y as i64) != 0 {
                inside += 1;
            }
            min_x = min_x.min(x);
            max_x = max_x.max(x);
            min_y = min_y.min(y);
            max_y = max_y.max(y);
            for yy in y.saturating_sub(1)..=(y + 1).min(hu - 1) {
                for xx in x.saturating_sub(1)..=(x + 1).min(wu - 1) {
                    let next = yy * wu + xx;
                    if ink[next] {
                        ink[next] = false;
                        queue[count] = next;
                        count += 1;
                    }
                }
            }
            head += 1;
        }
        // Glyphs are mostly covered by the mask. A long stroke with most of
        // its ink outside is panel, balloon or drawing ink.
        if inside == 0 || inside * 3 >= count || (max_x - min_x).max(max_y - min_y) < 32 {
            continue;
        }
        for &index in &queue[..count] {
            let (x, y) = (left + (index % wu) as i64, top + (index / wu) as i64);
            for yy in mask_top.max(y - 2)..mask_bottom.min(y + 3) {
                for xx in mask_left.max(x - 2)..mask_right.min(x + 3) {
                    // Artwork may touch a real outlined glyph. Keep the
                    // stroke out of the rim without restoring the glyph.
                    if glyphs.is_none_or(|glyphs| glyphs.at(xx, yy) == 0) {
                        mask.set(xx, yy, 0);
                    }
                }
            }
        }
    }
}

/// An open-art effect's fitted mask, cut back to within 5 pixels of the
/// model's own mask before the repair margin is added.
pub fn restrict_effect_mask(
    fitted: &InstanceMask,
    proposal: &InstanceMask,
    width: u32,
    height: u32,
) -> InstanceMask {
    let page = Rect::new(0.0, 0.0, f64::from(width), f64::from(height));
    let support = grow_mask(proposal, &page, width, height, 5);
    let mut result = fitted.clone();
    for y in fitted.top..fitted.bottom {
        for x in fitted.left..fitted.right {
            if support.at(x, y) == 0 {
                result.set(x, y, 0);
            }
        }
    }
    result
}

/// Keeps a compact horizontal effect together without the distant art
/// islands it took in: glyphs along a line are grouped by the columns they
/// occupy, and a group with under half the main group's ink is dropped.
pub fn trim_detached_effect_ink(mask: &mut InstanceMask, source: &Rect) {
    let (w, h) = (mask.width() as usize, (mask.bottom - mask.top) as usize);
    let line = source.bottom - source.top;
    if source.right - source.left < 2.0 * line || line < 1.0 || mask.pixels.len() > 1_000_000 {
        return;
    }
    let mut occupied = vec![0usize; w];
    for y in 0..h {
        for (x, column) in occupied.iter_mut().enumerate() {
            if mask.pixels[y * w + x] != 0 {
                *column += 1;
            }
        }
    }
    // start, end, area. A break between glyphs is shorter than a detached
    // drawing fragment's gap.
    let mut runs: Vec<[usize; 3]> = Vec::new();
    let gap = 12.0f64.max(round(line * 0.55)) as usize;
    for (x, &count) in occupied.iter().enumerate() {
        if count == 0 {
            continue;
        }
        match runs.last_mut() {
            Some(last) if x - last[1] <= gap => {
                last[1] = x + 1;
                last[2] += count;
            }
            _ => runs.push([x, x + 1, count]),
        }
    }
    if runs.len() < 2 {
        return;
    }
    let main = runs
        .iter()
        .fold(runs[0], |a, &b| if a[2] >= b[2] { a } else { b });
    for run in &runs {
        if run[2] * 2 > main[2] {
            continue;
        }
        for y in 0..h {
            mask.pixels[y * w + run[0]..y * w + run[1]].fill(0);
        }
    }
}

/// Adds the blank counters inside a large hollow effect, leaving open or
/// textured areas alone.
pub fn fill_outlined_counters(mask: &mut InstanceMask, page: &RgbImage) {
    let (w, h) = (mask.width() as usize, (mask.bottom - mask.top) as usize);
    let page_width = f64::from(page.width());
    if mask.pixels.is_empty() || mask.pixels.len() > 4_000_000 {
        return;
    }
    let mut seen = vec![false; mask.pixels.len()];
    let mut queue = vec![0usize; mask.pixels.len()];
    for seed in 0..mask.pixels.len() {
        if seen[seed] || mask.pixels[seed] != 0 {
            continue;
        }
        let (mut count, mut bright, mut open) = (1, 0, false);
        queue[0] = seed;
        seen[seed] = true;
        let mut head = 0;
        while head < count {
            let i = queue[head];
            let (x, y) = (i % w, i / w);
            let pixel = page.get_pixel(
                (mask.left as usize + x) as u32,
                (mask.top as usize + y) as u32,
            );
            if pixel.0.iter().copied().min().unwrap_or(0) >= 220 {
                bright += 1;
            }
            if x == 0 || y == 0 || x + 1 == w || y + 1 == h {
                open = true;
            }
            let neighbours = [
                (x > 0).then(|| i - 1),
                (x + 1 < w).then(|| i + 1),
                (y > 0).then(|| i - w),
                (y + 1 < h).then(|| i + w),
            ];
            for next in neighbours.into_iter().flatten() {
                if mask.pixels[next] == 0 && !seen[next] {
                    seen[next] = true;
                    queue[count] = next;
                    count += 1;
                }
            }
            head += 1;
        }
        if !open
            && count >= 12
            && count as f64 <= page_width * page_width * 0.015
            && bright as f64 >= count as f64 * 0.86
        {
            for &i in &queue[..count] {
                mask.pixels[i] = 255;
            }
        }
    }
}

/// One detection on its way through [`Plan::finish`].
#[derive(Clone, Debug)]
struct Detection {
    query: u32,
    label: u8,
    score: f64,
    rect: Rect,
    mask: InstanceMask,
}

/// Keeps the best of each group of same-class detections that overlap.
/// Effects are never suppressed; they are merged by [`merge_effects`].
fn suppress(mut detections: Vec<Detection>) -> Vec<Detection> {
    detections.sort_by(|a, b| b.score.total_cmp(&a.score));
    let mut kept: Vec<Detection> = Vec::new();
    for candidate in detections {
        let covered = kept.iter().any(|other| {
            if other.label != candidate.label || candidate.label == EFFECT {
                return false;
            }
            let (iou, nested) = overlap(&other.rect, &candidate.rect);
            iou >= 0.5 || candidate.label == DIALOGUE && nested >= 0.8
        });
        if !covered {
            kept.push(candidate);
        }
    }
    kept
}

/// Merges overlapping effects that share most of their glyphs, until none do.
fn merge_effects(detections: Vec<Detection>) -> Vec<Detection> {
    let (mut effects, other): (Vec<Detection>, Vec<Detection>) =
        detections.into_iter().partition(|d| d.label == EFFECT);
    loop {
        let before = effects.len();
        effects.sort_by(|a, b| b.score.total_cmp(&a.score));
        let mut kept: Vec<Detection> = Vec::new();
        for d in effects {
            let target = kept.iter_mut().find(|k| {
                let (iou, nested) = overlap(&k.rect, &d.rect);
                (iou >= 0.5 || nested >= 0.8) && shared(&k.mask, &d.mask) >= 0.5
            });
            let Some(target) = target else {
                kept.push(d);
                continue;
            };
            let (area_a, area_b) = (target.rect.area(), d.rect.area());
            target.score = (target.score * area_a + d.score * area_b) / (area_a + area_b).max(1.0);
            target.rect = target.rect.union(&d.rect);
            target.mask = combine(&target.mask, &d.mask);
        }
        if kept.len() == before {
            return other.into_iter().chain(kept).collect();
        }
        effects = kept;
    }
}

/// Gives each pixel two lettering masks share to the one whose box is
/// nearer, or to the smaller box.
fn disjoint_masks(detections: &mut [Detection]) {
    let mut texts: Vec<usize> = (0..detections.len())
        .filter(|&i| detections[i].label < BALLOON)
        .collect();
    texts.sort_by(|&a, &b| {
        detections[a]
            .rect
            .area()
            .total_cmp(&detections[b].rect.area())
    });
    let distance = |b: &Rect, x: i64, y: i64| {
        let (x, y) = (x as f64, y as f64);
        (b.left - x - 0.5).max(x + 0.5 - b.right).max(0.0).powi(2)
            + (b.top - y - 0.5).max(y + 0.5 - b.bottom).max(0.0).powi(2)
    };
    for i in 0..texts.len() {
        for &larger in &texts[i + 1..] {
            let small = texts[i];
            let (small_rect, larger_rect) = (detections[small].rect, detections[larger].rect);
            let (top, bottom) = {
                let (a, b) = (&detections[small].mask, &detections[larger].mask);
                (a.top.max(b.top), a.bottom.min(b.bottom))
            };
            let (left, right) = {
                let (a, b) = (&detections[small].mask, &detections[larger].mask);
                (a.left.max(b.left), a.right.min(b.right))
            };
            for y in top..bottom {
                for x in left..right {
                    if detections[small].mask.at(x, y) == 0 || detections[larger].mask.at(x, y) == 0
                    {
                        continue;
                    }
                    let drop = if distance(&larger_rect, x, y) < distance(&small_rect, x, y) {
                        small
                    } else {
                        larger
                    };
                    detections[drop].mask.set(x, y, 0);
                }
            }
        }
    }
}

/// The candidate covering over half of `mask` inside `rect`, or of `rect` itself when nothing of
/// the mask is there, with the share it covers; the one covering most.
fn holder<'a>(
    mask: &InstanceMask,
    rect: &Rect,
    candidates: &[&'a Detection],
) -> Option<(&'a Detection, f64)> {
    let edges = [
        rect.left.floor(),
        rect.top.floor(),
        rect.right.ceil(),
        rect.bottom.ceil(),
    ];
    let mask = clip(mask, edges.map(|v| v as i64));
    let count = mask.count();
    let mut shares: Vec<(&Detection, f64)> = candidates
        .iter()
        .map(|&c| {
            let share = if count > 0 {
                let mut covered = 0usize;
                for y in mask.top..mask.bottom {
                    for x in mask.left..mask.right {
                        if mask.at(x, y) != 0 && c.mask.at(x, y) != 0 {
                            covered += 1;
                        }
                    }
                }
                covered as f64 / count as f64
            } else {
                intersection(rect, &c.rect) / rect.area().max(1.0)
            };
            (c, share)
        })
        .filter(|(_, share)| *share > 0.5)
        .collect();
    shares.sort_by(|a, b| b.1.total_cmp(&a.1));
    shares.first().copied()
}

/// Leaves only what lies in the balloon or on its outline, which the letters may touch.
fn keep_inside(mask: &mut InstanceMask, balloon: &Detection) {
    const OUTLINE: i64 = 6;
    let (w, h) = (balloon.rect.right.ceil(), balloon.rect.bottom.ceil());
    let paper = grow_mask(
        &balloon.mask,
        &balloon.mask.rect(),
        w as u32 + OUTLINE as u32,
        h as u32 + OUTLINE as u32,
        OUTLINE,
    );
    for y in mask.top..mask.bottom {
        for x in mask.left..mask.right {
            if mask.at(x, y) != 0 && paper.at(x, y) == 0 {
                mask.set(x, y, 0);
            }
        }
    }
    trim(mask);
}

/// A text with more of it than this inside a balloon was set in it. One with less, such as a
/// handwritten note, runs over the outline.
const SET_IN: f64 = 0.98;

/// At miniature scale the repair margin can swallow the drawing. Require
/// repeated sharp changes on opposite sides of the text, not just a nearby
/// border or the lettering itself. Measure before growing the glyphs.
fn tiny_on_artwork(page: &RgbImage, source: Rect) -> bool {
    let limit = (f64::from(page.width().min(page.height())) * 0.035).clamp(12.0, 40.0);
    if (source.right - source.left).max(source.bottom - source.top) > limit {
        return false;
    }
    let (l, t) = (source.left.floor() as u32, source.top.floor() as u32);
    let (r, b) = (source.right.ceil() as u32, source.bottom.ceil() as u32);
    if r <= l || b <= t || r > page.width() || b > page.height() {
        return false;
    }
    // Across an eight-pixel strip, a single outline has only two edges.
    let light = |x, y| image::Pixel::to_luma(page.get_pixel(x, y))[0];
    let busy = |x: u32, y: u32, w: u32, h: u32| {
        let mut edges = 0;
        for yy in y..y + h {
            for xx in x..x + w {
                let v = light(xx, yy);
                if (xx > x && v.abs_diff(light(xx - 1, yy)) >= 64)
                    || (yy > y && v.abs_diff(light(xx, yy - 1)) >= 64)
                {
                    edges += 1;
                }
            }
        }
        edges * 4 > w * h
    };
    (l >= 8 && page.width() - r >= 8 && busy(l - 8, t, 8, b - t) && busy(r, t, 8, b - t))
        || (t >= 8 && page.height() - b >= 8 && busy(l, t - 8, r - l, 8) && busy(l, b, r - l, 8))
}

/// A block of lettering found on the page, in reading order.
#[derive(Clone, Debug, PartialEq)]
pub struct Text {
    /// 0 for dialogue, 1 for an effect.
    pub label: u8,
    pub score: f64,
    pub rect: Rect,
    /// The balloon and panel holding it.
    pub balloon: Option<Rect>,
    pub panel: Option<Rect>,
    /// Absent when nothing is left to clean or a repair risks erasing miniature artwork.
    pub mask: Option<InstanceMask>,
    /// Recovered from weak evidence or strengthened by it: its mask is
    /// completed with the lettering's light keylines afterwards.
    pub assisted: bool,
    /// The mask follows the strokes and their white rim, so nothing is added to it afterwards.
    pub exact: bool,
}

/// The page's lettering and every balloon, in the model's order.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Layout {
    pub texts: Vec<Text>,
    pub balloons: Vec<Rect>,
}

/// Values per text in [`Layout::encode`]'s numbers.
pub const TEXT_FIELDS: usize = 22;

impl Layout {
    /// The layout as numbers and mask bytes, the form that crosses to
    /// Studio from the WASM core and from the app's engine. Numbers: text
    /// count, balloon count, each balloon's edges, then for each text its
    /// label, score, edges, then a flag and edges for its balloon, its
    /// panel and its mask, then 2 for an exact mask or 1 for an assisted
    /// text; unset edges are 0.
    /// Bytes: every text's mask pixels, one after another.
    pub fn encode(&self) -> (Vec<f64>, Vec<u8>) {
        let edges = |rect: Option<Rect>| {
            let r = rect.unwrap_or_default();
            [
                f64::from(u8::from(rect.is_some())),
                r.left,
                r.top,
                r.right,
                r.bottom,
            ]
        };
        let mut numbers = vec![self.texts.len() as f64, self.balloons.len() as f64];
        for balloon in &self.balloons {
            numbers.extend([balloon.left, balloon.top, balloon.right, balloon.bottom]);
        }
        let mut masks = Vec::new();
        for text in &self.texts {
            let r = text.rect;
            numbers.extend([
                f64::from(text.label),
                text.score,
                r.left,
                r.top,
                r.right,
                r.bottom,
            ]);
            numbers.extend(edges(text.balloon));
            numbers.extend(edges(text.panel));
            numbers.extend(edges(text.mask.as_ref().map(InstanceMask::rect)));
            numbers.push(if text.exact {
                2.0
            } else {
                f64::from(u8::from(text.assisted))
            });
            if let Some(mask) = &text.mask {
                masks.extend_from_slice(&mask.pixels);
            }
        }
        (numbers, masks)
    }
}

/// The detections chosen from the model's scores and boxes, waiting for the
/// mask logits of [`Plan::mask_queries`].
#[derive(Clone, Debug)]
pub struct Plan {
    width: u32,
    height: u32,
    detections: Vec<Detection>,
    support: HashMap<u32, Vec<u32>>,
    recovered: HashSet<u32>,
    probes: Vec<recovery::Probe>,
    notes: Vec<recovery::Note>,
    queries: Vec<u32>,
}

/// Chooses the page's detections from the model's class logits (300 x 5)
/// and boxes (300 x 4: centre and size over the letterboxed square).
pub fn plan(logits: &[f32], boxes: &[f32], width: u32, height: u32) -> Result<Plan, &'static str> {
    if logits.len() != QUERIES * CLASSES || boxes.len() != QUERIES * 4 {
        return Err("Đầu ra Layout HighRes không đúng kích thước.");
    }
    if width == 0 || height == 0 {
        return Err("Ảnh không có kích thước.");
    }
    // A graphics card that stopped responding can still report success and
    // leave such values behind. Read as a layout, they are a page without text.
    if logits.iter().chain(boxes).any(|v| !v.is_finite()) || logits.iter().all(|&v| v == logits[0])
    {
        return Err("Đầu ra Layout HighRes không hợp lệ.");
    }
    let side = f64::from(width.max(height));
    let strong = selected_queries(logits);
    let retained: HashSet<u32> = strong.iter().map(|d| d.query).collect();
    let recovered = corroborated_lettering(logits, boxes, width, height, &retained);
    let support: HashMap<u32, Vec<u32>> = recovered
        .iter()
        .map(|(d, support)| (d.query, support.clone()))
        .collect();
    let recovered_queries: HashSet<u32> = support.keys().copied().collect();
    let detections: Vec<Detection> = strong
        .into_iter()
        .chain(recovered.into_iter().map(|(d, _)| d))
        .map(|d| {
            let (rect, _, _) = query_rect(boxes, d.query as usize, side);
            let rect = Rect::new(
                rect.left.max(0.0),
                rect.top.max(0.0),
                rect.right.min(f64::from(width)),
                rect.bottom.min(f64::from(height)),
            );
            Detection {
                query: d.query,
                label: d.label,
                score: d.score,
                rect,
                mask: InstanceMask::default(),
            }
        })
        .filter(|d| d.rect.right > d.rect.left && d.rect.bottom > d.rect.top)
        .collect();
    let detections = suppress(detections);
    let mut queries = Vec::new();
    let mut seen = HashSet::new();
    for d in &detections {
        for query in
            std::iter::once(d.query).chain(support.get(&d.query).into_iter().flatten().copied())
        {
            if seen.insert(query) {
                queries.push(query);
            }
        }
    }
    let probes = recovery::probes(logits, boxes, width, height, &detections, &retained);
    for probe in &probes {
        for query in [probe.candidate.query, probe.witness] {
            if seen.insert(query) {
                queries.push(query);
            }
        }
    }
    let notes = recovery::notes(logits, boxes, width, height, &detections);
    queries.extend(
        notes
            .iter()
            .map(|n| n.query)
            .filter(|&query| seen.insert(query)),
    );
    Ok(Plan {
        probes,
        notes,
        width,
        height,
        detections,
        support,
        recovered: recovered_queries,
        queries,
    })
}

impl Plan {
    /// The queries whose mask logits [`Plan::finish`] needs, projected with
    /// [`project_mask`].
    pub fn mask_queries(&self) -> &[u32] {
        &self.queries
    }

    /// Fits each detection's mask to the page's glyphs and settles which
    /// lettering is kept, in what order, and what to clean. `masks` holds
    /// the projected mask of every query in [`Plan::mask_queries`]; `page`
    /// is the page itself.
    pub fn finish(
        self,
        masks: &HashMap<u32, InstanceMask>,
        page: &RgbImage,
        rtl: bool,
    ) -> Result<Layout, &'static str> {
        let Plan {
            width,
            height,
            mut detections,
            support,
            recovered,
            probes,
            notes,
            ..
        } = self;
        if page.width() != width || page.height() != height {
            return Err("Ảnh trang không khớp kích thước.");
        }
        let projected = |query: &u32| masks.get(query).ok_or("Không đọc được mask HighRes.");
        // The lettering as the model saw it, before the steps below fit and grow the masks.
        let mut seen = GrayImage::new(width, height);
        for query in (detections
            .iter()
            .filter(|d| d.label < BALLOON)
            .map(|d| d.query))
        .chain(support.values().flatten().copied())
        .chain(probes.iter().flat_map(|p| [p.candidate.query, p.witness]))
        {
            strokes::mark(&mut seen, projected(&query)?);
        }
        for d in &mut detections {
            d.mask = projected(&d.query)?.clone();
            if let Some(support) = support.get(&d.query).filter(|s| !s.is_empty()) {
                let m = &d.mask;
                let pad = ((m.width().min(m.bottom - m.top)) as f64 * 0.42).ceil() as i64;
                let allowed = [m.left - pad, m.top - pad, m.right + pad, m.bottom + pad];
                for query in support {
                    d.mask = combine(&d.mask, &clip(projected(query)?, allowed));
                }
                d.rect = d.mask.rect();
            }
            if d.label >= BALLOON || d.mask.pixels.is_empty() {
                continue;
            }
            let m = &d.mask;
            let detected = Mask {
                x: m.left as u32,
                y: m.top as u32,
                width: m.width() as u32,
                height: (m.bottom - m.top) as u32,
                pixels: m.pixels.clone(),
            };
            if m.left < 0 || m.top < 0 || m.right > i64::from(width) || m.bottom > i64::from(height)
            {
                return Err("Không chỉnh được mask HighRes.");
            }
            let bbox = [d.rect.left, d.rect.top, d.rect.right, d.rect.bottom].map(|v| v as f32);
            let (fitted, bbox) = glyph_mask(&detected, bbox, page);
            let fitted = InstanceMask::new(
                i64::from(fitted.x),
                i64::from(fitted.y),
                i64::from(fitted.x + fitted.width),
                i64::from(fitted.y + fitted.height),
                fitted.pixels,
            );
            d.mask = if d.label == EFFECT || recovered.contains(&d.query) {
                restrict_effect_mask(&fitted, &d.mask, width, height)
            } else {
                fitted
            };
            let [l, t, r, b] = bbox.map(f64::from);
            d.rect = Rect::new(l, t, r, b);
        }

        // Weak lettering stays only where it adds dark ink no other
        // lettering covers; an effect mostly inside one instead completes it.
        let primary: Vec<usize> = (0..detections.len())
            .filter(|&i| detections[i].label < BALLOON && !recovered.contains(&detections[i].query))
            .collect();
        let mut strengthened: HashSet<u32> = HashSet::new();
        let mut keep = vec![true; detections.len()];
        for i in 0..detections.len() {
            if !recovered.contains(&detections[i].query) {
                continue;
            }
            let d = &detections[i];
            let stride = d.mask.width().max(1);
            let (mut ink, mut dark, mut uncovered, mut uncovered_dark) = (0usize, 0, 0, 0);
            let mut overlaps: Vec<(usize, usize)> = Vec::new();
            for (index, &value) in d.mask.pixels.iter().enumerate() {
                if value == 0 {
                    continue;
                }
                let (x, y) = (
                    d.mask.left + index as i64 % stride,
                    d.mask.top + index as i64 / stride,
                );
                let is_dark = page.get_pixel(x as u32, y as u32).0[0] < 100;
                ink += 1;
                if is_dark {
                    dark += 1;
                }
                match primary.iter().find(|&&p| detections[p].mask.at(x, y) != 0) {
                    Some(&owner) => match overlaps.iter_mut().find(|(o, _)| *o == owner) {
                        Some((_, count)) => *count += 1,
                        None => overlaps.push((owner, 1)),
                    },
                    None => {
                        uncovered += 1;
                        if is_dark {
                            uncovered_dark += 1;
                        }
                    }
                }
            }
            let ink_f = ink as f64;
            let substantial = ink >= 180 && dark as f64 >= ink_f * 0.24;
            let owner = overlaps
                .iter()
                .find(|(_, count)| *count as f64 >= ink_f * 0.48)
                .map(|(owner, _)| *owner);
            if let Some(owner) = owner.filter(|&p| {
                d.label == EFFECT
                    && ((substantial && uncovered_dark >= 40)
                        || (detections[p].label == EFFECT
                            && overlaps.len() == 1
                            && (8..40).contains(&uncovered_dark)
                            && uncovered <= 64
                            && isolated_tail(&detections[p].mask, &d.mask, page)))
            }) {
                let (mask, rect) = (d.mask.clone(), d.rect);
                let target = &mut detections[owner];
                target.mask = combine(&target.mask, &mask);
                target.rect = target.rect.union(&rect);
                strengthened.insert(target.query);
                keep[i] = false;
                continue;
            }
            keep[i] = substantial && uncovered as f64 >= ink_f * 0.45;
        }
        let mut detections: Vec<Detection> = detections
            .into_iter()
            .zip(keep)
            .filter_map(|(d, keep)| keep.then_some(d))
            .collect();
        for probe in probes {
            let candidate = projected(&probe.candidate.query)?;
            let witness = projected(&probe.witness)?;
            if let Some(query) = probe.apply(candidate, witness, page, &mut detections) {
                strengthened.insert(query);
            }
        }
        for note in notes {
            let proposal = projected(&note.query)?;
            if note.apply(proposal, &seen, page, &mut detections) {
                strokes::mark(&mut seen, proposal);
            }
        }
        let mut detections = merge_effects(detections);
        disjoint_masks(&mut detections);

        let balloons: Vec<&Detection> = detections.iter().filter(|d| d.label == BALLOON).collect();
        let panels: Vec<&Detection> = detections.iter().filter(|d| d.label == PANEL).collect();
        let mut texts: Vec<usize> = (0..detections.len())
            .filter(|&i| detections[i].label < BALLOON)
            .collect();
        reading_order::sort(&mut texts, rtl, |&i| {
            let r = detections[i].rect;
            windows::Rect::new(r.left, r.top, r.right, r.bottom)
        });
        // Fitting can add dots of the screentone around a balloon to its text, so the model's own
        // mask tells which balloon it is.
        let home = |d: &Detection| {
            let own = masks.get(&d.query).filter(|m| m.count() > 0);
            holder(own.unwrap_or(&d.mask), &d.rect, &balloons)
        };
        let set: HashSet<u32> = (texts.iter())
            .filter_map(|&i| home(&detections[i]).filter(|(_, share)| *share >= SET_IN))
            .map(|(balloon, _)| balloon.query)
            .collect();
        let mut result = Vec::with_capacity(texts.len());
        let mut lines = Vec::new();
        for &index in &texts {
            let mut d = detections[index].clone();
            // A mask alone cannot veto OCR: even a maskless entry gets read.
            // Trim before assigning the balloon, which a long trail can obscure.
            let original_bottom = d.rect.bottom;
            if !artwork::keep_lettering(&mut d, page, &balloons) {
                continue;
            }
            // A note over the outline of a balloon with a text of its own is not set in it.
            let nearest = home(&d);
            let held = nearest.filter(|(c, share)| *share >= SET_IN || !set.contains(&c.query));
            let balloon = held.map(|(c, _)| c.rect);
            let panel = holder(&d.mask, &d.rect, &panels).map(|(c, _)| c.rect);
            let mut glyphs = d.mask;
            if d.label == EFFECT {
                trim_detached_effect_ink(&mut glyphs, &d.rect);
            }
            let assisted = recovered.contains(&d.query) || strengthened.contains(&d.query);
            let radius = if d.label == EFFECT || assisted {
                4
            } else {
                DILATION
            };
            let mut grown = grow_mask(&glyphs, &d.rect, width, height, radius);
            if d.label == EFFECT {
                trim_large_effect_islands(&mut grown, width, height);
                lines.extend(artwork::line_beside(&d.rect, page));
            }
            if d.rect.bottom < original_bottom {
                // Do not dilate back across the thought balloon's outline.
                grown = clip(
                    &grown,
                    [grown.left, grown.top, grown.right, d.rect.bottom as i64],
                );
            }
            let spared = (d.label == EFFECT || strengthened.contains(&d.query)).then_some(&glyphs);
            // The missing arc stays in the editable mask when artwork protection, the tight
            // lettering fit or the narrowing would cut it out.
            let m = grown.rect();
            let around = nearest
                .map(|(c, _)| c)
                .into_iter()
                .chain(balloons.iter().copied());
            let crossing = around.map(|b| b.rect).find(|r| over_outline(r, &m));
            let before = crossing.map(|r| (r, grown.clone()));
            // Both steps take the black around white words for a drawing that
            // the mask should leave alone, and leave the strokes with it.
            if d.label != DIALOGUE || !artwork::light_words(&grown, page) {
                protect_connected_artwork(&mut grown, page, spared);
                if d.label == DIALOGUE {
                    artwork::fit_lettering(&mut grown, &d.rect, page);
                }
            }
            if d.label == EFFECT && d.rect.area() >= f64::from(width) * f64::from(height) * 0.30 {
                fill_outlined_counters(&mut grown, page);
            }
            if let Some((home, _)) = held.filter(|(_, share)| *share >= SET_IN) {
                keep_inside(&mut grown, home);
            }
            // Inside a balloon the repair is flat paper, however wide the mask is.
            let narrowed = (balloon.is_none())
                .then(|| strokes::keep_to_strokes(&grown, &seen, page, d.label == DIALOGUE))
                .flatten();
            let exact = narrowed.is_some();
            let mut grown = narrowed.unwrap_or(grown);
            if let Some((r, before)) = before
                && before != grown
            {
                retain_arc(page, r, &before, &mut grown);
            }
            result.push(Text {
                label: d.label,
                score: d.score,
                rect: d.rect,
                balloon,
                panel,
                // Keep the detection editable, but leave it out of automatic cleanup.
                mask: (grown.pixels.iter().any(|&v| v != 0)
                    && !tiny_on_artwork(page, d.rect)
                    && !(d.label == DIALOGUE && artwork::miniature_balloon(page, d.rect)))
                .then_some(grown),
                assisted,
                exact,
            });
        }
        // One line can run on through the mask of the next effect.
        for text in result.iter_mut().filter(|t: &&mut Text| t.label == EFFECT) {
            if let Some(mask) = &mut text.mask {
                lines.iter().for_each(|line| line.spare(mask));
            }
        }
        Ok(Layout {
            texts: result,
            balloons: balloons.iter().map(|b| b.rect).collect(),
        })
    }
}

/// Whether `text` reaches the edge of the oval in `balloon`, or past it.
fn over_outline(balloon: &Rect, text: &Rect) -> bool {
    // Distance of the farther side from the middle; the edge of the balloon is at 1.
    let far = |[from, to]: [f64; 2], [low, high]: [f64; 2]| {
        let (middle, half) = ((from + to) / 2.0, (to - from) / 2.0);
        (low - middle).abs().max((high - middle).abs()) / half.max(1.0)
    };
    let across = far([balloon.left, balloon.right], [text.left, text.right]);
    let down = far([balloon.top, balloon.bottom], [text.top, text.bottom]);
    intersection(balloon, text) > 0.0 && across.hypot(down) > 0.95
}

// Use the same 12 px context as the Studio cleanup crop. Only pixels in the
// original grown mask can be restored to the fitted mask.
fn retain_arc(page: &RgbImage, r: Rect, before: &InstanceMask, fitted: &mut InstanceMask) {
    let left = (r.left.floor() as i64 - 12).max(0);
    let top = (r.top.floor() as i64 - 12).max(0);
    let right = (r.right.ceil() as i64 + 12).min(page.width() as i64);
    let bottom = (r.bottom.ceil() as i64 + 12).min(page.height() as i64);
    let (w, h) = (right - left, bottom - top);
    if w.min(h) < 40 || w * h > 1_000_000 {
        return;
    }
    let mut rgba = Vec::with_capacity((w * h * 4) as usize);
    let mut mask = Vec::with_capacity(rgba.capacity());
    for y in top..bottom {
        for x in left..right {
            rgba.extend(page.get_pixel(x as u32, y as u32).0);
            rgba.push(255);
            mask.extend([0, 0, 0, before.at(x, y)]);
        }
    }
    if let Some(layer) =
        crate::cleanup::balloon_outline::repair(&rgba, &mask, w as usize, h as usize)
    {
        let layer = layer.as_chunks::<4>().0;
        let at = |i: usize| (left + i as i64 % w, top + i as i64 / w);
        let mut arc = before.clone();
        arc.pixels.fill(0);
        for (i, _) in layer.iter().enumerate().filter(|(_, p)| p[3] == 255) {
            let (x, y) = at(i);
            // Where the outline is still there it needs no repair.
            if strokes::gray(page.get_pixel(x as u32, y as u32)) < strokes::PAPER {
                continue;
            }
            for (x, y) in (y - 2..=y + 2).flat_map(|y| (x - 2..=x + 2).map(move |x| (x, y))) {
                if before.at(x, y) != 0 {
                    arc.set(x, y, 255);
                }
            }
        }
        *fitted = combine(fitted, &arc);
        trim(fitted);
    }
}

#[cfg(test)]
mod drawn_marks;

#[cfg(test)]
mod missed;

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgb;

    fn rect(left: f64, top: f64, right: f64, bottom: f64) -> Rect {
        Rect::new(left, top, right, bottom)
    }

    fn mask(left: i64, top: i64, right: i64, bottom: i64, pixels: &[u8]) -> InstanceMask {
        InstanceMask::new(left, top, right, bottom, pixels.to_vec())
    }

    fn detection(query: u32, label: u8, score: f64, rect: Rect, mask: InstanceMask) -> Detection {
        Detection {
            query,
            label,
            score,
            rect,
            mask,
        }
    }

    fn logit(score: f64) -> f32 {
        (score / (1.0 - score)).ln() as f32
    }

    #[test]
    fn dialogue_wins_a_query_and_each_class_has_its_threshold() {
        let mut logits = vec![-20.0f32; QUERIES * CLASSES];
        logits[0] = 1.0;
        logits[1] = 2.0;
        logits[7] = 0.0;
        logits[13] = -0.3;
        let found = selected_queries(&logits);
        let first: Vec<&Query> = found.iter().filter(|d| d.query == 0).collect();
        assert_eq!(first.len(), 1);
        assert_eq!(first[0].label, 0);
        assert!(
            !found.iter().any(|d| d.query == 1),
            "a balloon score at its threshold is left out"
        );
        assert_eq!(found.iter().find(|d| d.query == 2).unwrap().label, 3);
    }

    #[test]
    fn compact_weak_lettering_needs_a_second_query_in_the_same_place() {
        let mut logits = vec![-20.0f32; 25];
        for (query, label, score) in [
            (0, 0, 0.24),
            (1, 0, 0.17),
            (2, 1, 0.23),
            (3, 1, 0.22),
            (4, 1, 0.21),
        ] {
            logits[query * 5 + label] = logit(score);
        }
        let boxes = [
            0.17, 0.72, 0.10, 0.20, 0.18, 0.72, 0.12, 0.22, 0.60, 0.07, 0.08, 0.08, 0.37, 0.49,
            0.60, 0.45, 0.38, 0.49, 0.60, 0.45,
        ];
        let found = corroborated_lettering(&logits, &boxes, 1411, 2000, &HashSet::new());
        let found: Vec<(u32, u8, Vec<u32>)> = found
            .into_iter()
            .map(|(d, support)| (d.query, d.label, support))
            .collect();
        assert_eq!(found, vec![(0, 0, vec![1])]);
    }

    #[test]
    fn a_weak_effect_needs_one_the_model_is_sure_of() {
        let boxes = [
            0.17, 0.72, 0.10, 0.20, 0.18, 0.72, 0.12, 0.22, 0.17, 0.73, 0.11, 0.20,
        ];
        let found = |second: f64| -> Vec<u32> {
            let mut logits = vec![-20.0f32; 15];
            for (query, score) in [(0, 0.254), (1, second), (2, 0.18)] {
                logits[query * 5 + 1] = logit(score);
            }
            let retained = selected_queries(&logits).iter().map(|d| d.query).collect();
            corroborated_lettering(&logits, &boxes, 800, 1137, &retained)
                .iter()
                .map(|(d, _)| d.query)
                .collect()
        };
        assert!(found(0.23).is_empty(), "weak queries agree on a drawing");
        assert_eq!(found(0.5), [0]);
    }

    #[test]
    fn logits_are_projected_before_thresholding_and_the_letterbox_is_cropped() {
        // The page fills the left half of a 4-pixel square. Its second
        // column interpolates to 0, not a positive value; scaling a binary
        // mask would include it.
        assert!(
            project_mask(&[-1.0, 3.0, -1.0, 3.0], 2, 4, 2)
                .pixels
                .is_empty()
        );
        let positive = project_mask(&[3.0, -1.0, 3.0, -1.0], 2, 4, 2);
        assert_eq!(positive.count(), 8);
    }

    #[test]
    fn clipped_projection_matches_full_bilinear_sampling_at_the_edges() {
        let side = 8usize;
        for (width, height) in [(27u32, 42u32), (42, 27), (4, 3), (3, 4)] {
            let scale = side as f64 / f64::from(width.max(height));
            for seeds in [
                vec![0],
                vec![side - 1],
                vec![side * (side - 1)],
                vec![side * side - 1],
                vec![9, 21, 30],
            ] {
                let mut logits = vec![-1.0f32; side * side];
                for seed in seeds {
                    logits[seed] = 3.0;
                }
                let actual = project_mask(&logits, width, height, side);
                for y in 0..height {
                    for x in 0..width {
                        let fx = ((f64::from(x) + 0.5) * scale - 0.5).max(0.0);
                        let fy = ((f64::from(y) + 0.5) * scale - 0.5).max(0.0);
                        let (x0, y0) = (fx.floor() as usize, fy.floor() as usize);
                        let (x1, y1) = ((side - 1).min(x0 + 1), (side - 1).min(y0 + 1));
                        let (wx, wy) = (fx - x0 as f64, fy - y0 as f64);
                        let l = |i: usize| f64::from(logits[i]);
                        let value = (1.0 - wy)
                            * ((1.0 - wx) * l(y0 * side + x0) + wx * l(y0 * side + x1))
                            + wy * ((1.0 - wx) * l(y1 * side + x0) + wx * l(y1 * side + x1));
                        assert_eq!(
                            actual.at(i64::from(x), i64::from(y)) != 0,
                            value > 0.0,
                            "{width}x{height} at {x},{y}"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn dilation_is_a_square_kernel_cut_to_the_page() {
        let grown = grow_mask(
            &mask(1, 1, 2, 2, &[255]),
            &rect(1.0, 1.0, 2.0, 2.0),
            8,
            8,
            2,
        );
        assert_eq!(
            (grown.left, grown.top, grown.right, grown.bottom),
            (0, 0, 4, 4)
        );
        assert_eq!(grown.count(), 16, "corners too, unlike a disk");
        let clipped = grow_mask(
            &mask(1, 1, 3, 2, &[255, 255]),
            &rect(1.0, 1.0, 2.0, 2.0),
            8,
            8,
            0,
        );
        assert_eq!(clipped.pixels, [255, 0]);
    }

    #[test]
    fn nested_effects_stay_apart_but_duplicate_glyphs_merge() {
        let a = detection(
            0,
            1,
            0.9,
            rect(0.0, 0.0, 2.0, 2.0),
            mask(0, 0, 2, 2, &[255, 0, 0, 0]),
        );
        let b = detection(
            1,
            1,
            0.8,
            rect(0.0, 0.0, 2.0, 2.0),
            mask(0, 0, 2, 2, &[0, 0, 0, 255]),
        );
        assert_eq!(merge_effects(vec![a.clone(), b.clone()]).len(), 2);
        let duplicate = Detection {
            mask: mask(0, 0, 2, 2, &[255, 0, 0, 0]),
            ..b
        };
        assert_eq!(merge_effects(vec![a, duplicate]).len(), 1);
    }

    #[test]
    fn shared_pixels_go_to_the_nearer_box_then_the_smaller() {
        let mut detections = vec![
            detection(
                0,
                0,
                0.9,
                rect(0.0, 0.0, 5.0, 5.0),
                mask(1, 1, 3, 2, &[255, 255]),
            ),
            detection(
                1,
                0,
                0.8,
                rect(1.0, 1.0, 2.0, 2.0),
                mask(1, 1, 3, 2, &[255, 255]),
            ),
        ];
        disjoint_masks(&mut detections);
        assert_eq!(detections[1].mask.pixels, [255, 0]);
        assert_eq!(detections[0].mask.pixels, [0, 255]);
    }

    fn white(width: u32, height: u32) -> RgbImage {
        RgbImage::from_pixel(width, height, Rgb([255, 255, 255]))
    }

    #[test]
    fn tiny_lettering_keeps_its_box_but_not_a_destructive_mask_on_busy_art() {
        let mut page = white(800, 1137);
        for y in 224..236 {
            for x in 146..154 {
                page.put_pixel(x, y, Rgb([20; 3]));
            }
        }
        let source = rect(144.0, 222.0, 156.0, 238.0);
        let balloon = rect(134.0, 211.0, 166.0, 249.0);
        let masks = HashMap::from([
            (0, mask(146, 224, 154, 236, &[255; 96])),
            (1, mask(134, 211, 166, 249, &[255; 32 * 38])),
        ]);
        let detect = |page: &RgbImage, bounds| {
            let plan = Plan {
                width: page.width(),
                height: page.height(),
                detections: vec![
                    detection(0, DIALOGUE, 0.98, bounds, masks[&0].clone()),
                    detection(1, BALLOON, 0.99, balloon, masks[&1].clone()),
                ],
                queries: vec![0, 1],
                support: HashMap::new(),
                recovered: HashSet::new(),
                probes: Vec::new(),
                notes: Vec::new(),
            };
            plan.finish(&masks, page, true).unwrap().texts.remove(0)
        };
        let plain = detect(&page, source);
        assert!(plain.mask.is_some(), "small print on plain paper is safe");
        for x in [137, 140] {
            for y in 220..240 {
                page.put_pixel(x, y, Rgb([12; 3]));
            }
        }
        assert!(
            detect(&page, source).mask.is_some(),
            "detail on just one side is not enough"
        );
        for x in [159, 162] {
            for y in 220..240 {
                page.put_pixel(x, y, Rgb([12; 3]));
            }
        }
        let busy = detect(&page, source);
        assert_eq!(busy.rect, plain.rect);
        assert_eq!(busy.balloon, Some(balloon));
        assert!(busy.mask.is_none(), "do not erase the miniature");
        assert!(
            detect(&page, rect(144.0, 195.0, 156.0, 265.0))
                .mask
                .is_some(),
            "a narrow column of ordinary dialogue is not a miniature"
        );
    }

    #[test]
    fn a_panel_stroke_running_past_the_mask_survives_but_glyph_ink_stays() {
        let mut page = white(80, 60);
        for x in 3..77 {
            page.put_pixel(x, 30, Rgb([0, 0, 0]));
        }
        for y in 19..25 {
            page.put_pixel(41, y, Rgb([0, 0, 0]));
        }
        let full = || mask(30, 15, 50, 35, &[255; 400]);
        let mut m = full();
        protect_connected_artwork(&mut m, &page, None);
        assert_eq!(m.pixels[(30 - 15) * 20 + 11], 0);
        assert_eq!(m.pixels[(32 - 15) * 20 + 11], 0);
        assert_eq!(m.pixels[(22 - 15) * 20 + 11], 255);
        let mut m = full();
        let glyph = mask(40, 29, 43, 32, &[255; 9]);
        protect_connected_artwork(&mut m, &page, Some(&glyph));
        assert_eq!(
            m.pixels[(30 - 15) * 20 + 11],
            255,
            "the glyph stays in the mask"
        );
        assert_eq!(
            m.pixels[(30 - 15) * 20 + 8],
            0,
            "the ink beside it is spared"
        );
    }

    #[test]
    fn art_islands_apart_from_a_horizontal_effect_are_dropped() {
        let mut m = mask(0, 0, 190, 40, &[0; 190 * 40]);
        for y in 0..30 {
            m.pixels[y * 190 + 5..y * 190 + 35].fill(255);
            m.pixels[y * 190 + 44..y * 190 + 75].fill(255);
        }
        for y in 22..35 {
            m.pixels[y * 190 + 142..y * 190 + 172].fill(255);
        }
        let source = m.rect();
        trim_detached_effect_ink(&mut m, &source);
        assert_eq!(m.pixels[23 * 190 + 15], 255);
        assert_eq!(m.pixels[23 * 190 + 55], 255);
        assert_eq!(m.pixels[23 * 190 + 150], 0);
    }

    #[test]
    fn a_broad_effect_keeps_its_glyphs_and_marks_but_not_far_art() {
        let (w, h) = (180usize, 150usize);
        let mut m = mask(0, 0, w as i64, h as i64, &vec![0; w * h]);
        let mut seed = |left: usize, top: usize, right: usize, bottom: usize| {
            for y in top..bottom {
                m.pixels[y * w + left..y * w + right].fill(255);
            }
        };
        seed(2, 0, 41, 47);
        seed(105, 78, 145, 133);
        seed(113, 67, 121, 73);
        seed(70, 21, 86, 45);
        trim_large_effect_islands(&mut m, 300, 400);
        assert_eq!(m.pixels[20], 255);
        assert_eq!(m.pixels[100 * w + 125], 255);
        assert_eq!(m.pixels[70 * w + 118], 255);
        assert_eq!(m.pixels[30 * w + 77], 0);
    }

    #[test]
    fn white_counters_of_a_hollow_effect_are_filled_but_not_open_paper_or_lines() {
        let (w, h) = (72usize, 40usize);
        let mut m = mask(0, 0, w as i64, h as i64, &vec![0; w * h]);
        for (x, y) in [(8, 12), (24, 12), (40, 12)] {
            for j in y..=y + 9 {
                for i in x..=x + 9 {
                    if i == x || i == x + 9 || j == y || j == y + 9 {
                        m.pixels[j * w + i] = 255;
                    }
                }
            }
        }
        m.pixels[12 * w + 28] = 0;
        let mut page = white(w as u32, h as u32);
        for y in 14..=19 {
            for x in 43..47 {
                page.put_pixel(x, y, Rgb([0, 0, 0]));
            }
        }
        fill_outlined_counters(&mut m, &page);
        assert_eq!(m.pixels[15 * w + 12], 255);
        assert_eq!(m.pixels[15 * w + 28], 0);
        assert_eq!(m.pixels[15 * w + 45], 0);
    }

    #[test]
    fn each_text_takes_a_fixed_number_of_values_and_its_mask_follows() {
        let r = rect(1.0, 2.0, 3.0, 4.0);
        let layout = Layout {
            texts: vec![Text {
                label: 1,
                score: 0.5,
                rect: r,
                balloon: None,
                panel: Some(r),
                mask: Some(mask(1, 2, 3, 3, &[255, 0])),
                assisted: true,
                exact: false,
            }],
            balloons: vec![r],
        };
        let (numbers, masks) = layout.encode();
        assert_eq!(numbers.len(), 2 + 4 + TEXT_FIELDS);
        let text = &numbers[6..];
        assert_eq!(text[..6], [1.0, 0.5, 1.0, 2.0, 3.0, 4.0]);
        assert_eq!(text[6], 0.0);
        assert_eq!(text[11..16], [1.0, 1.0, 2.0, 3.0, 4.0]);
        assert_eq!(text[16..21], [1.0, 1.0, 2.0, 3.0, 3.0]);
        assert_eq!(text[21], 1.0);
        assert_eq!(masks, [255, 0]);
    }

    #[test]
    fn output_of_a_lost_graphics_card_is_an_error() {
        let boxes = vec![0.5; QUERIES * 4];
        let mut logits = vec![-5.0; QUERIES * CLASSES];
        assert!(plan(&logits, &boxes, 40, 30).is_err());
        logits[7] = -6.0;
        assert!(plan(&logits, &boxes, 40, 30).is_ok(), "a page without text");
        logits[7] = f32::NAN;
        assert!(plan(&logits, &boxes, 40, 30).is_err());
    }

    #[test]
    fn a_page_without_detections_has_no_lettering() {
        let mut logits = vec![-20.0f32; QUERIES * CLASSES];
        logits[0] = -19.0;
        let boxes = vec![0.5f32; QUERIES * 4];
        let plan = plan(&logits, &boxes, 40, 30).unwrap();
        assert!(plan.mask_queries().is_empty());
        let layout = plan.finish(&HashMap::new(), &white(40, 30), true).unwrap();
        assert_eq!(layout, Layout::default());
    }

    #[test]
    fn a_second_effect_query_completes_a_short_ellipsis_without_a_second_entry() {
        let mut page = white(400, 400);
        let anchor = mask(100, 100, 116, 128, &[255; 16 * 28]);
        let mut tail = mask(100, 100, 116, 142, &[0; 16 * 42]);
        for y in 100..142 {
            for x in 100..116 {
                if y < 128
                    || ((107..110).contains(&x) && matches!(y, 130..=132 | 135..=137 | 140..=141))
                {
                    tail.set(x, y, 255);
                    page.put_pixel(x as u32, y as u32, Rgb([0; 3]));
                }
            }
        }
        let mut logits = vec![-20.0; QUERIES * CLASSES];
        logits[1] = logit(0.8);
        logits[CLASSES + 1] = logit(0.23);
        let mut boxes = vec![0.0; QUERIES * 4];
        boxes[..8].copy_from_slice(&[0.27, 0.285, 0.04, 0.07, 0.27, 0.3025, 0.04, 0.105]);
        let layout = plan(&logits, &boxes, 400, 400)
            .unwrap()
            .finish(&HashMap::from([(0, anchor), (1, tail)]), &page, true)
            .unwrap();
        assert_eq!(layout.texts.len(), 1);
        assert!(layout.texts[0].assisted);
        assert_ne!(layout.texts[0].mask.as_ref().unwrap().at(108, 141), 0);
    }

    #[test]
    fn short_tails_must_be_aligned_and_separate_from_artwork() {
        let mut page = white(100, 100);
        let anchor = mask(20, 20, 50, 36, &[255; 30 * 16]);
        let proposal = mask(20, 20, 62, 36, &[255; 42 * 16]);
        for x in 52..62 {
            page.put_pixel(x, 28, Rgb([0; 3]));
        }
        assert!(!isolated_tail(&anchor, &proposal, &page), "hairline");
        for x in 52..62 {
            page.put_pixel(x, 29, Rgb([0; 3]));
        }
        assert!(isolated_tail(&anchor, &proposal, &page));
        page.put_pixel(62, 29, Rgb([0; 3]));
        assert!(
            !isolated_tail(&anchor, &proposal, &page),
            "line leaving the mask"
        );
    }

    #[test]
    fn one_dialogue_block_is_fitted_grown_and_placed_in_its_balloon() {
        let (width, height) = (200u32, 200u32);
        let mut page = white(width, height);
        // Three glyphs in a column inside a balloon.
        for top in [60, 80, 100] {
            for y in top..top + 12 {
                for x in 94..106 {
                    page.put_pixel(x, y, Rgb([0, 0, 0]));
                }
            }
        }
        let mut logits = vec![-20.0f32; QUERIES * CLASSES];
        let mut boxes = vec![0.0f32; QUERIES * 4];
        logits[0] = 4.0; // query 0: dialogue
        logits[5 + 2] = 4.0; // query 1: balloon
        boxes[..4].copy_from_slice(&[0.5, 0.43, 0.08, 0.28]);
        boxes[4..8].copy_from_slice(&[0.5, 0.45, 0.5, 0.6]);
        let plan = plan(&logits, &boxes, width, height).unwrap();
        assert_eq!(plan.mask_queries(), [0, 1]);
        let side = 40;
        let square = |l: usize, t: usize, r: usize, b: usize| {
            let mut logits = vec![-4.0f32; side * side];
            for y in t..b {
                for x in l..r {
                    logits[y * side + x] = 4.0;
                }
            }
            project_mask(&logits, width, height, side)
        };
        let masks = HashMap::from([(0, square(19, 12, 21, 22)), (1, square(10, 6, 30, 30))]);
        let layout = plan.finish(&masks, &page, true).unwrap();
        assert_eq!(layout.balloons.len(), 1);
        assert_eq!(layout.texts.len(), 1);
        let text = &layout.texts[0];
        assert_eq!(text.label, 0);
        assert_eq!(text.balloon, Some(layout.balloons[0]));
        assert!(!text.assisted);
        let grown = text.mask.as_ref().unwrap();
        for (x, y) in [(100, 65), (100, 85), (100, 105)] {
            assert_ne!(grown.at(x, y), 0, "glyph at {x},{y} is cleaned");
        }
        assert_eq!(grown.at(100, 20), 0, "paper far from the text stays");
    }
}
