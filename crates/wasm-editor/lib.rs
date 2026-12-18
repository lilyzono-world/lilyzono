#![allow(
    unknown_lints,
    clippy::chunks_exact_to_as_chunks,
    clippy::too_many_arguments,
    clippy::manual_is_multiple_of,
    clippy::needless_range_loop,
    clippy::filter_next
)]

mod highres;
mod ocr;
mod paint;
mod project;
mod psd;
mod raw_zip;
mod sfx_room;

/// Bounds for a lettering rectangle, in fractions of the original image.
#[unsafe(no_mangle)]
pub extern "C" fn edge(start: f64, end: f64, upper: bool) -> f64 {
    let value = if upper {
        start.max(end)
    } else {
        start.min(end)
    };
    value.clamp(0.0, 1.0)
}

#[unsafe(no_mangle)]
pub extern "C" fn valid_box(x1: f64, y1: f64, x2: f64, y2: f64, w: f64, h: f64) -> bool {
    let width = edge(x1, x2, true) - edge(x1, x2, false);
    let height = edge(y1, y2, true) - edge(y1, y2, false);
    width * w >= 8.0 && height * h >= 8.0
}

#[unsafe(no_mangle)]
pub extern "C" fn room_shift(start: f64, end: f64, delta: f64) -> f64 {
    delta.clamp(-start, 1.0 - end)
}

#[unsafe(no_mangle)]
pub extern "C" fn room_resize(start: f64, end: f64, target: f64, extent: f64, upper: bool) -> f64 {
    let minimum = (end - start).min(8.0 / extent);
    if upper {
        target.clamp(start + minimum, 1.0)
    } else {
        target.clamp(0.0, end - minimum)
    }
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct Rect {
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
}

impl Rect {
    fn area(self) -> f64 {
        (self.right - self.left).max(0.0) * (self.bottom - self.top).max(0.0)
    }
    fn overlap(self, other: Self) -> f64 {
        Self {
            left: self.left.max(other.left),
            right: self.right.min(other.right),
            top: self.top.max(other.top),
            bottom: self.bottom.min(other.bottom),
        }
        .area()
    }
    fn center(self) -> (f64, f64) {
        (
            (self.left + self.right) / 2.0,
            (self.top + self.bottom) / 2.0,
        )
    }
    fn share_with(&mut self, (x, y): (f64, f64), (nx, ny): (f64, f64)) {
        if (x - nx).abs() >= (y - ny).abs() {
            if x < nx {
                self.right = self.right.min((x + nx) / 2.0);
            }
            if x > nx {
                self.left = self.left.max((x + nx) / 2.0);
            }
        } else {
            if y < ny {
                self.bottom = self.bottom.min((y + ny) / 2.0);
            }
            if y > ny {
                self.top = self.top.max((y + ny) / 2.0);
            }
        }
    }
    fn hug(self, source: Self) -> Self {
        let (x, y) = source.center();
        let sw = source.right - source.left;
        let sh = source.bottom - source.top;
        let width = (1.38 * sw).max(0.68 * sh);
        let height = (1.19 * sh).max(0.75 * sw);
        Self {
            left: self.left.max(x - width / 2.0),
            right: self.right.min(x + width / 2.0),
            top: self.top.max(y - height / 2.0),
            bottom: self.bottom.min(y + height / 2.0),
        }
    }
}

thread_local! {
    static INPUT: std::cell::RefCell<Vec<f64>> = const { std::cell::RefCell::new(Vec::new()) };
}

// Five values per region (four coordinates and dialogue flag), four per balloon.
// The caller writes one batch, then reads back adjusted region coordinates.
#[unsafe(no_mangle)]
pub extern "C" fn prepare_rooms(regions: usize, balloons: usize) -> *mut f64 {
    INPUT.with_borrow_mut(|input| {
        input.resize(regions * 5 + balloons * 4, 0.0);
        input.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn assign_rooms(count: usize) {
    INPUT.with_borrow_mut(|input| {
        let (regions, balloons) = input.split_at_mut(count * 5);
        let rect = |v: &[f64]| Rect {
            left: v[0],
            top: v[1],
            right: v[2],
            bottom: v[3],
        };
        let balloons: Vec<_> = balloons.chunks_exact(4).map(rect).collect();
        let original: Vec<_> = regions.chunks_exact(5).map(rect).collect();
        let owners: Vec<_> = original
            .iter()
            .enumerate()
            .map(|(i, region)| {
                if regions[5 * i + 4] != 1.0 {
                    return None;
                }
                balloons
                    .iter()
                    .enumerate()
                    .filter(|(_, b)| b.overlap(*region) >= region.area() * 0.85)
                    .min_by(|(_, a), (_, b)| a.area().total_cmp(&b.area()))
                    .map(|(j, _)| j)
            })
            .collect();
        for (i, owner) in owners.iter().enumerate() {
            let Some(k) = owner else { continue };
            let mut room = balloons[*k];
            for (j, neighbor) in original.iter().enumerate() {
                if i == j || owners[j] != *owner {
                    continue;
                }
                room.share_with(original[i].center(), neighbor.center());
            }
            let room = room.hug(original[i]);
            regions[5 * i..5 * i + 4].copy_from_slice(&[
                room.left,
                room.top,
                room.right,
                room.bottom,
            ]);
        }
    });
}

// Canvas supplies measured word advances; Rust chooses breaks for the balloon shape.
thread_local! { static WORDS: std::cell::RefCell<Vec<f64>> = const { std::cell::RefCell::new(Vec::new()) }; }

#[unsafe(no_mangle)]
pub extern "C" fn prepare_words(count: usize) -> *mut f64 {
    WORDS.with_borrow_mut(|words| {
        words.resize(count, 0.0);
        words.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn shaped_lines(width: f64, gap: f64, diamond: bool) -> usize {
    WORDS.with_borrow_mut(|words| {
        let n = words.len();
        if n == 0 || width <= 0.0 || words.iter().any(|&v| v > width) {
            return 0;
        }
        let total = words.iter().sum::<f64>() + gap * (n - 1) as f64;
        for rows in ((total / width).ceil() as usize).max(1)..=n {
            let weights: Vec<_> = (0..rows)
                .map(|i| {
                    let y = (2.0 * (i as f64 + 0.5) / rows as f64 - 1.0).abs();
                    if diamond {
                        1.0 - 0.65 * y
                    } else {
                        (1.0 - y * y).sqrt()
                    }
                })
                .collect();
            let mut mass: f64 = weights.iter().sum();
            let mut left = total;
            let mut pos = 0;
            let mut cuts = Vec::with_capacity(rows);
            for (i, &weight) in weights.iter().enumerate() {
                if pos >= n {
                    break;
                }
                let limit = width * weight;
                let target = left * weight / mass;
                let mut used = words[pos];
                if used > limit {
                    break;
                }
                pos += 1;
                while pos < n - (rows - i - 1) {
                    let next = used + gap + words[pos];
                    if next > limit
                        || (i + 1 < rows && (used - target).abs() < (next - target).abs())
                    {
                        break;
                    }
                    used = next;
                    pos += 1;
                }
                cuts.push(pos);
                mass -= weight;
                left -= used + gap;
            }
            if pos == n && cuts.len() == rows {
                for (out, cut) in words.iter_mut().zip(cuts) {
                    *out = cut as f64;
                }
                return rows;
            }
        }
        0
    })
}

mod balloon;
mod cleanup_boundaries;
mod cleanup_ops;
mod cleanup_panel;
mod cleanup_plan;
mod cleanup_review;
mod comic_layout;
mod detection;
mod enclosed_paper;
mod evidence;
mod font_names;
mod font_profile;
mod glyph_groups;
mod glyph_mask;
mod glyph_protection;
mod imaging;
mod lettering;
mod lettering_bounds;
mod lettering_ops;
mod lettering_style;
mod line_ocr;
mod mask;
mod native_ocr;
mod outlined;
mod paper;
mod pdf;
mod printed_ink;
mod project_ops;
mod quality;
mod redraw_windows;
mod scene_ink;
mod scene_ocr;
mod scene_regions;
mod screentone;
mod studio;
mod telea;
mod translation;
