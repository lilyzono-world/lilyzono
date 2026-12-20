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
//! Pictures stay in memory and are handed to those two pages only.

use crate::overlay::{Change, Place};
use image::{GenericImageView, RgbaImage, imageops};
use lilyzono_engine::ALLOWED_ORIGINS;
use lilyzono_pipeline::window_frames::{WindowFrames, luma_grid, window_selection};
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
    UI::WindowsAndMessaging::{GA_ROOT, GetAncestor, SetForegroundWindow, WindowFromPoint},
};
use wry::{RequestAsyncResponder, http};
use xcap::Window;

pub const SCHEME: &str = "lilyzono-windows";
/// Where the companion's page is, and so the origin of its requests.
pub const ORIGIN: &str = "https://lilyzono-windows.localhost";

/// Pause between two pictures of the followed window.
const PERIOD: Duration = Duration::from_millis(100);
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
    frames: WindowFrames,
    step: Step,
    /// The frame sent for translation, until the area moves.
    frame: Option<(u32, RgbaImage)>,
    /// The frame being translated.
    working: Option<u32>,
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
    /// The window chosen last, followed or not.
    chosen: Option<Chosen>,
}

#[derive(Clone, Debug, PartialEq)]
struct Chosen {
    id: u32,
    title: String,
    from: (f64, f64),
    to: (f64, f64),
}

impl Mood {
    fn json(&self) -> Value {
        json!({
            "name": self.name, "note": self.note, "away": self.away,
            "following": self.following, "original": self.original,
            "window": self.chosen.as_ref().map(|c| json!({ "id": c.id, "title": c.title })),
        })
    }
}

/// For the app's window thread.
#[derive(Debug)]
pub enum News {
    Overlay(Change),
    /// Studio calls the companion; `true` for Vietnamese.
    Call(bool),
    Mood(Value),
}

impl State {
    /// Takes the next picture of the area. True when what was shown is outdated.
    fn sample(&mut self, area: impl FnOnce() -> RgbaImage, grid: &[u8], now: f64) -> bool {
        let step = self.frames.sample(grid, now);
        if step.moved {
            self.frame = None;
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

    /// Ends a job. Returns the picture to show unless the area moved meanwhile.
    fn finish(&mut self, job: u32, pixels: Vec<u8>) -> Option<RgbaImage> {
        self.frames.finish(job);
        let (width, height) = self
            .frame
            .as_ref()
            .filter(|(sent, _)| *sent == job)
            .map(|(_, sent)| sent.dimensions())?;
        (pixels.len() == width as usize * height as usize * 4)
            .then(|| RgbaImage::from_raw(width, height, pixels))
            .flatten()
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

fn picture(image: RgbaImage) -> Reply {
    let size = image.dimensions();
    Ok((image.into_raw(), Some(size)))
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
        let session = self.renew();
        self.mood(|mood| {
            mood.name = name;
            mood.note.clear();
            (mood.away, mood.following, mood.original) = (false, false, false);
        });
        session
    }

    fn renew(&self) -> u32 {
        let mut state = self.lock();
        let session = state.session + 1;
        *state = State {
            session,
            ..State::default()
        };
        self.show(Change::Hide);
        self.show(Change::Original(false));
        self.news.notify_all();
        session
    }

    /// Follows the area between two corners given as fractions of the window,
    /// so that it survives a resize.
    fn follow(self: &Arc<Self>, chosen: Chosen) -> Result<(), (u16, String)> {
        let Chosen { id, from, to, .. } = chosen;
        let window = window(id)?;
        let size = |side: xcap::XCapResult<u32>| side.map_or(0.0, f64::from);
        if !window_selection(from, to, size(window.width()), size(window.height())).is_ready() {
            return refuse(400, "The area is too small");
        }
        let session = self.renew();
        self.mood(|mood| {
            *mood = Mood {
                name: "scroll",
                following: true,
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
        let this = Arc::clone(self);
        thread::spawn(move || this.watch(session, &window, id, from, to));
        Ok(())
    }

    fn watch(&self, session: u32, window: &Window, id: u32, from: (f64, f64), to: (f64, f64)) {
        let clock = Instant::now();
        let mut failures = 0;
        while failures < RETRIES {
            thread::sleep(PERIOD);
            if self.lock().session != session {
                return;
            }
            if window.is_minimized().unwrap_or(false) {
                self.show(Change::Place(None));
                self.mood(|mood| mood.away = true);
                continue;
            }
            let Ok(page) = window.capture_image() else {
                failures += 1;
                continue;
            };
            failures = 0;
            let (width, height) = page.dimensions();
            let area = window_selection(from, to, f64::from(width), f64::from(height));
            let (x, y) = (area.x as u32, area.y as u32);
            let (w, h) = (area.width as u32, area.height as u32);
            if !area.is_ready() {
                self.show(Change::Place(None));
                continue;
            }
            let part = page.view(x, y, w, h);
            let small = imageops::thumbnail(&*part, GRID, GRID);
            let grid = luma_grid(&small, f64::from(GRID), f64::from(GRID));
            let left = window.x().unwrap_or(0) + x as i32;
            let top = window.y().unwrap_or(0) + y as i32;
            let companion = self.companion.load(Ordering::Relaxed);
            let seen = in_view(id, companion, left, top, w, h);

            let mut state = self.lock();
            if state.session != session {
                return;
            }
            let now = clock.elapsed().as_secs_f64() * 1000.0;
            if state.sample(|| part.to_image(), &grid, now) {
                self.show(Change::Hide);
                self.feel("scroll", String::new());
            }
            self.show(Change::Place(seen.then_some(Place { left, top })));
            self.mood(|mood| mood.away = !seen);
            if state.step != Step::default() {
                self.news.notify_all();
            }
        }
        if self.lock().session == session {
            self.stop("closed");
            self.mood(|mood| mood.chosen = None);
        }
    }

    /// The next step and the session it belongs to, or an empty step after a
    /// while. Returns at once when following started or ended meanwhile.
    fn next(&self, session: u32) -> Value {
        let (mut state, _) = self
            .news
            .wait_timeout_while(self.lock(), WAIT, |s| {
                s.session == session && s.step == Step::default()
            })
            .unwrap_or_else(PoisonError::into_inner);
        let step = std::mem::take(&mut state.step);
        json!({ "session": state.session, "moved": step.moved, "cancel": step.cancel, "start": step.start })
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
                .filter(|v| v.is_finite())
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
            ("POST", "/follow") => {
                let from = (fraction("x0")?, fraction("y0")?);
                let to = (fraction("x1")?, fraction("y1")?);
                self.follow(Chosen {
                    id: id("id")?,
                    title: String::new(),
                    from,
                    to,
                })?;
                json(json!({}))
            }
            ("POST", "/pause") => {
                self.stop("paused");
                json(json!({}))
            }
            ("POST", "/resume") => {
                let mood = self.mood.lock().unwrap_or_else(PoisonError::into_inner);
                let chosen = mood.chosen.clone();
                drop(mood);
                match chosen {
                    Some(chosen) => self.follow(chosen)?,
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
            ("GET", "/next") => json(self.next(id("session")?)),
            ("GET", "/frame") => {
                let (session, job) = (id("session")?, id("job")?);
                let state = self.lock();
                match &state.frame {
                    Some((sent, image)) if state.session == session && *sent == job => {
                        self.feel("reading", String::new());
                        picture(image.clone())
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
                    state.finish(job, Vec::new());
                    if current.is_some() {
                        self.feel("error", note(body));
                    }
                }
                json(json!({}))
            }
            // Without a body nothing was found.
            ("POST", "/finish") => {
                let (session, job) = (id("session")?, id("job")?);
                let mut state = self.lock();
                if state.session == session
                    && state.working.take_if(|working| *working == job).is_some()
                {
                    let name = if body.is_empty() { "empty" } else { "done" };
                    self.feel(name, String::new());
                }
                let shown = (state.session == session)
                    .then(|| state.finish(job, body))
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

pub fn serve(
    follower: &Arc<Follower>,
    request: http::Request<Vec<u8>>,
    responder: RequestAsyncResponder,
) {
    let (parts, body) = request.into_parts();
    // As in the engine: the app's windows only ever show Studio and the
    // companion, so a request without Origin is their own.
    let origin = match parts.headers.get(http::header::ORIGIN) {
        None => Some(ALLOWED_ORIGINS[0]),
        Some(value) => ALLOWED_ORIGINS
            .iter()
            .chain([&ORIGIN])
            .copied()
            .find(|o| *o == value),
    };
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

    fn area() -> RgbaImage {
        RgbaImage::from_pixel(2, 1, image::Rgba([1, 2, 3, 255]))
    }

    #[test]
    fn a_result_is_shown_only_while_the_area_stays_where_it_was() {
        let mut state = State::default();
        assert!(state.sample(area, &STILL, 0.0));
        assert!(!state.sample(area, &STILL, 300.0));
        let job = std::mem::take(&mut state.step).start.unwrap();
        assert_eq!(state.finish(job, vec![7; 8]).unwrap().into_raw(), [7; 8]);

        state.sample(area, &SCROLLED, 400.0);
        state.sample(area, &SCROLLED, 700.0);
        let job = std::mem::take(&mut state.step).start.unwrap();
        state.sample(area, &STILL, 800.0);
        assert_eq!(state.step.cancel, Some(job));
        assert!(state.finish(job, vec![7; 8]).is_none());
    }

    #[test]
    fn a_result_of_another_size_or_none_is_not_shown() {
        for pixels in [vec![], vec![7; 4]] {
            let mut state = State::default();
            state.sample(area, &STILL, 0.0);
            state.sample(area, &STILL, 300.0);
            let job = state.step.start.unwrap();
            assert!(state.finish(job, pixels).is_none());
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
    fn going_on_needs_a_window_chosen_before() {
        let follower = Follower::new(|_| {});
        let refused = follower.handle("POST", "/resume", "", vec![]);
        assert_eq!(refused.unwrap_err().0, 410);
    }
}
