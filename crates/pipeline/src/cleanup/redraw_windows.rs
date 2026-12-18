//! Redraw window planning: tiling large masks into model-sized windows,
//! merging same-panel neighbors, and computing adaptive/wide context bounds.

pub const MODEL_SIDE: f64 = 512.0;
const CORE_SIDE: f64 = MODEL_SIDE - 128.0;
const GROUP_DISTANCE: f64 = MODEL_SIDE / 4.0;
const CONTEXT: f64 = 64.0;
const MIN_WINDOW: f64 = 160.0;
const WIDE_MIN_WINDOW: f64 = 288.0;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rect {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
}

impl Rect {
    fn merged(self, other: Self) -> Self {
        Self {
            left: self.left.min(other.left),
            top: self.top.min(other.top),
            right: self.right.max(other.right),
            bottom: self.bottom.max(other.bottom),
        }
    }

    fn contains(self, inner: Self) -> bool {
        self.left <= inner.left
            && self.top <= inner.top
            && self.right >= inner.right
            && self.bottom >= inner.bottom
    }

    fn area(self) -> f64 {
        (self.right - self.left) * (self.bottom - self.top)
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct RedrawPiece {
    pub region_index: usize,
    pub box_rect: Rect,
}

#[derive(Clone, Debug, PartialEq)]
pub struct RedrawWindowPlan {
    pub box_rect: Rect,
    pub panel_index: Option<usize>,
    pub pieces: Vec<RedrawPiece>,
}

pub fn overlaps(a: Rect, b: Rect, margin: f64) -> bool {
    a.left < b.right + margin
        && b.left < a.right + margin
        && a.top < b.bottom + margin
        && b.top < a.bottom + margin
}

pub fn redraw_input_size(box_rect: Rect, fixed: bool) -> (f64, f64) {
    if fixed {
        return (MODEL_SIDE, MODEL_SIDE);
    }
    let width = box_rect.right - box_rect.left;
    let height = box_rect.bottom - box_rect.top;
    let scale = 1.0_f64.min(MODEL_SIDE / width.max(height));
    (
        ((width * scale) / 32.0).ceil() * 32.0,
        ((height * scale) / 32.0).ceil() * 32.0,
    )
}

fn same_panel(a: Option<Rect>, b: Option<Rect>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(x), Some(y)) => {
            x.left == y.left && x.top == y.top && x.right == y.right && x.bottom == y.bottom
        }
        _ => false,
    }
}

fn window_start(
    low: f64,
    high: f64,
    length: f64,
    page: f64,
    panel_low: Option<f64>,
    panel_high: Option<f64>,
) -> f64 {
    let start = ((low + high - length) / 2.0).floor();
    match (panel_low, panel_high) {
        (Some(pl), Some(ph)) => start.min(ph - length).max(pl),
        _ => start.min(page - length).max(0.0),
    }
}

fn window_side(span: f64, available: Option<f64>, margin: Option<f64>) -> f64 {
    let m = margin.unwrap_or(if span <= 96.0 { 48.0 } else { CONTEXT });
    let desired = ((span + 2.0 * m) / 32.0).ceil() * 32.0;
    let ceiling = match available {
        None => MODEL_SIDE,
        Some(avail) => MODEL_SIDE.min((avail / 32.0).ceil() * 32.0),
    };
    MIN_WINDOW.max(ceiling.min(desired))
}

fn positioned_window(
    box_rect: Rect,
    panel: Option<Rect>,
    width: f64,
    height: f64,
    margin: Option<f64>,
) -> Rect {
    let w = window_side(
        box_rect.right - box_rect.left,
        panel.map(|p| p.right - p.left),
        margin,
    );
    let h = window_side(
        box_rect.bottom - box_rect.top,
        panel.map(|p| p.bottom - p.top),
        margin,
    );
    let left = window_start(
        box_rect.left,
        box_rect.right,
        w,
        width,
        panel.map(|p| p.left),
        panel.map(|p| p.right),
    );
    let top = window_start(
        box_rect.top,
        box_rect.bottom,
        h,
        height,
        panel.map(|p| p.top),
        panel.map(|p| p.bottom),
    );
    Rect {
        left,
        top,
        right: left + w,
        bottom: top + h,
    }
}

fn window_cost(box_rect: Rect) -> f64 {
    window_side(box_rect.right - box_rect.left, None, None)
        * window_side(box_rect.bottom - box_rect.top, None, None)
}

fn wide_positioned_window(
    box_rect: Rect,
    panel: Option<Rect>,
    width: f64,
    height: f64,
    margin: f64,
) -> Rect {
    let fit = |span: f64, available: Option<f64>| -> f64 {
        let desired = ((span + 2.0 * margin) / 32.0).ceil() * 32.0;
        let panel_cap = match available {
            None => MODEL_SIDE,
            Some(avail) => {
                if avail >= MIN_WINDOW {
                    (avail / 32.0).floor() * 32.0
                } else {
                    (avail / 32.0).ceil() * 32.0
                }
            }
        };
        let ceiling = MODEL_SIDE.min(panel_cap);
        let floor = ceiling.min(WIDE_MIN_WINDOW);
        floor.max(ceiling.min(desired))
    };
    let w = fit(
        box_rect.right - box_rect.left,
        panel.map(|p| p.right - p.left),
    );
    let h = fit(
        box_rect.bottom - box_rect.top,
        panel.map(|p| p.bottom - p.top),
    );
    let left = window_start(
        box_rect.left,
        box_rect.right,
        w,
        width,
        panel.map(|p| p.left),
        panel.map(|p| p.right),
    );
    let top = window_start(
        box_rect.top,
        box_rect.bottom,
        h,
        height,
        panel.map(|p| p.top),
        panel.map(|p| p.bottom),
    );
    Rect {
        left,
        top,
        right: left + w,
        bottom: top + h,
    }
}

pub fn redraw_windows(
    regions: &[(Rect, Option<Rect>)],
    width: f64,
    height: f64,
    pack: bool,
) -> Vec<RedrawWindowPlan> {
    struct Group {
        box_rect: Rect,
        panel: Option<Rect>,
        panel_index: Option<usize>,
        pieces: Vec<RedrawPiece>,
    }
    let mut groups: Vec<Group> = Vec::new();
    for (region_index, &(box_rect, panel)) in regions.iter().enumerate() {
        let mut top = box_rect.top;
        while top < box_rect.bottom {
            let mut left = box_rect.left;
            while left < box_rect.right {
                let piece = Rect {
                    left,
                    top,
                    right: box_rect.right.min(left + CORE_SIDE),
                    bottom: box_rect.bottom.min(top + CORE_SIDE),
                };
                let own = RedrawPiece {
                    region_index,
                    box_rect: piece,
                };
                let found = groups.iter_mut().find(|candidate| {
                    if !same_panel(panel, candidate.panel) {
                        return false;
                    }
                    if !pack && !overlaps(candidate.box_rect, piece, GROUP_DISTANCE) {
                        return false;
                    }
                    let area = candidate.box_rect.merged(piece);
                    area.right - area.left <= CORE_SIDE && area.bottom - area.top <= CORE_SIDE
                });
                if let Some(group) = found {
                    group.box_rect = group.box_rect.merged(piece);
                    group.pieces.push(own);
                } else {
                    groups.push(Group {
                        box_rect: piece,
                        panel,
                        panel_index: panel.map(|_| region_index),
                        pieces: vec![own],
                    });
                }
                left += CORE_SIDE;
            }
            top += CORE_SIDE;
        }
    }
    groups
        .into_iter()
        .map(|group| {
            let left = window_start(
                group.box_rect.left,
                group.box_rect.right,
                MODEL_SIDE,
                width,
                group.panel.map(|p| p.left),
                group.panel.map(|p| p.right),
            );
            let top = window_start(
                group.box_rect.top,
                group.box_rect.bottom,
                MODEL_SIDE,
                height,
                group.panel.map(|p| p.top),
                group.panel.map(|p| p.bottom),
            );
            RedrawWindowPlan {
                box_rect: Rect {
                    left,
                    top,
                    right: left + MODEL_SIDE,
                    bottom: top + MODEL_SIDE,
                },
                panel_index: group.panel_index,
                pieces: group.pieces,
            }
        })
        .collect()
}

pub fn compact_redraw_windows(
    regions: &[(Rect, Option<Rect>)],
    width: f64,
    height: f64,
) -> Vec<RedrawWindowPlan> {
    struct Group {
        box_rect: Rect,
        panel: Option<Rect>,
        panel_index: Option<usize>,
        pieces: Vec<RedrawPiece>,
    }
    let mut groups: Vec<Group> = Vec::new();
    for (region_index, &(box_rect, panel)) in regions.iter().enumerate() {
        let mut top = box_rect.top;
        while top < box_rect.bottom {
            let mut left = box_rect.left;
            while left < box_rect.right {
                let piece = Rect {
                    left,
                    top,
                    right: box_rect.right.min(left + CORE_SIDE),
                    bottom: box_rect.bottom.min(top + CORE_SIDE),
                };
                groups.push(Group {
                    box_rect: piece,
                    panel,
                    panel_index: panel.map(|_| region_index),
                    pieces: vec![RedrawPiece {
                        region_index,
                        box_rect: piece,
                    }],
                });
                left += CORE_SIDE;
            }
            top += CORE_SIDE;
        }
    }
    while groups.len() > 1 {
        let mut saving = 0.0_f64;
        let mut selected: Option<(usize, usize, Rect)> = None;
        for a in 0..groups.len() {
            for b in (a + 1)..groups.len() {
                if !same_panel(groups[a].panel, groups[b].panel) {
                    continue;
                }
                let first = groups[a].box_rect;
                let second = groups[b].box_rect;
                let merged_box = first.merged(second);
                if merged_box.right - merged_box.left > CORE_SIDE
                    || merged_box.bottom - merged_box.top > CORE_SIDE
                {
                    continue;
                }
                let reduction = window_cost(first) + window_cost(second) - window_cost(merged_box);
                if reduction > saving {
                    saving = reduction;
                    selected = Some((a, b, merged_box));
                }
            }
        }
        let Some((a, b, merged_box)) = selected else {
            break;
        };
        groups[a].box_rect = merged_box;
        let mut other = groups.remove(b);
        groups[a].pieces.append(&mut other.pieces);
    }
    groups
        .into_iter()
        .map(|group| RedrawWindowPlan {
            box_rect: positioned_window(group.box_rect, group.panel, width, height, None),
            panel_index: group.panel_index,
            pieces: group.pieces,
        })
        .collect()
}

pub fn wide_context_redraw_windows(
    regions: &[(Rect, Option<Rect>)],
    width: f64,
    height: f64,
    context: f64,
) -> Vec<RedrawWindowPlan> {
    struct PieceGroup {
        span: Rect,
        window_box: Rect,
        panel: Option<Rect>,
        panel_index: Option<usize>,
        pieces: Vec<RedrawPiece>,
    }
    let mut groups: Vec<PieceGroup> = Vec::new();
    for (region_index, &(box_rect, panel)) in regions.iter().enumerate() {
        let mut top = box_rect.top;
        while top < box_rect.bottom {
            let mut left = box_rect.left;
            while left < box_rect.right {
                let piece = Rect {
                    left,
                    top,
                    right: box_rect.right.min(left + CORE_SIDE),
                    bottom: box_rect.bottom.min(top + CORE_SIDE),
                };
                groups.push(PieceGroup {
                    span: piece,
                    window_box: wide_positioned_window(piece, panel, width, height, context),
                    panel,
                    panel_index: panel.map(|_| region_index),
                    pieces: vec![RedrawPiece {
                        region_index,
                        box_rect: piece,
                    }],
                });
                left += CORE_SIDE;
            }
            top += CORE_SIDE;
        }
    }
    while groups.len() > 1 {
        let mut best_saving = f64::NEG_INFINITY;
        let mut best: Option<(usize, usize, Rect, Rect)> = None;
        for a in 0..groups.len() {
            for b in (a + 1)..groups.len() {
                if !same_panel(groups[a].panel, groups[b].panel) {
                    continue;
                }
                if !overlaps(groups[a].window_box, groups[b].window_box, 0.0) {
                    continue;
                }
                let span = groups[a].span.merged(groups[b].span);
                if span.right - span.left > MODEL_SIDE || span.bottom - span.top > MODEL_SIDE {
                    continue;
                }
                let candidate =
                    wide_positioned_window(span, groups[a].panel, width, height, context);
                let all_contained = groups[a]
                    .pieces
                    .iter()
                    .chain(groups[b].pieces.iter())
                    .all(|p| candidate.contains(p.box_rect));
                if !all_contained {
                    continue;
                }
                let candidate_area = candidate.area();
                let saving =
                    groups[a].window_box.area() + groups[b].window_box.area() - candidate_area;
                if saving > best_saving && candidate_area <= MODEL_SIDE * MODEL_SIDE {
                    best_saving = saving;
                    best = Some((a, b, span, candidate));
                }
            }
        }
        let Some((a, b, span, candidate)) = best else {
            break;
        };
        groups[a].span = span;
        groups[a].window_box = candidate;
        let mut other = groups.remove(b);
        groups[a].pieces.append(&mut other.pieces);
    }
    groups
        .into_iter()
        .map(|g| RedrawWindowPlan {
            box_rect: g.window_box,
            panel_index: g.panel_index,
            pieces: g.pieces,
        })
        .collect()
}

pub fn wider_redraw_window(
    window_box: Rect,
    panel: Option<Rect>,
    piece_boxes: &[Rect],
    width: f64,
    height: f64,
) -> Option<Rect> {
    let lettering = piece_boxes.iter().copied().reduce(Rect::merged)?;
    let wider = positioned_window(lettering, panel, width, height, Some(112.0));
    if wider == window_box {
        None
    } else {
        Some(wider)
    }
}

pub fn full_redraw_window(
    window_box: Rect,
    panel: Option<Rect>,
    piece_boxes: &[Rect],
    width: f64,
    height: f64,
) -> Option<Rect> {
    let lettering = piece_boxes.iter().copied().reduce(Rect::merged)?;
    let left = window_start(
        lettering.left,
        lettering.right,
        MODEL_SIDE,
        width,
        panel.map(|p| p.left),
        panel.map(|p| p.right),
    );
    let top = window_start(
        lettering.top,
        lettering.bottom,
        MODEL_SIDE,
        height,
        panel.map(|p| p.top),
        panel.map(|p| p.bottom),
    );
    let full = Rect {
        left,
        top,
        right: left + MODEL_SIDE,
        bottom: top + MODEL_SIDE,
    };
    if full == window_box { None } else { Some(full) }
}

pub fn contextual_redraw_window(
    panel: Option<Rect>,
    piece_boxes: &[Rect],
    width: f64,
    height: f64,
) -> Option<Rect> {
    let ink = piece_boxes.iter().copied().reduce(Rect::merged)?;
    let side =
        1024.0_f64
            .min(768.0_f64.max(
                ((ink.right - ink.left).max(ink.bottom - ink.top) * 2.0 / 32.0).ceil() * 32.0,
            ));
    let w = side.min(panel.map_or(width, |p| p.right - p.left));
    let h = side.min(panel.map_or(height, |p| p.bottom - p.top));
    let left = window_start(
        ink.left,
        ink.right,
        w,
        width,
        panel.map(|p| p.left),
        panel.map(|p| p.right),
    );
    let top = window_start(
        ink.top,
        ink.bottom,
        h,
        height,
        panel.map(|p| p.top),
        panel.map(|p| p.bottom),
    );
    Some(Rect {
        left,
        top,
        right: left + w,
        bottom: top + h,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(left: f64, top: f64, right: f64, bottom: f64) -> Rect {
        Rect {
            left,
            top,
            right,
            bottom,
        }
    }

    #[test]
    fn merges_nearby_and_splits_wide_regions() {
        let regions = vec![
            (rect(20.0, 30.0, 80.0, 90.0), None),
            (rect(110.0, 50.0, 160.0, 110.0), None),
            (rect(500.0, 700.0, 1340.0, 730.0), None),
        ];
        let windows = redraw_windows(&regions, 1400.0, 900.0, false);
        assert_eq!(windows.len(), 4);
        assert_eq!(windows[0].pieces.len(), 2);
        let mut span = 0.0;
        for (i, w) in windows.iter().enumerate() {
            assert_eq!(w.box_rect.right - w.box_rect.left, 512.0);
            assert_eq!(w.box_rect.bottom - w.box_rect.top, 512.0);
            for p in &w.pieces {
                assert!(w.box_rect.contains(p.box_rect));
                if i > 0 {
                    span += p.box_rect.right - p.box_rect.left;
                }
            }
        }
        assert_eq!(span, 840.0);

        let spaced = vec![
            (rect(20.0, 30.0, 80.0, 110.0), None),
            (rect(260.0, 60.0, 330.0, 125.0), None),
            (rect(720.0, 75.0, 790.0, 150.0), None),
        ];
        assert_eq!(redraw_windows(&spaced, 1000.0, 900.0, false).len(), 3);
        let packed = redraw_windows(&spaced, 1000.0, 900.0, true);
        assert_eq!(packed.len(), 2);
        assert_eq!(packed[0].pieces.len(), 2);
        let compact = compact_redraw_windows(&spaced, 1000.0, 900.0);
        assert_eq!(
            compact.iter().map(|w| w.pieces.len()).sum::<usize>(),
            spaced.len()
        );
    }

    #[test]
    fn panel_isolation_wider_full_and_contextual() {
        let panel_a = rect(0.0, 0.0, 500.0, 900.0);
        let panel_b = rect(510.0, 0.0, 1000.0, 900.0);
        let regions = vec![
            (rect(60.0, 100.0, 100.0, 140.0), Some(panel_a)),
            (rect(140.0, 110.0, 180.0, 150.0), Some(panel_a)),
            (rect(520.0, 100.0, 560.0, 140.0), Some(panel_b)),
        ];
        let wide = wide_context_redraw_windows(&regions, 1000.0, 900.0, 192.0);
        assert_eq!(wide.len(), 2);
        assert!(wide[0].box_rect.right <= panel_a.right);
        assert!(wide[1].box_rect.left >= panel_b.left);

        let panel = rect(20.0, 25.0, 480.0, 550.0);
        let piece = rect(46.0, 70.0, 80.0, 109.0);
        let [first] = compact_redraw_windows(&[(piece, Some(panel))], 900.0, 1200.0)
            .try_into()
            .unwrap();
        let wider =
            wider_redraw_window(first.box_rect, Some(panel), &[piece], 900.0, 1200.0).unwrap();
        assert!(wider.right > first.box_rect.right);
        let full =
            full_redraw_window(first.box_rect, Some(panel), &[piece], 900.0, 1200.0).unwrap();
        assert_eq!(full.right - full.left, 512.0);
        assert!(full_redraw_window(full, Some(panel), &[piece], 900.0, 1200.0).is_none());

        assert_eq!(
            redraw_input_size(rect(10.0, 20.0, 321.0, 788.0), false),
            (224.0, 512.0)
        );
        assert_eq!(
            redraw_input_size(rect(10.0, 20.0, 321.0, 788.0), true),
            (512.0, 512.0)
        );
    }
}
