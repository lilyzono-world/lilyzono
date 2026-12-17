//! Loopback-only image inference. No filesystem paths, commands or remote URLs in the API.
use std::{io::Cursor, sync::Arc, time::Instant};

use anyhow::{Context, Result, ensure};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Multipart, Request, State},
    http::{HeaderValue, Method, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use image::{DynamicImage, ImageFormat, ImageReader};
use koharu_ml::{
    koharu_layout_highres::{Kind, KoharuLayoutHighres, Options},
    lama::Lama,
};
use serde_json::{Value, json};
use tokio::sync::{RwLock, mpsc, oneshot};

const PORT: u16 = 16344;
const REVISION: &str = "3fb220a6-native-v1";
const MAX_PIXELS: u64 = 24_000_000;

struct Job {
    image: Vec<u8>,
    mask: Option<Vec<u8>>,
    reply: oneshot::Sender<Result<Output>>,
}
enum Output {
    Layout(Value),
    Png(Vec<u8>, u128),
}
#[derive(Clone)]
struct App {
    jobs: mpsc::Sender<Job>,
    status: Arc<RwLock<Value>>,
}

fn png(image: &DynamicImage) -> Result<Vec<u8>> {
    let mut output = Cursor::new(Vec::new());
    image.write_to(&mut output, ImageFormat::Png)?;
    Ok(output.into_inner())
}

fn decode(bytes: &[u8]) -> Result<DynamicImage> {
    let reader = ImageReader::new(Cursor::new(bytes)).with_guessed_format()?;
    let (w, h) = reader.into_dimensions()?;
    ensure!(
        w > 0 && h > 0 && u64::from(w) * u64::from(h) <= MAX_PIXELS,
        "Image must contain between 1 and 24 million pixels"
    );
    let mut reader = ImageReader::new(Cursor::new(bytes)).with_guessed_format()?;
    let mut limits = image::Limits::default();
    limits.max_alloc = Some(256 * 1024 * 1024);
    reader.limits(limits);
    Ok(reader.decode()?)
}

fn run_job(
    job: &Job,
    layout: &mut Option<KoharuLayoutHighres>,
    lama: &mut Option<Lama>,
    runtime: &tokio::runtime::Handle,
    status: &Arc<RwLock<Value>>,
) -> Result<Output> {
    let started = Instant::now();
    let image = decode(&job.image)?;
    let mask = job
        .mask
        .as_ref()
        .map(|bytes| decode(bytes).map(|image| image.to_luma8()))
        .transpose()?;
    if let Some(mask) = &mask {
        ensure!(
            image.width() == mask.width() && image.height() == mask.height(),
            "Mask dimensions differ from image"
        );
    }
    let device = runtime.block_on(koharu_runtime::device())?;
    let compute = match device.backend {
        koharu_runtime::Backend::Cuda { .. } => "cuda",
        koharu_runtime::Backend::Rocm { .. } => "hip",
        koharu_runtime::Backend::Metal => "metal",
        _ => "cpu",
    };
    if status.blocking_read()["state"] != "ready" {
        eprintln!(
            "LibTorch compute: {compute}; detected device: {}",
            device.description
        );
        if compute == "cpu" {
            eprintln!(
                "Vision models run on CPU. CUDA needs a compatible NVIDIA driver (CUDA 13.3 for this runtime)."
            );
        }
    }
    *status.blocking_write() = json!({"device":device, "compute":compute, "state":"ready"});
    if let Some(mask) = &mask {
        if lama.is_none() {
            *lama = Some(runtime.block_on(Lama::load(device))?);
        }
        let output = lama.as_ref().unwrap().inference(&image, mask)?;
        return Ok(Output::Png(
            png(&DynamicImage::ImageRgb8(output))?,
            started.elapsed().as_millis(),
        ));
    }
    if layout.is_none() {
        *layout = Some(runtime.block_on(KoharuLayoutHighres::load(device))?);
    }
    let ready = Instant::now();
    // Same thresholds as Lilyzono's ONNX export, for a fair backend comparison.
    let found = layout.as_ref().unwrap().inference(
        &image,
        &Options {
            text: Some(0.25),
            onomatopoeia: Some(0.3),
            bubble: Some(0.5),
            panel: Some(0.4),
        },
    )?;
    let inference_ms = ready.elapsed().as_millis();
    let found = found.layout(&image.to_rgb8());
    let mut entries = Vec::new();
    for item in &found.lettering {
        let mask = &item.mask;
        let gray = image::GrayImage::from_raw(mask.width, mask.height, mask.pixels.clone())
            .context("Invalid model mask")?;
        entries.push(json!({
            "label": if item.kind == Kind::Text {0} else {1}, "score":item.score, "box":item.bbox,
            "mask": {"x":mask.x,"y":mask.y,"width":mask.width,"height":mask.height,"png":STANDARD.encode(png(&DynamicImage::ImageLuma8(gray))?)},
            "balloon":item.bubble.map(|i| found.bubbles[i].bbox),
            "panel":item.panel.map(|i| found.panels[i].bbox)
        }));
    }
    Ok(Output::Layout(
        json!({"entries":entries,"width":found.width,"height":found.height,
        "metrics":{"backend":"libtorch", "compute":compute,"device":device,"inferenceMs":inference_ms,"totalMs":started.elapsed().as_millis(),"blocks":entries.len()}}),
    ))
}

async fn health(State(app): State<App>) -> Json<Value> {
    Json(
        json!({"server":"lilyzono-native","protocol":1,"revision":REVISION,"runtime":*app.status.read().await}),
    )
}

async fn submit(
    app: App,
    mut multipart: Multipart,
    inpaint: bool,
) -> Result<Response, (StatusCode, Json<Value>)> {
    let bad = |message: String| (StatusCode::BAD_REQUEST, Json(json!({"error":message})));
    let mut image = None;
    let mut mask = None;
    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| bad(e.to_string()))?
    {
        let name = field.name().unwrap_or("").to_owned();
        let bytes = field
            .bytes()
            .await
            .map_err(|e| bad(e.to_string()))?
            .to_vec();
        match name.as_str() {
            "image" if image.is_none() => image = Some(bytes),
            "mask" if inpaint && mask.is_none() => mask = Some(bytes),
            _ => return Err(bad("Unexpected or duplicate field".into())),
        }
    }
    let image = image.ok_or_else(|| bad("Missing image".into()))?;
    if inpaint && mask.is_none() {
        return Err(bad("Missing mask".into()));
    }
    let (reply, response) = oneshot::channel();
    app.jobs.try_send(Job { image, mask, reply }).map_err(|_| {
        (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({"error":"Backend is busy; retry when the current page finishes"})),
        )
    })?;
    let output = tokio::time::timeout(std::time::Duration::from_secs(900), response)
        .await
        .map_err(|_| {
            (
                StatusCode::GATEWAY_TIMEOUT,
                Json(json!({"error":"Native processing timed out"})),
            )
        })?
        .map_err(|_| {
            (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(json!({"error":"Native worker stopped; restart Lilyzono Native"})),
            )
        })?
        .map_err(|e| {
            (
                StatusCode::UNPROCESSABLE_ENTITY,
                Json(json!({"error":format!("{e:#}")})),
            )
        })?;
    Ok(match output {
        Output::Layout(value) => Json(value).into_response(),
        Output::Png(bytes, ms) => (
            [
                ("content-type", "image/png".to_string()),
                ("x-inference-ms", ms.to_string()),
            ],
            bytes,
        )
            .into_response(),
    })
}

fn allowed_origin(origin: &str) -> bool {
    if origin == "https://lilyzono.pages.dev" {
        return true;
    }
    ["http://127.0.0.1:", "http://localhost:"]
        .iter()
        .any(|prefix| {
            origin
                .strip_prefix(prefix)
                .is_some_and(|port| port.parse::<u16>().is_ok_and(|n| n > 0))
        })
}

async fn guard(request: Request, next: Next) -> Response {
    let host_ok = request
        .headers()
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|host| {
            host == format!("127.0.0.1:{PORT}") || host == format!("localhost:{PORT}")
        });
    let origin = request.headers().get(header::ORIGIN).cloned();
    if !host_ok
        || origin
            .as_ref()
            .is_some_and(|v| !v.to_str().is_ok_and(allowed_origin))
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    if request.method() == Method::POST
        && request
            .headers()
            .get("x-lilyzono-native")
            .and_then(|v| v.to_str().ok())
            != Some("1")
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    let mut response = if request.method() == Method::OPTIONS {
        StatusCode::NO_CONTENT.into_response()
    } else {
        next.run(request).await
    };
    let headers = response.headers_mut();
    if let Some(origin) = origin {
        headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
    }
    headers.insert(header::VARY, HeaderValue::from_static("Origin"));
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_METHODS,
        HeaderValue::from_static("GET, POST, OPTIONS"),
    );
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_HEADERS,
        HeaderValue::from_static("content-type, x-lilyzono-native"),
    );
    headers.insert(
        header::ACCESS_CONTROL_EXPOSE_HEADERS,
        HeaderValue::from_static("x-inference-ms"),
    );
    headers.insert(
        "access-control-allow-private-network",
        HeaderValue::from_static("true"),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt().with_env_filter("info").init();
    let (jobs, mut queue) = mpsc::channel::<Job>(2);
    let status = Arc::new(RwLock::new(json!({"state":"idle"})));
    let app = App {
        jobs,
        status: status.clone(),
    };
    let runtime = tokio::runtime::Handle::current();
    std::thread::Builder::new()
        .name("lilyzono-inference".into())
        .stack_size(16 * 1024 * 1024)
        .spawn(move || {
            let (mut layout, mut lama) = (None, None);
            while let Some(job) = queue.blocking_recv() {
                if job.reply.is_closed() {
                    continue;
                }
                let result = run_job(&job, &mut layout, &mut lama, &runtime, &status);
                if let Err(error) = &result {
                    eprintln!("{error:#}");
                }
                let _ = job.reply.send(result);
            }
        })?;
    let routes = Router::new()
        .route("/health", get(health))
        .route(
            "/layout",
            post(|State(app): State<App>, body: Multipart| submit(app, body, false)),
        )
        .route(
            "/inpaint",
            post(|State(app): State<App>, body: Multipart| submit(app, body, true)),
        )
        .layer(DefaultBodyLimit::max(32 * 1024 * 1024))
        .layer(middleware::from_fn(guard))
        .with_state(app);
    let listener = tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, PORT)).await?;
    eprintln!("Lilyzono Native: http://127.0.0.1:{PORT} — open https://lilyzono.pages.dev");
    axum::serve(listener, routes)
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_origin_allowlist() {
        for good in [
            "https://lilyzono.pages.dev",
            "http://127.0.0.1:8000",
            "http://localhost:16342",
        ] {
            assert!(allowed_origin(good));
        }
        for bad in [
            "null",
            "https://evil.test",
            "https://lilyzono.pages.dev.evil.test",
            "http://localhost:1@evil.test",
            "http://127.0.0.1:0",
            "http://localhost:8000/path",
        ] {
            assert!(!allowed_origin(bad));
        }
    }
    #[test]
    fn decode_rejects_non_images() {
        assert!(decode(b"not an image").is_err());
    }
}
