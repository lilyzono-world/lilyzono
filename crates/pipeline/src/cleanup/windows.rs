//! Planning the windows LaMa repaints: which masked regions share a model
//! pass, and where each window sits so it stays on the region's panel and
//! inside the page. Coordinates are page pixels.
//!
//! Each window lists the pieces it repaints and which input region each
//! came from; the window's panel is the panel of its first piece's region.

/// Side of LaMa's square input.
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
    pub fn new(left: f64, top: f64, right: f64, bottom: f64) -> Self {
        Self {
            left,
            top,
            right,
            bottom,
        }
    }

    pub(super) fn width(self) -> f64 {
        self.right - self.left
    }

    pub(super) fn height(self) -> f64 {
        self.bottom - self.top
    }

    fn area(self) -> f64 {
        self.width() * self.height()
    }

    fn merged(self, other: Rect) -> Rect {
        Rect::new(
            self.left.min(other.left),
            self.top.min(other.top),
            self.right.max(other.right),
            self.bottom.max(other.bottom),
        )
    }

    fn contains(self, inner: Rect) -> bool {
        self.left <= inner.left
            && self.top <= inner.top
            && self.right >= inner.right
            && self.bottom >= inner.bottom
    }

    /// Whether the two boxes overlap once each is grown by `margin`.
    pub fn overlaps(self, other: Rect, margin: f64) -> bool {
        self.left < other.right + margin
            && other.left < self.right + margin
            && self.top < other.bottom + margin
            && other.top < self.bottom + margin
    }
}

/// A masked region to repaint, with the panel it must stay on, if known.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Region {
    pub rect: Rect,
    pub panel: Option<Rect>,
}

/// Part of a region (regions wider or taller than one pass are split).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Piece {
    pub rect: Rect,
    pub region: usize,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Window {
    pub rect: Rect,
    pub pieces: Vec<Piece>,
}

/// The model input size for a window: 512 × 512 when `fixed`, otherwise the
/// window scaled down to fit 512 and rounded up to multiples of 32.
pub fn input_size(window: Rect, fixed: bool) -> (f64, f64) {
    if fixed {
        return (MODEL_SIDE, MODEL_SIDE);
    }
    let (w, h) = (window.width(), window.height());
    let scale = (MODEL_SIDE / w.max(h)).min(1.0);
    (
        (w * scale / 32.0).ceil() * 32.0,
        (h * scale / 32.0).ceil() * 32.0,
    )
}

fn start(low: f64, high: f64, length: f64, page: f64, panel: Option<(f64, f64)>) -> f64 {
    let start = ((low + high - length) / 2.0).floor();
    match panel {
        None => (page - length).min(start).max(0.0),
        // The model input stays aligned even if a narrow panel needs padding.
        Some((lo, hi)) => (hi - length).min(start).max(lo),
    }
}

fn place(rect: Rect, w: f64, h: f64, panel: Option<Rect>, width: f64, height: f64) -> Rect {
    let left = start(
        rect.left,
        rect.right,
        w,
        width,
        panel.map(|p| (p.left, p.right)),
    );
    let top = start(
        rect.top,
        rect.bottom,
        h,
        height,
        panel.map(|p| (p.top, p.bottom)),
    );
    Rect::new(left, top, left + w, top + h)
}

fn side(span: f64, available: Option<f64>, margin: Option<f64>) -> f64 {
    let margin = margin.unwrap_or(if span <= 96.0 { 48.0 } else { CONTEXT });
    let desired = ((span + 2.0 * margin) / 32.0).ceil() * 32.0;
    let ceiling = available.map_or(MODEL_SIDE, |a| MODEL_SIDE.min((a / 32.0).ceil() * 32.0));
    ceiling.min(desired).max(MIN_WINDOW)
}

fn positioned(rect: Rect, panel: Option<Rect>, width: f64, height: f64) -> Rect {
    let w = side(rect.width(), panel.map(Rect::width), None);
    let h = side(rect.height(), panel.map(Rect::height), None);
    place(rect, w, h, panel, width, height)
}

/// Splits each region into pieces of at most 384 px, in row order.
fn split(regions: &[Region]) -> impl Iterator<Item = Piece> + '_ {
    regions.iter().enumerate().flat_map(|(region, r)| {
        let rect = r.rect;
        let rows = std::iter::successors(Some(rect.top), |top| Some(top + CORE_SIDE))
            .take_while(move |&t| t < rect.bottom);
        rows.flat_map(move |top| {
            std::iter::successors(Some(rect.left), |left| Some(left + CORE_SIDE))
                .take_while(move |&l| l < rect.right)
                .map(move |left| Piece {
                    rect: Rect::new(
                        left,
                        top,
                        rect.right.min(left + CORE_SIDE),
                        rect.bottom.min(top + CORE_SIDE),
                    ),
                    region,
                })
        })
    })
}

struct Group {
    rect: Rect,
    panel: Option<Rect>,
    pieces: Vec<Piece>,
}

/// Fixed 512 px windows. Pieces join the first earlier window on the same
/// panel whose pieces still fit in 384 px together; unless `pack` is set,
/// only windows within 128 px of the piece are considered.
pub fn tiled(regions: &[Region], width: f64, height: f64, pack: bool) -> Vec<Window> {
    let mut groups: Vec<Group> = Vec::new();
    for piece in split(regions) {
        let panel = regions[piece.region].panel;
        let found = groups.iter_mut().find(|g| {
            if g.panel != panel || (!pack && !g.rect.overlaps(piece.rect, GROUP_DISTANCE)) {
                return false;
            }
            let area = g.rect.merged(piece.rect);
            area.width() <= CORE_SIDE && area.height() <= CORE_SIDE
        });
        match found {
            Some(g) => {
                g.rect = g.rect.merged(piece.rect);
                g.pieces.push(piece);
            }
            None => groups.push(Group {
                rect: piece.rect,
                panel,
                pieces: vec![piece],
            }),
        }
    }
    groups
        .into_iter()
        .map(|g| Window {
            rect: place(g.rect, MODEL_SIDE, MODEL_SIDE, g.panel, width, height),
            pieces: g.pieces,
        })
        .collect()
}

fn cost(rect: Rect) -> f64 {
    side(rect.width(), None, None) * side(rect.height(), None, None)
}

/// Windows sized to their lettering (160–512 px, multiples of 32). Starts
/// with one window per piece and repeatedly merges the same-panel pair that
/// saves the most model input pixels, while the merged pieces fit in 384 px.
pub fn compact(regions: &[Region], width: f64, height: f64) -> Vec<Window> {
    let mut groups: Vec<Group> = split(regions)
        .map(|piece| Group {
            rect: piece.rect,
            panel: regions[piece.region].panel,
            pieces: vec![piece],
        })
        .collect();
    while groups.len() > 1 {
        let mut saving = 0.0;
        let mut selected = None;
        for a in 0..groups.len() {
            for b in a + 1..groups.len() {
                if groups[a].panel != groups[b].panel {
                    continue;
                }
                let (first, second) = (groups[a].rect, groups[b].rect);
                let rect = first.merged(second);
                if rect.width() > CORE_SIDE || rect.height() > CORE_SIDE {
                    continue;
                }
                let reduction = cost(first) + cost(second) - cost(rect);
                if reduction > saving {
                    saving = reduction;
                    selected = Some((a, b, rect));
                }
            }
        }
        let Some((a, b, rect)) = selected else { break };
        let moved = groups.remove(b).pieces;
        groups[a].rect = rect;
        groups[a].pieces.extend(moved);
    }
    groups
        .into_iter()
        .map(|g| Window {
            rect: positioned(g.rect, g.panel, width, height),
            pieces: g.pieces,
        })
        .collect()
}

fn wide_positioned(rect: Rect, panel: Option<Rect>, width: f64, height: f64, margin: f64) -> Rect {
    let fit = |span: f64, available: Option<f64>| {
        let desired = ((span + 2.0 * margin) / 32.0).ceil() * 32.0;
        let cap = available.map_or(MODEL_SIDE, |a| {
            if a >= MIN_WINDOW {
                (a / 32.0).floor() * 32.0
            } else {
                (a / 32.0).ceil() * 32.0
            }
        });
        let ceiling = MODEL_SIDE.min(cap);
        let floor = ceiling.min(WIDE_MIN_WINDOW);
        ceiling.min(desired).max(floor)
    };
    let w = fit(rect.width(), panel.map(Rect::width));
    let h = fit(rect.height(), panel.map(Rect::height));
    place(rect, w, h, panel, width, height)
}

/// Windows with `context` px of page around each piece (288–512 px, kept
/// to the panel). Overlapping same-panel windows merge, largest saving
/// first, while the merged pieces span at most 512 px and still fit inside
/// the merged window.
pub fn wide_context(regions: &[Region], width: f64, height: f64, context: f64) -> Vec<Window> {
    struct Item {
        span: Rect,
        panel: Option<Rect>,
        window: Window,
    }
    let mut items: Vec<Item> = split(regions)
        .map(|piece| {
            let panel = regions[piece.region].panel;
            let rect = wide_positioned(piece.rect, panel, width, height, context);
            Item {
                span: piece.rect,
                panel,
                window: Window {
                    rect,
                    pieces: vec![piece],
                },
            }
        })
        .collect();
    while items.len() > 1 {
        let mut best_saving = f64::NEG_INFINITY;
        let mut best = None;
        for a in 0..items.len() {
            for b in a + 1..items.len() {
                let (first, second) = (&items[a], &items[b]);
                if first.panel != second.panel
                    || !first.window.rect.overlaps(second.window.rect, 0.0)
                {
                    continue;
                }
                let span = first.span.merged(second.span);
                if span.width() > MODEL_SIDE || span.height() > MODEL_SIDE {
                    continue;
                }
                let rect = wide_positioned(span, first.panel, width, height, context);
                let pieces = first.window.pieces.iter().chain(&second.window.pieces);
                if !pieces.clone().all(|p| rect.contains(p.rect)) {
                    continue;
                }
                let saving = first.window.rect.area() + second.window.rect.area() - rect.area();
                if saving > best_saving && rect.area() <= MODEL_SIDE * MODEL_SIDE {
                    best_saving = saving;
                    best = Some((a, b, span, rect));
                }
            }
        }
        let Some((a, b, span, rect)) = best else {
            break;
        };
        let moved = items.remove(b).window.pieces;
        let item = &mut items[a];
        item.span = span;
        item.window.rect = rect;
        item.window.pieces.extend(moved);
    }
    items.into_iter().map(|item| item.window).collect()
}

fn lettering(pieces: &[Rect]) -> Option<Rect> {
    pieces.iter().copied().reduce(Rect::merged)
}

/// A 512 px window centred on the window's lettering, or `None` when that is
/// the window it already has (or it has no pieces).
pub fn full(
    window: Rect,
    panel: Option<Rect>,
    pieces: &[Rect],
    width: f64,
    height: f64,
) -> Option<Rect> {
    let rect = place(
        lettering(pieces)?,
        MODEL_SIDE,
        MODEL_SIDE,
        panel,
        width,
        height,
    );
    (rect != window).then_some(rect)
}

/// A wider window for large lettering: twice the lettering's longer side,
/// 768–1024 px, inside the panel. The model still runs at 512; the extra
/// page is only context.
pub fn contextual(panel: Option<Rect>, pieces: &[Rect], width: f64, height: f64) -> Option<Rect> {
    let ink = lettering(pieces)?;
    let side = (ink.width().max(ink.height()) * 2.0 / 32.0).ceil() * 32.0;
    let side = side.clamp(768.0, 1024.0);
    let w = side.min(panel.map_or(width, Rect::width));
    let h = side.min(panel.map_or(height, Rect::height));
    Some(place(ink, w, h, panel, width, height))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn region(l: f64, t: f64, r: f64, b: f64) -> Region {
        Region {
            rect: Rect::new(l, t, r, b),
            panel: None,
        }
    }

    fn pieces_inside(windows: &[Window]) -> bool {
        windows
            .iter()
            .all(|w| w.pieces.iter().all(|p| w.rect.contains(p.rect)))
    }

    #[test]
    fn tiled_windows_merge_neighbours_and_split_wide_regions() {
        let regions = [
            region(20.0, 30.0, 80.0, 90.0),
            region(110.0, 50.0, 160.0, 110.0),
            region(500.0, 700.0, 1340.0, 730.0),
        ];
        let windows = tiled(&regions, 1400.0, 900.0, false);
        assert_eq!(windows.len(), 4);
        assert_eq!(windows[0].pieces.len(), 2);
        assert!(
            windows
                .iter()
                .all(|w| w.rect.width() == 512.0 && w.rect.height() == 512.0)
        );
        assert!(pieces_inside(&windows));
        let span: f64 = windows[1..]
            .iter()
            .flat_map(|w| &w.pieces)
            .map(|p| p.rect.width())
            .sum();
        assert_eq!(span, 840.0);

        let spaced = [
            region(20.0, 30.0, 80.0, 110.0),
            region(260.0, 60.0, 330.0, 125.0),
            region(720.0, 75.0, 790.0, 150.0),
        ];
        assert_eq!(tiled(&spaced, 1000.0, 900.0, false).len(), 3);
        let packed = tiled(&spaced, 1000.0, 900.0, true);
        assert_eq!(packed.len(), 2);
        assert_eq!(
            packed[0]
                .pieces
                .iter()
                .map(|p| p.rect.left)
                .collect::<Vec<_>>(),
            [20.0, 260.0]
        );
        let compacted = compact(&spaced, 1000.0, 900.0);
        assert_eq!(compacted.iter().map(|w| w.pieces.len()).sum::<usize>(), 3);
        assert!(pieces_inside(&compacted));
        assert!(
            compacted
                .iter()
                .all(|w| w.rect.width() % 32.0 == 0.0 && w.rect.height() < 512.0)
        );
    }

    #[test]
    fn windows_only_merge_regions_on_the_same_panel() {
        let panel = Rect::new(12.0, 15.0, 196.0, 230.0);
        let other = Rect::new(210.0, 15.0, 400.0, 230.0);
        let regions = [
            Region {
                rect: Rect::new(156.0, 64.0, 183.0, 91.0),
                panel: Some(panel),
            },
            Region {
                rect: Rect::new(162.0, 104.0, 181.0, 138.0),
                panel: Some(panel),
            },
            Region {
                rect: Rect::new(215.0, 64.0, 242.0, 91.0),
                panel: Some(other),
            },
        ];
        for windows in [
            tiled(&regions, 512.0, 512.0, false),
            compact(&regions, 512.0, 512.0),
        ] {
            assert_eq!(windows.len(), 2);
            assert_eq!(windows[0].pieces.len(), 2);
            assert_eq!(windows[1].rect.left, other.left);
            assert!(windows[0].rect.left >= panel.left);
        }
    }

    #[test]
    fn full_window_is_512_and_none_when_unchanged() {
        let panel = Some(Rect::new(10.0, 20.0, 900.0, 1100.0));
        let regions = [Region {
            rect: Rect::new(400.0, 500.0, 460.0, 590.0),
            panel,
        }];
        let small = compact(&regions, 1000.0, 1200.0).remove(0);
        let pieces: Vec<Rect> = small.pieces.iter().map(|p| p.rect).collect();
        let big = full(small.rect, panel, &pieces, 1000.0, 1200.0).unwrap();
        assert_eq!((big.width(), big.height()), (512.0, 512.0));
        assert_eq!(full(big, panel, &pieces, 1000.0, 1200.0), None);
        assert_eq!(full(big, panel, &[], 1000.0, 1200.0), None);
    }

    #[test]
    fn wide_context_keeps_panels_apart_and_at_least_288() {
        let left = Some(Rect::new(0.0, 0.0, 480.0, 900.0));
        let right = Some(Rect::new(520.0, 0.0, 1000.0, 900.0));
        let regions = [
            Region {
                rect: Rect::new(400.0, 100.0, 470.0, 160.0),
                panel: left,
            },
            Region {
                rect: Rect::new(530.0, 100.0, 600.0, 160.0),
                panel: right,
            },
        ];
        let windows = wide_context(&regions, 1000.0, 900.0, 192.0);
        assert_eq!(windows.len(), 2);
        assert!(
            windows
                .iter()
                .all(|w| w.rect.width() >= 288.0 && w.rect.height() >= 288.0)
        );
        assert!(windows[0].rect.right <= 480.0 && windows[1].rect.left >= 520.0);

        let near = |left: f64, top: f64| Region {
            rect: Rect::new(left, top, left + 40.0, top + 40.0),
            panel: regions[0].panel,
        };
        let windows = wide_context(
            &[near(60.0, 100.0), near(140.0, 110.0), regions[1]],
            1000.0,
            900.0,
            192.0,
        );
        let pieces: Vec<_> = windows.iter().map(|w| w.pieces.len()).collect();
        assert_eq!(
            pieces,
            [2, 1],
            "only neighbours on one panel share a window"
        );
    }

    #[test]
    fn input_size_and_contextual_window() {
        let rect = Rect::new(0.0, 0.0, 200.0, 460.0);
        assert_eq!(input_size(rect, true), (512.0, 512.0));
        assert_eq!(
            input_size(Rect::new(10.0, 20.0, 321.0, 788.0), false),
            (224.0, 512.0)
        );
        assert_eq!(
            input_size(Rect::new(0.0, 0.0, 320.0, 288.0), false),
            (320.0, 288.0)
        );
        assert_eq!(
            input_size(Rect::new(0.0, 0.0, 400.0, 444.0), false),
            (416.0, 448.0)
        );
        let ink = [Rect::new(600.0, 600.0, 1000.0, 700.0)];
        let wide = contextual(None, &ink, 1411.0, 2000.0).unwrap();
        assert_eq!((wide.width(), wide.height()), (800.0, 800.0));
        assert!(wide.contains(ink[0]));
    }

    #[test]
    fn contextual_window_stays_inside_its_panel() {
        let panel = Rect::new(100.0, 600.0, 1100.0, 1500.0);
        let ink = [Rect::new(850.0, 650.0, 950.0, 1030.0)];
        let wide = contextual(Some(panel), &ink, 1411.0, 2000.0).unwrap();
        assert!(wide.width() >= 768.0);
        assert!(panel.contains(wide) && wide.contains(ink[0]));
        let narrow = Rect::new(1100.0, 0.0, 1411.0, 580.0);
        let ink = [Rect::new(1300.0, 0.0, 1411.0, 300.0)];
        assert_eq!(contextual(Some(narrow), &ink, 1411.0, 2000.0), Some(narrow));
    }

    #[test]
    fn wide_context_covers_every_tile_of_a_large_selection() {
        let selected = Rect::new(30.0, 8.0, 1050.0, 530.0);
        let tiles = crate::cleanup::regions::split_oversized(&[selected], 420.0, 48.0);
        let regions: Vec<_> = tiles
            .iter()
            .map(|t| region(t.left, t.top, t.right, t.bottom))
            .collect();
        let windows = wide_context(&regions, 1100.0, 610.0, 192.0);
        assert!(pieces_inside(&windows));
        let fits = |size: f64| size <= 512.0 && size % 32.0 == 0.0;
        assert!(
            windows
                .iter()
                .all(|w| fits(w.rect.width()) && fits(w.rect.height()))
        );
        let mut covered = vec![false; 1100 * 610];
        for rect in windows.iter().flat_map(|w| &w.pieces).map(|p| p.rect) {
            for y in rect.top as usize..rect.bottom as usize {
                covered[y * 1100 + rect.left as usize..y * 1100 + rect.right as usize].fill(true);
            }
        }
        let area = (selected.width() * selected.height()) as usize;
        assert_eq!(covered.iter().filter(|&&on| on).count(), area);
    }
}
