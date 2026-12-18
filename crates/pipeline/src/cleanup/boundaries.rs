//! Panel framing, balloon patch bounds, polygon validation, and per-group
//! cleanup clip planning.

use super::js_round;
use super::windows::Rect;

pub const MAX_MASK_POINTS: usize = 4096;
const PANEL_PROBE_MAX_PIXELS: f64 = 4_000_000.0;
const BALLOON_PATCH_PAD: f64 = 12.0;
const BALLOON_PATCH_MAX_PIXELS: f64 = 512.0 * 768.0;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct BalloonPatch {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub local_source: Rect,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct GroupBoundary {
    pub source: Rect,
    pub manual: bool,
    pub protected: bool,
    pub panel: Option<Rect>,
    pub balloon: Option<Rect>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct GroupClipPlan {
    pub limits: Vec<Rect>,
    pub core: Option<Rect>,
    pub unprotected_neighbors: Vec<Rect>,
    pub protected_neighbors: Vec<Rect>,
}

pub fn contains(a: Rect, b: Rect) -> bool {
    a.left <= b.left && a.top <= b.top && a.right >= b.right && a.bottom >= b.bottom
}

pub fn overlaps(a: Rect, b: Rect) -> bool {
    a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
}

/// Validates a normalized polygon (`[0, 1]^2`, 3..=4096 points, positive area)
/// and returns its bounding box.
pub fn mask_bounds(points: &[[f64; 2]]) -> Option<Rect> {
    if points.len() < 3 || points.len() > MAX_MASK_POINTS {
        return None;
    }
    let mut left = 1.0_f64;
    let mut top = 1.0_f64;
    let mut right = 0.0_f64;
    let mut bottom = 0.0_f64;
    for &[x, y] in points {
        if !x.is_finite()
            || !y.is_finite()
            || !(0.0..=1.0).contains(&x)
            || !(0.0..=1.0).contains(&y)
        {
            return None;
        }
        left = left.min(x);
        top = top.min(y);
        right = right.max(x);
        bottom = bottom.max(y);
    }
    if right > left && bottom > top {
        Some(Rect::new(left, top, right, bottom))
    } else {
        None
    }
}

/// Computes the padded patch and local source bounds used to trace a balloon's
/// white interior, or `None` when the patch exceeds the pixel cap.
pub fn balloon_patch_box(
    source: Rect,
    balloon: Rect,
    page_w: f64,
    page_h: f64,
) -> Option<BalloonPatch> {
    let x = (balloon.left.min(source.left) - BALLOON_PATCH_PAD).max(0.0);
    let y = (balloon.top.min(source.top) - BALLOON_PATCH_PAD).max(0.0);
    let width = (balloon.right.max(source.right) + BALLOON_PATCH_PAD).min(page_w) - x;
    let height = (balloon.bottom.max(source.bottom) + BALLOON_PATCH_PAD).min(page_h) - y;
    if width * height > BALLOON_PATCH_MAX_PIXELS {
        return None;
    }
    Some(BalloonPatch {
        x,
        y,
        width,
        height,
        local_source: Rect::new(
            source.left - x,
            source.top - y,
            source.right - x,
            source.bottom - y,
        ),
    })
}

/// Bounded probe raster size for rectangular panel detection. Ordinary manga
/// scans stay at 1:1 (`scaled == false`) so one-pixel rules remain visible.
pub fn panel_probe_size(width: f64, height: f64) -> (usize, usize, bool) {
    let scale = (PANEL_PROBE_MAX_PIXELS / (width * height)).sqrt().min(1.0);
    let w = js_round(width * scale).max(1.0) as usize;
    let h = js_round(height * scale).max(1.0) as usize;
    (w, h, scale < 1.0)
}

fn rules(search: impl Iterator<Item = usize>, meets: impl Fn(usize) -> bool) -> Vec<Option<usize>> {
    let mut found = Vec::with_capacity(7);
    let mut in_rule = false;
    for at in search {
        let next = meets(at);
        if next && !in_rule {
            found.push(Some(at));
            if found.len() == 6 {
                break;
            }
        }
        in_rule = next;
    }
    // A frame may extend flush through one edge of a cropped page.
    found.push(None);
    found
}

/// Finds a rectangular frame around a text group. Short dark runs inside the
/// artwork are only proposals: all four sides must agree at their corners.
pub fn find_panel(
    rgba: &[u8],
    w: usize,
    h: usize,
    l: usize,
    t: usize,
    r: usize,
    b: usize,
) -> Option<[u32; 4]> {
    if l >= r || t >= b || r > w || b > h {
        return None;
    }
    if rgba.len() != w.saturating_mul(h).saturating_mul(4) {
        return None;
    }
    let dark = |x, y| {
        let i = 4 * (y * w + x);
        rgba[i..i + 3].iter().all(|&v| v < 155)
    };
    let vertical = |x| {
        let trim = (b - t) / 5;
        let low = t + trim;
        let high = b - trim;
        (low..high).filter(|&y| dark(x, y)).count() * 5 >= (high - low) * 4
    };
    let horizontal = |y| {
        let trim = (r - l) / 5;
        let low = l + trim;
        let high = r - trim;
        (low..high).filter(|&x| dark(x, y)).count() * 5 >= (high - low) * 4
    };
    // The source box can include a couple of frame pixels. Search from
    // the inside out to find the innermost stroke of a double-width rule.
    let inset_x = ((r - l) / 8).min(3);
    let inset_y = ((b - t) / 8).min(3);
    let sides = [
        rules((0..l + inset_x).rev(), vertical),
        rules((0..t + inset_y).rev(), horizontal),
        rules(r.saturating_sub(inset_x)..w, vertical),
        rules(b.saturating_sub(inset_y)..h, horizontal),
    ];
    let mut best = None;
    for &left_rule in &sides[0] {
        for &top_rule in &sides[1] {
            for &right_rule in &sides[2] {
                for &bottom_rule in &sides[3] {
                    let n_missing = [left_rule, top_rule, right_rule, bottom_rule]
                        .into_iter()
                        .filter(Option::is_none)
                        .count();
                    if n_missing > 1 {
                        continue;
                    }
                    let left = left_rule.unwrap_or(0);
                    let top = top_rule.unwrap_or(0);
                    let right = right_rule.unwrap_or(w - 1);
                    let bottom = bottom_rule.unwrap_or(h - 1);
                    if right - left < 24 || bottom - top < 24 {
                        continue;
                    }
                    let score = (n_missing, right - left + bottom - top);
                    if best.is_some_and(|(current, _)| current <= score) {
                        continue;
                    }
                    let corner = |x: usize, y: usize| {
                        (y.saturating_sub(2)..=(y + 2).min(h - 1)).any(|yy| {
                            (x.saturating_sub(2)..=(x + 2).min(w - 1)).any(|xx| dark(xx, yy))
                        })
                    };
                    if ![(left, top), (right, top), (left, bottom), (right, bottom)]
                        .into_iter()
                        .all(|(x, y)| corner(x, y))
                    {
                        continue;
                    }
                    let v = |x| {
                        (top..=bottom).filter(|&y| dark(x, y)).count() * 9 >= (bottom - top + 1) * 8
                    };
                    let across = |y| {
                        (left..=right).filter(|&x| dark(x, y)).count() * 9 >= (right - left + 1) * 8
                    };
                    if !left_rule.is_none_or(v)
                        || !right_rule.is_none_or(v)
                        || !top_rule.is_none_or(across)
                        || !bottom_rule.is_none_or(across)
                    {
                        continue;
                    }
                    // Preserve the faint inner edge beside a drawn rule.
                    best = Some((
                        score,
                        [
                            left_rule.map_or(0, |x| x + 2) as u32,
                            top_rule.map_or(0, |y| y + 2) as u32,
                            right_rule.map_or(w, |x| x - 1) as u32,
                            bottom_rule.map_or(h, |y| y - 1) as u32,
                        ],
                    ));
                }
            }
        }
    }
    best.map(|(_, panel)| panel)
}

/// Scales a page-space source box to the probe raster, runs `find_panel`, and
/// conservatively maps the inner panel bounds back to page pixels.
pub fn detect_panel_for_source(
    rgba: &[u8],
    probe_w: usize,
    probe_h: usize,
    page_w: f64,
    page_h: f64,
    source: Rect,
) -> Option<Rect> {
    if probe_w == 0 || probe_h == 0 || page_w <= 0.0 || page_h <= 0.0 {
        return None;
    }
    let pw = probe_w as f64;
    let ph = probe_h as f64;
    let l = ((source.left * pw) / page_w).floor();
    let t = ((source.top * ph) / page_h).floor();
    let r = ((source.right * pw) / page_w).ceil();
    let b = ((source.bottom * ph) / page_h).ceil();
    if !l.is_finite()
        || !t.is_finite()
        || !r.is_finite()
        || !b.is_finite()
        || l < 0.0
        || t < 0.0
        || r < 0.0
        || b < 0.0
    {
        return None;
    }
    let [pl, pt, pr, pb] = find_panel(
        rgba, probe_w, probe_h, l as usize, t as usize, r as usize, b as usize,
    )?;
    Some(Rect::new(
        ((f64::from(pl) * page_w) / pw).ceil(),
        ((f64::from(pt) * page_h) / ph).ceil(),
        ((f64::from(pr) * page_w) / pw).floor(),
        ((f64::from(pb) * page_h) / ph).floor(),
    ))
}

/// Computes the clip limits, core source intersection, and overlapping
/// protected/unprotected neighbors for a group's cleanup mask, or `None` when
/// the caller can draw the mask directly without an intermediate canvas.
pub fn group_clip_plan(
    groups: &[GroupBoundary],
    index: usize,
    box_: Rect,
    has_interior: bool,
) -> Option<GroupClipPlan> {
    let group = groups.get(index)?;
    if group.manual {
        return None;
    }
    let mut unprotected_neighbors = Vec::new();
    let mut protected_neighbors = Vec::new();
    for (i, other) in groups.iter().enumerate() {
        if i == index {
            continue;
        }
        if (other.protected || !contains(group.source, other.source))
            && overlaps(other.source, box_)
        {
            if other.protected {
                protected_neighbors.push(other.source);
            } else {
                unprotected_neighbors.push(other.source);
            }
        }
    }
    let mut limits = Vec::with_capacity(2);
    for limit in [group.panel, group.balloon].into_iter().flatten() {
        if !contains(limit, box_) {
            limits.push(limit);
        }
    }
    if unprotected_neighbors.is_empty()
        && protected_neighbors.is_empty()
        && limits.is_empty()
        && !has_interior
    {
        return None;
    }
    let core_rect = Rect::new(
        box_.left.max(group.source.left),
        box_.top.max(group.source.top),
        box_.right.min(group.source.right),
        box_.bottom.min(group.source.bottom),
    );
    let core = if core_rect.left < core_rect.right && core_rect.top < core_rect.bottom {
        Some(core_rect)
    } else {
        None
    };
    Some(GroupClipPlan {
        limits,
        core,
        unprotected_neighbors,
        protected_neighbors,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mask_bounds_validates_polygon_points_and_area() {
        assert_eq!(mask_bounds(&[[0.1, 0.2], [0.5, 0.8]]), None);
        assert_eq!(
            mask_bounds(&[[0.2, 0.2], [0.2, 0.5], [0.2, 0.8]]),
            None,
            "zero-width polygon should be rejected"
        );
        assert_eq!(
            mask_bounds(&[[0.1, 0.2], [1.1, 0.5], [0.3, 0.8]]),
            None,
            "out-of-range coordinate should be rejected"
        );
        assert_eq!(
            mask_bounds(&[[0.1, f64::NAN], [0.5, 0.5], [0.3, 0.8]]),
            None
        );
        assert_eq!(
            mask_bounds(&[[0.2, 0.3], [0.7, 0.1], [0.4, 0.9]]),
            Some(Rect::new(0.2, 0.1, 0.7, 0.9))
        );
        let too_many = vec![[0.1, 0.1]; MAX_MASK_POINTS + 1];
        assert_eq!(mask_bounds(&too_many), None);
    }

    #[test]
    fn balloon_patch_box_pads_and_enforces_area_limit() {
        let patch = balloon_patch_box(
            Rect::new(20.0, 30.0, 80.0, 90.0),
            Rect::new(10.0, 20.0, 95.0, 110.0),
            200.0,
            200.0,
        )
        .expect("normal balloon fits");
        assert_eq!(patch.x, 0.0);
        assert_eq!(patch.y, 8.0);
        assert_eq!(patch.width, 107.0);
        assert_eq!(patch.height, 114.0);
        assert_eq!(patch.local_source, Rect::new(20.0, 22.0, 80.0, 82.0));

        assert_eq!(
            balloon_patch_box(
                Rect::new(0.0, 0.0, 900.0, 900.0),
                Rect::new(0.0, 0.0, 900.0, 900.0),
                1000.0,
                1000.0,
            ),
            None
        );
    }

    #[test]
    fn panel_probe_size_keeps_normal_pages_and_scales_huge_scans() {
        assert_eq!(panel_probe_size(1200.0, 1800.0), (1200, 1800, false));
        let (w, h, scaled) = panel_probe_size(4000.0, 4000.0);
        assert!(scaled);
        assert_eq!((w, h), (2000, 2000));
    }

    #[test]
    fn find_panel_detects_full_and_three_sided_frames() {
        let (w, h) = (120, 100);
        let mut rgba = vec![255u8; w * h * 4];
        let paint = |rgba: &mut [u8], x: usize, y: usize| {
            let i = 4 * (y * w + x);
            rgba[i] = 10;
            rgba[i + 1] = 10;
            rgba[i + 2] = 10;
        };
        for x in 20..=100 {
            paint(&mut rgba, x, 10);
            paint(&mut rgba, x, 85);
        }
        for y in 10..=85 {
            paint(&mut rgba, 20, y);
            paint(&mut rgba, 100, y);
        }
        assert_eq!(
            find_panel(&rgba, w, h, 50, 30, 72, 69),
            Some([22, 12, 99, 84])
        );

        // Remove the right border so the frame runs off the right edge of the page.
        for y in 10..=85 {
            let i = 4 * (y * w + 100);
            rgba[i..i + 3].fill(255);
        }
        for x in 100..w {
            paint(&mut rgba, x, 10);
            paint(&mut rgba, x, 85);
        }
        assert_eq!(
            find_panel(&rgba, w, h, 50, 30, 72, 69),
            Some([22, 12, w as u32, 84])
        );
    }

    #[test]
    fn group_clip_plan_separates_limits_protected_and_unprotected_neighbors() {
        let target = GroupBoundary {
            source: Rect::new(40.0, 40.0, 100.0, 100.0),
            manual: false,
            protected: false,
            panel: Some(Rect::new(20.0, 20.0, 110.0, 120.0)),
            balloon: Some(Rect::new(0.0, 0.0, 200.0, 200.0)),
        };
        let contained_unprotected = GroupBoundary {
            source: Rect::new(50.0, 50.0, 80.0, 80.0),
            manual: false,
            protected: false,
            panel: None,
            balloon: None,
        };
        let overlapping_unprotected = GroupBoundary {
            source: Rect::new(90.0, 30.0, 130.0, 90.0),
            manual: false,
            protected: false,
            panel: None,
            balloon: None,
        };
        let contained_protected = GroupBoundary {
            source: Rect::new(55.0, 55.0, 75.0, 75.0),
            manual: false,
            protected: true,
            panel: None,
            balloon: None,
        };
        let groups = [
            target,
            contained_unprotected,
            overlapping_unprotected,
            contained_protected,
        ];
        let plan = group_clip_plan(&groups, 0, Rect::new(30.0, 30.0, 120.0, 110.0), false)
            .expect("panel limit and neighbors require clipping");
        assert_eq!(plan.limits, vec![Rect::new(20.0, 20.0, 110.0, 120.0)]);
        assert_eq!(plan.core, Some(Rect::new(40.0, 40.0, 100.0, 100.0)));
        assert_eq!(
            plan.unprotected_neighbors,
            vec![overlapping_unprotected.source]
        );
        assert_eq!(plan.protected_neighbors, vec![contained_protected.source]);

        // No limits, neighbors, or interior -> direct draw (None).
        let standalone = [GroupBoundary {
            source: Rect::new(40.0, 40.0, 100.0, 100.0),
            manual: false,
            protected: false,
            panel: Some(Rect::new(0.0, 0.0, 200.0, 200.0)),
            balloon: None,
        }];
        assert_eq!(
            group_clip_plan(&standalone, 0, Rect::new(30.0, 30.0, 120.0, 110.0), false),
            None
        );
    }
}
