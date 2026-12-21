//! Studio, carried by the app in `studio.pack` next to `Lilyzono.exe`.
//!
//! The pack is a ZIP whose entries are named after the address they answer,
//! such as `lilyzono.pages.dev/index.html`. WebView2 hands requests for the
//! hosts in [`HOSTS`] to the app instead of the network, for this WebView only,
//! so Studio opens without a connection. It keeps the website's address: that is
//! where drafts, fonts, settings and downloaded models of earlier versions are
//! stored.

use std::{
    fs::File,
    io::{self, Read, Seek},
    path::Path,
    sync::Mutex,
};
use zip::{ZipArchive, result::ZipError};

pub const PACK: &str = "studio.pack";
pub const SITE: &str = "lilyzono.pages.dev";
/// Everything Studio loads while starting: itself, its web fonts and the one
/// ONNX Runtime file the website takes from a CDN.
pub const HOSTS: [&str; 4] = [
    SITE,
    "fonts.googleapis.com",
    "fonts.gstatic.com",
    "cdn.jsdelivr.net",
];

#[derive(Debug, PartialEq)]
pub struct Reply {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

pub struct Studio<R = File> {
    archive: Mutex<ZipArchive<R>>,
    /// What the website sends with every page (`_headers`): isolation for WASM
    /// threads and the content security policy.
    headers: Vec<(String, String)>,
}

impl Studio<File> {
    pub fn open(path: &Path) -> io::Result<Self> {
        Self::new(File::open(path)?)
    }
}

impl<R: Read + Seek> Studio<R> {
    pub fn new(reader: R) -> io::Result<Self> {
        let mut archive = ZipArchive::new(reader).map_err(io::Error::other)?;
        let text = read(&mut archive, &format!("{SITE}/_headers"))?
            .ok_or_else(|| io::Error::other("the Studio pack has no _headers"))?;
        let headers = page_headers(&String::from_utf8_lossy(&text));
        if archive
            .index_for_name(&format!("{SITE}/index.html"))
            .is_none()
        {
            return Err(io::Error::other("the Studio pack has no index.html"));
        }
        Ok(Self {
            archive: Mutex::new(archive),
            headers,
        })
    }

    /// Answers one request. `query` has no leading `?`.
    pub fn get(&self, host: &str, path: &str, query: &str) -> Reply {
        let mut headers = if host == SITE {
            self.headers.clone()
        } else {
            // Fonts and WASM are read across origins.
            vec![("Access-Control-Allow-Origin".into(), "*".into())]
        };
        let name = entry_name(host, path, query);
        let found = name.as_deref().map(|name| {
            // A panic while reading leaves nothing half-written in the archive.
            let mut archive = self.archive.lock().unwrap_or_else(|e| e.into_inner());
            read(&mut archive, name)
        });
        let (status, kind, body) = match found {
            Some(Ok(Some(body))) => (200, content_type(name.as_deref().unwrap_or_default()), body),
            Some(Err(error)) => (
                500,
                "text/plain; charset=utf-8",
                format!("{PACK}: {error}").into_bytes(),
            ),
            Some(Ok(None)) | None => (404, "text/plain; charset=utf-8", b"Not found".to_vec()),
        };
        headers.push(("Content-Type".into(), kind.into()));
        // The files change with the app, not with their address.
        headers.push(("Cache-Control".into(), "no-cache".into()));
        Reply {
            status,
            headers,
            body,
        }
    }
}

fn read<R: Read + Seek>(archive: &mut ZipArchive<R>, name: &str) -> io::Result<Option<Vec<u8>>> {
    let mut entry = match archive.by_name(name) {
        Ok(entry) => entry,
        Err(ZipError::FileNotFound) => return Ok(None),
        Err(error) => return Err(io::Error::other(error)),
    };
    let mut bytes = Vec::with_capacity(entry.size() as usize);
    entry.read_to_end(&mut bytes)?;
    Ok(Some(bytes))
}

/// The pack entry for an address; `None` for what the website does not serve
/// as a file either (its settings files and functions).
fn entry_name(host: &str, path: &str, query: &str) -> Option<String> {
    if !HOSTS.contains(&host) {
        return None;
    }
    // Google Fonts picks the stylesheet by its query.
    if host == "fonts.googleapis.com" {
        return Some(format!("{host}{path}?{query}"));
    }
    if host == SITE && path.starts_with("/_") {
        return None;
    }
    let index = if path.ends_with('/') {
        "index.html"
    } else {
        ""
    };
    Some(format!("{host}{path}{index}"))
}

/// The headers of the `/*` block in a Cloudflare Pages `_headers` file. HSTS is
/// left out: no connection is made here.
fn page_headers(text: &str) -> Vec<(String, String)> {
    text.lines()
        .skip_while(|line| line.trim_end() != "/*")
        .skip(1)
        .take_while(|line| line.starts_with(char::is_whitespace))
        .filter_map(|line| line.trim().split_once(':'))
        .map(|(name, value)| (name.to_string(), value.trim().to_string()))
        .filter(|(name, _)| !name.eq_ignore_ascii_case("Strict-Transport-Security"))
        .collect()
}

fn content_type(name: &str) -> &'static str {
    if name.starts_with("fonts.googleapis.com/") {
        return "text/css; charset=utf-8";
    }
    match name.rsplit('.').next().unwrap_or_default() {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "wasm" => "application/wasm",
        "json" => "application/json",
        "webmanifest" => "application/manifest+json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "ico" => "image/x-icon",
        "ttf" => "font/ttf",
        "woff2" => "font/woff2",
        "txt" | "md" => "text/plain; charset=utf-8",
        "xml" => "application/xml",
        _ => "application/octet-stream",
    }
}

/// The name under which wry hands over requests for `https://{host}/`: it
/// matches `https://{name}.*`, so everything up to the last dot.
pub fn protocol(host: &str) -> &str {
    host.rsplit_once('.').map_or(host, |(name, _)| name)
}

#[cfg(windows)]
pub fn serve(
    studio: &std::sync::Arc<Studio>,
    host: &'static str,
    request: &wry::http::Request<Vec<u8>>,
    responder: wry::RequestAsyncResponder,
) {
    use wry::http::{Method, Response};
    // wry turns https://lilyzono.pages.dev/x into lilyzono.pages://dev/x.
    let top = host.rsplit('.').next().unwrap_or_default();
    let (method, uri) = (request.method().clone(), request.uri().clone());
    let studio = std::sync::Arc::clone(studio);
    // Unpacking the larger files takes a moment; never block the window's thread.
    std::thread::spawn(move || {
        let reply = if uri.host() != Some(top) || !matches!(method, Method::GET | Method::HEAD) {
            studio.get("", "", "")
        } else {
            studio.get(host, uri.path(), uri.query().unwrap_or_default())
        };
        let mut response = Response::builder().status(reply.status);
        for (name, value) in &reply.headers {
            response = response.header(name, value);
        }
        responder.respond(
            response
                .body(reply.body)
                .unwrap_or_else(|_| Response::new(b"Studio response error".to_vec())),
        );
    });
}

/// Removes the website's service worker from the profile, then calls `done`.
/// Versions up to 0.8.0 opened the website, whose worker would keep answering
/// with the copy it saved then. Nothing else in the profile is touched.
///
/// Studio then registers the worker in the pack, and needs it: WebView2 does not
/// hand over the script of a worker started by another worker (HighRes, the
/// threads of ONNX Runtime) unless the request passes through a service worker.
#[cfg(windows)]
pub fn forget_service_workers(
    view: &wry::WebView,
    done: impl FnOnce() + 'static,
) -> windows_core::Result<()> {
    use webview2_com::{
        ClearBrowsingDataCompletedHandler,
        Microsoft::Web::WebView2::Win32::{
            COREWEBVIEW2_BROWSING_DATA_KINDS_SERVICE_WORKERS, ICoreWebView2_13,
            ICoreWebView2Profile2,
        },
    };
    use windows_core::Interface;
    use wry::WebViewExtWindows;
    let handler = ClearBrowsingDataCompletedHandler::create(Box::new(move |_| {
        done();
        Ok(())
    }));
    // SAFETY: called on the thread that created the WebView, as WebView2 requires.
    unsafe {
        view.webview()
            .cast::<ICoreWebView2_13>()?
            .Profile()?
            .cast::<ICoreWebView2Profile2>()?
            .ClearBrowsingData(COREWEBVIEW2_BROWSING_DATA_KINDS_SERVICE_WORKERS, &handler)
    }
}

/// Restores WebView2's default download dialog so Studio exports show progress,
/// the saved file name and Open / Show in folder actions.
///
/// `wry`'s default `download_started_handler` returns `true` and marks every
/// download `Handled`, which suppresses WebView2's download UI. Registering a
/// second `DownloadStarting` handler after `build()` runs after `wry`'s handler
/// and clears `Handled` back to `false` unless the download was cancelled.
#[cfg(windows)]
pub fn show_download_dialog(view: &wry::WebView) -> windows_core::Result<()> {
    use webview2_com::{
        DownloadStartingEventHandler, Microsoft::Web::WebView2::Win32::ICoreWebView2_4,
    };
    use windows_core::{BOOL, Interface};
    use wry::WebViewExtWindows;

    let handler = DownloadStartingEventHandler::create(Box::new(|_, args| {
        if let Some(args) = args {
            let mut cancelled = BOOL(0);
            // SAFETY: `args` is a valid WebView2 COM event object on the UI thread.
            unsafe {
                args.Cancel(&mut cancelled)?;
                if !cancelled.as_bool() {
                    args.SetHandled(false)?;
                }
            }
        }
        Ok(())
    }));
    let mut token = 0;
    // SAFETY: called on the thread that created the WebView, as WebView2 requires.
    unsafe {
        view.webview()
            .cast::<ICoreWebView2_4>()?
            .add_DownloadStarting(&handler, &mut token)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Write};

    fn pack(entries: &[(&str, &[u8])]) -> Cursor<Vec<u8>> {
        let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for (name, data) in entries {
            writer
                .start_file(*name, zip::write::SimpleFileOptions::default())
                .unwrap();
            writer.write_all(data).unwrap();
        }
        writer.finish().unwrap()
    }

    const HEADERS: &[u8] = b"# note\n/*\n  Cross-Origin-Opener-Policy: same-origin\n  Content-Security-Policy: default-src 'none'; connect-src https:\n  Strict-Transport-Security: max-age=1\n\n/assets/*\n  Cache-Control: public\n";

    fn studio() -> Studio<Cursor<Vec<u8>>> {
        Studio::new(pack(&[
            ("lilyzono.pages.dev/_headers", HEADERS),
            ("lilyzono.pages.dev/index.html", b"home"),
            ("lilyzono.pages.dev/read/index.html", b"read"),
            ("lilyzono.pages.dev/assets/a.wasm", b"wasm"),
            ("fonts.googleapis.com/css2?family=Lora&display=swap", b"css"),
            ("cdn.jsdelivr.net/npm/x@1/dist/o.wasm", b"ort"),
        ]))
        .unwrap()
    }

    fn header<'r>(reply: &'r Reply, name: &str) -> Option<&'r str> {
        reply
            .headers
            .iter()
            .find(|(n, _)| n == name)
            .map(|(_, v)| v.as_str())
    }

    #[test]
    fn pages_come_from_the_pack_with_the_headers_of_the_website() {
        let studio = studio();
        let home = studio.get(SITE, "/", "shell=desktop");
        assert_eq!((home.status, home.body.as_slice()), (200, &b"home"[..]));
        assert_eq!(
            header(&home, "Content-Type"),
            Some("text/html; charset=utf-8")
        );
        assert_eq!(
            header(&home, "Cross-Origin-Opener-Policy"),
            Some("same-origin")
        );
        assert_eq!(
            header(&home, "Content-Security-Policy"),
            Some("default-src 'none'; connect-src https:")
        );
        assert_eq!(header(&home, "Strict-Transport-Security"), None);
        assert_eq!(header(&home, "Cache-Control"), Some("no-cache"));
        assert_eq!(studio.get(SITE, "/read/", "").body, b"read");
        let wasm = studio.get(SITE, "/assets/a.wasm", "v=1");
        assert_eq!(
            (wasm.status, header(&wasm, "Content-Type")),
            (200, Some("application/wasm"))
        );
    }

    #[test]
    fn fonts_and_the_runtime_are_readable_across_origins() {
        let studio = studio();
        let css = studio.get("fonts.googleapis.com", "/css2", "family=Lora&display=swap");
        assert_eq!((css.status, css.body.as_slice()), (200, &b"css"[..]));
        assert_eq!(
            header(&css, "Content-Type"),
            Some("text/css; charset=utf-8")
        );
        assert_eq!(header(&css, "Access-Control-Allow-Origin"), Some("*"));
        assert_eq!(
            studio
                .get("cdn.jsdelivr.net", "/npm/x@1/dist/o.wasm", "")
                .body,
            b"ort"
        );
        assert_eq!(
            studio
                .get("fonts.googleapis.com", "/css2", "family=Other")
                .status,
            404
        );
    }

    #[test]
    fn anything_else_is_not_found() {
        let studio = studio();
        for (host, path) in [
            (SITE, "/missing.js"),
            (SITE, "/_headers"),
            (SITE, "/api/raw/x"),
            ("example.org", "/index.html"),
            ("", ""),
        ] {
            assert_eq!(studio.get(host, path, "").status, 404, "{host}{path}");
        }
    }

    #[test]
    fn a_pack_without_studio_is_refused() {
        assert!(Studio::new(pack(&[("lilyzono.pages.dev/index.html", b"x")])).is_err());
        assert!(Studio::new(pack(&[("lilyzono.pages.dev/_headers", HEADERS)])).is_err());
        assert!(Studio::new(Cursor::new(b"not a zip".to_vec())).is_err());
    }

    #[test]
    fn protocol_names_cover_only_their_host() {
        assert_eq!(
            HOSTS.map(protocol),
            [
                "lilyzono.pages",
                "fonts.googleapis",
                "fonts.gstatic",
                "cdn.jsdelivr"
            ]
        );
    }
}
