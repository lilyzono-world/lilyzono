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

fn site(root: &Path, desktop: bool) -> Result<Router, Box<dyn std::error::Error>> {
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

    let app = Router::new().route(
        "/api/health",
        get(move || async move {
            Json(json!({
                "ok": true,
                "server": "rust",
                "desktop": desktop,
                "max_pages": 50
            }))
        }),
    );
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
    run(listener, site(root, false)?).await
}

pub async fn serve(root: &Path, open: bool) -> Result<(), Box<dyn std::error::Error>> {
    // A stable origin lets the browser reuse the OCR and translation model cache.
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, PORT)).await?;
    run_desktop(
        root,
        listener,
        open.then(|| format!("http://127.0.0.1:{PORT}/")),
    )
    .await
}

async fn run_desktop(
    root: &Path,
    listener: TcpListener,
    open_url: Option<String>,
) -> Result<(), Box<dyn std::error::Error>> {
    let host = HeaderValue::from_str(&listener.local_addr()?.to_string())?;
    let desktop =
        site(root, true)?.layer(middleware::from_fn(move |request: Request, next: Next| {
            let valid_host = request.headers().get(header::HOST) == Some(&host);
            async move {
                if !valid_host {
                    return StatusCode::MISDIRECTED_REQUEST.into_response();
                }
                next.run(request).await
            }
        }));

    let url = format!("http://{}/", listener.local_addr()?);
    eprintln!("Lilyzono Desktop: {url}");
    if let Some(open_url) = open_url
        && let Err(error) = open_browser(&open_url)
    {
        eprintln!("Không mở được trình duyệt: {error}");
    }
    run(listener, desktop).await
}
