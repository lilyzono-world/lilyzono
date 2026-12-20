//! Where to look around a piece of lettering before changing the page, and
//! which pieces are small enough to look at. Callers copy the page's pixels
//! inside a probe and hand them to the function that decides.
//!
//! Boxes are in page pixels. These limits were in `caption-mask.ts`,
//! `letter-keylines.ts`, `scene-strokes.ts`, `white-ink.ts`,
//! `line-filter.ts`, `background-bands.ts`, `geometry.ts` and
//! `koharu-layout-worker.ts`.

use super::js_round;
use super::windows::Rect;

fn grown(r: Rect, margin: f64, page_width: f64, page_height: f64) -> Rect {
    Rect::new(
        (r.left - margin).max(0.0),
        (r.top - margin).max(0.0),
        page_width.min(r.right + margin),
        page_height.min(r.bottom + margin),
    )
}

/// Windows of 160 to 320 px along a strip of text at least 360 px long and
/// three times as long as it is wide, for reading it a part at a time. The
/// first starts 12 % in, past a title that often overlaps the strip's end.
/// Empty for other boxes.
pub fn strip_chunks(source: Rect) -> Vec<Rect> {
    let (w, h) = (source.width(), source.height());
    let (short, long) = (w.min(h), w.max(h));
    if short < 12.0 || long < 360.0 || long < 3.0 * short {
        return Vec::new();
    }
    let span = long.min((short * 4.0).clamp(160.0, 320.0));
    let (start, end) = if h >= w {
        (source.top, source.bottom)
    } else {
        (source.left, source.right)
    };
    let mut chunks: Vec<(f64, f64)> = Vec::new();
    for at in [
        start + js_round(long * 0.12),
        start + js_round((long - span) * 0.52),
        end - span - js_round(long * 0.04),
    ] {
        let from = (end - span).min(at).max(start);
        let to = end.min(from + span);
        if to > from && !chunks.contains(&(from, to)) {
            chunks.push((from, to));
        }
    }
    chunks
        .into_iter()
        .map(|(from, to)| {
            if h >= w {
                Rect::new(source.left, from, source.right, to)
            } else {
                Rect::new(from, source.top, to, source.bottom)
            }
        })
        .collect()
}

/// Where to look for small marks next to `source` that its mask `region`
/// missed: both boxes with 4 px of the page around the text, inside the
/// panel's border. None for text over 320 px or a probe over 160,000 px.
pub fn text_marks(
    source: Rect,
    region: Rect,
    panel: Option<Rect>,
    page_width: f64,
    page_height: f64,
) -> Option<Rect> {
    let mut probe = Rect::new(
        region.left.min(source.left - 4.0).max(0.0),
        region.top.min(source.top - 4.0).max(0.0),
        page_width.min(region.right.max(source.right + 4.0)),
        page_height.min(region.bottom.max(source.bottom + 4.0)),
    );
    if let Some(panel) = panel {
        probe = Rect::new(
            probe.left.max(panel.left + 1.0),
            probe.top.max(panel.top + 1.0),
            probe.right.min(panel.right - 1.0),
            probe.bottom.min(panel.bottom - 1.0),
        );
    }
    let (w, h) = (probe.width(), probe.height());
    (w >= 12.0 && h >= 12.0 && w * h <= 160_000.0 && source.width().max(source.height()) <= 320.0)
        .then_some(probe)
}

/// Where to look for the light outline around lettering: its mask with 15 %
/// of the text's short side around it, 10 to 24 px. None over 500,000 px.
pub fn keylines(source: Rect, region: Rect, page_width: f64, page_height: f64) -> Option<Rect> {
    let margin = js_round(source.width().min(source.height()) * 0.15).clamp(10.0, 24.0);
    let probe = grown(region, margin, page_width, page_height);
    let (w, h) = (probe.width(), probe.height());
    (w * h <= 500_000.0 && w >= 10.0 && h >= 10.0).then_some(probe)
}

/// The widest white outline expected on a page, 1 % of its width within 6 to
/// 16 px, and the window around a mask for following it.
pub fn outline(region: Rect, page_width: f64, page_height: f64) -> (f64, Rect) {
    let reach = js_round((page_width / 100.0).clamp(6.0, 16.0));
    let window = grown(region, reach * 2.0 + 2.0, page_width, page_height);
    (reach, window)
}

/// The window for continuing background bands behind removed text, 8 px
/// around its mask. None for text over 420 px long or 120 px thick.
pub fn background_bands(
    source: Rect,
    region: Rect,
    page_width: f64,
    page_height: f64,
) -> Option<Rect> {
    let (w, h) = (source.width(), source.height());
    (w.max(h) <= 420.0 && w.min(h) <= 120.0).then(|| grown(region, 8.0, page_width, page_height))
}

/// Whether strokes are completed in a region of this size.
pub fn scene_strokes_fit(width: f64, height: f64) -> bool {
    width >= 16.0 && height >= 16.0 && width * height <= 1_000_000.0
}

/// Whether light letters are looked for in a box of this size.
pub fn white_letters_fit(width: f64, height: f64) -> bool {
    width >= 16.0 && height >= 16.0 && width * height <= 250_000.0
}

/// What a part of the drawing may be instead of an effect.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LineKind {
    /// A panel filled with ruled tone.
    RuledTone,
    /// One ink line.
    Line,
    SpeedLines,
}

/// A window to check for lines, and where the box lies in it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LineProbe {
    pub kind: LineKind,
    pub window: Rect,
    /// The box in the window's pixels.
    pub inner: Rect,
    pub vertical: bool,
}

/// The checks a box of its shape needs before it is taken for an effect, in
/// the order to make them.
pub fn line_probes(region: Rect, page_width: f64, page_height: f64) -> Vec<LineProbe> {
    let source = Rect::new(
        region.left.floor().max(0.0),
        region.top.floor().max(0.0),
        page_width.min(region.right.ceil()),
        page_height.min(region.bottom.ceil()),
    );
    let (width, height) = (source.width(), source.height());
    if width <= 0.0 || height <= 0.0 {
        return Vec::new();
    }
    let vertical = height > width;
    let (length, thickness) = if vertical {
        (height, width)
    } else {
        (width, height)
    };
    let probe = |kind, window: Rect| LineProbe {
        kind,
        window,
        inner: Rect::new(
            source.left - window.left,
            source.top - window.top,
            source.right - window.left,
            source.bottom - window.top,
        ),
        vertical,
    };
    let mut probes = Vec::new();
    if (20.0..=128.0).contains(&thickness) && length >= thickness * 2.0 && length <= 512.0 {
        probes.push(probe(
            LineKind::RuledTone,
            grown(source, 12.0, page_width, page_height),
        ));
    }
    if (6.0..=64.0).contains(&thickness) && length >= thickness * 3.0 {
        let wider = grown(
            source,
            (length / 5.0).floor().max(8.0),
            page_width,
            page_height,
        );
        let window = if vertical {
            Rect::new(source.left, wider.top, source.right, wider.bottom)
        } else {
            Rect::new(wider.left, source.top, wider.right, source.bottom)
        };
        probes.push(probe(LineKind::Line, window));
    }
    if width >= 12.0
        && height >= 12.0
        && (height * 5.0 >= width * 9.0 || width * 5.0 >= height * 9.0)
        && width * height <= 512.0 * 512.0
    {
        probes.push(probe(LineKind::SpeedLines, source));
    }
    probes
}

#[cfg(test)]
mod tests {
    use super::*;

    const PAGE: (f64, f64) = (1000.0, 1400.0);

    fn rect(left: f64, top: f64, width: f64, height: f64) -> Rect {
        Rect::new(left, top, left + width, top + height)
    }

    #[test]
    fn strips_are_read_in_windows_and_normal_boxes_are_not() {
        assert!(strip_chunks(Rect::new(100.0, 100.0, 200.0, 260.0)).is_empty());
        assert_eq!(
            strip_chunks(Rect::new(47.0, 131.0, 107.0, 1142.0)),
            [252.0, 532.0, 862.0].map(|top| Rect::new(47.0, top, 107.0, top + 240.0))
        );
        assert_eq!(
            strip_chunks(Rect::new(131.0, 47.0, 1142.0, 107.0)),
            [252.0, 532.0, 862.0].map(|left| Rect::new(left, 47.0, left + 240.0, 107.0))
        );
        assert_eq!(strip_chunks(rect(0.0, 0.0, 12.0, 360.0)).len(), 3);
        assert!(strip_chunks(rect(0.0, 0.0, 11.0, 360.0)).is_empty());
        assert!(strip_chunks(rect(0.0, 0.0, 12.0, 359.0)).is_empty());
        assert!(strip_chunks(rect(0.0, 0.0, 121.0, 360.0)).is_empty());
    }

    #[test]
    fn marks_are_looked_for_inside_the_panel_of_small_text() {
        let (source, region) = (
            rect(100.0, 100.0, 40.0, 80.0),
            rect(90.0, 110.0, 20.0, 20.0),
        );
        let marks = |source, region, panel| text_marks(source, region, panel, PAGE.0, PAGE.1);
        assert_eq!(
            marks(source, region, None),
            Some(Rect::new(90.0, 96.0, 144.0, 184.0))
        );
        let panel = Rect::new(95.0, 100.0, 140.0, 150.0);
        assert_eq!(
            marks(source, region, Some(panel)),
            Some(Rect::new(96.0, 101.0, 139.0, 149.0))
        );
        let long = |height| rect(100.0, 100.0, 40.0, height);
        assert!(marks(long(320.0), long(320.0), None).is_some());
        assert!(marks(long(321.0), long(320.0), None).is_none());
        let wide = |width| rect(0.0, 0.0, width, 400.0);
        assert!(marks(source, wide(400.0), None).is_some());
        assert!(marks(source, wide(401.0), None).is_none());
        let thin = |width| Some(rect(100.0, 0.0, width + 2.0, 400.0));
        assert!(marks(source, region, thin(12.0)).is_some());
        assert!(marks(source, region, thin(11.0)).is_none());
    }

    #[test]
    fn keyline_margin_follows_the_text_and_stays_on_the_page() {
        let probe = |short, region| keylines(rect(0.0, 0.0, short, 400.0), region, PAGE.0, PAGE.1);
        let region = rect(100.0, 100.0, 50.0, 50.0);
        assert_eq!(probe(20.0, region), Some(rect(90.0, 90.0, 70.0, 70.0)));
        assert_eq!(probe(90.0, region), Some(rect(86.0, 86.0, 78.0, 78.0)));
        assert_eq!(probe(390.0, region), Some(rect(76.0, 76.0, 98.0, 98.0)));
        let corner = rect(0.0, 0.0, 490.0, 990.0);
        assert_eq!(probe(20.0, corner), Some(rect(0.0, 0.0, 500.0, 1000.0)));
        assert_eq!(probe(20.0, rect(0.0, 0.0, 490.0, 991.0)), None);
    }

    #[test]
    fn outlines_are_followed_up_to_a_hundredth_of_the_page() {
        let region = rect(100.0, 100.0, 50.0, 50.0);
        assert_eq!(
            outline(region, 1000.0, 1400.0),
            (10.0, rect(78.0, 78.0, 94.0, 94.0))
        );
        assert_eq!(outline(region, 400.0, 600.0).0, 6.0);
        assert_eq!(outline(region, 3000.0, 4000.0).0, 16.0);
    }

    #[test]
    fn bands_continue_behind_short_thin_text() {
        let region = rect(4.0, 100.0, 50.0, 50.0);
        let bands = |w, h| background_bands(rect(0.0, 0.0, w, h), region, PAGE.0, PAGE.1);
        assert_eq!(bands(420.0, 120.0), Some(Rect::new(0.0, 92.0, 62.0, 158.0)));
        assert_eq!(bands(421.0, 120.0), None);
        assert_eq!(bands(121.0, 121.0), None);
    }

    #[test]
    fn size_limits_include_their_bounds() {
        assert!(scene_strokes_fit(1000.0, 1000.0) && scene_strokes_fit(16.0, 16.0));
        assert!(!scene_strokes_fit(1001.0, 1000.0) && !scene_strokes_fit(15.0, 16.0));
        assert!(white_letters_fit(500.0, 500.0) && white_letters_fit(16.0, 16.0));
        assert!(!white_letters_fit(501.0, 500.0) && !white_letters_fit(16.0, 15.0));
    }

    #[test]
    fn the_shape_of_a_box_decides_which_lines_it_may_be() {
        use LineKind::{Line, RuledTone, SpeedLines};
        let probes = |w, h| line_probes(rect(200.0, 300.0, w, h), PAGE.0, PAGE.1);
        let kinds = |w, h| probes(w, h).iter().map(|p| p.kind).collect::<Vec<_>>();
        assert_eq!(kinds(20.0, 60.0), [RuledTone, Line, SpeedLines]);
        assert_eq!(kinds(19.0, 60.0), [Line, SpeedLines]);
        assert_eq!(kinds(128.0, 256.0), [RuledTone, SpeedLines]);
        assert_eq!(kinds(129.0, 258.0), [SpeedLines]);
        assert_eq!(kinds(64.0, 513.0), [Line, SpeedLines]);
        assert_eq!(kinds(65.0, 513.0), [SpeedLines]);
        assert_eq!(kinds(11.0, 33.0), [Line]);
        assert!(kinds(5.0, 60.0).is_empty() && kinds(11.0, 32.0).is_empty());
        assert_eq!(kinds(100.0, 180.0), [SpeedLines]);
        assert_eq!(kinds(360.0, 728.0), [SpeedLines]);
        assert!(kinds(100.0, 179.0).is_empty() && kinds(400.0, 721.0).is_empty());

        let [tone, line, speed] = probes(20.0, 100.0)[..] else {
            panic!("three checks");
        };
        assert_eq!(tone.window, rect(188.0, 288.0, 44.0, 124.0));
        assert_eq!(tone.inner, rect(12.0, 12.0, 20.0, 100.0));
        assert_eq!(line.window, rect(200.0, 280.0, 20.0, 140.0));
        assert_eq!(line.inner, rect(0.0, 20.0, 20.0, 100.0));
        assert_eq!(speed.window, rect(200.0, 300.0, 20.0, 100.0));
        assert!(tone.vertical);
        // A short line keeps at least 8 px on both sides.
        let short = probes(30.0, 8.0)[0];
        assert_eq!(short.window, rect(192.0, 300.0, 46.0, 8.0));
        assert!(!short.vertical);
    }

    #[test]
    fn line_checks_stay_on_the_page() {
        let at = |region| line_probes(region, PAGE.0, PAGE.1);
        let edge = at(Rect::new(-3.5, 2.4, 20.2, 70.1))[0];
        assert_eq!(edge.inner, Rect::new(0.0, 2.0, 21.0, 71.0));
        assert_eq!(edge.window, Rect::new(0.0, 0.0, 33.0, 83.0));
        assert!(at(Rect::new(1000.0, 0.0, 1040.0, 100.0)).is_empty());
    }
}
