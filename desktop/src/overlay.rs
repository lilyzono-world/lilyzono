//! The translated picture shown over the window being read. It takes no focus
//! and lets the pointer through, so scrolling and clicking reach that window.

use image::RgbaImage;
use softbuffer::{Context, Surface};
use std::{error::Error, num::NonZeroU32, ptr, rc::Rc, sync::Arc};
use tao::{
    event_loop::EventLoopWindowTarget,
    platform::windows::{WindowBuilderExtWindows, WindowExtWindows},
    window::{Window, WindowBuilder, WindowId},
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    LWA_ALPHA, SWP_HIDEWINDOW, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER,
    SWP_SHOWWINDOW, SetLayeredWindowAttributes, SetWindowPos,
};

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Place {
    pub left: i32,
    pub top: i32,
}

#[derive(Debug)]
pub enum Change {
    Show(Arc<RgbaImage>),
    /// Where the area is now, or nowhere while it is covered or minimized.
    Place(Option<Place>),
    Hide,
    /// The reader looks at the page itself for a moment.
    Original(bool),
}

pub struct Overlay {
    window: Rc<Window>,
    surface: Surface<Rc<Window>, Rc<Window>>,
    picture: Option<Arc<RgbaImage>>,
    place: Option<Place>,
    original: bool,
    /// The companion's window, which stays in front.
    front: isize,
    /// Where the window is on screen, if it is.
    shown: Option<Place>,
}

impl Overlay {
    pub fn new<T>(target: &EventLoopWindowTarget<T>, front: isize) -> Result<Self, Box<dyn Error>> {
        let window = Rc::new(
            WindowBuilder::new()
                .with_title("Lilyzono")
                .with_decorations(false)
                .with_undecorated_shadow(false)
                .with_resizable(false)
                .with_skip_taskbar(true)
                .with_focusable(false)
                .with_always_on_top(true)
                .with_visible(false)
                .build(target)?,
        );
        // Lets the pointer through, which makes it a layered window. Windows
        // draws one only once its opacity is set.
        window.set_ignore_cursor_events(true)?;
        // SAFETY: the handle belongs to the window created above.
        unsafe { SetLayeredWindowAttributes(window.hwnd() as _, 0, 255, LWA_ALPHA) };
        let context = Context::new(Rc::clone(&window))?;
        let surface = Surface::new(&context, Rc::clone(&window))?;
        Ok(Self {
            window,
            surface,
            picture: None,
            place: None,
            original: false,
            front,
            shown: None,
        })
    }

    pub fn id(&self) -> WindowId {
        self.window.id()
    }

    pub fn apply(&mut self, change: Change) -> Result<(), Box<dyn Error>> {
        match change {
            Change::Show(picture) => {
                self.picture = Some(picture);
                self.shown = None;
            }
            Change::Place(place) => self.place = place,
            Change::Hide => self.picture = None,
            Change::Original(original) => self.original = original,
        }
        let wanted = self
            .place
            .filter(|_| self.picture.is_some() && !self.original);
        if wanted == self.shown {
            return Ok(());
        }
        let hwnd = self.window.hwnd() as _;
        let Some(place) = wanted else {
            self.shown = None;
            let flags = SWP_HIDEWINDOW | SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER;
            // SAFETY: as above; position and size are ignored.
            unsafe { SetWindowPos(hwnd, ptr::null_mut(), 0, 0, 0, 0, flags) };
            return Ok(());
        };
        let (width, height) = self.picture.as_ref().map_or((0, 0), |p| p.dimensions());
        let flags = SWP_SHOWWINDOW | SWP_NOACTIVATE;
        // Right behind the companion, which is itself in front of all windows.
        // SAFETY: as above. tao's own calls would activate the window.
        unsafe {
            SetWindowPos(
                hwnd,
                self.front as _,
                place.left,
                place.top,
                width as i32,
                height as i32,
                flags,
            )
        };
        if self.shown.is_none() {
            self.draw()?;
        }
        self.shown = Some(place);
        Ok(())
    }

    pub fn draw(&mut self) -> Result<(), Box<dyn Error>> {
        let Some(picture) = &self.picture else {
            return Ok(());
        };
        let (Some(width), Some(height)) = (
            NonZeroU32::new(picture.width()),
            NonZeroU32::new(picture.height()),
        ) else {
            return Ok(());
        };
        self.surface.resize(width, height)?;
        let mut buffer = self.surface.buffer_mut()?;
        for (slot, pixel) in buffer.iter_mut().zip(picture.pixels()) {
            let [r, g, b, _] = pixel.0;
            *slot = u32::from_be_bytes([0, r, g, b]);
        }
        buffer.present()?;
        Ok(())
    }
}
