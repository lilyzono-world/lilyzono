//! Serves the native engine to Studio at https://lilyzono-engine.localhost.
//!
//! WebView2 hands these requests to the app instead of the network, for this
//! WebView only; on Linux and macOS they arrive through server.rs. The engine accepts tensors and returns tensors: it never
//! reads or writes user files, and refuses requests from other origins.

use crate::platform;
use lilyzono_engine::{Engine, Request, Response};
use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    sync::{Arc, OnceLock},
    time::{Instant, SystemTime, UNIX_EPOCH},
};

pub const SCHEME: &str = "lilyzono-engine";

static LOG: OnceLock<PathBuf> = OnceLock::new();

/// One line per request in `engine/engine.log` of the app's data folder, so a
/// slow page or a fallback can be traced. The log restarts above 1 MB.
fn log(line: &str) {
    let Some(path) = LOG.get() else { return };
    if fs::metadata(path).is_ok_and(|m| m.len() > 1 << 20) {
        let _ = fs::remove_file(path);
    }
    let seconds = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs());
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(file, "{seconds} {line}");
    }
}

/// ONNX Runtime ships with the app; a copy under the app's data
/// folder is used when the app was unpacked without it.
pub fn create(home: &Path) -> Arc<Engine> {
    let (installed, models) = lilyzono_engine::default_paths(home);
    if let Some(dir) = models.parent() {
        let _ = fs::create_dir_all(dir);
        let _ = LOG.set(dir.join("engine.log"));
    }
    let bundled =
        platform::packaged(&lilyzono_engine::runtime_file()).filter(|path| path.is_file());
    let runtime = bundled.unwrap_or(installed);
    let engine = Engine::with_packs(runtime, models, lilyzono_engine::packs_dir(home));
    log(&format!("start runtime={}", engine.runtime().display()));
    engine
}

/// Runs one request and notes it in the log.
pub fn answer(engine: &Arc<Engine>, request: Request) -> Response {
    let started = Instant::now();
    let target = format!("{} {}?{}", request.method, request.path, request.query);
    let reply = engine.handle(request);
    let header = |name: &str| {
        reply
            .headers
            .iter()
            .find(|(k, _)| *k == name)
            .map_or("-", |(_, v)| v.as_str())
    };
    let detail = if reply.status >= 400 {
        String::from_utf8_lossy(&reply.body[..reply.body.len().min(300)]).into_owned()
    } else if target.starts_with("GET /status") {
        String::from_utf8_lossy(&reply.body).into_owned()
    } else {
        String::new()
    };
    log(&format!(
        "{target} {} {:.0}ms provider={} {detail}",
        reply.status,
        started.elapsed().as_secs_f64() * 1000.0,
        header("X-Engine-Provider"),
    ));
    reply
}

#[cfg(windows)]
pub fn serve(
    engine: &Arc<Engine>,
    request: wry::http::Request<Vec<u8>>,
    responder: wry::RequestAsyncResponder,
) {
    use wry::http;
    let (parts, body) = request.into_parts();
    let request = Request {
        method: parts.method.to_string(),
        path: parts.uri.path().to_string(),
        query: parts.uri.query().unwrap_or_default().to_string(),
        origin: parts
            .headers
            .get(http::header::ORIGIN)
            .and_then(|value| value.to_str().ok())
            .map(str::to_string),
        body,
    };
    let engine = Arc::clone(engine);
    // Inference takes seconds; never block the window's thread.
    std::thread::spawn(move || {
        let reply = answer(&engine, request);
        let mut response = http::Response::builder().status(reply.status);
        for (name, value) in reply.headers {
            response = response.header(name, value);
        }
        let response = response
            .body(reply.body)
            .unwrap_or_else(|_| http::Response::new(b"Engine response error".to_vec()));
        responder.respond(response);
    });
}
