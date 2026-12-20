//! Translate window (`frontend/local-typeset/window-reader.ts`): the area
//! dragged over a shared window, and which frames of that area are sent for
//! translation.
//!
//! One translation at a time and no queue of frames: a frame is sent once the
//! area has stayed still for [`STABLE_MS`], and a change cancels the work in
//! progress. Job ids let the interface abort the matching `AbortController`.

/// Time the area must stay unchanged before its frame is sent.
pub const STABLE_MS: f64 = 240.0;
/// A luma-grid difference above this counts as a scroll or page turn.
pub const CHANGE_THRESHOLD: f64 = 0.004;
/// Smallest width and height, in window pixels, of an area worth translating.
pub const MIN_REGION: f64 = 32.0;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct WindowSelection {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl WindowSelection {
    pub fn is_ready(&self) -> bool {
        self.width >= MIN_REGION && self.height >= MIN_REGION
    }
}

/// Window pixel under a pointer, from its position as a fraction of the shown
/// preview. Positions outside the preview stay on its edge.
fn window_pixel(fraction: f64, size: f64) -> f64 {
    // The TypeScript this replaces used Math.round, which rounds .5 up; on
    // non-negative values f64::round gives the same result.
    (fraction.clamp(0.0, 1.0) * size).round()
}

/// The area between the point where the drag started and the current point,
/// both given as fractions of the preview, in pixels of a `width` x `height` window.
pub fn window_selection(
    anchor: (f64, f64),
    point: (f64, f64),
    width: f64,
    height: f64,
) -> WindowSelection {
    let (ax, ay) = (
        window_pixel(anchor.0, width),
        window_pixel(anchor.1, height),
    );
    let (bx, by) = (window_pixel(point.0, width), window_pixel(point.1, height));
    WindowSelection {
        x: ax.min(bx),
        y: ay.min(by),
        width: (bx - ax).abs(),
        height: (by - ay).abs(),
    }
}

/// JavaScript's `Math.round` for the values used here: .5 rounds up.
#[inline]
fn js_round(x: f64) -> f64 {
    (x + 0.5).floor()
}

/// Luma (BT.601 weights) of each pixel of an RGBA sample, rounded to a byte.
/// Same as `compute_luma_grid_from_rgba` of the reader-core crate removed after v0.9.6.
pub fn luma_grid(rgba: &[u8], width: f64, height: f64) -> Vec<u8> {
    let total = (js_round(width) * js_round(height)).max(0.0) as usize;
    let mut out = vec![0u8; total];
    for (i, slot) in out.iter_mut().enumerate() {
        let i4 = i * 4;
        if i4 + 2 >= rgba.len() {
            break;
        }
        let y = 0.299 * rgba[i4] as f64 + 0.587 * rgba[i4 + 1] as f64 + 0.114 * rgba[i4 + 2] as f64;
        *slot = (js_round(y) as i32).clamp(0, 255) as u8;
    }
    out
}

/// Half the mean change of luma plus half the share of cells that changed by
/// 16 or more; 1 for grids that cannot be compared. Same as
/// `compute_frame_diff_score` of the reader-core crate removed after v0.9.6.
pub fn frame_difference(a: &[u8], b: &[u8]) -> f64 {
    if a.is_empty() || a.len() != b.len() {
        return 1.0;
    }
    let mut sum_delta = 0.0f64;
    let mut changed_cells = 0usize;
    for (&va, &vb) in a.iter().zip(b.iter()) {
        let delta = (va as i32 - vb as i32).abs();
        sum_delta += delta as f64;
        if delta >= 16 {
            changed_cells += 1;
        }
    }
    let mean_norm = sum_delta / (a.len() as f64 * 255.0);
    let changed_ratio = changed_cells as f64 / a.len() as f64;
    0.5 * mean_norm + 0.5 * changed_ratio
}

/// What the interface does after a frame was sampled.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct FrameStep {
    /// The area changed: drop the shown result and redraw the preview.
    pub moved: bool,
    /// Abort this job.
    pub cancel: Option<u32>,
    /// Send the current frame as this job.
    pub start: Option<u32>,
}

#[derive(Debug, Default)]
pub struct WindowFrames {
    baseline: Option<Vec<u8>>,
    changed_at: f64,
    /// Kept after a cancel until the job finishes: an obsolete task may still
    /// be releasing its worker when the next stable frame arrives.
    active: Option<u32>,
    submitted: bool,
    next_job: u32,
}

impl WindowFrames {
    pub fn new() -> Self {
        Self::default()
    }

    /// Forget the area's last frame and cancel work in progress.
    pub fn reset(&mut self) -> Option<u32> {
        self.baseline = None;
        self.submitted = false;
        self.active
    }

    fn job(&mut self) -> u32 {
        self.next_job = self.next_job.wrapping_add(1);
        self.active = Some(self.next_job);
        self.submitted = true;
        self.next_job
    }

    /// `grid` is the luma grid of the area in the current frame, `now` in milliseconds.
    pub fn sample(&mut self, grid: &[u8], now: f64) -> FrameStep {
        let moved = self
            .baseline
            .as_deref()
            .is_none_or(|before| frame_difference(before, grid) > CHANGE_THRESHOLD);
        let mut step = FrameStep {
            moved,
            ..FrameStep::default()
        };
        if moved {
            step.cancel = self.reset();
            self.baseline = Some(grid.to_vec());
            self.changed_at = now;
        }
        if self.active.is_none() && !self.submitted && now - self.changed_at >= STABLE_MS {
            step.start = Some(self.job());
        }
        step
    }

    /// Translate this frame now, replacing work in progress. It then counts as sent.
    pub fn force(&mut self, grid: &[u8], now: f64) -> FrameStep {
        let cancel = self.reset();
        self.baseline = Some(grid.to_vec());
        self.changed_at = now;
        FrameStep {
            moved: true,
            cancel,
            start: Some(self.job()),
        }
    }

    pub fn finish(&mut self, job: u32) {
        if self.active == Some(job) {
            self.active = None;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const STILL: [u8; 4] = [10, 10, 10, 10];
    const SCROLLED: [u8; 4] = [200, 200, 200, 200];

    #[test]
    fn luma_and_difference_match_the_old_reader_core() {
        assert_eq!(
            luma_grid(&[255, 0, 0, 255, 0, 255, 0, 255, 10, 20, 30, 0], 3.0, 1.0),
            [76, 150, 18]
        );
        assert_eq!(
            luma_grid(&[255, 255, 255, 255], 2.0, 1.0),
            [255, 0],
            "missing pixels stay black"
        );
        assert_eq!(frame_difference(&[0, 0], &[0, 0]), 0.0);
        assert_eq!(
            frame_difference(&[0, 0], &[255, 10]),
            0.5 * (265.0 / 510.0) + 0.25
        );
        assert_eq!(frame_difference(&[], &[]), 1.0);
        assert_eq!(frame_difference(&[0], &[0, 0]), 1.0);
    }

    #[test]
    fn selection_is_ordered_rounded_and_clamped() {
        let area = window_selection((0.75, 0.9), (0.2501, -0.3), 800.0, 600.0);
        assert_eq!(
            area,
            WindowSelection {
                x: 200.0,
                y: 0.0,
                width: 400.0,
                height: 540.0
            }
        );
        assert!(area.is_ready());
        assert!(!window_selection((0.1, 0.1), (0.13, 0.9), 1000.0, 1000.0).is_ready());
        assert_eq!(
            window_selection((0.5, 0.5), (1.4, 0.5), 3.0, 3.0).width,
            1.0
        );
    }

    #[test]
    fn stationary_area_is_translated_once_after_it_is_stable() {
        let mut frames = WindowFrames::new();
        assert_eq!(
            frames.sample(&STILL, 0.0),
            FrameStep {
                moved: true,
                ..FrameStep::default()
            }
        );
        assert_eq!(frames.sample(&STILL, 180.0).start, None);
        let step = frames.sample(&STILL, 240.0);
        assert!(!step.moved);
        let job = step.start.unwrap();
        frames.finish(job);
        assert_eq!(frames.sample(&STILL, 30_000.0), FrameStep::default());
    }

    #[test]
    fn scroll_cancels_old_work_and_waits_for_it_to_finish() {
        let mut frames = WindowFrames::new();
        frames.sample(&STILL, 0.0);
        let old = frames.sample(&STILL, 250.0).start.unwrap();
        let step = frames.sample(&SCROLLED, 300.0);
        assert_eq!(
            (step.moved, step.cancel, step.start),
            (true, Some(old), None)
        );
        assert_eq!(
            frames.sample(&SCROLLED, 900.0).start,
            None,
            "the cancelled job still runs"
        );
        frames.finish(old);
        let latest = frames.sample(&SCROLLED, 1000.0).start.unwrap();
        assert_ne!(latest, old);
        assert_eq!(frames.reset(), Some(latest));
        frames.finish(latest);
        assert!(frames.sample(&STILL, 4000.0).moved);
    }

    #[test]
    fn translate_this_page_replaces_running_work_once() {
        let mut frames = WindowFrames::new();
        frames.sample(&STILL, 0.0);
        let auto = frames.sample(&STILL, 300.0).start.unwrap();
        let step = frames.force(&STILL, 320.0);
        assert_eq!(step.cancel, Some(auto));
        let once = step.start.unwrap();
        frames.finish(auto);
        frames.finish(once);
        assert_eq!(frames.sample(&STILL, 1000.0), FrameStep::default());
        assert_eq!(frames.sample(&SCROLLED, 1100.0).start, None);
        assert!(frames.sample(&SCROLLED, 1400.0).start.is_some());
    }
}
