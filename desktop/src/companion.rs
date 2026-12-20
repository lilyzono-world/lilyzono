//! The companion: a small character in front of all windows. Studio calls it;
//! from there on the reader chooses the window to translate, pauses and goes on
//! without going back to Studio. The character tells what is being done.

use crate::{
    STUDIO_BROWSER_ARGS,
    follow::{self, Follower},
    ui,
};
use serde_json::Value;
use std::{error::Error, sync::Arc};
use tao::{
    dpi::{LogicalSize, PhysicalPosition},
    event_loop::EventLoopWindowTarget,
    platform::windows::{WindowBuilderExtWindows, WindowExtWindows},
    window::{Window, WindowBuilder, WindowId},
};
use wry::{
    NewWindowResponse, RequestAsyncResponder, WebContext, WebView, WebViewBuilder,
    WebViewBuilderExtWindows, http,
};

/// Space between a new companion and the corner of the screen, clear of the
/// taskbar.
const MARGIN: (f64, f64) = (24.0, 64.0);
/// The largest size its page may ask for.
const LARGEST: f64 = 1200.0;

macro_rules! pictures {
    ($($name:literal),*) => {
        [$((concat!("/pet/", $name, ".webp"), include_bytes!(concat!("../assets/pet/", $name, ".webp")))),*]
    };
}
const PICTURES: [(&str, &[u8]); 8] = pictures!(
    "idle",
    "new-page",
    "reading",
    "translating",
    "done",
    "scroll",
    "paused",
    "error"
);

/// What the page asks of its window.
#[derive(Debug, PartialEq)]
pub enum Wish {
    /// The pointer is down on the character and moving.
    Drag,
    Size(f64, f64),
    /// Ends following and goes back to Studio.
    Studio,
}

pub fn wish(words: &str) -> Option<Wish> {
    let mut parts = words.split(' ');
    let wish = match parts.next()? {
        "drag" => Wish::Drag,
        "studio" => Wish::Studio,
        "size" => {
            let mut side = || {
                let side = parts.next()?.parse::<f64>().ok()?;
                (1.0..=LARGEST).contains(&side).then_some(side)
            };
            Wish::Size(side()?, side()?)
        }
        _ => return None,
    };
    parts.next().is_none().then_some(wish)
}

/// Top left position of a window that has `corner` as its bottom right one, but
/// never starts outside the screen it is on.
fn place(corner: (i32, i32), size: (u32, u32), screen: (i32, i32)) -> (i32, i32) {
    (
        (corner.0 - size.0 as i32).max(screen.0),
        (corner.1 - size.1 as i32).max(screen.1),
    )
}

pub struct Companion {
    window: Window,
    view: WebView,
    /// Where the reader put its bottom right corner. The window grows from
    /// there when its panel opens.
    corner: (i32, i32),
    size: (f64, f64),
    /// Where the app itself moved the window last.
    placed: (i32, i32),
}

impl Companion {
    pub fn new<T>(
        target: &EventLoopWindowTarget<T>,
        studio: &Window,
        profile: &mut WebContext,
        follower: &Arc<Follower>,
        vietnamese: bool,
        wishes: impl Fn(Wish) + 'static,
    ) -> Result<Self, Box<dyn Error>> {
        let window = WindowBuilder::new()
            .with_title("Lilyzono")
            .with_decorations(false)
            .with_undecorated_shadow(false)
            .with_transparent(true)
            .with_resizable(false)
            .with_skip_taskbar(true)
            .with_always_on_top(true)
            .with_inner_size(LogicalSize::new(1.0, 1.0))
            .with_visible(false)
            .build(target)?;
        let corner = studio.current_monitor().map_or((800, 600), |screen| {
            let (at, size) = (screen.position(), screen.size());
            let scale = screen.scale_factor();
            (
                at.x + size.width as i32 - (MARGIN.0 * scale) as i32,
                at.y + size.height as i32 - (MARGIN.1 * scale) as i32,
            )
        });
        window.set_outer_position(PhysicalPosition::new(corner.0 - 1, corner.1 - 1));
        let follower = Arc::clone(follower);
        // The same profile and arguments as Studio, so that both share one
        // browser process.
        let view = WebViewBuilder::new_with_web_context(profile)
            .with_https_scheme(true)
            .with_additional_browser_args(STUDIO_BROWSER_ARGS)
            .with_transparent(true)
            .with_devtools(cfg!(debug_assertions))
            .with_asynchronous_custom_protocol(
                follow::SCHEME.into(),
                move |_, request, responder| serve(&follower, request, responder),
            )
            .with_navigation_handler(|url| url.starts_with(&page("")))
            .with_new_window_req_handler(|_, _| NewWindowResponse::Deny)
            .with_ipc_handler(move |request| {
                if let Some(wish) = wish(request.body()) {
                    wishes(wish);
                }
            })
            .with_url(page(if vietnamese { "vi" } else { "en" }))
            .build(&window)?;
        Ok(Self {
            window,
            view,
            corner,
            size: (1.0, 1.0),
            placed: (corner.0 - 1, corner.1 - 1),
        })
    }

    pub fn id(&self) -> WindowId {
        self.window.id()
    }

    pub fn hwnd(&self) -> isize {
        self.window.hwnd()
    }

    /// Shown again after it was sent away: in Studio's language of now.
    pub fn call(&self, vietnamese: bool) {
        let _ = if self.window.is_visible() {
            self.view.evaluate_script("greet()")
        } else {
            self.view
                .load_url(&page(if vietnamese { "vi" } else { "en" }))
        };
        self.window.set_visible(true);
    }

    pub fn leave(&self) {
        self.window.set_visible(false);
    }

    pub fn tell(&self, mood: &Value) {
        let _ = self.view.evaluate_script(&format!("setMood({mood})"));
    }

    pub fn drag(&self) {
        let _ = self.window.drag_window();
    }

    pub fn resize(&mut self, size: (f64, f64)) {
        self.size = size;
        let physical = LogicalSize::new(size.0, size.1).to_physical(self.window.scale_factor());
        let screen = self
            .window
            .current_monitor()
            .map_or((0, 0), |screen| (screen.position().x, screen.position().y));
        self.placed = place(self.corner, (physical.width, physical.height), screen);
        self.window.set_inner_size(physical);
        self.window
            .set_outer_position(PhysicalPosition::new(self.placed.0, self.placed.1));
    }

    /// Remembers where the reader dragged it.
    pub fn moved(&mut self, to: (i32, i32)) {
        if to != self.placed {
            let size = self.window.outer_size();
            self.corner = (to.0 + size.width as i32, to.1 + size.height as i32);
            self.placed = to;
        }
    }

    pub fn rescaled(&mut self) {
        self.resize(self.size);
    }
}

fn page(language: &str) -> String {
    format!("{}/pet?lang={language}", follow::ORIGIN)
}

/// The page and its pictures; everything else is a question about windows.
fn serve(
    follower: &Arc<Follower>,
    request: http::Request<Vec<u8>>,
    responder: RequestAsyncResponder,
) {
    let path = request.uri().path();
    let (kind, body) = if path == "/pet" {
        (
            "text/html; charset=utf-8",
            ui::companion_html().into_bytes(),
        )
    } else if let Some((_, picture)) = PICTURES.iter().find(|(name, _)| *name == path) {
        ("image/webp", picture.to_vec())
    } else {
        return follow::serve(follower, request, responder);
    };
    responder.respond(
        http::Response::builder()
            .header("Content-Type", kind)
            .header("Cache-Control", "no-store")
            .body(body)
            .unwrap_or_else(|_| http::Response::new(Vec::new())),
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_page_can_ask_for_three_things_only() {
        assert_eq!(wish("drag"), Some(Wish::Drag));
        assert_eq!(wish("studio"), Some(Wish::Studio));
        assert_eq!(wish("size 170 190.5"), Some(Wish::Size(170.0, 190.5)));
        for words in [
            "",
            "quit",
            "drag 1",
            "size 10",
            "size 0 10",
            "size 10 5000",
            "size 10 NaN",
            "size 10 10 10",
        ] {
            assert_eq!(wish(words), None, "{words}");
        }
    }

    #[test]
    fn an_open_panel_stays_on_the_screen() {
        assert_eq!(place((1900, 1000), (170, 190), (0, 0)), (1730, 810));
        assert_eq!(place((300, 250), (480, 600), (0, 0)), (0, 0));
        assert_eq!(place((-1800, 900), (480, 600), (-1920, 0)), (-1920, 300));
    }
}
