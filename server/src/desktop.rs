use std::{
    env,
    net::Ipv4Addr,
    path::{Path, PathBuf},
    process::Command,
};

use axum::{
    Json, Router,
    extract::Request,
    http::{HeaderName, HeaderValue, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::get,
};
use serde_json::json;
use tokio::net::TcpListener;
use tower_http::services::ServeDir;

pub(crate) const PORT: u16 = 16342;
pub(crate) const PHOTOSHOP_PORT: u16 = 16343;

pub fn resource_root() -> std::io::Result<PathBuf> {
    if let Some(folder) = env::current_exe()?.parent()
        && web_root(folder).join("index.html").is_file()
    {
        return Ok(folder.to_path_buf());
    }
    env::current_dir()
}

fn open_browser(url: &str) -> std::io::Result<()> {
    #[cfg(target_os = "windows")]
    let mut command = Command::new("rundll32.exe");
    #[cfg(target_os = "windows")]
    command.arg("url.dll,FileProtocolHandler");
    #[cfg(target_os = "macos")]
    let mut command = Command::new("open");
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let mut command = Command::new("xdg-open");
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    command.arg(url).spawn()?;
    Ok(())
}

/// Packaged builds ship the website as `docs/` beside the executable; a source
/// checkout serves the output of `npm run build` from `dist/site/`.
pub(crate) fn web_root(root: &Path) -> PathBuf {
    let packaged = root.join("docs");
    if packaged.join("index.html").is_file() {
        packaged
    } else {
        root.join("dist/site")
    }
}

fn site(root: &Path, desktop: bool, photoshop: bool) -> Result<Router, Box<dyn std::error::Error>> {
    let docs = web_root(root);
    if !docs.join("index.html").is_file() {
        return Err("Lilyzono needs the built website (run npm run build) or a docs directory beside the executable.".into());
    }

    let policies: Vec<_> = include_str!("../../site/_headers")
        .lines()
        .skip(1)
        .take_while(|line| !line.trim().is_empty())
        .filter_map(|line| line.trim().split_once(": "))
        .map(|(name, val)| Ok((HeaderName::try_from(name)?, HeaderValue::from_str(val)?)))
        .collect::<Result<_, Box<dyn std::error::Error>>>()?;

    let native_text = if photoshop { 3 } else { 0 };
    let mut app = Router::new().route(
        "/api/health",
        get(move || async move {
            Json(json!({
                "ok": true,
                "server": "rust",
                "desktop": desktop,
                "max_pages": 50,
                "photoshop": photoshop,
                "native_jobs": photoshop,
                "native_fonts": photoshop,
                "native_text": native_text
            }))
        }),
    );
    if photoshop {
        app = app.merge(super::photoshop::routes()?);
    }
    Ok(app
        .fallback_service(ServeDir::new(docs))
        .layer(middleware::from_fn(move |request: Request, next: Next| {
            let policies = policies.clone();
            async move {
                let mut response: Response = next.run(request).await;
                response.headers_mut().extend(policies);
                response
            }
        })))
}

async fn run(listener: TcpListener, app: Router) -> Result<(), Box<dyn std::error::Error>> {
    axum::serve(listener, app)
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await?;
    Ok(())
}

pub async fn serve_web(
    root: &Path,
    host: &str,
    port: u16,
) -> Result<(), Box<dyn std::error::Error>> {
    let listener = TcpListener::bind((host, port)).await?;
    eprintln!("Lilyzono Web: http://{}", listener.local_addr()?);
    run(listener, site(root, false, false)?).await
}

pub async fn serve(root: &Path, open: bool) -> Result<(), Box<dyn std::error::Error>> {
    // A stable origin lets the browser reuse the OCR and translation model cache.
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, PORT)).await?;
    run_desktop(
        root,
        listener,
        false,
        open.then(|| format!("http://127.0.0.1:{PORT}/")),
    )
    .await
}

fn photoshop_app(root: &Path, host_str: &str) -> Result<Router, Box<dyn std::error::Error>> {
    let host = HeaderValue::from_str(host_str)?;
    Ok(site(root, true, true)?.layer(middleware::from_fn(
        move |request: Request, next: Next| {
            let valid_host = request.headers().get(header::HOST) == Some(&host);
            async move {
                if !valid_host {
                    return StatusCode::MISDIRECTED_REQUEST.into_response();
                }
                next.run(request).await
            }
        },
    )))
}

async fn wait_for_photoshop_health(
    base: &str,
    native_job: Option<&super::photoshop::Job>,
) -> Result<bool, Box<dyn std::error::Error>> {
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_millis(700))
        .build()?;
    for _ in 0..6 {
        if let Ok(response) = client.get(format!("{base}/api/health")).send().await
            && response.status().is_success()
            && let Ok(health) = response.json::<serde_json::Value>().await
            && health["photoshop"] == true
        {
            let native_ok = match native_job {
                None => true,
                Some(job) => {
                    health["native_jobs"] == true
                        && (job.choose_fonts != Some(true) || health["native_fonts"] == true)
                        && (job.action.as_deref() != Some("typeset") || health["native_text"] == 3)
                }
            };
            if native_ok {
                return Ok(true);
            }
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    Ok(false)
}

pub async fn serve_photoshop(
    root: &Path,
    source: Option<&Path>,
    native: bool,
) -> Result<(), Box<dyn std::error::Error>> {
    let outcome = serve_photoshop_inner(root, source, native).await;
    if let (Err(err), Some(source_dir), true) = (&outcome, source, native) {
        let _ = super::photoshop::write_status(source_dir, "failure.txt", &err.to_string());
    }
    outcome
}

async fn serve_photoshop_inner(
    root: &Path,
    source: Option<&Path>,
    native: bool,
) -> Result<(), Box<dyn std::error::Error>> {
    let native_job = match (source, native) {
        (Some(path), true) => Some(super::photoshop::validate_source(path, true)?.1),
        (None, true) => return Err("Thiếu thư mục nguồn Photoshop.".into()),
        _ => None,
    };

    let base = format!("http://127.0.0.1:{PHOTOSHOP_PORT}");
    let listener = match TcpListener::bind((Ipv4Addr::LOCALHOST, PHOTOSHOP_PORT)).await {
        Ok(listener) => Some(listener),
        Err(error) if error.kind() == std::io::ErrorKind::AddrInUse => None,
        Err(error) => return Err(error.into()),
    };
    if listener.is_none() && !wait_for_photoshop_health(&base, native_job.as_ref()).await? {
        return Err(
            "Cổng 16343 đang được phiên Lilyzono cũ hoặc ứng dụng khác sử dụng.".into(),
        );
    }

    let ticket = source
        .map(|path| super::photoshop::stage(path, native))
        .transpose()?;

    if let (true, Some(source_dir), Some(ticket)) = (native, source, ticket.as_deref()) {
        if let Some(listener) = listener {
            let local = listener.local_addr()?.to_string();
            let app = photoshop_app(root, &local)?;
            let (tx, rx) = tokio::sync::oneshot::channel::<()>();
            let server_task = tokio::spawn(async move {
                axum::serve(listener, app)
                    .with_graceful_shutdown(async {
                        let _ = rx.await;
                    })
                    .await
            });
            let worker_res = super::photoshop::run_native(source_dir, ticket).await;
            let _ = tx.send(());
            let _ = server_task.await;
            return worker_res;
        }
        return super::photoshop::run_native(source_dir, ticket).await;
    }

    let url = match ticket {
        Some(ticket) => format!("{base}/#photoshop={ticket}"),
        None => base.clone(),
    };
    if let Some(listener) = listener {
        run_desktop(root, listener, true, Some(url)).await
    } else {
        open_browser(&url)?;
        Ok(())
    }
}

async fn run_desktop(
    root: &Path,
    listener: TcpListener,
    photoshop: bool,
    open_url: Option<String>,
) -> Result<(), Box<dyn std::error::Error>> {
    let host = HeaderValue::from_str(&listener.local_addr()?.to_string())?;
    let desktop = site(root, true, photoshop)?.layer(middleware::from_fn(
        move |request: Request, next: Next| {
            let valid_host = request.headers().get(header::HOST) == Some(&host);
            async move {
                if !valid_host {
                    return StatusCode::MISDIRECTED_REQUEST.into_response();
                }
                next.run(request).await
            }
        },
    ));

    let url = format!("http://{}/", listener.local_addr()?);
    if photoshop {
        eprintln!("Lilyzono for Photoshop · http://127.0.0.1:{PHOTOSHOP_PORT}");
    } else {
        eprintln!("Lilyzono Desktop: {url}");
    }
    if let Some(open_url) = open_url
        && let Err(error) = open_browser(&open_url)
    {
        eprintln!("Không mở được trình duyệt: {error}");
    }
    run(listener, desktop).await
}
