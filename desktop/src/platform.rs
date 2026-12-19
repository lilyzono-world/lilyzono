//! What differs between Windows, Linux and macOS around the window: where data
//! goes, how links and errors are shown, and where the package keeps its files.

use std::{env, error::Error, io, path::PathBuf};
use tao::window::{Window, WindowBuilder};
use url::Url;
use wry::{WebView, WebViewBuilder};

pub use system::*;

/// Folder of the running program. On Windows updates are installed here.
pub fn install_dir() -> Option<PathBuf> {
    env::current_exe().ok()?.parent().map(PathBuf::from)
}

/// Finds a file of the package: next to the program, or in the folder a macOS
/// bundle keeps that kind of file in.
pub fn packaged(name: &str) -> Option<PathBuf> {
    let dir = install_dir()?;
    let beside = dir.join(name);
    if cfg!(target_os = "macos") && !beside.is_file() {
        return ["Resources", "Frameworks"]
            .iter()
            .map(|folder| dir.join("..").join(folder).join(name))
            .find(|path| path.is_file());
    }
    Some(beside)
}

#[cfg(windows)]
mod system {
    use super::*;
    use std::ptr;
    use tao::{
        platform::windows::{IconExtWindows, WindowBuilderExtWindows, WindowExtWindows},
        window::Icon,
    };
    use windows_sys::Win32::{
        Foundation::CloseHandle,
        System::Threading::{OpenProcess, PROCESS_SYNCHRONIZE, WaitForSingleObject},
        UI::{
            Shell::ShellExecuteW,
            WindowsAndMessaging::{MB_ICONERROR, MB_OK, MessageBoxW, SW_SHOWNORMAL},
        },
    };

    /// `%LOCALAPPDATA%\Lilyzono`.
    pub fn home() -> io::Result<PathBuf> {
        env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .filter(|path| path.is_absolute())
            .map(|path| path.join("Lilyzono"))
            .ok_or_else(|| io::Error::other("Missing LOCALAPPDATA"))
    }

    fn wide(value: &str) -> Vec<u16> {
        value.encode_utf16().chain([0]).collect()
    }

    pub fn report_error(error: &dyn Error) {
        let message = wide(&format!(
            "Lilyzono could not start. Check that Microsoft Edge WebView2 Runtime is installed and that your local user folder is writable.\n\n{error}"
        ));
        // SAFETY: both UTF-16 buffers are terminated and live through this synchronous call.
        unsafe {
            MessageBoxW(
                ptr::null_mut(),
                message.as_ptr(),
                wide("Lilyzono").as_ptr(),
                MB_OK | MB_ICONERROR,
            );
        }
    }

    /// Opens a checked HTTPS address in the system browser.
    pub fn open(url: &Url) {
        let target = wide(url.as_str());
        // SAFETY: the URL is parsed HTTPS, not a command. All optional pointers
        // are null and the target buffer remains alive for the entire call.
        unsafe {
            ShellExecuteW(
                ptr::null_mut(),
                ptr::null(),
                target.as_ptr(),
                ptr::null(),
                ptr::null(),
                SW_SHOWNORMAL,
            );
        }
    }

    /// Waits (up to 15 s) for the process `pid` to exit.
    pub fn wait_for(pid: u32) {
        // SAFETY: plain Win32 calls on a handle owned and closed here.
        unsafe {
            let handle = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid);
            if !handle.is_null() {
                WaitForSingleObject(handle, 15_000);
                CloseHandle(handle);
            }
        }
    }

    /// The icon embedded in Lilyzono.exe, for the title bar and the taskbar.
    pub fn with_icon(builder: WindowBuilder) -> WindowBuilder {
        let icon = Icon::from_resource(32512, None).ok();
        builder
            .with_window_icon(icon.clone())
            .with_taskbar_icon(icon)
    }

    /// Keeps a small window above `main` and out of the taskbar.
    pub fn owned_by(builder: WindowBuilder, main: &Window) -> WindowBuilder {
        builder
            .with_skip_taskbar(true)
            .with_owner_window(main.hwnd() as _)
    }

    pub fn attach(builder: WebViewBuilder<'_>, window: &Window) -> wry::Result<WebView> {
        builder.build(window)
    }
}

#[cfg(not(windows))]
mod system {
    use super::*;
    use std::{
        ffi::OsStr,
        path::Path,
        process::{Command, Stdio},
    };

    /// `~/.local/share/Lilyzono` on Linux, `~/Library/Application Support/Lilyzono`
    /// on macOS.
    pub fn home() -> io::Result<PathBuf> {
        dirs::data_local_dir()
            .map(|path| path.join("Lilyzono"))
            .ok_or_else(|| io::Error::other("No folder for application data"))
    }

    pub fn report_error(error: &dyn Error) {
        let message = format!("Lilyzono could not start.\n\n{error}");
        eprintln!("{message}");
        rfd::MessageDialog::new()
            .set_level(rfd::MessageLevel::Error)
            .set_title("Lilyzono")
            .set_description(message)
            .show();
    }

    const OPENER: &str = if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    };

    fn run_opener(arguments: &[&OsStr]) {
        let child = Command::new(OPENER)
            .args(arguments)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn();
        if let Ok(mut child) = child {
            // Collects the exit status, so no zombie process stays behind.
            std::thread::spawn(move || child.wait());
        }
    }

    /// Opens a checked HTTPS address in the system browser.
    pub fn open(url: &Url) {
        run_opener(&[url.as_str().as_ref()]);
    }

    /// Without a Downloads folder wry saves into the current one, which may be
    /// anywhere; use the home folder instead.
    pub fn choose_folder(file: &mut PathBuf) {
        if dirs::download_dir().is_none()
            && let (Some(home), Some(name)) = (dirs::home_dir(), file.file_name())
        {
            *file = home.join(name);
        }
    }

    /// Asks a question above `window`.
    #[cfg(target_os = "macos")]
    pub fn confirm(window: &Window, question: String) -> bool {
        rfd::MessageDialog::new()
            .set_parent(window)
            .set_title("Lilyzono")
            .set_description(question)
            .set_buttons(rfd::MessageButtons::OkCancel)
            .show()
            == rfd::MessageDialogResult::Ok
    }

    /// Shows a finished download in the file manager. WebKit has no download
    /// bar of its own, so nothing else would say where the file went.
    pub fn reveal(file: &Path) {
        if cfg!(target_os = "macos") {
            run_opener(&["-R".as_ref(), file.as_os_str()]);
        } else if let Some(folder) = file.parent() {
            run_opener(&[folder.as_os_str()]);
        }
    }

    /// The bundle and the desktop entry carry the icon.
    pub fn with_icon(builder: WindowBuilder) -> WindowBuilder {
        builder
    }

    #[cfg(target_os = "linux")]
    pub fn owned_by(builder: WindowBuilder, main: &Window) -> WindowBuilder {
        use tao::platform::unix::{WindowBuilderExtUnix, WindowExtUnix};
        builder
            .with_skip_taskbar(true)
            .with_transient_for(main.gtk_window())
    }

    #[cfg(target_os = "macos")]
    pub fn owned_by(builder: WindowBuilder, main: &Window) -> WindowBuilder {
        use tao::platform::macos::{WindowBuilderExtMacOS, WindowExtMacOS};
        builder.with_parent_window(main.ns_window())
    }

    /// Wayland only allows a WebView inside a GTK container.
    #[cfg(target_os = "linux")]
    pub fn attach(builder: WebViewBuilder<'_>, window: &Window) -> wry::Result<WebView> {
        use tao::platform::unix::WindowExtUnix;
        use wry::WebViewBuilderExtUnix;
        match window.default_vbox() {
            Some(container) => builder.build_gtk(container),
            None => builder.build_gtk(window.gtk_window()),
        }
    }

    #[cfg(target_os = "macos")]
    pub fn attach(builder: WebViewBuilder<'_>, window: &Window) -> wry::Result<WebView> {
        builder.build(window)
    }

    /// The menu bar. macOS sends Cmd+C, Cmd+V and the others to the page only
    /// when a menu has them.
    #[cfg(target_os = "macos")]
    pub fn menu() -> Result<muda::Menu, muda::Error> {
        use muda::{Menu, PredefinedMenuItem as Item, Submenu};
        let app = Submenu::with_items(
            "Lilyzono",
            true,
            &[
                &Item::about(None, None),
                &Item::separator(),
                &Item::hide(None),
                &Item::hide_others(None),
                &Item::show_all(None),
                &Item::separator(),
                &Item::quit(None),
            ],
        )?;
        let edit = Submenu::with_items(
            "Edit",
            true,
            &[
                &Item::undo(None),
                &Item::redo(None),
                &Item::separator(),
                &Item::cut(None),
                &Item::copy(None),
                &Item::paste(None),
                &Item::select_all(None),
            ],
        )?;
        let window = Submenu::with_items(
            "Window",
            true,
            &[
                &Item::minimize(None),
                &Item::maximize(None),
                &Item::fullscreen(None),
            ],
        )?;
        let menu = Menu::with_items(&[&app, &edit, &window])?;
        menu.init_for_nsapp();
        Ok(menu)
    }
}
