//! Serves the native engine to Studio at https://lilyzono-engine.localhost.
//!
//! WebView2 hands these requests to the app instead of the network, for this
//! WebView only. The engine accepts tensors and returns tensors: it never
//! reads or writes user files, and refuses requests from other origins.

use lilyzono_engine::{Engine, Request};
use std::{env, path::Path, sync::Arc, thread};
use wry::{RequestAsyncResponder, http};

pub const SCHEME: &str = "lilyzono-engine";

/// ONNX Runtime ships next to Lilyzono.exe; a copy under the app's data
/// folder is used when the app was unpacked without it.
pub fn create(home: &Path) -> Arc<Engine> {
    let (installed, models) = lilyzono_engine::default_paths(home);
    let bundled = env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.join("onnxruntime.dll")))
        .filter(|path| path.is_file());
    Engine::new(bundled.unwrap_or(installed), models)
}

pub fn serve(
    engine: &Arc<Engine>,
    request: http::Request<Vec<u8>>,
    responder: RequestAsyncResponder,
) {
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
    thread::spawn(move || {
        let reply = engine.handle(request);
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
