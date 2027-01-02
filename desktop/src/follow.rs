//! Companion: watches another window of this computer and lays the
//! translation over it.
//!
//! The app takes the pictures itself, so no browser sharing dialog is
//! involved. The companion's page (companion.rs) lists the windows and starts,
//! pauses and ends following one; Studio calls the companion and waits for
//! frames to translate. Both ask at https://lilyzono-windows.localhost.
//! Waiting on a request also works while Studio is behind the window being
//! read, where WebView2 slows the page's timers down to one a second.
//!
//! Live pictures stay in memory. Chapter scans spool PNGs to temporary
//! files until Studio imports or discards them.

mod camera;
mod reader;
mod scan;
use camera::Camera;
use scan::{Mode, Options};

use crate::overlay::{Change, Place};
use image::{GenericImageView, RgbaImage, imageops};
use lilyzono_engine::{ALLOWED_ORIGINS, ahead::Picture};
use lilyzono_pipeline::window_frames::{
    CHANGE_THRESHOLD, WindowFrames, changes, frame_difference, live, luma_grid, window_selection,
};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    sync::{
        Arc, Condvar, Mutex, MutexGuard, PoisonError,
        atomic::{AtomicU32, Ordering},
    },
    thread,
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Foundation::POINT,
    System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS},
    UI::WindowsAndMessaging::{GA_ROOT, GetAncestor, SetForegroundWindow, WindowFromPoint},
};
use wry::{RequestAsyncResponder, http};
use xcap::Window;

pub const SCHEME: &str = "lilyzono-windows";
/// Where the companion's page is, and so the origin of its requests.
pub const ORIGIN: &str = "https://lilyzono-windows.localhost";

/// Pause between two pictures of the followed window.
const PERIOD: Duration = Duration::from_millis(100);
/// The same while the area has changed and is about to be read.
const SETTLING: Duration = Duration::from_millis(30);
/// The least time between two looks at a window that tells of each change.
const GLANCE: Duration = Duration::from_millis(16);
/// Looks in a row after which the two ways to take a picture count as different.
const DOUBTS: u32 = 50;
/// How long a request for the next step stays open without one.
const WAIT: Duration = Duration::from_secs(20);
/// Failures in a row before the window counts as gone.
const RETRIES: u32 = 20;
/// Side of the luma grid that frames are compared on.
const GRID: u32 = 96;

/// What Studio has not been told yet.
#[derive(Debug, Default, PartialEq)]
struct Step {
    moved: bool,
    cancel: Option<u32>,
    start: Option<u32>,
}

#[derive(Default)]
struct State {
    /// Counts windows followed so far; a thread or request of an older one ends.
    session: u32,
    mode: Mode,
    language: Option<&'static str>,
    scan: Option<scan::Control>,
    // Returning to Studio stops following but must not lose the handoff.
    chapter: Option<scan::Chapter>,
    frames: WindowFrames,
    step: Step,
    /// The frame sent for translation, until the area moves.
    frame: Option<(u32, Arc<Picture>)>,
    /// The engine was told of a picture since the area moved.
    expected: bool,
    /// The area was seen to stand still since it moved.
    still: bool,
    /// The frame being translated.
    working: Option<u32>,
    /// The last frame that was translated or carried along, and what was shown over it.
    shown: Option<(Arc<Picture>, Arc<RgbaImage>)>,
}

/// What the companion shows.
#[derive(Clone, Debug, Default, PartialEq)]
struct Mood {
    name: &'static str,
    /// Progress or the reason of an error, in Studio's language.
    note: String,
    /// The window is covered or minimized.
    away: bool,
    following: bool,
    original: bool,
    mode: Mode,
    count: u32,
    pages: usize,
    scanning: bool,
    paused: bool,
    issue: &'static str,
    stats: String,
    /// The window chosen last, followed or not.
    chosen: Option<Chosen>,
}

#[derive(Clone, Debug, PartialEq)]
struct Chosen {
    id: u32,
    title: String,
    from: (f64, f64),
    to: (f64, f64),
    /// Of the comic, when it is known. Otherwise the one set in Studio counts.
    language: Option<&'static str>,
}

impl Mood {
    fn json(&self) -> Value {
        json!({
            "name": self.name, "note": self.note, "away": self.away,
            "following": self.following, "original": self.original,
            "mode": self.mode.name(), "count": self.count, "pages": self.pages,
            "scanning": self.scanning, "paused": self.paused, "issue": self.issue,
            "stats": self.stats,
            "window": self.chosen.as_ref().map(|c| json!({ "id": c.id, "title": c.title })),
        })
    }
}

/// For the app's window thread.
#[derive(Debug)]
pub enum News {
    Overlay(Change),
    /// The area has changed or stopped moving; this will probably be read.
    Expect(Arc<Picture>),
    /// Studio gets this to read, and will ask the engine about it by this name.
    Hold(String, Arc<Picture>),
    /// Studio calls the companion; `true` for Vietnamese.
    Call(bool),
    Mood(Value),
}

impl State {
    /// Takes the next picture of the area. True when what was shown is outdated.
    fn sample(&mut self, area: impl FnOnce() -> Arc<Picture>, grid: &[u8], now: f64) -> bool {
        let step = self.frames.sample(grid, now);
        if step.moved {
            self.frame = None;
            self.expected = false;
            self.still = false;
            self.working = None;
            self.step.moved = true;
            match self.step.start.take() {
                // Studio never heard of this job, so it cannot finish it.
                Some(unheard) => self.frames.finish(unheard),
                None => self.step.cancel = step.cancel.or(self.step.cancel),
            }
        }
        if let Some(job) = step.start {
            self.step.start = Some(job);
            self.working = Some(job);
            self.frame = Some((job, area()));
        }
        step.moved
    }

    /// Ends a job. Returns the picture to show, the frame with these changes, unless the area
    /// moved meanwhile.
    fn finish(&mut self, job: u32, changes: &[u8]) -> Option<Arc<RgbaImage>> {
        self.frames.finish(job);
        let (_, frame) = self.frame.as_ref().filter(|(sent, _)| *sent == job)?;
        let frame = Arc::clone(frame);
        let (width, height) = (frame.width, frame.height);
        if changes.is_empty() {
            return None;
        }
        let mut pixels = frame.rgba.clone();
        if !changes::apply(&mut pixels, width, height, changes) {
            return None;
        }
        let image = RgbaImage::from_raw(width as u32, height as u32, pixels).map(Arc::new)?;
        self.shown = Some((frame, Arc::clone(&image)));
        Some(image)
    }
}

/// What was shown over the page, where it is after the page was scrolled. The reader has it back
/// at once, before the lines that came into view are read.
fn carried(frame: &Picture, shown: &RgbaImage, now: &Picture) -> Option<RgbaImage> {
    let (w, h) = (now.width, now.height);
    if (frame.width, frame.height) != (w, h) {
        return None;
    }
    let shift = live::displacement(&frame.rgba, &now.rgba, w, h)?;
    let pixels = live::carry(&frame.rgba, shown.as_raw(), &now.rgba, w, h, shift)?;
    RgbaImage::from_raw(w as u32, h as u32, pixels)
}

/// Luma of a picture, or a part of it, on the grid that frames are compared on.
fn grid_of<I: GenericImageView<Pixel = image::Rgba<u8>>>(part: &I) -> Vec<u8> {
    let small = imageops::thumbnail(part, GRID, GRID);
    luma_grid(&small, f64::from(GRID), f64::from(GRID))
}

/// Looks at the followed window.
struct Eye<'a> {
    window: &'a Window,
    /// Tells when the window has changed. None where Windows cannot do so without a yellow frame.
    camera: Option<Camera>,
    /// The camera once showed the same as a picture that was asked for. It may not where
    /// the screen has other colours, as with HDR.
    trusted: bool,
    doubts: u32,
    /// The newest picture of the camera before it is trusted.
    seen: Option<RgbaImage>,
    page: RgbaImage,
    looked: Instant,
}

impl<'a> Eye<'a> {
    fn new(window: &'a Window, id: u32) -> Self {
        Self {
            window,
            camera: Camera::open(id).ok(),
            trusted: false,
            doubts: 0,
            seen: None,
            page: RgbaImage::default(),
            looked: Instant::now(),
        }
    }

    /// Waits until it is time to look again, at most a [`PERIOD`].
    fn rest(&self, settling: bool) {
        match &self.camera {
            _ if settling => thread::sleep(SETTLING),
            Some(camera) if self.trusted => {
                camera.wait(PERIOD);
                thread::sleep(GLANCE.saturating_sub(self.looked.elapsed()));
            }
            _ => thread::sleep(PERIOD),
        }
    }

    /// Takes the picture that `page` holds then. None when that failed, or else whether it may be
    /// another one than before.
    fn look(&mut self) -> Option<bool> {
        self.looked = Instant::now();
        // A camera keeps quiet about a window that was closed.
        self.window.width().ok()?;
        let latest = self.camera.as_mut().map(Camera::picture);
        match latest {
            Some(Ok(None)) if self.trusted => return Some(false),
            Some(Ok(Some(page))) if self.trusted => {
                self.page = page;
                return Some(true);
            }
            Some(Ok(page)) => self.seen = page.or(self.seen.take()),
            Some(Err(_)) => self.distrust(),
            None => {}
        }
        self.page = self.window.capture_image().ok()?;
        if self.camera.is_some() {
            let same = self.seen.as_ref().is_some_and(|seen| {
                seen.dimensions() == self.page.dimensions()
                    && frame_difference(&grid_of(seen), &grid_of(&self.page)) <= CHANGE_THRESHOLD
            });
            if let Some(seen) = self.seen.take_if(|_| same) {
                self.page = seen;
                self.trusted = true;
            } else {
                self.doubts += 1;
                if self.doubts >= DOUBTS {
                    self.distrust();
                }
            }
        }
        Some(true)
    }

    fn distrust(&mut self) {
        self.camera = None;
        self.seen = None;
        self.trusted = false;
    }
}

type Tell = Box<dyn Fn(News) + Send + Sync>;

pub struct Follower {
    state: Mutex<State>,
    news: Condvar,
    mood: Mutex<Mood>,
    /// The companion's window handle.
    companion: AtomicU32,
    tell: Tell,
}

type Reply = Result<(Vec<u8>, Option<(u32, u32)>), (u16, String)>;

fn refuse<T>(status: u16, message: impl ToString) -> Result<T, (u16, String)> {
    Err((status, message.to_string()))
}

/// A short line for the companion.
fn note(body: Vec<u8>) -> String {
    String::from_utf8_lossy(&body).chars().take(400).collect()
}

fn stats(summary: &str) -> String {
    summary
        .chars()
        .filter(|c| c.is_alphanumeric() || " .,:;+-/%()·×–|".contains(*c))
        .take(160)
        .collect()
}

fn picture(image: RgbaImage) -> Reply {
    let size = image.dimensions();
    Ok((image.into_raw(), Some(size)))
}

/// How long the graphics card is kept ready for the next page after one has come: about as long
/// as two pages are read. On battery it may rest at once.
pub fn awake() -> Duration {
    let mut power = SYSTEM_POWER_STATUS::default();
    // SAFETY: Windows fills the structure it is given.
    let known = unsafe { GetSystemPowerStatus(&mut power) } != 0;
    if known && power.ACLineStatus == 1 {
        Duration::from_secs(30)
    } else {
        Duration::ZERO
    }
}

/// What the engine takes.
fn held(image: RgbaImage) -> Arc<Picture> {
    let (width, height) = image.dimensions();
    Arc::new(Picture {
        width: width as usize,
        height: height as usize,
        rgba: image.into_raw(),
    })
}

fn window(id: u32) -> Result<Window, (u16, String)> {
    let all = Window::all().map_err(|e| (500, e.to_string()))?;
    all.into_iter()
        .find(|w| w.id().is_ok_and(|other| other == id))
        .map_or_else(|| refuse(410, "The window is closed"), Ok)
}

/// Other programs' windows that have a title and are not minimized, front first.
fn windows() -> Result<Value, (u16, String)> {
    let own = std::process::id();
    let all = Window::all().map_err(|e| (500, e.to_string()))?;
    Ok(all
        .iter()
        .filter(|w| w.pid().is_ok_and(|pid| pid != own) && !w.is_minimized().unwrap_or(true))
        .filter(|w| w.width().unwrap_or(0) >= 200 && w.height().unwrap_or(0) >= 200)
        .filter_map(|w| {
            let title = w.title().ok().filter(|t| !t.trim().is_empty())?;
            Some(json!({ "id": w.id().ok()?, "title": title, "app": w.app_name().unwrap_or_default() }))
        })
        .collect())
}

/// Whether the reader sees this part of the window: at least three of five
/// points belong to it and not to a window in front. The overlay itself lets
/// the pointer through and is not counted, and neither is the companion.
fn in_view(id: u32, companion: u32, x: i32, y: i32, width: u32, height: u32) -> bool {
    let at = |fx: f64, fy: f64| POINT {
        x: x + (f64::from(width) * fx) as i32,
        y: y + (f64::from(height) * fy) as i32,
    };
    [(0.5, 0.5), (0.2, 0.2), (0.8, 0.2), (0.2, 0.8), (0.8, 0.8)]
        .into_iter()
        // SAFETY: both calls take plain values and accept any point or handle.
        .filter(|&(fx, fy)| unsafe {
            let root = GetAncestor(WindowFromPoint(at(fx, fy)), GA_ROOT) as usize as u32;
            root == id || (root == companion && root != 0)
        })
        .count()
        >= 3
}

/// The corners of the page in a picture of a browser window, as fractions.
fn page_in(window: &Window, id: u32, width: u32, height: u32) -> Option<((f64, f64), (f64, f64))> {
    let page = reader::page_of(id)?;
    let (left, top) = (window.x().ok()?, window.y().ok()?);
    let part = |at: i32, start: i32, size: u32| {
        (f64::from(at - start) / f64::from(size.max(1))).clamp(0.0, 1.0)
    };
    let from = (part(page.left, left, width), part(page.top, top, height));
    let to = (
        part(page.right, left, width),
        part(page.bottom, top, height),
    );
    window_selection(from, to, f64::from(width), f64::from(height))
        .is_ready()
        .then_some((from, to))
}

impl Follower {
    pub fn new(tell: impl Fn(News) + Send + Sync + 'static) -> Arc<Self> {
        Arc::new(Self {
            state: Mutex::default(),
            news: Condvar::new(),
            mood: Mutex::default(),
            companion: AtomicU32::new(0),
            tell: Box::new(tell),
        })
    }

    pub fn set_companion(&self, window: u32) {
        self.companion.store(window, Ordering::Relaxed);
    }

    fn show(&self, change: Change) {
        (self.tell)(News::Overlay(change));
    }

    /// Changes what the companion shows and tells it once, if it did change.
    fn mood(&self, change: impl FnOnce(&mut Mood)) {
        let mut mood = self.mood.lock().unwrap_or_else(PoisonError::into_inner);
        let before = mood.clone();
        change(&mut mood);
        if *mood != before {
            (self.tell)(News::Mood(mood.json()));
        }
    }

    fn feel(&self, name: &'static str, note: String) {
        self.mood(|mood| {
            mood.name = name;
            mood.note = note;
        });
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Ends following, which `name` tells the companion.
    pub fn stop(&self, name: &'static str) -> u32 {
        self.stop_locked(&mut self.lock(), name)
    }

    fn stop_locked(&self, state: &mut State, name: &'static str) -> u32 {
        let session = self.renew(state);
        self.mood(|mood| {
            *mood = Mood {
                name,
                paused: name == "paused",
                chosen: if mood.mode.live() && name != "closed" {
                    mood.chosen.take()
                } else {
                    None
                },
                mode: mood.mode,
                ..Mood::default()
            };
        });
        session
    }

    fn renew(&self, state: &mut State) -> u32 {
        let session = state.session.wrapping_add(1);
        *state = State {
            session,
            chapter: state.chapter.take(),
            ..State::default()
        };
        self.show(Change::Hide);
        self.show(Change::Original(false));
        self.news.notify_all();
        session
    }

    /// Follows the area between two corners given as fractions of the window,
    /// so that it survives a resize.
    fn follow(self: &Arc<Self>, chosen: Chosen, options: Options) -> Result<(), (u16, String)> {
        let Chosen { id, from, to, .. } = chosen;
        let window = window(id)?;
        let size = |side: xcap::XCapResult<u32>| side.map_or(0.0, f64::from);
        if !window_selection(from, to, size(window.width()), size(window.height())).is_ready() {
            return refuse(400, "The area is too small");
        }
        let pid = window
            .pid()
            .map_err(|_| (410, "The window is closed".into()))?;
        if pid == std::process::id() || pid == 0 || window.is_minimized().unwrap_or(true) {
            return refuse(400, "Choose a visible window of another program");
        }
        let mut state = self.lock();
        if state.scan.is_some() || state.chapter.is_some() {
            return refuse(409, "Finish or discard the current chapter first");
        }
        let session = self.renew(&mut state);
        state.mode = options.mode;
        state.language = chosen.language;
        self.mood(|mood| {
            *mood = Mood {
                name: "scroll",
                following: options.mode.live(),
                scanning: !options.mode.live(),
                mode: options.mode,
                chosen: Some(Chosen {
                    title: window.title().unwrap_or_default(),
                    ..chosen
                }),
                ..Mood::default()
            }
        });
        // The companion was just clicked, so the app may pass the focus on.
        // SAFETY: a call on a plain value; an invalid handle is refused.
        unsafe { SetForegroundWindow(id as usize as _) };
        if options.mode.live() {
            let this = Arc::clone(self);
            thread::spawn(move || this.watch(session, &window, id, from, to));
        } else {
            state.scan = Some(scan::Control::default());
            let this = Arc::downgrade(self);
            thread::spawn(move || scan::watch(this, session, window, pid, chosen, options));
        }
        Ok(())
    }

    fn watch(&self, session: u32, window: &Window, id: u32, from: (f64, f64), to: (f64, f64)) {
        let clock = Instant::now();
        let mut failures = 0;
        let mut eye = Eye::new(window, id);
        // Where the area was in the last picture, and how it looked.
        let mut last = ((0, 0, 0, 0), Vec::new());
        while failures < RETRIES {
            let settling = failures == 0 && self.lock().frames.settling();
            if failures == 0 {
                eye.rest(settling);
            } else {
                thread::sleep(PERIOD);
            }
            if self.lock().session != session {
                return;
            }
            if window.is_minimized().unwrap_or(false) {
                let state = self.lock();
                if state.session != session {
                    return;
                }
                self.show(Change::Place(None));
                self.mood(|mood| mood.away = true);
                continue;
            }
            let Some(news) = eye.look() else {
                failures += 1;
                continue;
            };
            failures = 0;
            let page = &eye.page;
            let (width, height) = page.dimensions();
            // Of a whole browser window only the page: its tabs and address are
            // no comic. Looked up each time, as a bar may appear or go.
            let whole = (from, to) == ((0.0, 0.0), (1.0, 1.0));
            let (from, to) = whole
                .then(|| page_in(window, id, width, height))
                .flatten()
                .unwrap_or((from, to));
            let area = window_selection(from, to, f64::from(width), f64::from(height));
            let (x, y) = (area.x as u32, area.y as u32);
            let (w, h) = (area.width as u32, area.height as u32);
            if !area.is_ready() {
                self.show(Change::Place(None));
                continue;
            }
            let part = page.view(x, y, w, h);
            if news || last.0 != (x, y, w, h) {
                last = ((x, y, w, h), grid_of(&*part));
            }
            let left = window.x().unwrap_or(0) + x as i32;
            let top = window.y().unwrap_or(0) + y as i32;
            let companion = self.companion.load(Ordering::Relaxed);
            let seen = in_view(id, companion, left, top, w, h);

            let mut state = self.lock();
            if state.session != session {
                return;
            }
            let now = clock.elapsed().as_secs_f64() * 1000.0;
            // A page that is turned looks at once as it will stay. While it goes on moving, there is
            // no use in reading it before it rests.
            let rested = !state.frames.settling();
            let moved = state.sample(|| held(part.to_image()), &last.1, now);
            if moved {
                self.show(Change::Hide);
                self.feel("scroll", String::new());
            }
            let expect = state.frames.settling() && !state.expected && (rested || !moved);
            let stopped = !moved && !std::mem::replace(&mut state.still, true);
            let now = (expect || stopped).then(|| held(part.to_image()));
            if let Some(now) = now.as_ref().filter(|_| expect) {
                state.expected = !moved;
                (self.tell)(News::Expect(Arc::clone(now)));
            }
            if let Some(now) = now.filter(|_| stopped)
                && let Some((frame, shown)) = &state.shown
                && let Some(image) = carried(frame, shown, &now).map(Arc::new)
            {
                self.show(Change::Show(Arc::clone(&image)));
                state.shown = Some((now, image));
            }
            if let (Some(job), Some((_, frame))) = (state.step.start, &state.frame) {
                (self.tell)(News::Hold(format!("{session}-{job}"), Arc::clone(frame)));
            }
            self.show(Change::Place(seen.then_some(Place { left, top })));
            self.mood(|mood| mood.away = !seen);
            if state.step != Step::default() {
                self.news.notify_all();
            }
        }
        let mut state = self.lock();
        if state.session == session {
            self.stop_locked(&mut state, "closed");
        }
    }

    /// The next step and the session it belongs to, or an empty step after a
    /// while. Returns at once when following started or ended meanwhile.
    fn next(&self, session: u32) -> Value {
        let (mut state, _) = self
            .news
            .wait_timeout_while(self.lock(), WAIT, |s| {
                s.session == session
                    && s.step == Step::default()
                    && !s.chapter.as_ref().is_some_and(scan::Chapter::pending)
            })
            .unwrap_or_else(PoisonError::into_inner);
        let step = std::mem::take(&mut state.step);
        let mut result = json!({ "session": state.session, "mode": state.mode.name(), "moved": step.moved, "cancel": step.cancel, "start": step.start, "language": state.language });
        if let Some(chapter) = state.chapter.as_mut().and_then(scan::Chapter::take_notice) {
            result["chapter"] = chapter;
        }
        result
    }

    fn handle(self: &Arc<Self>, method: &str, path: &str, query: &str, body: Vec<u8>) -> Reply {
        let query: HashMap<_, _> = url::form_urlencoded::parse(query.as_bytes()).collect();
        let text = |name: &str| {
            query
                .get(name)
                .ok_or_else(|| (400, format!("Missing {name}")))
        };
        let id = |name: &str| {
            text(name)?
                .parse::<u32>()
                .map_err(|_| (400, format!("Invalid {name}")))
        };
        let fraction = |name: &str| {
            text(name)?
                .parse::<f64>()
                .ok()
                .filter(|v| (0.0..=1.0).contains(v))
                .ok_or_else(|| (400, format!("Invalid {name}")))
        };
        let json = |value: Value| Ok((value.to_string().into_bytes(), None));
        match (method, path) {
            ("OPTIONS", _) => Ok((Vec::new(), None)),
            ("GET", "/list") => json(windows()?),
            ("GET", "/picture") => {
                let image = window(id("id")?)?
                    .capture_image()
                    .map_err(|e| (500, e.to_string()))?;
                let Ok(most) = id("max") else {
                    return picture(image);
                };
                let (w, h) = image.dimensions();
                let scale = (f64::from(most) / f64::from(w.max(h))).min(1.0);
                let side = |v: u32| ((f64::from(v) * scale).round() as u32).max(1);
                picture(imageops::thumbnail(&image, side(w), side(h)))
            }
            ("POST", "/start" | "/follow") => {
                let options = Options::parse(|key| query.get(key).map(|v| v.as_ref()))?;
                let from = (fraction("x0")?, fraction("y0")?);
                let to = (fraction("x1")?, fraction("y1")?);
                self.follow(
                    Chosen {
                        id: id("id")?,
                        title: String::new(),
                        from,
                        to,
                        language: None,
                    },
                    options,
                )?;
                json(json!({}))
            }
            ("POST", "/scan-pause" | "/scan-resume" | "/scan-finish" | "/scan-cancel") => {
                let session = query
                    .contains_key("session")
                    .then(|| id("session"))
                    .transpose()?;
                self.control_scan(path, session)?;
                json(json!({}))
            }
            ("GET", "/scan-page") => self.scan_page(id("session")?, id("index")? as usize),
            ("POST", "/scan-release") => {
                self.release_scan(id("session")?)?;
                json(json!({}))
            }
            ("POST", "/pause") => {
                let mut state = self.lock();
                if state.scan.is_some() {
                    return refuse(409, "Use scan controls");
                }
                self.stop_locked(&mut state, "paused");
                json(json!({}))
            }
            ("POST", "/resume") => {
                let mood = self.mood.lock().unwrap_or_else(PoisonError::into_inner);
                let (chosen, mode) = (mood.chosen.clone(), mood.mode);
                drop(mood);
                match chosen {
                    Some(chosen) if mode.live() => self.follow(
                        chosen,
                        Options {
                            mode,
                            ..Options::default()
                        },
                    )?,
                    Some(_) => return refuse(409, "Use scan controls"),
                    None => return refuse(410, "No window is chosen"),
                }
                json(json!({}))
            }
            ("POST", "/original") => {
                let on = id("on")? != 0;
                self.mood(|mood| mood.original = on);
                self.show(Change::Original(on));
                json(json!({}))
            }
            ("GET", "/mood") => {
                let mood = self.mood.lock().unwrap_or_else(PoisonError::into_inner);
                json(mood.json())
            }
            ("POST", "/companion") => {
                (self.tell)(News::Call(text("lang")? == "vi"));
                json(json!({}))
            }
            // A comic on the site of its publisher, translated there.
            ("POST", "/read") => {
                let url = crate::library::official(text("url")?);
                let language = reader::language(text("language")?);
                let (Some(url), Some(language)) = (url, language) else {
                    return refuse(400, "Only original comics of publishers are opened");
                };
                let vietnamese = text("lang")? == "vi";
                self.read(language, vietnamese, reader::browser(), || {
                    crate::desktop::open_link(url.as_str());
                })?;
                json(json!({}))
            }
            ("GET", "/next") => json(self.next(id("session")?)),
            ("GET", "/frame") => {
                let (session, job) = (id("session")?, id("job")?);
                let state = self.lock();
                match &state.frame {
                    Some((sent, image)) if state.session == session && *sent == job => {
                        self.feel("reading", String::new());
                        let size = (image.width as u32, image.height as u32);
                        Ok((image.rgba.clone(), Some(size)))
                    }
                    _ => refuse(410, "The window has moved on"),
                }
            }
            // What Studio is doing with a frame, in words for the companion.
            ("POST", "/report") => {
                let (session, job) = (id("session")?, id("job")?);
                let name = match text("step")?.as_ref() {
                    "reading" => "reading",
                    "translating" => "translating",
                    _ => return refuse(400, "Invalid step"),
                };
                let state = self.lock();
                if state.session == session && state.working == Some(job) {
                    self.feel(name, note(body));
                }
                json(json!({}))
            }
            ("POST", "/fail") => {
                let (session, job) = (id("session")?, id("job")?);
                let mut state = self.lock();
                if state.session == session {
                    let current = state.working.take_if(|working| *working == job);
                    state.finish(job, &[]);
                    if current.is_some() {
                        self.feel("error", note(body));
                    }
                }
                json(json!({}))
            }
            // The body tells what changed in the frame. Without one nothing was found.
            ("POST", "/finish") => {
                let (session, job) = (id("session")?, id("job")?);
                let mut state = self.lock();
                if state.session == session
                    && state.working.take_if(|working| *working == job).is_some()
                {
                    let name = if body.is_empty() { "empty" } else { "done" };
                    if body.is_empty() {
                        // Nor is there anything to carry along then.
                        state.shown = None;
                        self.show(Change::Hide);
                    }
                    self.mood(|mood| {
                        mood.name = name;
                        mood.note.clear();
                        mood.stats = query.get("stats").map_or_else(String::new, |s| stats(s));
                    });
                }
                let shown = (state.session == session)
                    .then(|| state.finish(job, &body))
                    .flatten();
                let value = json!({ "shown": shown.is_some() });
                if let Some(image) = shown {
                    self.show(Change::Show(image));
                }
                json(value)
            }
            _ => refuse(404, "Unknown request"),
        }
    }
}

/// A same-origin GET from the companion can omit Origin. Studio's chapter
/// requests cross origins, and only Studio may consume its long poll.
fn trusted_origin(path: &str, origin: Option<&http::HeaderValue>) -> Option<&'static str> {
    let studio = ALLOWED_ORIGINS
        .iter()
        .copied()
        .find(|s| origin.is_some_and(|o| *s == o));
    if matches!(path, "/next" | "/read" | "/scan-page" | "/scan-release") {
        return studio;
    }
    match origin {
        Some(o) if ORIGIN == o => Some(ORIGIN),
        None if !matches!(path, "/start" | "/follow") && !path.starts_with("/scan-") => {
            Some(ALLOWED_ORIGINS[0])
        }
        _ => studio,
    }
}

pub fn serve(
    follower: &Arc<Follower>,
    request: http::Request<Vec<u8>>,
    responder: RequestAsyncResponder,
) {
    let (parts, body) = request.into_parts();
    let origin = trusted_origin(parts.uri.path(), parts.headers.get(http::header::ORIGIN));
    let follower = Arc::clone(follower);
    thread::spawn(move || {
        let reply = match origin {
            None => refuse(403, "Origin not allowed"),
            Some(_) => follower.handle(
                parts.method.as_str(),
                parts.uri.path(),
                parts.uri.query().unwrap_or_default(),
                body,
            ),
        };
        let mut response = http::Response::builder()
            .header(
                "Access-Control-Allow-Origin",
                origin.unwrap_or(ALLOWED_ORIGINS[0]),
            )
            .header("Access-Control-Allow-Methods", "GET, POST")
            .header("Access-Control-Allow-Headers", "Content-Type")
            .header("Access-Control-Expose-Headers", "X-Width, X-Height")
            .header("Cross-Origin-Resource-Policy", "cross-origin")
            .header("Cache-Control", "no-store")
            .header("Vary", "Origin");
        let body = match reply {
            Ok((body, size)) => {
                if parts.uri.path() == "/scan-page" && parts.method == http::Method::GET {
                    response = response.header("Content-Type", "image/png");
                }
                if let Some((width, height)) = size {
                    response = response.header("X-Width", width).header("X-Height", height);
                }
                body
            }
            Err((status, message)) => {
                response = response.status(status);
                message.into_bytes()
            }
        };
        responder.respond(
            response
                .body(body)
                .unwrap_or_else(|_| http::Response::new(Vec::new())),
        );
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    const STILL: [u8; 4] = [10; 4];
    const SCROLLED: [u8; 4] = [200; 4];

    fn area() -> Arc<Picture> {
        held(RgbaImage::from_pixel(2, 1, image::Rgba([1, 2, 3, 255])))
    }

    /// Changes that make `area` into this.
    fn changed(pixels: &[u8]) -> Vec<u8> {
        changes::pack(&area().rgba, pixels, 2, 1).unwrap()
    }

    #[test]
    fn a_result_is_shown_only_while_the_area_stays_where_it_was() {
        let mut state = State::default();
        assert!(state.sample(area, &STILL, 0.0));
        assert!(!state.sample(area, &STILL, 300.0));
        let job = std::mem::take(&mut state.step).start.unwrap();
        let shown = state.finish(job, &changed(&[7; 8]));
        assert_eq!(shown.unwrap().as_raw(), &[7; 8]);

        state.sample(area, &SCROLLED, 400.0);
        state.sample(area, &SCROLLED, 700.0);
        let job = std::mem::take(&mut state.step).start.unwrap();
        state.sample(area, &STILL, 800.0);
        assert_eq!(state.step.cancel, Some(job));
        assert!(state.finish(job, &changed(&[7; 8])).is_none());
    }

    #[test]
    fn changes_that_do_not_fit_or_none_are_not_shown() {
        for changes in [vec![], vec![7; 4], changed(&[7; 8])[1..].to_vec()] {
            let mut state = State::default();
            state.sample(area, &STILL, 0.0);
            state.sample(area, &STILL, 300.0);
            let job = state.step.start.unwrap();
            assert!(state.finish(job, &changes).is_none());
        }
    }

    #[test]
    fn a_frame_studio_never_asked_for_does_not_block_the_next_one() {
        let mut state = State::default();
        state.sample(area, &STILL, 0.0);
        state.sample(area, &STILL, 300.0);
        let unheard = state.step.start.unwrap();
        state.sample(area, &SCROLLED, 400.0);
        assert_eq!((state.step.start, state.step.cancel), (None, None));
        state.sample(area, &SCROLLED, 700.0);
        assert!(state.step.start.is_some_and(|job| job != unheard));
    }

    #[test]
    fn requests_of_an_older_session_end() {
        let follower = Follower::new(|_| {});
        let session = follower.stop("idle");
        follower.stop("idle");
        assert_eq!(follower.next(session)["session"], session + 1);
        let query = format!("session={session}&job=1");
        let late = follower.handle("GET", "/frame", &query, vec![]);
        assert_eq!(late.unwrap_err().0, 410);
        assert_eq!(
            follower
                .handle("POST", "/follow", "id=0&x0=0&y0=0&x1=NaN&y1=1", vec![])
                .unwrap_err()
                .0,
            400
        );
    }

    #[test]
    fn the_companion_is_told_of_the_frame_being_translated_and_no_other() {
        let told = Arc::new(Mutex::new(Vec::new()));
        let follower = Follower::new({
            let told = Arc::clone(&told);
            move |news| {
                if let News::Mood(mood) = news {
                    let word = |key: &str| mood[key].as_str().unwrap().to_owned();
                    told.lock().unwrap().push((word("name"), word("note")));
                }
            }
        });
        let session = follower.stop("idle");
        told.lock().unwrap().clear();
        let job = {
            let mut state = follower.lock();
            state.sample(area, &STILL, 0.0);
            state.sample(area, &STILL, 300.0);
            state.step.start.unwrap()
        };
        let ask = |path: &str, job: u32, more: &str, body: &str| {
            let (method, query) = (
                if path == "/frame" { "GET" } else { "POST" },
                format!("session={session}&job={job}{more}"),
            );
            follower.handle(method, path, &query, body.into())
        };
        ask("/frame", job, "", "").unwrap();
        ask("/report", job, "&step=translating", "1/2").unwrap();
        ask("/report", job, "&step=translating", "1/2").unwrap();
        ask("/report", job + 1, "&step=reading", "").unwrap();
        assert_eq!(ask("/report", job, "&step=idle", "").unwrap_err().0, 400);
        ask("/fail", job + 1, "", "another").unwrap();
        ask("/fail", job, "", "no network").unwrap();
        ask("/report", job, "&step=translating", "late").unwrap();
        let expected = [
            ("reading", ""),
            ("translating", "1/2"),
            ("error", "no network"),
        ];
        assert_eq!(
            *told.lock().unwrap(),
            expected.map(|(name, note)| (name.to_owned(), note.to_owned()))
        );
    }

    #[test]
    fn only_studio_can_claim_chapter_data() {
        let companion = http::HeaderValue::from_static(ORIGIN);
        let studio = http::HeaderValue::from_static(ALLOWED_ORIGINS[0]);
        let other = http::HeaderValue::from_static("https://other.invalid");
        for path in ["/next", "/read", "/scan-page", "/scan-release"] {
            assert_eq!(trusted_origin(path, None), None);
            assert_eq!(trusted_origin(path, Some(&other)), None);
            assert_eq!(trusted_origin(path, Some(&companion)), None);
            assert!(trusted_origin(path, Some(&studio)).is_some());
        }
        assert_eq!(
            trusted_origin("/scan-finish", Some(&companion)),
            Some(ORIGIN)
        );
        assert_eq!(trusted_origin("/start", Some(&other)), None);
    }

    #[test]
    fn live_completion_reports_only_the_current_jobs_short_summary() {
        let f = Follower::new(|_| {});
        let session = f.stop("idle");
        let job = {
            let mut s = f.lock();
            s.mode = Mode::Quality;
            s.sample(area, &STILL, 0.0);
            s.sample(area, &STILL, 300.0);
            s.step.start.unwrap()
        };
        assert_eq!(f.next(session)["mode"], "quality");
        let query = format!("session={session}&job={job}&stats=20%20ms%0A%3C%3E");
        f.handle("POST", "/finish", &query, vec![]).unwrap();
        assert_eq!(f.mood.lock().unwrap().stats, "20 ms");
        assert_eq!(stats(&"a".repeat(400)).len(), 160);
    }

    #[test]
    fn going_on_needs_a_window_chosen_before() {
        let follower = Follower::new(|_| {});
        let refused = follower.handle("POST", "/resume", "", vec![]);
        assert_eq!(refused.unwrap_err().0, 410);
    }
}
