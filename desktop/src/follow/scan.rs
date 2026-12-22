//! Chapter capture has its own worker, never a live translation job. Only the
//! worker owns uncommitted pages; cancelling invalidates its session.
use super::*;
use lilyzono_pipeline::chapter_scan::{ChapterScan, ScanPage, ScanStatus};
use std::{
    fs::File,
    io::{BufWriter, Read, Seek, Write},
    sync::Weak,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetWindowThreadProcessId, IsWindowVisible, PostMessageW, WM_MOUSEWHEEL,
};

type Failure = (u16, String);

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(super) enum Mode {
    #[default]
    Fast,
    Quality,
    Auto,
    Manual,
    Paged,
}

impl Mode {
    pub(super) fn name(self) -> &'static str {
        match self {
            Self::Fast => "fast",
            Self::Quality => "quality",
            Self::Auto => "auto",
            Self::Manual => "manual",
            Self::Paged => "paged",
        }
    }

    pub(super) fn live(self) -> bool {
        matches!(self, Self::Fast | Self::Quality)
    }
}

#[derive(Clone, Copy)]
pub(super) struct Options {
    pub(super) mode: Mode,
    pub(super) split: bool,
    pub(super) rtl: bool,
    pub(super) limit: u32,
}

impl Default for Options {
    fn default() -> Self {
        Self {
            mode: Mode::Fast,
            split: false,
            rtl: false,
            limit: 300,
        }
    }
}

impl Options {
    pub(super) fn parse<'a>(get: impl Fn(&str) -> Option<&'a str>) -> Result<Self, Failure> {
        let flag = |name: &str| match get(name) {
            None | Some("0") => Ok(false),
            Some("1") => Ok(true),
            _ => refuse(400, format!("Invalid {name}")),
        };
        let mode = match get("mode").unwrap_or("fast") {
            "fast" => Mode::Fast,
            "quality" => Mode::Quality,
            "auto" => Mode::Auto,
            "manual" => Mode::Manual,
            "paged" => Mode::Paged,
            _ => return refuse(400, "Invalid mode"),
        };
        let limit = get("limit")
            .unwrap_or("300")
            .parse::<u32>()
            .ok()
            .filter(|n| (1..=300).contains(n))
            .ok_or((400, "Invalid limit".into()))?;
        Ok(Self {
            mode,
            split: flag("split")?,
            rtl: flag("rtl")?,
            limit,
        })
    }
}

/// Anonymous delete-on-close files. The client can only ask for a numeric
/// index, never a path. A reader holds just its own file across a release.
struct Page {
    png: Arc<Mutex<File>>,
    review: bool,
}

pub(super) struct Chapter {
    session: u32,
    pages: Vec<Page>,
    delivered: bool,
}

impl Chapter {
    fn new(session: u32) -> Self {
        Self {
            session,
            pages: Vec::new(),
            delivered: false,
        }
    }

    fn append(&mut self, pages: Vec<ScanPage>) -> Result<(), image::ImageError> {
        for page in pages {
            let mut writer = BufWriter::new(tempfile::tempfile()?);
            page.image.write_to(&mut writer, image::ImageFormat::Png)?;
            writer.flush()?;
            self.pages.push(Page {
                png: Arc::new(Mutex::new(writer.into_inner().map_err(|e| e.into_error())?)),
                review: page.review,
            });
        }
        Ok(())
    }

    pub(super) fn pending(&self) -> bool {
        !self.delivered
    }

    pub(super) fn take_notice(&mut self) -> Option<Value> {
        if self.delivered {
            return None;
        }
        self.delivered = true;
        let review: Vec<_> = self.pages.iter().map(|page| page.review).collect();
        Some(json!({"session": self.session, "review": review}))
    }
}

#[derive(Default, Clone, Copy, PartialEq)]
enum Phase {
    #[default]
    Running,
    Paused(&'static str),
    Finishing,
}

#[derive(Default)]
pub(super) struct Control {
    phase: Phase,
    // Even a pause/resume between samples invalidates a pending scroll.
    revision: u32,
}

impl Follower {
    pub(super) fn scan_page(&self, session: u32, index: usize) -> Reply {
        let file = {
            let state = self.lock();
            let Some(chapter) = state
                .chapter
                .as_ref()
                .filter(|c| c.session == session && c.delivered)
            else {
                return refuse(410, "Chapter unavailable");
            };
            let Some(page) = chapter.pages.get(index) else {
                return refuse(404, "No such page");
            };
            Arc::clone(&page.png)
        };
        let mut file = file.lock().unwrap_or_else(PoisonError::into_inner);
        let mut bytes = Vec::new();
        file.rewind()
            .and_then(|_| file.read_to_end(&mut bytes))
            .map_err(|_| (500, "Cannot read the captured page".into()))?;
        Ok((bytes, None))
    }

    pub(super) fn release_scan(&self, session: u32) -> Result<(), Failure> {
        let mut state = self.lock();
        if !state
            .chapter
            .as_ref()
            .is_some_and(|c| c.session == session && c.delivered)
        {
            return refuse(410, "Chapter unavailable");
        }
        state.chapter = None;
        Ok(())
    }

    fn pause_scan(&self, control: &mut Control, issue: &'static str) {
        control.phase = Phase::Paused(issue);
        self.mood(|m| {
            m.paused = true;
            m.name = "paused";
            m.issue = issue;
        });
    }

    pub(super) fn control_scan(&self, path: &str, expected: Option<u32>) -> Result<(), Failure> {
        let mut state = self.lock();
        let session = state.session;
        if expected.is_some_and(|s| s != session) {
            return refuse(410, "Scan ended");
        }
        let Some(control) = state.scan.as_mut() else {
            return refuse(410, "No active scan");
        };
        match path {
            "/scan-cancel" => {
                self.stop_locked(&mut state, "idle");
            }
            _ if control.phase == Phase::Finishing => return refuse(409, "Already finishing"),
            "/scan-pause" => {
                if control.phase == Phase::Running {
                    self.pause_scan(control, "");
                }
            }
            "/scan-resume" => {
                if matches!(control.phase, Phase::Paused("limit" | "closed")) {
                    return refuse(409, "Finish or discard the chapter");
                }
                control.phase = Phase::Running;
                control.revision = control.revision.wrapping_add(1);
                self.mood(|m| {
                    m.paused = false;
                    m.name = "scroll";
                    m.issue = "";
                });
            }
            "/scan-finish" => {
                control.phase = Phase::Finishing;
                // The companion may immediately go back to Studio, which calls
                // stop(). Acknowledge only after the final PNGs are committed.
                let (state, timeout) = self
                    .news
                    .wait_timeout_while(state, WAIT, |s| s.session == session && s.scan.is_some())
                    .unwrap_or_else(PoisonError::into_inner);
                if timeout.timed_out() {
                    return refuse(504, "Scan is still finishing");
                }
                if !state.chapter.as_ref().is_some_and(|c| c.session == session) {
                    return refuse(410, "No chapter was captured");
                }
            }
            _ => return refuse(404, "Unknown scan command"),
        }
        Ok(())
    }

    fn publish(&self, chapter: Chapter, failed: bool) {
        let mut state = self.lock();
        if state.session != chapter.session || state.scan.is_none() {
            return;
        }
        state.scan = None;
        let pages = chapter.pages.len();
        let ok = !failed && pages != 0;
        if ok {
            state.chapter = Some(chapter);
        }
        self.mood(|m| {
            m.name = if ok { "done" } else { "error" };
            m.scanning = false;
            m.paused = false;
            m.away = false;
            m.chosen = None;
            m.pages = if ok { pages } else { 0 };
            if !ok {
                m.issue = "error";
            }
        });
        self.news.notify_all();
    }
}

/// Every wheel message is followed by another stable sample, including
/// retries at the bottom. Never assume a wheel notch moved a fixed distance.
#[derive(Debug, PartialEq)]
enum Action {
    Finish,
    Wait,
    Wheel(i16),
    Pause(&'static str),
}

#[derive(Default)]
struct Progress {
    count: u32,
    duplicates: u8,
    retries: u8,
    step: i16,
}

impl Progress {
    fn advance(&mut self, status: ScanStatus, options: Options) -> Action {
        let auto = options.mode == Mode::Auto;
        match status {
            ScanStatus::Added => {
                self.count += 1;
                self.duplicates = 0;
                self.retries = 0;
                if self.count >= options.limit {
                    return Action::Pause("limit");
                }
            }
            ScanStatus::Duplicate if auto => {
                self.duplicates += 1;
                if self.duplicates >= 3 {
                    // No motion at all may mean the reader ignores wheel input.
                    // Only infer the end after a confirmed downward scroll.
                    if self.count > 1 && self.retries == 0 {
                        return Action::Finish;
                    }
                    return Action::Pause("stalled");
                }
            }
            ScanStatus::Duplicate => return Action::Wait,
            ScanStatus::Gap => {
                if !auto || self.retries >= 2 || self.step <= 30 {
                    return Action::Pause("gap");
                }
                self.retries += 1;
                self.step /= 2;
                return Action::Wheel(self.step);
            }
        }
        if auto {
            if self.step == 0 {
                self.step = 240;
            }
            Action::Wheel(-self.step)
        } else {
            Action::Wait
        }
    }
}

/// Use the visible child under the selection's center, not the foreground
/// window, current mouse position, or a global input queue. Wheel coordinates
/// are signed screen pixels (including monitors left of the primary one).
fn target(id: u32, pid: u32, point: POINT, delta: Option<i16>) -> bool {
    let (Ok(x), Ok(y)) = (i16::try_from(point.x), i16::try_from(point.y)) else {
        return false;
    };
    let mut owner = 0;
    // SAFETY: the only output pointer points to a local u32. Handles returned
    // by Windows are checked against the selected top-level window and PID;
    // the asynchronous message contains only plain integer values.
    unsafe {
        let child = WindowFromPoint(point);
        let root = GetAncestor(child, GA_ROOT);
        if child.is_null()
            || root.is_null()
            || root as usize as u32 != id
            || GetWindowThreadProcessId(root, &mut owner) == 0
            || owner != pid
            || IsWindowVisible(root) == 0
        {
            return false;
        }
        let Some(delta) = delta else {
            return true;
        };
        let coords = (x as u16 as u32) | ((y as u16 as u32) << 16);
        PostMessageW(
            child,
            WM_MOUSEWHEEL,
            (delta as u16 as usize) << 16,
            coords as isize,
        ) != 0
    }
}

struct Selection {
    window: Window,
    chosen: Chosen,
    pid: u32,
    size: (u32, u32),
}

impl Selection {
    fn position(&self) -> Result<(POINT, u32, u32, u32, u32), &'static str> {
        let w = &self.window;
        if w.pid().ok() != Some(self.pid) {
            return Err("closed");
        }
        if w.is_minimized().unwrap_or(true) {
            return Err("away");
        }
        let size = (
            w.width().map_err(|_| "closed")?,
            w.height().map_err(|_| "closed")?,
        );
        if size != self.size {
            return Err("size");
        }
        let area = window_selection(
            self.chosen.from,
            self.chosen.to,
            size.0.into(),
            size.1.into(),
        );
        if !area.is_ready() {
            return Err("size");
        }
        let (x, y) = (area.x as u32, area.y as u32);
        let (width, height) = (area.width as u32, area.height as u32);
        let left = w.x().map_err(|_| "closed")? + x as i32;
        let top = w.y().map_err(|_| "closed")? + y as i32;
        let center = POINT {
            x: left + (width / 2) as i32,
            y: top + (height / 2) as i32,
        };
        if !target(self.chosen.id, self.pid, center, None)
            || !in_view(self.chosen.id, 0, left, top, width, height)
        {
            return Err("away");
        }
        Ok((center, x, y, width, height))
    }

    fn sample(
        &self,
        stable: &mut WindowFrames,
        clock: Instant,
    ) -> Result<Option<RgbaImage>, &'static str> {
        let (_, x, y, w, h) = self.position()?;
        let page = self.window.capture_image().map_err(|_| "error")?;
        if page.dimensions() != self.size {
            return Err("size");
        }
        let part = page.view(x, y, w, h);
        let small = imageops::thumbnail(&*part, GRID, GRID);
        let grid = luma_grid(&small, GRID.into(), GRID.into());
        let step = stable.sample(&grid, clock.elapsed().as_secs_f64() * 1000.0);
        if let Some(job) = step.start {
            stable.finish(job);
            self.position()?;
            Ok(Some(part.to_image()))
        } else {
            Ok(None)
        }
    }
}

pub(super) fn watch(
    follower: Weak<Follower>,
    session: u32,
    window: Window,
    pid: u32,
    chosen: Chosen,
    options: Options,
) {
    let size = (window.width().unwrap_or(0), window.height().unwrap_or(0));
    let selection = Selection {
        window,
        chosen,
        pid,
        size,
    };
    let mut pipeline = ChapterScan::new(options.mode == Mode::Paged, options.split, options.rtl);
    let mut chapter = Chapter::new(session);
    let mut progress = Progress::default();
    let mut stable = WindowFrames::new();
    let mut revision = 0;
    let mut failures = 0;
    let clock = Instant::now();
    let mut settling = clock;
    loop {
        thread::sleep(PERIOD);
        let Some(this) = follower.upgrade() else {
            return;
        };
        {
            let state = this.lock();
            let Some(control) = state.scan.as_ref().filter(|_| state.session == session) else {
                return;
            };
            match control.phase {
                Phase::Finishing => {
                    drop(state);
                    let failed = chapter.append(pipeline.finish()).is_err();
                    this.publish(chapter, failed);
                    return;
                }
                Phase::Paused(_) => continue,
                Phase::Running => {}
            }
            if revision != control.revision {
                revision = control.revision;
                stable.reset();
                settling = Instant::now();
                progress.duplicates = 0;
                progress.retries = 0;
                progress.step = 0;
                failures = 0;
            }
        }
        let sample = selection.sample(&mut stable, clock);
        let mut state = this.lock();
        if state.session != session {
            return;
        }
        let Some(control) = state.scan.as_mut() else {
            return;
        };
        if control.phase != Phase::Running || control.revision != revision {
            continue;
        }
        this.mood(|m| m.away = matches!(sample, Err("away")));
        let frame = match sample {
            Err(reason) => {
                stable.reset();
                settling = Instant::now();
                if reason == "away" {
                    continue;
                }
                failures += 1;
                if reason != "error" || failures >= RETRIES {
                    this.pause_scan(control, reason);
                }
                continue;
            }
            Ok(None) => {
                failures = 0;
                if options.mode == Mode::Auto && settling.elapsed() >= Duration::from_secs(6) {
                    this.pause_scan(control, "stalled");
                }
                continue;
            }
            Ok(Some(frame)) => frame,
        };
        failures = 0;
        // No lock over image processing or disk I/O. If paused mid-write,
        // keep the already accepted frame but suppress its wheel message.
        drop(state);
        let Ok((status, pages)) = pipeline.push(frame) else {
            this.publish(chapter, true);
            return;
        };
        if chapter.append(pages).is_err() {
            this.publish(chapter, true);
            return;
        }
        let action = progress.advance(status, options);
        let mut state = this.lock();
        if state.session != session {
            return;
        }
        let Some(control) = state.scan.as_mut() else {
            return;
        };
        this.mood(|m| {
            m.count = progress.count;
            m.pages = chapter.pages.len();
        });
        if control.phase == Phase::Finishing {
            continue;
        }
        if progress.count >= options.limit {
            this.pause_scan(control, "limit");
            continue;
        }
        if control.phase != Phase::Running || control.revision != revision {
            continue;
        }
        match action {
            Action::Finish => control.phase = Phase::Finishing,
            Action::Wait => {}
            Action::Pause(issue) => this.pause_scan(control, issue),
            Action::Wheel(delta) => {
                stable.reset();
                settling = Instant::now();
                match selection.position() {
                    Ok((point, ..)) => {
                        if !target(selection.chosen.id, pid, point, Some(delta)) {
                            this.pause_scan(control, "stalled");
                        }
                    }
                    Err("away") => this.mood(|m| m.away = true),
                    Err(reason) => this.pause_scan(control, reason),
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ScanStatus::{Added, Duplicate, Gap};

    #[test]
    fn automatic_scan_hands_off_every_row_once_after_a_short_last_scroll() {
        // Simulate only the reader's viewport. Use the actual scroll decisions,
        // cut and stitch pipeline, temporary files, and Studio handoff protocol.
        let document = RgbaImage::from_fn(320, 1800, |x, y| {
            image::Rgba([
                (y * 41 % 251) as u8,
                (y * 53 % 247) as u8,
                (x ^ y) as u8,
                255,
            ])
        });
        let options = Options {
            mode: Mode::Auto,
            limit: 15,
            ..Options::default()
        };
        let follower = Follower::new(|_| {});
        let session = follower.stop("idle");
        follower.lock().scan = Some(Control::default());
        let mut chapter = Chapter::new(session);
        let mut scan = ChapterScan::new(false, false, false);
        let mut progress = Progress::default();
        let mut top = 0i32;
        for step in 0..20 {
            let frame = document.view(0, top as u32, 320, 420).to_image();
            let (status, pages) = scan.push(frame).unwrap();
            chapter.append(pages).unwrap();
            match progress.advance(status, options) {
                Action::Wheel(delta) => top = (top - i32::from(delta)).clamp(0, 1380),
                Action::Finish => break,
                other => panic!("unexpected action {other:?} at {top}"),
            }
            assert!(step < 19, "did not detect the end of the chapter");
        }
        assert_eq!(progress.count, 7);
        chapter.append(scan.finish()).unwrap();
        follower.publish(chapter, false);
        let step = follower.next(session);
        assert!(step["start"].is_null());
        let pages = step["chapter"]["review"].as_array().unwrap().len();
        assert!(pages > 1);
        let mut row = 0;
        for index in 0..pages {
            let png = follower.scan_page(session, index).unwrap().0;
            let page = image::load_from_memory(&png).unwrap().to_rgba8();
            let expected = document.view(0, row, 320, page.height()).to_image();
            assert!(page == expected, "mismatched pixels starting at row {row}");
            row += page.height();
        }
        assert_eq!(row, document.height());
        follower.release_scan(session).unwrap();
        assert!(follower.scan_page(session, 0).is_err());
    }

    #[test]
    fn bounded_recovery_never_counts_retries_or_duplicates() {
        let opts = Options {
            mode: Mode::Auto,
            limit: 2,
            ..Options::default()
        };
        let mut p = Progress::default();
        assert_eq!(p.advance(Added, opts), Action::Wheel(-240));
        assert_eq!(p.advance(Gap, opts), Action::Wheel(120));
        assert_eq!(p.advance(Duplicate, opts), Action::Wheel(-120));
        assert_eq!(p.advance(Gap, opts), Action::Wheel(60));
        assert_eq!(p.advance(Gap, opts), Action::Pause("gap"));
        assert_eq!(p.count, 1);
        assert_eq!(p.advance(Added, opts), Action::Pause("limit"));
    }

    #[test]
    fn no_automatic_input_for_manual_modes_or_after_three_repeats() {
        for mode in [Mode::Manual, Mode::Paged, Mode::Auto] {
            let opts = Options {
                mode,
                ..Options::default()
            };
            let mut p = Progress::default();
            if mode.live() {
                panic!("scan mode expected");
            }
            let first = p.advance(Added, opts);
            if mode == Mode::Auto {
                p.advance(Duplicate, opts);
                p.advance(Duplicate, opts);
                assert_eq!(p.advance(Duplicate, opts), Action::Pause("stalled"));
                p.advance(Added, opts);
                p.advance(Duplicate, opts);
                p.advance(Duplicate, opts);
                assert_eq!(p.advance(Duplicate, opts), Action::Finish);
            } else {
                assert_eq!(first, Action::Wait);
                assert_eq!(p.advance(Duplicate, opts), Action::Wait);
                assert_eq!(p.advance(Gap, opts), Action::Pause("gap"));
            }
        }
    }

    #[test]
    fn scan_options_are_validated_before_opening_a_window() {
        assert_eq!(Options::parse(|_| None).unwrap().mode.name(), "fast");
        for (name, value) in [
            ("mode", "other"),
            ("limit", "0"),
            ("limit", "301"),
            ("limit", "1.5"),
            ("rtl", "on"),
            ("split", "2"),
        ] {
            let result = Options::parse(|key| (key == name).then_some(value));
            assert!(matches!(result, Err((400, _))));
        }
    }

    #[test]
    fn chapter_survives_return_to_studio_but_not_release() {
        let f = Follower::new(|_| {});
        let session = f.stop("idle");
        f.lock().scan = Some(Control::default());
        let mut chapter = Chapter::new(session);
        let page = |review| ScanPage {
            image: RgbaImage::new(2, 3),
            review,
        };
        chapter.append(vec![page(true), page(false)]).unwrap();
        let file = Arc::downgrade(&chapter.pages[0].png);
        f.publish(chapter, false);
        assert!(f.scan_page(session, 0).is_err());
        let current = f.stop("idle");
        let step = f.next(current);
        assert_eq!(
            step["chapter"],
            json!({ "session": session, "review": [true, false] })
        );
        assert!(step["start"].is_null());
        assert!(f.next(session).get("chapter").is_none());
        assert!(f.release_scan(current).is_err());
        assert!(f.scan_page(current, 0).is_err());
        assert!(f.scan_page(session, 2).is_err());
        for _ in 0..2 {
            let bytes = f.scan_page(session, 0).unwrap().0;
            assert_eq!(
                image::load_from_memory(&bytes).unwrap().dimensions(),
                (2, 3)
            );
        }
        f.release_scan(session).unwrap();
        assert!(file.upgrade().is_none());
        assert!(f.scan_page(session, 0).is_err());
    }

    #[test]
    fn cancel_invalidates_the_worker_and_late_commands() {
        let f = Follower::new(|_| {});
        let session = f.stop("idle");
        f.lock().scan = Some(Control::default());
        f.control_scan("/scan-pause", Some(session)).unwrap();
        assert!(f.mood.lock().unwrap().paused);
        f.control_scan("/scan-resume", Some(session)).unwrap();
        assert!(!f.mood.lock().unwrap().paused);
        assert!(f.control_scan("/scan-cancel", Some(session + 1)).is_err());
        f.control_scan("/scan-cancel", Some(session)).unwrap();
        f.publish(Chapter::new(session), false);
        assert!(f.control_scan("/scan-finish", Some(session)).is_err());
        assert_eq!(f.mood.lock().unwrap().name, "idle");
    }
}
