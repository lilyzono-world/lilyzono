//! Pure bubble selection, tap-window, and crop geometry (`bubble-geometry.ts`).

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct BubblePoint {
    pub x: f64,
    pub y: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct BubbleImageRect {
    pub left: f64,
    pub top: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct RawBox {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
}

#[derive(Clone, Debug, Deserialize)]
pub struct TapRegionCandidate {
    pub source: RawBox,
    pub balloon: Option<RawBox>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct BubbleTapRegionRequest {
    pub around: RawBox,
    pub point: BubblePoint,
    pub regions: Vec<TapRegionCandidate>,
}

#[inline]
fn clamp_unit(n: f64) -> f64 {
    n.clamp(0.0, 1.0)
}

#[inline]
fn box_width(b: RawBox) -> f64 {
    b.right - b.left
}

#[inline]
fn box_height(b: RawBox) -> f64 {
    b.bottom - b.top
}

#[inline]
fn area(b: RawBox) -> f64 {
    box_width(b) * box_height(b)
}

#[inline]
fn contains(b: RawBox, p: BubblePoint) -> bool {
    p.x >= b.left && p.x <= b.right && p.y >= b.top && p.y <= b.bottom
}

pub fn bubble_image_rect(
    bounds_left: f64,
    bounds_top: f64,
    bounds_width: f64,
    bounds_height: f64,
    natural_width: f64,
    natural_height: f64,
) -> Option<BubbleImageRect> {
    let scale = (bounds_width / natural_width).min(bounds_height / natural_height);
    let width = natural_width * scale;
    let height = natural_height * scale;
    if !(width > 0.0 && height > 0.0) {
        return None;
    }
    Some(BubbleImageRect {
        left: bounds_left + (bounds_width - width) / 2.0,
        top: bounds_top + (bounds_height - height) / 2.0,
        width,
        height,
    })
}

pub fn bubble_point(rect: BubbleImageRect, x: f64, y: f64, clamp: bool) -> Option<BubblePoint> {
    let rx = (x - rect.left) / rect.width;
    let ry = (y - rect.top) / rect.height;
    if !clamp && (rx < 0.0 || rx > 1.0 || ry < 0.0 || ry > 1.0) {
        return None;
    }
    Some(BubblePoint {
        x: clamp_unit(rx),
        y: clamp_unit(ry),
    })
}

pub fn bubble_rect_between(a: BubblePoint, b: BubblePoint) -> RawBox {
    RawBox {
        left: a.x.min(b.x),
        top: a.y.min(b.y),
        right: a.x.max(b.x),
        bottom: a.y.max(b.y),
    }
}

pub fn bubble_tap_window(point: BubblePoint, rect: BubbleImageRect) -> RawBox {
    let width = (230.0 / rect.width).min(0.54);
    let height = (200.0 / rect.height).min(0.58);
    let left = (point.x - width / 2.0).min(1.0 - width).max(0.0);
    let top = (point.y - height / 2.0).min(1.0 - height).max(0.0);
    RawBox {
        left,
        top,
        right: left + width,
        bottom: top + height,
    }
}

pub fn bubble_tap_region(
    around: RawBox,
    point: BubblePoint,
    regions: &[TapRegionCandidate],
) -> Option<RawBox> {
    let w = box_width(around);
    let h = box_height(around);
    let in_crop = BubblePoint {
        x: (point.x - around.left) / w,
        y: (point.y - around.top) / h,
    };
    let mut hits: Vec<(u8, f64, RawBox)> = Vec::new();
    for region in regions {
        let (candidate, rank) = if contains(region.source, in_crop) {
            (Some(region.source), 0u8)
        } else {
            (region.balloon, 1u8)
        };
        if let Some(bx) = candidate
            && contains(bx, in_crop)
        {
            hits.push((rank, area(bx), region.source));
        }
    }
    hits.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.total_cmp(&b.1)));
    let best = hits.first()?.2;
    Some(RawBox {
        left: around.left + clamp_unit(best.left) * w,
        top: around.top + clamp_unit(best.top) * h,
        right: around.left + clamp_unit(best.right) * w,
        bottom: around.top + clamp_unit(best.bottom) * h,
    })
}

pub fn is_bubble_crop(bx: RawBox, width: f64, height: f64) -> bool {
    bx.left >= 0.0
        && bx.top >= 0.0
        && bx.right <= 1.0
        && bx.bottom <= 1.0
        && box_width(bx) * width >= 8.0
        && box_height(bx) * height >= 8.0
        && area(bx) <= 0.4
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fits_letterboxed_rect_and_prefers_source_hit() {
        let fitted = bubble_image_rect(0.0, 0.0, 600.0, 600.0, 1000.0, 1500.0).unwrap();
        assert_eq!(fitted.left, 100.0);
        assert_eq!(fitted.width, 400.0);
        assert_eq!(bubble_point(fitted, 20.0, 400.0, false), None);

        let around = RawBox {
            left: 0.2,
            top: 0.2,
            right: 0.6,
            bottom: 0.6,
        };
        let pt = BubblePoint { x: 0.4, y: 0.4 };
        let hit = RawBox {
            left: 0.35,
            top: 0.35,
            right: 0.55,
            bottom: 0.6,
        };
        let neighbor = RawBox {
            left: 0.05,
            top: 0.05,
            right: 0.2,
            bottom: 0.25,
        };
        let res = bubble_tap_region(
            around,
            pt,
            &[
                TapRegionCandidate {
                    source: neighbor,
                    balloon: None,
                },
                TapRegionCandidate {
                    source: hit,
                    balloon: None,
                },
            ],
        )
        .unwrap();
        assert!((res.left - (0.2 + 0.35 * 0.4)).abs() < 1e-12);
        assert!(!is_bubble_crop(
            RawBox {
                left: 0.0,
                top: 0.0,
                right: 1.0,
                bottom: 1.0
            },
            1000.0,
            1500.0
        ));
    }
}
