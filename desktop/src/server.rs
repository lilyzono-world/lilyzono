//! Studio and the engine on `http://localhost:47653`, for Linux and macOS.
//!
//! WebView2 hands requests for `https://lilyzono.pages.dev` to the app (see
//! studio.rs and engine.rs). WebKit only does that for schemes of its own,
//! whose pages get neither WASM threads nor WebGPU. A server on this computer
//! gives Studio a secure, isolated page there too.
//!
//! The port is fixed because WebKit stores drafts, settings and models under
//! the address. Only programs on this computer can connect, and requests that
//! another website sends through a browser are refused.

use crate::{engine, studio};
use lilyzono_engine::{Engine, Request};
use std::{
    error::Error,
    io::Read,
    sync::{
        Arc, Mutex, OnceLock,
        mpsc::{self, Receiver, RecvTimeoutError},
    },
    thread,
    time::Duration,
};
use tiny_http::{Header, Method, Response, Server};

#[cfg(not(windows))]
pub const PORT: u16 = 47653;
const ENGINE: &str = "/_engine";
const HOST: &str = "/_host/";
/// More than the largest page (16384 x 16384 RGB pixels).
const MAX_BODY: u64 = 1 << 30;

/// Shows a question in a window of the app and returns the answer.
pub type Ask = Box<dyn Fn(String) -> bool + Send + Sync>;

/// wry leaves `window.confirm` unanswered on macOS, which reads as "no", so the
/// app asks instead. The request blocks the page as the browser's dialog does.
/// WebKit gives up on such a request after ten seconds, so the page asks again
/// while the answer is `wait`.
const ASK: &str = "/_ask";
const ASK_SCRIPT: &str = "{
  let asked = Date.now();
  window.confirm = question => {
    const id = ++asked;
    for (;;) {
      const request = new XMLHttpRequest();
      request.open('POST', `/_ask?${id}`, false);
      request.send(String(question ?? ''));
      if (request.responseText !== 'wait') return request.responseText === 'yes';
    }
  };
}
";
const ASK_WAIT: Duration = Duration::from_secs(5);

/// The question on screen: its number and where the answer arrives.
type Asked = Mutex<Option<(String, Receiver<bool>)>>;
static ASKED: Asked = Mutex::new(None);

fn ask_once(
    asked: &Asked,
    ask: &Arc<OnceLock<Ask>>,
    id: &str,
    question: String,
    wait: Duration,
) -> &'static str {
    // Only the page's one thread asks, so nothing else waits for the lock.
    let mut asked = asked.lock().unwrap_or_else(|e| e.into_inner());
    if asked.as_ref().is_none_or(|(current, _)| current != id) {
        let (answer, receiver) = mpsc::channel();
        let ask = Arc::clone(ask);
        thread::spawn(move || {
            let _ = answer.send(ask.get().is_some_and(|ask| ask(question)));
        });
        *asked = Some((id.to_owned(), receiver));
    }
    let answer = match asked.as_ref().map(|(_, r)| r.recv_timeout(wait)) {
        Some(Err(RecvTimeoutError::Timeout)) => return "wait",
        Some(Ok(true)) => "yes",
        _ => "no",
    };
    *asked = None;
    answer
}

type Reply = (u16, Vec<(String, String)>, Vec<u8>);

/// Starts answering and returns Studio's address, without a final slash.
/// Port 0 takes any free port. Pages loaded once `ask` is set use it for
/// `window.confirm`.
pub fn start(
    port: u16,
    files: Arc<studio::Studio>,
    native: Arc<Engine>,
    ask: Arc<OnceLock<Ask>>,
) -> Result<String, Box<dyn Error>> {
    let server = Server::http(("127.0.0.1", port)).map_err(|error| {
        format!("Port {port} is in use. Lilyzono may already be running.\n\n{error}")
    })?;
    let port = server.server_addr().to_ip().map_or(port, |a| a.port());
    let site = format!("http://localhost:{port}");
    let address = site.clone();
    thread::spawn(move || {
        for mut request in server.incoming_requests() {
            let (files, native, site) = (Arc::clone(&files), Arc::clone(&native), site.clone());
            let ask = Arc::clone(&ask);
            // Inference takes seconds; other requests must not wait for it.
            thread::spawn(move || {
                let (status, headers, body) = answer(&mut request, &site, &files, &native, &ask);
                let mut response = Response::from_data(body).with_status_code(status);
                for (name, value) in headers {
                    if let Ok(header) = Header::from_bytes(name, value) {
                        response.add_header(header);
                    }
                }
                // The window may have closed in the meantime.
                let _ = request.respond(response);
            });
        }
    });
    Ok(address)
}

fn answer(
    request: &mut tiny_http::Request,
    site: &str,
    files: &studio::Studio,
    native: &Arc<Engine>,
    ask: &Arc<OnceLock<Ask>>,
) -> Reply {
    let header = |name: &'static str| {
        request
            .headers()
            .iter()
            .find(|h| h.field.equiv(name))
            .map(|h| h.value.as_str())
    };
    if !trusted(
        site,
        header("Host"),
        header("Origin"),
        header("Sec-Fetch-Site"),
    ) {
        return (403, Vec::new(), b"Forbidden".to_vec());
    }
    let url = request.url().to_owned();
    let (path, query) = url.split_once('?').unwrap_or((&url, ""));
    if path == ASK && ask.get().is_some() {
        let mut question = String::new();
        // Anything but a readable question counts as "no".
        let read = request.as_reader().take(4096).read_to_string(&mut question);
        let reply = match read {
            Ok(_) => ask_once(&ASKED, ask, query, question, ASK_WAIT),
            Err(_) => "no",
        };
        return (200, Vec::new(), reply.into());
    }
    if path == "/_ask.js" {
        let kind = ("Content-Type".into(), "text/javascript".into());
        return (200, vec![kind], ASK_SCRIPT.into());
    }
    if let Some(path) = path.strip_prefix(ENGINE).filter(|p| p.starts_with('/')) {
        let mut body = Vec::new();
        if let Err(error) = request.as_reader().take(MAX_BODY).read_to_end(&mut body) {
            return (400, Vec::new(), error.to_string().into_bytes());
        }
        let request = Request {
            method: request.method().to_string(),
            path: path.to_owned(),
            query: query.to_owned(),
            // Checked above; the engine knows Studio by its website address.
            origin: None,
            body,
        };
        let reply = engine::answer(native, request);
        let headers = reply.headers.into_iter().map(|(k, v)| (k.to_owned(), v));
        return (reply.status, headers.collect(), reply.body);
    }
    if !matches!(request.method(), Method::Get | Method::Head) {
        return (405, Vec::new(), b"Method not allowed".to_vec());
    }
    let mut reply = page(files, site, path, query);
    if ask.get().is_some() && reply.body.starts_with(b"<!") {
        let html = String::from_utf8_lossy(&reply.body);
        reply.body = html
            .replacen("<head>", "<head><script src=\"/_ask.js\"></script>", 1)
            .into_bytes();
    }
    (reply.status, reply.headers, reply.body)
}

/// True for requests from Studio itself. A site that points its own name at
/// this computer is caught by `Host`, one that calls this address by the two
/// headers browsers add.
fn trusted(site: &str, host: Option<&str>, origin: Option<&str>, from: Option<&str>) -> bool {
    host.is_some_and(|host| site.strip_prefix("http://") == Some(host))
        && origin.is_none_or(|origin| origin == site)
        && from.is_none_or(|from| matches!(from, "same-origin" | "none"))
}

/// A file of Studio with the addresses it loads from replaced by this server.
fn page(files: &studio::Studio, site: &str, path: &str, query: &str) -> studio::Reply {
    let other = path.strip_prefix(HOST).and_then(|rest| {
        let end = rest.find('/')?;
        Some((&rest[..end], &rest[end..]))
    });
    let mut reply = match other {
        Some((host, path)) => files.get(host, path, query),
        // The service worker keeps Studio for use offline. Here every file is
        // on this computer already, and a kept copy would outlive an update.
        None if path == "/sw.js" => files.get("", "", ""),
        None => files.get(studio::SITE, path, query),
    };
    let mut text = false;
    for (name, value) in &mut reply.headers {
        match name.as_str() {
            "Content-Type" => text = value.starts_with("text/"),
            "Content-Security-Policy" => *value = local(value, site),
            // WebKit does not know `credentialless`; without isolation ONNX
            // Runtime has a single thread.
            "Cross-Origin-Embedder-Policy" => *value = "require-corp".into(),
            _ => {}
        }
    }
    reply
        .headers
        .push(("Cross-Origin-Resource-Policy".into(), "same-origin".into()));
    if text && let Ok(body) = std::str::from_utf8(&reply.body) {
        reply.body = local(body, site).into_bytes();
    }
    reply
}

fn local(text: &str, site: &str) -> String {
    let mut text = text.replace(
        &format!("https://{}.localhost", engine::SCHEME),
        &format!("{site}{ENGINE}"),
    );
    for host in studio::HOSTS.into_iter().filter(|h| *h != studio::SITE) {
        text = text.replace(&format!("https://{host}"), &format!("{site}{HOST}{host}"));
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs::File,
        io::{BufRead, BufReader, Write},
        net::TcpStream,
        path::PathBuf,
    };

    const SITE: &str = "http://localhost:47653";

    #[test]
    fn only_studio_is_answered() {
        let host = Some("localhost:47653");
        assert!(trusted(SITE, host, None, None));
        assert!(trusted(SITE, host, Some(SITE), Some("same-origin")));
        assert!(trusted(SITE, host, None, Some("none")));
        for (host, origin, from) in [
            (None, None, None),
            (Some("example.org"), None, None),
            (Some("localhost:80"), None, None),
            (host, Some("https://example.org"), None),
            (host, Some("https://lilyzono.pages.dev"), None),
            (host, Some("null"), None),
            (host, None, Some("cross-site")),
            (host, None, Some("same-site")),
        ] {
            assert!(
                !trusted(SITE, host, origin, from),
                "{host:?} {origin:?} {from:?}"
            );
        }
    }

    #[test]
    fn addresses_point_to_this_server() {
        assert_eq!(
            local("a(`https://lilyzono-engine.localhost/status`)", SITE),
            "a(`http://localhost:47653/_engine/status`)"
        );
        assert_eq!(
            local("url(https://fonts.gstatic.com/s/a.woff2)", SITE),
            "url(http://localhost:47653/_host/fonts.gstatic.com/s/a.woff2)"
        );
        let kept = "https://lilyzono.pages.dev/ https://huggingface.co/x";
        assert_eq!(local(kept, SITE), kept);
    }

    /// One request over a real connection: status, headers, body.
    fn send(site: &str, method: &str, path: &str, extra: &str) -> (u16, String, Vec<u8>) {
        let host = site.strip_prefix("http://").unwrap();
        let port = host.rsplit(':').next().unwrap();
        let mut stream = TcpStream::connect(format!("127.0.0.1:{port}")).unwrap();
        write!(
            stream,
            "{method} {path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n{extra}\r\n"
        )
        .unwrap();
        let mut reader = BufReader::new(stream);
        let mut head = String::new();
        while !head.ends_with("\r\n\r\n") {
            assert_ne!(reader.read_line(&mut head).unwrap(), 0);
        }
        let mut body = Vec::new();
        reader.read_to_end(&mut body).unwrap();
        (head[9..12].parse().unwrap(), head, body)
    }

    #[test]
    fn a_slow_answer_is_waited_for() {
        let (answer, asked) = mpsc::channel::<bool>();
        let asked = Mutex::new(asked);
        let ask: Arc<OnceLock<Ask>> = Arc::new(OnceLock::new());
        let shown = Asked::default();
        let show = move |_| asked.lock().unwrap().recv().unwrap();
        assert!(ask.set(Box::new(show)).is_ok());
        let once = |id, wait| ask_once(&shown, &ask, id, "?".into(), Duration::from_millis(wait));
        assert_eq!(once("slow", 20), "wait");
        assert_eq!(once("slow", 20), "wait");
        answer.send(true).unwrap();
        // One dialog answered both requests; a new question gets its own.
        assert_eq!(once("slow", 5000), "yes");
        assert_eq!(once("next", 20), "wait");
        answer.send(false).unwrap();
        assert_eq!(once("next", 5000), "no");
    }

    #[test]
    fn studio_and_the_engine_share_one_address() {
        let pack = std::env::temp_dir().join(format!("lilyzono-server-{}", std::process::id()));
        let mut zip = zip::ZipWriter::new(File::create(&pack).unwrap());
        for (name, data) in [
            (
                "lilyzono.pages.dev/_headers",
                "/*\n  Cross-Origin-Embedder-Policy: credentialless\n  Content-Security-Policy: script-src https://cdn.jsdelivr.net/npm/\n",
            ),
            (
                "lilyzono.pages.dev/index.html",
                "https://fonts.googleapis.com/css2?family=A",
            ),
            (
                "lilyzono.pages.dev/read/index.html",
                "<!doctype html><head>",
            ),
            ("lilyzono.pages.dev/sw.js", "worker"),
            ("fonts.googleapis.com/css2?family=A", "css"),
        ] {
            zip.start_file(name, zip::write::SimpleFileOptions::default())
                .unwrap();
            zip.write_all(data.as_bytes()).unwrap();
        }
        zip.finish().unwrap();
        let files = Arc::new(studio::Studio::open(&pack).unwrap());
        let native = Engine::new(
            PathBuf::from("/nonexistent/onnxruntime"),
            std::env::temp_dir(),
        );
        let ask = Arc::new(OnceLock::new());
        let site = start(0, files, native, Arc::clone(&ask)).unwrap();

        let (status, head, body) = send(&site, "GET", "/?shell=desktop", "");
        assert_eq!(status, 200);
        assert!(head.contains("Cross-Origin-Embedder-Policy: require-corp\r\n"));
        assert!(head.contains(&format!(
            "Content-Security-Policy: script-src {site}/_host/cdn.jsdelivr.net/npm/\r\n"
        )));
        let css = format!("{site}/_host/fonts.googleapis.com/css2?family=A");
        assert_eq!(String::from_utf8(body).unwrap(), css);
        let path = css.strip_prefix(&site).unwrap();
        assert_eq!(send(&site, "GET", path, "").2, b"css");
        assert_eq!(send(&site, "GET", "/sw.js", "").0, 404);
        assert_eq!(send(&site, "GET", "/_headers", "").0, 404);
        assert_eq!(send(&site, "PUT", "/", "").0, 405);

        // The engine answers here: it misses the size of the page.
        let empty = "Content-Length: 0\r\n";
        let (status, _, body) = send(&site, "POST", "/_engine/highres/page", empty);
        assert_eq!(
            (status, &body[..]),
            (500, &b"Expected ?width= and ?height="[..])
        );
        assert_eq!(send(&site, "GET", "/_engine/nothing", "").0, 404);
        let other = "Origin: https://example.org\r\n";
        assert_eq!(send(&site, "GET", "/_engine/status", other).0, 403);

        // Without a window to ask in, the browser's own dialog stays.
        assert!(!send(&site, "GET", "/read/", "").2.ends_with(b"</script>"));
        assert_eq!(send(&site, "POST", "/_ask", empty).0, 405);
        assert!(ask.set(Box::new(|text| text == "Close?\r\n")).is_ok());
        let page = send(&site, "GET", "/read/", "").2;
        assert_eq!(
            page,
            b"<!doctype html><head><script src=\"/_ask.js\"></script>"
        );
        // `send` ends with a line break. Left unread it would reset the connection.
        let question = "Content-Length: 8\r\n\r\nClose?";
        assert_eq!(send(&site, "POST", "/_ask?server-1", question).2, b"yes");
        assert_eq!(send(&site, "POST", "/_ask?server-2", empty).2, b"no");
        std::fs::remove_file(pack).unwrap();
    }
}
