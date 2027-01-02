//! Pictures of a window as Windows composes it (Windows Graphics Capture).
//!
//! Windows tells when the window has drawn something new, so nothing is copied
//! while the page stands still and a scroll is noticed with its first picture.
//! xcap can take pictures this way too, but sets everything up anew for each
//! one and takes no other kind once it does, and the old kind is still needed:
//! Windows 10 draws a yellow frame around a window that is captured like this,
//! so there `open` fails and the follower goes on asking with PrintWindow.

use image::RgbaImage;
use std::{
    sync::{Arc, Condvar, Mutex, PoisonError},
    time::Duration,
};
use windows::{
    Foundation::{Metadata::ApiInformation, TypedEventHandler},
    Graphics::{
        Capture::{
            Direct3D11CaptureFrame, Direct3D11CaptureFramePool, GraphicsCaptureAccess,
            GraphicsCaptureAccessKind, GraphicsCaptureItem, GraphicsCaptureSession,
        },
        DirectX::{Direct3D11::IDirect3DDevice, DirectXPixelFormat},
        SizeInt32,
    },
    Win32::{
        Foundation::{E_NOTIMPL, HMODULE, HWND},
        Graphics::{
            Direct3D::D3D_DRIVER_TYPE_HARDWARE,
            Direct3D11::{
                D3D11_BOX, D3D11_CPU_ACCESS_READ, D3D11_CREATE_DEVICE_BGRA_SUPPORT, D3D11_MAP_READ,
                D3D11_MAPPED_SUBRESOURCE, D3D11_SDK_VERSION, D3D11_TEXTURE2D_DESC,
                D3D11_USAGE_STAGING, D3D11CreateDevice, ID3D11Device, ID3D11DeviceContext,
                ID3D11Multithread, ID3D11Texture2D,
            },
            Dxgi::IDXGIDevice,
        },
        System::WinRT::{
            Direct3D11::{CreateDirect3D11DeviceFromDXGIDevice, IDirect3DDxgiInterfaceAccess},
            Graphics::Capture::IGraphicsCaptureItemInterop,
        },
    },
    core::{Error, IInspectable, Interface, Result, factory, h},
};

const FORMAT: DirectXPixelFormat = DirectXPixelFormat::B8G8R8A8UIntNormalized;
/// One is held here as the latest, the others are for Windows to draw on.
const BUFFERS: i32 = 3;

#[derive(Default)]
struct Latest {
    /// Kept until the next one comes: Windows does not repeat the last picture.
    frame: Mutex<(Option<Direct3D11CaptureFrame>, bool)>,
    news: Condvar,
}

impl Latest {
    fn take_all(&self, pool: &Direct3D11CaptureFramePool) {
        let mut latest = self.frame.lock().unwrap_or_else(PoisonError::into_inner);
        // An error means that there is no other frame.
        while let Ok(frame) = pool.TryGetNextFrame() {
            if let Some(old) = latest.0.replace(frame) {
                let _ = old.Close();
            }
            latest.1 = true;
        }
        if latest.1 {
            self.news.notify_all();
        }
    }
}

pub(super) struct Camera {
    device: ID3D11Device,
    context: ID3D11DeviceContext,
    graphics: IDirect3DDevice,
    pool: Direct3D11CaptureFramePool,
    session: GraphicsCaptureSession,
    size: SizeInt32,
    latest: Arc<Latest>,
    /// Where the processor reads a picture, as large as the last one.
    copy: Option<(ID3D11Texture2D, u32, u32)>,
}

impl Camera {
    pub(super) fn open(window: u32) -> Result<Self> {
        let session = h!("Windows.Graphics.Capture.GraphicsCaptureSession");
        if !ApiInformation::IsPropertyPresent(session, h!("IsBorderRequired"))? {
            return Err(Error::new(E_NOTIMPL, "The frame cannot be turned off"));
        }
        let (mut device, mut context) = (None, None);
        // SAFETY: the two pointers are valid for writing during the call.
        unsafe {
            D3D11CreateDevice(
                None,
                D3D_DRIVER_TYPE_HARDWARE,
                HMODULE::default(),
                D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                None,
                D3D11_SDK_VERSION,
                Some(&mut device),
                None,
                Some(&mut context),
            )?;
        }
        let (device, context): (ID3D11Device, ID3D11DeviceContext) =
            device.zip(context).ok_or_else(Error::empty)?;
        // SAFETY: calls on the device just made. Windows draws from a thread of its own.
        let graphics: IDirect3DDevice = unsafe {
            let _ = device
                .cast::<ID3D11Multithread>()?
                .SetMultithreadProtected(true);
            CreateDirect3D11DeviceFromDXGIDevice(&device.cast::<IDXGIDevice>()?)?.cast()?
        };
        let interop = factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>()?;
        // SAFETY: an invalid handle is refused.
        let item: GraphicsCaptureItem =
            unsafe { interop.CreateForWindow(HWND(window as usize as _))? };
        let size = item.Size()?;
        let pool =
            Direct3D11CaptureFramePool::CreateFreeThreaded(&graphics, FORMAT, BUFFERS, size)?;
        let latest = Arc::<Latest>::default();
        pool.FrameArrived(&TypedEventHandler::<_, IInspectable>::new({
            let latest = Arc::clone(&latest);
            move |pool: windows::core::Ref<Direct3D11CaptureFramePool>, _| {
                if let Some(pool) = pool.as_ref() {
                    latest.take_all(pool);
                }
                Ok(())
            }
        }))?;
        let session = pool.CreateCaptureSession(&item)?;
        let camera = Self {
            device,
            context,
            graphics,
            pool,
            session,
            size,
            latest,
            copy: None,
        };
        // Refused or not, what counts is whether the frame can be turned off.
        if let Ok(asked) =
            GraphicsCaptureAccess::RequestAccessAsync(GraphicsCaptureAccessKind::Borderless)
        {
            let _ = asked.join();
        }
        camera.session.SetIsBorderRequired(false)?;
        camera.session.SetIsCursorCaptureEnabled(false)?;
        camera.session.StartCapture()?;
        Ok(camera)
    }

    /// Waits for something new in the window. False when nothing came.
    pub(super) fn wait(&self, longest: Duration) -> bool {
        let latest = self.latest.frame.lock();
        let (latest, _) = self
            .latest
            .news
            .wait_timeout_while(
                latest.unwrap_or_else(PoisonError::into_inner),
                longest,
                |l| !l.1,
            )
            .unwrap_or_else(PoisonError::into_inner);
        latest.1
    }

    /// The newest picture, unless it was taken before or none has come.
    pub(super) fn picture(&mut self) -> Result<Option<RgbaImage>> {
        let mut latest = self
            .latest
            .frame
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        if !std::mem::take(&mut latest.1) {
            return Ok(None);
        }
        let Some(frame) = &latest.0 else {
            return Ok(None);
        };
        let size = frame.ContentSize()?;
        if size != self.size && size.Width > 0 && size.Height > 0 {
            // The window has another size now; what it shows is cut to the old one.
            if let Some(old) = latest.0.take() {
                old.Close()?;
            }
            self.size = size;
            self.pool.Recreate(&self.graphics, FORMAT, BUFFERS, size)?;
            return Ok(None);
        }
        let (width, height) = (self.size.Width as u32, self.size.Height as u32);
        // SAFETY: the texture belongs to the frame, which stays open while `latest` is locked, and
        // the box lies within it. The mapped rows are read before they are unmapped.
        unsafe {
            let access: IDirect3DDxgiInterfaceAccess = frame.Surface()?.cast()?;
            let source: ID3D11Texture2D = access.GetInterface()?;
            let mut shape = D3D11_TEXTURE2D_DESC::default();
            source.GetDesc(&mut shape);
            if shape.Width < width || shape.Height < height {
                return Ok(None);
            }
            if self
                .copy
                .as_ref()
                .is_none_or(|(_, w, h)| (*w, *h) != (width, height))
            {
                shape.Width = width;
                shape.Height = height;
                shape.BindFlags = 0;
                shape.MiscFlags = 0;
                shape.Usage = D3D11_USAGE_STAGING;
                shape.CPUAccessFlags = D3D11_CPU_ACCESS_READ.0 as u32;
                let mut copy = None;
                self.device.CreateTexture2D(&shape, None, Some(&mut copy))?;
                self.copy = Some((copy.ok_or_else(Error::empty)?, width, height));
            }
            let Some((copy, ..)) = &self.copy else {
                return Ok(None);
            };
            let part = D3D11_BOX {
                left: 0,
                top: 0,
                front: 0,
                right: width,
                bottom: height,
                back: 1,
            };
            self.context
                .CopySubresourceRegion(copy, 0, 0, 0, 0, &source, 0, Some(&part));
            let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
            self.context
                .Map(copy, 0, D3D11_MAP_READ, 0, Some(&mut mapped))?;
            let row = width as usize * 4;
            let mut rgba = vec![0; row * height as usize];
            for (y, line) in rgba.chunks_exact_mut(row).enumerate() {
                let from = mapped.pData.cast::<u8>().add(y * mapped.RowPitch as usize);
                let bgra = std::slice::from_raw_parts(from, row);
                let line = line.as_chunks_mut::<4>().0;
                for (to, &[b, g, r, _]) in line.iter_mut().zip(bgra.as_chunks::<4>().0) {
                    *to = [r, g, b, 255];
                }
            }
            self.context.Unmap(copy, 0);
            Ok(RgbaImage::from_raw(width, height, rgba))
        }
    }
}

impl Drop for Camera {
    fn drop(&mut self) {
        let _ = self.session.Close();
        let _ = self.pool.Close();
        let latest = self.latest.frame.lock();
        if let Some(frame) = latest.unwrap_or_else(PoisonError::into_inner).0.take() {
            let _ = frame.Close();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::{Change, Follower, News, changes};
    use super::*;
    use std::{
        ptr,
        sync::{
            atomic::{AtomicBool, AtomicI32, Ordering::SeqCst},
            mpsc,
        },
        thread,
        time::Instant,
    };
    use windows_sys::Win32::{
        Graphics::Gdi::{CreateSolidBrush, DeleteObject, FillRect, GetDC, ReleaseDC},
        UI::HiDpi::{DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2, SetThreadDpiAwarenessContext},
        UI::WindowsAndMessaging::{
            CreateWindowExW, DestroyWindow, DispatchMessageW, HWND_BOTTOM, LWA_ALPHA, MSG,
            PM_REMOVE, PeekMessageW, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW,
            SetLayeredWindowAttributes, SetWindowPos, WS_EX_LAYERED, WS_EX_NOACTIVATE,
            WS_EX_TOOLWINDOW, WS_EX_TRANSPARENT, WS_POPUP,
        },
    };

    const SIZE: (i32, i32) = (1200, 900);

    /// A page of stripes scrolled by `at` rows, in a window nobody sees: it lies behind all others,
    /// is next to transparent and lets the pointer through. Beside the screen it would not be drawn.
    struct Page {
        id: u32,
        at: Arc<AtomicI32>,
        end: Arc<AtomicBool>,
        painter: Option<thread::JoinHandle<()>>,
    }

    impl Page {
        fn open() -> Self {
            let (at, end) = (Arc::<AtomicI32>::default(), Arc::<AtomicBool>::default());
            let (tell, told) = mpsc::channel();
            let painter = thread::spawn({
                let (at, end) = (Arc::clone(&at), Arc::clone(&end));
                // SAFETY: the window and what is drawn on it belong to this thread.
                move || unsafe {
                    SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
                    let name = |text: &str| text.encode_utf16().chain([0]).collect::<Vec<_>>();
                    let (class, title) = (name("STATIC"), name("Lilyzono test page"));
                    let window = CreateWindowExW(
                        WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_LAYERED | WS_EX_TRANSPARENT,
                        class.as_ptr(),
                        title.as_ptr(),
                        WS_POPUP,
                        0,
                        0,
                        SIZE.0,
                        SIZE.1,
                        ptr::null_mut(),
                        ptr::null_mut(),
                        ptr::null_mut(),
                        ptr::null(),
                    );
                    SetLayeredWindowAttributes(window, 0, 1, LWA_ALPHA);
                    let flags = SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW;
                    SetWindowPos(window, HWND_BOTTOM, 0, 0, 0, 0, flags);
                    tell.send(window as usize as u32).unwrap();
                    let mut drawn = -1;
                    while !end.load(SeqCst) {
                        let mut message = MSG::default();
                        while PeekMessageW(&mut message, ptr::null_mut(), 0, 0, PM_REMOVE) != 0 {
                            DispatchMessageW(&message);
                        }
                        let now = at.load(SeqCst);
                        if now != drawn {
                            drawn = now;
                            let dc = GetDC(window);
                            for y in 0..SIZE.1 {
                                let row = y + now;
                                for (x, tone) in [(0, row * row % 251), (600, row * 7 % 256)] {
                                    let brush = CreateSolidBrush(tone as u32 * 0x0101 + 0x40_0000);
                                    let rect = windows_sys::Win32::Foundation::RECT {
                                        left: x,
                                        top: y,
                                        right: x + 600,
                                        bottom: y + 1,
                                    };
                                    FillRect(dc, &rect, brush);
                                    DeleteObject(brush);
                                }
                            }
                            ReleaseDC(window, dc);
                        }
                        thread::sleep(Duration::from_millis(2));
                    }
                    DestroyWindow(window);
                }
            });
            Self {
                id: told.recv().unwrap(),
                at,
                end,
                painter: Some(painter),
            }
        }
    }

    impl Drop for Page {
        fn drop(&mut self) {
            self.end.store(true, SeqCst);
            let _ = self.painter.take().unwrap().join();
        }
    }

    #[test]
    #[ignore = "needs a desktop that is shown, and Windows 11"]
    fn a_change_of_the_window_is_told_and_nothing_else() {
        let page = Page::open();
        thread::sleep(Duration::from_millis(300));
        let mut camera = Camera::open(page.id).unwrap();
        assert!(!camera.session.IsBorderRequired().unwrap());
        assert!(camera.wait(Duration::from_secs(2)));
        let first = camera.picture().unwrap().unwrap();
        assert!(!camera.wait(Duration::from_millis(300)));
        page.at.store(40, SeqCst);
        assert!(camera.wait(Duration::from_secs(1)));
        thread::sleep(Duration::from_millis(50));
        assert!(camera.picture().unwrap().unwrap() != first);
        assert!(camera.picture().unwrap().is_none());
    }

    /// Follows the page as the app does, with a Studio that paints a mark on each frame.
    #[test]
    #[ignore = "needs a desktop that is shown, and Windows 11"]
    fn what_is_shown_leaves_with_the_first_scroll_and_comes_back_when_it_ends() {
        let page = Page::open();
        thread::sleep(Duration::from_millis(300));
        let (tell, told) = mpsc::channel();
        let follower = Follower::new(move |news| {
            let _ = match news {
                News::Overlay(Change::Hide) => tell.send(("hide", Instant::now())),
                News::Overlay(Change::Show(_)) => tell.send(("show", Instant::now())),
                News::Mood(mood) if mood["name"] == "closed" => {
                    tell.send(("closed", Instant::now()))
                }
                _ => return,
            };
        });
        let wait = |name: &str| {
            let end = Instant::now() + Duration::from_secs(8);
            loop {
                let left = end.saturating_duration_since(Instant::now());
                let (news, at) = told.recv_timeout(left).expect(name);
                if news == name {
                    return at;
                }
            }
        };
        let session = follower.stop("idle");
        let watcher = thread::spawn({
            let (follower, id) = (Arc::clone(&follower), page.id);
            move || {
                // SAFETY: a call on a plain value. The app is aware of the scale as a whole.
                unsafe { SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };
                let window = super::super::window(id).unwrap();
                follower.watch(session, &window, id, (0.0, 0.0), (1.0, 1.0));
            }
        });
        let mut times = Vec::new();
        for _ in 0..12 {
            let job = loop {
                if let Some(job) = follower.next(session)["start"].as_u64() {
                    break job;
                }
            };
            let query = format!("session={session}&job={job}");
            let (frame, size) = follower.handle("GET", "/frame", &query, vec![]).unwrap();
            let (width, height) = size.unwrap();
            let (w, h) = (width as usize, height as usize);
            let mut marked = frame.clone();
            marked[(h / 2 * w + 200) * 4..][..400].fill(255);
            let changes = changes::pack(&frame, &marked, w, h).unwrap();
            while told.try_recv().is_ok() {}
            follower.handle("POST", "/finish", &query, changes).unwrap();
            wait("show");
            thread::sleep(Duration::from_millis(150));
            let started = Instant::now();
            for _ in 0..20 {
                page.at.fetch_add(12, SeqCst);
                thread::sleep(Duration::from_millis(8));
            }
            let ended = Instant::now();
            let hidden = wait("hide") - started;
            times.push((hidden.as_millis(), (wait("show") - ended).as_millis()));
        }
        println!("scroll to hidden, end to carried back, ms: {times:?}");
        // The first ones may still come from pictures that were asked for.
        assert!(
            times[6..].iter().all(|&(hidden, _)| hidden < 80),
            "{times:?}"
        );
        drop(page);
        wait("closed");
        watcher.join().unwrap();
    }
}
