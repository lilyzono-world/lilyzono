//! Saves an export as a folder of files.
//!
//! A web page can only hand WebView2 one file at a time, so Studio sends the
//! pages here (https://lilyzono-save.localhost) one after another. The app
//! chooses the place, Downloads or a folder picked in a Windows dialog, and
//! never writes over a file that is there. Only pictures, PDF and CBZ files
//! are written, and only Studio may ask.

use lilyzono_engine::ALLOWED_ORIGINS;
use serde_json::{Value, json};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Write},
    path::{Path, PathBuf},
    sync::{Mutex, PoisonError},
};

pub const SCHEME: &str = "lilyzono-save";

const EXTENSIONS: [&str; 4] = ["png", "psd", "pdf", "cbz"];
/// Characters kept of a name. Windows allows 255 UTF-16 units.
const NAME_LIMIT: usize = 120;

type Reply = Result<Value, (u16, String)>;

/// One export being written.
struct Job {
    id: u32,
    /// Where the files go: the folder made for them, or the one that was chosen.
    folder: PathBuf,
    /// The path Studio is sending now, whose further parts are appended.
    current: Option<(String, File)>,
    files: Vec<PathBuf>,
    /// Folders made for this export, outer ones first.
    folders: Vec<PathBuf>,
}

impl Job {
    /// Removes what was written, and nothing else.
    fn discard(self) {
        let Job {
            current,
            files,
            folders,
            ..
        } = self;
        drop(current);
        for file in files {
            let _ = fs::remove_file(file);
        }
        // Leaves a folder that holds something else.
        for folder in folders.iter().rev() {
            let _ = fs::remove_dir(folder);
        }
    }
}

#[derive(Default)]
struct State {
    started: u32,
    job: Option<Job>,
    /// The folder of the last finished export, for "Open folder".
    last: Option<PathBuf>,
}

type Pick = Box<dyn Fn(&Path) -> Option<PathBuf> + Send + Sync>;

pub struct Saver {
    downloads: Option<PathBuf>,
    pick: Pick,
    state: Mutex<State>,
}

/// A name Windows accepts, or None when nothing is left of it.
fn clean(name: &str) -> Option<String> {
    let name: String = name
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
            c if c.is_control() => '_',
            c => c,
        })
        .collect();
    let name = name.trim().trim_end_matches(['.', ' ']);
    let (stem, extension) = match name.rsplit_once('.') {
        Some((stem, extension)) if extension.len() <= 4 => (stem, format!(".{extension}")),
        _ => (name, String::new()),
    };
    let stem: String = stem.chars().take(NAME_LIMIT).collect();
    let stem = stem.trim_end();
    if stem.is_empty() {
        return None;
    }
    // Names of devices, also with an extension: "con.png" is the console.
    let device = stem.split('.').next().unwrap_or(stem).trim_end();
    let device = device.to_ascii_uppercase();
    let reserved = matches!(device.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (device.len() == 4
            && (device.starts_with("COM") || device.starts_with("LPT"))
            && device.ends_with(|c: char| c.is_ascii_digit()));
    Some(format!(
        "{}{stem}{extension}",
        if reserved { "_" } else { "" }
    ))
}

/// Calls `make` with "name", then "name (2)", until one is free.
fn unique<T>(
    parent: &Path,
    name: &str,
    make: impl Fn(&Path) -> io::Result<T>,
) -> io::Result<(PathBuf, T)> {
    let (stem, extension) = match name.rsplit_once('.') {
        Some((stem, extension)) if EXTENSIONS.contains(&extension) => {
            (stem, format!(".{extension}"))
        }
        _ => (name, String::new()),
    };
    for copy in 1..10_000 {
        let path = parent.join(match copy {
            1 => name.to_string(),
            _ => format!("{stem} ({copy}){extension}"),
        });
        match make(&path) {
            Ok(made) => return Ok((path, made)),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error),
        }
    }
    Err(io::ErrorKind::AlreadyExists.into())
}

fn failed(error: io::Error) -> (u16, String) {
    (500, error.to_string())
}

fn refuse<T>(why: &str) -> Result<T, (u16, String)> {
    Err((400, why.into()))
}

impl Saver {
    pub fn new(downloads: Option<PathBuf>, pick: Pick) -> Self {
        Self {
            downloads,
            pick,
            state: Mutex::default(),
        }
    }

    /// `name`: the folder to make; without it the files go straight into the
    /// chosen place. `ask`: let the user choose that place.
    fn start(&self, name: Option<&str>, ask: bool) -> Reply {
        let place = self.downloads.clone().filter(|dir| dir.is_dir());
        let place = if ask {
            let Some(picked) = (self.pick)(place.as_deref().unwrap_or(Path::new(""))) else {
                return Ok(json!({ "job": null }));
            };
            picked
        } else {
            place.ok_or((500, "Downloads folder not found".to_string()))?
        };
        let (folder, folders) = match name {
            None => (place, Vec::new()),
            Some(name) => {
                let Some(name) = clean(name) else {
                    return refuse("Bad folder name");
                };
                let (folder, ()) =
                    unique(&place, &name, |path| fs::create_dir(path)).map_err(failed)?;
                (folder.clone(), vec![folder])
            }
        };
        let mut state = self.state();
        // Studio was reloaded in the middle of an export.
        if let Some(old) = state.job.take() {
            old.discard();
        }
        state.started += 1;
        let id = state.started;
        state.job = Some(Job {
            id,
            folder,
            current: None,
            files: Vec::new(),
            folders,
        });
        Ok(json!({ "job": id }))
    }

    /// Writes one part of `path`, "page.png" or "chapter/page.png". Parts of
    /// the same file follow one another.
    fn write(&self, id: u32, path: &str, part: &[u8]) -> Reply {
        let mut state = self.state();
        let Some(job) = state.job.as_mut().filter(|job| job.id == id) else {
            return refuse("No such export");
        };
        if job.current.as_ref().is_none_or(|(open, _)| open != path) {
            let names: Option<Vec<String>> = path.split('/').map(clean).collect();
            let (folder, name) = match names.as_deref() {
                Some([name]) => (None, name),
                Some([folder, name]) => (Some(folder), name),
                _ => return refuse("Bad file name"),
            };
            if !name
                .rsplit_once('.')
                .is_some_and(|(_, extension)| EXTENSIONS.contains(&extension))
            {
                return refuse("Bad file type");
            }
            let parent = folder.map_or(job.folder.clone(), |name| job.folder.join(name));
            if folder.is_some() && !job.folders.contains(&parent) {
                fs::create_dir(&parent).map_err(failed)?;
                job.folders.push(parent.clone());
            }
            let (made, file) = unique(&parent, name, |path| {
                OpenOptions::new().write(true).create_new(true).open(path)
            })
            .map_err(failed)?;
            job.files.push(made);
            job.current = Some((path.to_string(), file));
        }
        let (_, file) = job.current.as_mut().expect("opened above");
        file.write_all(part).map_err(failed)?;
        Ok(Value::Null)
    }

    fn finish(&self, id: u32) -> Reply {
        let mut state = self.state();
        let Some(job) = state.job.take_if(|job| job.id == id) else {
            return refuse("No such export");
        };
        let reply = json!({ "folder": job.folder });
        state.last = Some(job.folder);
        Ok(reply)
    }

    fn discard(&self, id: u32) -> Reply {
        if let Some(job) = self.state().job.take_if(|job| job.id == id) {
            job.discard();
        }
        Ok(Value::Null)
    }

    fn open(&self) -> Reply {
        let last = self.state().last.clone().filter(|dir| dir.is_dir());
        let folder = last.ok_or((404, "The folder is no longer there".to_string()))?;
        show(&folder);
        Ok(Value::Null)
    }

    fn state(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn handle(&self, method: &str, path: &str, query: &str, body: &[u8]) -> Reply {
        if method == "OPTIONS" {
            return Ok(Value::Null);
        }
        if method != "POST" {
            return Err((405, "POST only".into()));
        }
        let value = |key: &str| {
            url::form_urlencoded::parse(query.as_bytes())
                .find(|(k, _)| k == key)
                .map(|(_, value)| value.into_owned())
        };
        let id = || value("job").and_then(|id| id.parse().ok()).unwrap_or(0);
        match path {
            "/start" => self.start(value("name").as_deref(), value("ask").is_some()),
            "/write" => self.write(id(), &value("path").unwrap_or_default(), body),
            "/finish" => self.finish(id()),
            "/discard" => self.discard(id()),
            "/open" => self.open(),
            _ => Err((404, "Not found".into())),
        }
    }
}

/// Opens a folder in Explorer. It is one this module saved to, never a path
/// from the page.
fn show(folder: &Path) {
    use std::{ffi::OsStr, os::windows::ffi::OsStrExt, ptr};
    use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};

    let wide = |text: &OsStr| text.encode_wide().chain([0]).collect::<Vec<u16>>();
    let (verb, target) = (wide("explore".as_ref()), wide(folder.as_os_str()));
    // SAFETY: both strings end in a zero and live through the call; the other
    // pointers may be null.
    unsafe {
        ShellExecuteW(
            ptr::null_mut(),
            verb.as_ptr(),
            target.as_ptr(),
            ptr::null(),
            ptr::null(),
            SW_SHOWNORMAL,
        );
    }
}

/// The app's window as the owner of the folder dialog.
struct Owner(isize);

impl wry::raw_window_handle::HasWindowHandle for Owner {
    fn window_handle(
        &self,
    ) -> Result<wry::raw_window_handle::WindowHandle<'_>, wry::raw_window_handle::HandleError> {
        use wry::raw_window_handle::{HandleError, Win32WindowHandle, WindowHandle};
        let window = std::num::NonZeroIsize::new(self.0).ok_or(HandleError::Unavailable)?;
        // SAFETY: the main window lives as long as the app.
        Ok(unsafe { WindowHandle::borrow_raw(Win32WindowHandle::new(window).into()) })
    }
}

impl wry::raw_window_handle::HasDisplayHandle for Owner {
    fn display_handle(
        &self,
    ) -> Result<wry::raw_window_handle::DisplayHandle<'_>, wry::raw_window_handle::HandleError>
    {
        Ok(wry::raw_window_handle::DisplayHandle::windows())
    }
}

/// `window` is the handle of the app's main window.
pub fn create(window: isize) -> std::sync::Arc<Saver> {
    let pick = move |start: &Path| {
        rfd::FileDialog::new()
            .set_parent(&Owner(window))
            .set_directory(start)
            .pick_folder()
    };
    std::sync::Arc::new(Saver::new(dirs::download_dir(), Box::new(pick)))
}

pub fn serve(
    saver: &std::sync::Arc<Saver>,
    request: wry::http::Request<Vec<u8>>,
    responder: wry::RequestAsyncResponder,
) {
    use wry::http::{Response, header};

    let saver = std::sync::Arc::clone(saver);
    // Disks and dialogs take time; never block the window's thread.
    std::thread::spawn(move || {
        let (parts, body) = request.into_parts();
        let studio = parts
            .headers
            .get(header::ORIGIN)
            .is_some_and(|origin| ALLOWED_ORIGINS.iter().any(|allowed| origin == allowed));
        let reply = if studio {
            saver.handle(
                parts.method.as_str(),
                parts.uri.path(),
                parts.uri.query().unwrap_or_default(),
                &body,
            )
        } else {
            Err((403, "Origin not allowed".into()))
        };
        let (status, body) = match reply {
            Ok(value) => (200, value.to_string()),
            Err((status, why)) => (status, why),
        };
        let response = Response::builder()
            .status(status)
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, ALLOWED_ORIGINS[0])
            .header(header::ACCESS_CONTROL_ALLOW_METHODS, "POST")
            .header(header::ACCESS_CONTROL_ALLOW_HEADERS, "Content-Type")
            .header("Cross-Origin-Resource-Policy", "cross-origin")
            .header(header::CACHE_CONTROL, "no-store")
            .body(body.into_bytes())
            .unwrap_or_else(|_| Response::new(Vec::new()));
        responder.respond(response);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn saver(dir: &Path) -> Saver {
        let chosen = dir.join("chosen");
        Saver::new(
            Some(dir.to_path_buf()),
            Box::new(move |_| chosen.is_dir().then(|| chosen.clone())),
        )
    }

    fn post(saver: &Saver, target: &str, body: &[u8]) -> Reply {
        let (path, query) = target.split_once('?').unwrap_or((target, ""));
        saver.handle("POST", path, query, body)
    }

    fn folder(reply: Reply) -> PathBuf {
        reply.unwrap()["folder"].as_str().unwrap().into()
    }

    #[test]
    fn writes_pages_and_chapters_and_never_over_a_folder_that_is_there() {
        let dir = tempfile::tempdir().unwrap();
        let saver = saver(dir.path());
        assert_eq!(post(&saver, "/start?name=png", b"").unwrap()["job"], 1);
        post(&saver, "/write?job=1&path=001.png", b"one").unwrap();
        post(&saver, "/write?job=1&path=001.png", b" and more").unwrap();
        post(
            &saver,
            "/write?job=1&path=Ch%C6%B0%C6%A1ng+2%2F001.png",
            b"two",
        )
        .unwrap();
        post(
            &saver,
            "/write?job=1&path=Ch%C6%B0%C6%A1ng+2%2F002.png",
            b"3",
        )
        .unwrap();
        let first = folder(post(&saver, "/finish?job=1", b""));
        assert_eq!(first, dir.path().join("png"));
        assert_eq!(fs::read(first.join("001.png")).unwrap(), b"one and more");
        assert_eq!(fs::read(first.join("Chương 2/001.png")).unwrap(), b"two");
        assert_eq!(fs::read(first.join("Chương 2/002.png")).unwrap(), b"3");

        assert_eq!(post(&saver, "/start?name=png", b"").unwrap()["job"], 2);
        let late = post(&saver, "/write?job=1&path=002.png", b"x");
        assert_eq!(late.unwrap_err().0, 400, "a finished export stays as it is");
        let second = folder(post(&saver, "/finish?job=2", b""));
        assert_eq!(second, dir.path().join("png (2)"));
    }

    #[test]
    fn a_stopped_export_leaves_nothing_of_its_own_and_everything_else() {
        let dir = tempfile::tempdir().unwrap();
        let saver = saver(dir.path());
        post(&saver, "/start?name=png", b"").unwrap();
        post(&saver, "/write?job=1&path=a%2F001.png", b"one").unwrap();
        post(&saver, "/discard?job=1", b"").unwrap();
        assert!(!dir.path().join("png").exists());

        // The next start clears what a reload of Studio left behind.
        post(&saver, "/start?name=png", b"").unwrap();
        post(&saver, "/write?job=2&path=001.png", b"one").unwrap();
        fs::write(dir.path().join("png/notes.txt"), "mine").unwrap();
        post(&saver, "/start?name=psd", b"").unwrap();
        let left: Vec<_> = fs::read_dir(dir.path().join("png"))
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(left, ["notes.txt"]);
    }

    #[test]
    fn a_chosen_place_takes_single_files_and_keeps_those_with_the_same_name() {
        let dir = tempfile::tempdir().unwrap();
        let saver = saver(dir.path());
        let cancelled = post(&saver, "/start?ask=1", b"").unwrap();
        assert!(cancelled["job"].is_null());
        let chosen = dir.path().join("chosen");
        fs::create_dir(&chosen).unwrap();
        fs::write(chosen.join("a.pdf"), "old").unwrap();
        post(&saver, "/start?ask=1", b"").unwrap();
        post(&saver, "/write?job=1&path=a.pdf", b"new").unwrap();
        post(&saver, "/write?job=1&path=a.pdf", b"er").unwrap();
        assert_eq!(folder(post(&saver, "/finish?job=1", b"")), chosen);
        assert_eq!(fs::read(chosen.join("a.pdf")).unwrap(), b"old");
        assert_eq!(fs::read(chosen.join("a (2).pdf")).unwrap(), b"newer");

        post(&saver, "/start?ask=1", b"").unwrap();
        post(&saver, "/write?job=2&path=b.pdf", b"x").unwrap();
        post(&saver, "/discard?job=2", b"").unwrap();
        assert!(chosen.join("a.pdf").exists() && !chosen.join("b.pdf").exists());
    }

    #[test]
    fn names_stay_inside_the_folder_and_are_ones_windows_accepts() {
        for (name, expected) in [
            ("..", None),
            (" . ", None),
            ("", None),
            ("../x.png", Some(".._x.png")),
            ("C:\\x.png", Some("C__x.png")),
            ("con.png", Some("_con.png")),
            ("COM1", Some("_COM1")),
            ("comic.png", Some("comic.png")),
            ("a?b*.psd", Some("a_b_.psd")),
            ("Chương 1. ", Some("Chương 1")),
            ("第三話.png", Some("第三話.png")),
        ] {
            assert_eq!(clean(name).as_deref(), expected, "{name:?}");
        }
        let long = clean(&format!("{}.png", "あ".repeat(400))).unwrap();
        assert_eq!(long.chars().count(), NAME_LIMIT + 4);

        let dir = tempfile::tempdir().unwrap();
        let saver = saver(dir.path());
        post(&saver, "/start?name=png", b"").unwrap();
        for path in [
            "..%2Fx.png",
            "a%2Fb%2Fx.png",
            "x.exe",
            "x.png.lnk",
            "x",
            "",
            "%2Fx.png",
        ] {
            let reply = post(&saver, &format!("/write?job=1&path={path}"), b"x");
            assert_eq!(reply.unwrap_err().0, 400, "{path}");
        }
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
        assert_eq!(saver.handle("GET", "/open", "", b"").unwrap_err().0, 405);
        assert_eq!(post(&saver, "/open", b"").unwrap_err().0, 404);
    }
}
