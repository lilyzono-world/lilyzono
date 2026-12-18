//! Lettering box geometry, room sharing, line shaping, and elongated strip chunking.

use serde::{Deserialize, Serialize};

use crate::cleanup::js_round;

#[repr(C)]
#[derive(Clone, Copy, Default, Debug, PartialEq, Serialize, Deserialize)]
pub struct Rect {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
}

impl Rect {
    pub fn area(self) -> f64 {
        (self.right - self.left).max(0.0) * (self.bottom - self.top).max(0.0)
    }

    pub fn overlap(self, other: Self) -> f64 {
        Self {
            left: self.left.max(other.left),
            right: self.right.min(other.right),
            top: self.top.max(other.top),
            bottom: self.bottom.min(other.bottom),
        }
        .area()
    }

    pub fn center(self) -> (f64, f64) {
        (
            (self.left + self.right) / 2.0,
            (self.top + self.bottom) / 2.0,
        )
    }

    pub fn share_with(&mut self, (x, y): (f64, f64), (nx, ny): (f64, f64)) {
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

    pub fn hug(self, source: Self) -> Self {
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

    pub fn scale(self, width: f64, height: f64) -> Self {
        Self {
            left: self.left * width,
            right: self.right * width,
            top: self.top * height,
            bottom: self.bottom * height,
        }
    }

    pub fn width(self) -> f64 {
        self.right - self.left
    }

    pub fn height(self) -> f64 {
        self.bottom - self.top
    }

    pub fn inset(self, horizontal: f64, vertical: f64) -> Self {
        Self {
            left: self.left + horizontal,
            right: self.right - horizontal,
            top: self.top + vertical,
            bottom: self.bottom - vertical,
        }
    }
}

/// Bounds for a lettering rectangle, in fractions of the original image.
pub fn edge(start: f64, end: f64, upper: bool) -> f64 {
    let value = if upper {
        start.max(end)
    } else {
        start.min(end)
    };
    value.clamp(0.0, 1.0)
}

pub fn valid_box(x1: f64, y1: f64, x2: f64, y2: f64, w: f64, h: f64) -> bool {
    let width = edge(x1, x2, true) - edge(x1, x2, false);
    let height = edge(y1, y2, true) - edge(y1, y2, false);
    width * w >= 8.0 && height * h >= 8.0
}

pub fn room_shift(start: f64, end: f64, delta: f64) -> f64 {
    delta.clamp(-start, 1.0 - end)
}

pub fn room_resize(start: f64, end: f64, target: f64, extent: f64, upper: bool) -> f64 {
    let minimum = (end - start).min(8.0 / extent);
    if upper {
        target.clamp(start + minimum, 1.0)
    } else {
        target.clamp(0.0, end - minimum)
    }
}

/// Assign lettering rooms inside balloons for a packed buffer of `count` regions
/// (`5` f64s each: `left, top, right, bottom, dialogue`) followed by balloons (`4` f64s each).
pub fn assign_rooms_buffer(input: &mut [f64], count: usize) {
    let split = count.saturating_mul(5);
    if split > input.len() {
        return;
    }
    let (regions, balloons) = input.split_at_mut(split);
    let rect = |v: &[f64]| Rect {
        left: v[0],
        top: v[1],
        right: v[2],
        bottom: v[3],
    };
    let balloons: Vec<_> = balloons
        .as_chunks::<4>()
        .0
        .iter()
        .map(|c| rect(c))
        .collect();
    let original: Vec<_> = regions.as_chunks::<5>().0.iter().map(|c| rect(c)).collect();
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
        regions[5 * i..5 * i + 4].copy_from_slice(&[room.left, room.top, room.right, room.bottom]);
    }
}

/// Choose line-end word indices for an ellipse or diamond balloon shape.
/// Writes the resulting end indices (as `f64`) into the prefix of `words` and returns row count.
pub fn shaped_lines_slice(words: &mut [f64], width: f64, gap: f64, diamond: bool) -> usize {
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
                if next > limit || (i + 1 < rows && (used - target).abs() < (next - target).abs()) {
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
}

pub fn relative_box(box_: Rect, width: f64, height: f64) -> Rect {
    Rect {
        left: box_.left / width,
        top: box_.top / height,
        right: box_.right / width,
        bottom: box_.bottom / height,
    }
}

pub fn pixel_box(box_: Rect, width: f64, height: f64, padding: f64) -> Rect {
    Rect {
        left: 0.0_f64.max((box_.left * width).floor() - padding),
        top: 0.0_f64.max((box_.top * height).floor() - padding),
        right: width.min((box_.right * width).ceil() + padding),
        bottom: height.min((box_.bottom * height).ceil() + padding),
    }
}

/// Split tall or wide strip boxes into up to 3 readable sub-windows, matching `geometry.ts`.
pub fn elongated_strip_chunks(box_: Rect) -> Vec<Rect> {
    let w = box_.right - box_.left;
    let h = box_.bottom - box_.top;
    let short_side = w.min(h);
    let long_side = w.max(h);
    if short_side < 12.0 || long_side < 360.0 || long_side < 3.0 * short_side {
        return Vec::new();
    }
    let span = long_side.min(320.0_f64.min(160.0_f64.max(short_side * 4.0)));
    let starts = |start: f64, end: f64| -> Vec<[f64; 2]> {
        let length = end - start;
        let raw = [
            start + js_round(length * 0.12),
            start + js_round((length - span) * 0.52),
            end - span - js_round(length * 0.04),
        ];
        let mut unique: Vec<[f64; 2]> = Vec::new();
        for s in raw {
            let clamped_start = start.max((end - span).min(s));
            let clamped_end = end.min(clamped_start + span);
            if clamped_end <= clamped_start {
                continue;
            }
            if !unique
                .iter()
                .any(|&[u0, u1]| u0 == clamped_start && u1 == clamped_end)
            {
                unique.push([clamped_start, clamped_end]);
            }
        }
        unique
    };
    if h >= w {
        starts(box_.top, box_.bottom)
            .into_iter()
            .map(|[top, bottom]| Rect {
                left: box_.left,
                top,
                right: box_.right,
                bottom,
            })
            .collect()
    } else {
        starts(box_.left, box_.right)
            .into_iter()
            .map(|[left, right]| Rect {
                left,
                top: box_.top,
                right,
                bottom: box_.bottom,
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn room_shift_and_resize_clamp_to_unit_bounds() {
        assert_eq!(room_shift(0.25, 0.75, -1.0), -0.25);
        assert_eq!(room_shift(0.25, 0.75, 1.0), 0.25);
        assert_eq!(room_resize(0.25, 0.75, 0.0, 800.0, true), 0.26);
        assert_eq!(room_resize(0.25, 0.75, 1.0, 800.0, false), 0.74);
        assert_eq!(room_resize(0.25, 0.75, 1.1, 800.0, true), 1.0);
        assert_eq!(room_resize(0.25, 0.75, -0.1, 800.0, false), 0.0);
    }

    #[test]
    fn assign_rooms_hugs_dialogue_and_keeps_non_dialogue() {
        let mut data = [
            100.0, 180.0, 154.0, 340.0, 1.0, // dialogue region
            360.0, 180.0, 400.0, 340.0, 0.0, // non-dialogue region
            30.0, 80.0, 320.0, 520.0, // balloon
        ];
        assign_rooms_buffer(&mut data, 2);
        assert!(data[2] - data[0] < 110.0);
        assert!(data[3] - data[1] < 195.0);
        assert_eq!(&data[5..9], &[360.0, 180.0, 400.0, 340.0]);
    }

    #[test]
    fn elongated_strip_chunks_splits_tall_strip_and_skips_normal_box() {
        let normal = Rect {
            left: 100.0,
            top: 100.0,
            right: 200.0,
            bottom: 260.0,
        };
        assert!(elongated_strip_chunks(normal).is_empty());

        let tall = Rect {
            left: 47.0,
            top: 131.0,
            right: 107.0,
            bottom: 1142.0,
        };
        let chunks = elongated_strip_chunks(tall);
        assert_eq!(chunks.len(), 3);
        assert_eq!(
            chunks,
            vec![
                Rect {
                    left: 47.0,
                    top: 252.0,
                    right: 107.0,
                    bottom: 492.0
                },
                Rect {
                    left: 47.0,
                    top: 532.0,
                    right: 107.0,
                    bottom: 772.0
                },
                Rect {
                    left: 47.0,
                    top: 862.0,
                    right: 107.0,
                    bottom: 1102.0
                },
            ]
        );
    }
}
