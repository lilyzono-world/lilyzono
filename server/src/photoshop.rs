use axum::{
    Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, Path, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    middleware,
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    env, fs,
    io::{self, Read, Write},
    path::{Path as FsPath, PathBuf},
    process::Stdio,
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::sync::Semaphore;

use super::{ApiError, ApiResult, bad_input, io_error};

const MAX_BYTES: usize = 180 * 1024 * 1024;
const TRANSLATION_LIMIT: usize = 2 * 1024 * 1024;
const FONT_SCAN_LIMIT: usize = 2 * 1024 * 1024;
const FONT_PICK_LIMIT: u64 = 1024 * 1024;
const TEXT_PLAN_LIMIT: usize = 1024 * 1024;
const STATUS_LIMIT: usize = 4096;
const PSD_MIME: &str = "image/vnd.adobe.photoshop";
const SESSIONS: &str = "LilyzonoPhotoshopSessions";
const OUTBOX: &str = "LilyzonoPhotoshopOutbox";

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    pub pages: Vec<String>,
    pub layers: bool,
    #[serde(skip_serializing)]
    pub documents: Vec<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub translation: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reading_order: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub choose_fonts: Option<bool>,
}

impl Job {
    fn read(input: &FsPath) -> Result<Self, ApiError> {
        let mut manifest = Vec::new();
        fs::File::open(input.join("request.json"))
            .map_err(|_| missing())?
            .take(65_537)
            .read_to_end(&mut manifest)
            .map_err(io_error)?;
        let invalid = || bad_input("Thông tin tài liệu Photoshop không hợp lệ.");
        if manifest.len() > 65_536 {
            return Err(invalid());
        }
        let manifest = manifest.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&manifest);
        let job: Self = serde_json::from_slice(manifest).map_err(|_| invalid())?;
        if job.pages.is_empty()
            || job.pages.len() > 50
            || job.pages.len() != job.documents.len()
            || job.layers && job.pages.len() != 1
            || job.pages.iter().any(|name| {
                name.is_empty() || name.len() > 1024 || name.contains(['\r', '\n', '\0', '/', '\\'])
            })
        {
            return Err(invalid());
        }
        if let Some(action) = job.action.as_deref() {
            let valid_action = matches!(action, "cleanup" | "typeset");
            let valid_lang = matches!(job.language.as_deref(), Some("en" | "vi"));
            let valid_order = matches!(job.reading_order.as_deref(), Some("rtl" | "ltr"));
            let valid_translation = if action == "typeset" {
                job.translation.as_deref().is_some_and(|name| {
                    !name.contains(['\r', '\n', '\0', '/', '\\'])
                        && name
                            .rsplit_once('.')
                            .is_some_and(|(_, ext)| matches!(ext.to_ascii_lowercase().as_str(), "txt" | "docx" | "xlsx"))
                })
            } else {
                true
            };
            if job.layers || !valid_action || !valid_lang || !valid_order || !valid_translation {
                return Err(bad_input("Tác vụ Photoshop hoặc tệp bản dịch không hợp lệ."));
            }
        } else if job.language.is_some()
            || job.translation.is_some()
            || job.reading_order.is_some()
        {
            return Err(bad_input("Tác vụ Photoshop hoặc tệp bản dịch không hợp lệ."));
        }
        if let Some(choose_fonts) = job.choose_fonts
            && (!choose_fonts || job.action.as_deref() != Some("typeset"))
        {
            return Err(bad_input("Tác vụ chọn font không hợp lệ."));
        }
        Ok(job)
    }

    fn page(&self, input: &FsPath, index: usize) -> Result<PathBuf, ApiError> {
        if index >= self.pages.len() {
            return Err(missing());
        }
        let extension = if self.layers { "psd" } else { "png" };
        let file = input.join(format!("{index}.{extension}"));
        let metadata = fs::symlink_metadata(&file).map_err(|_| missing())?;
        if !metadata.is_file() || metadata.len() == 0 || metadata.len() > MAX_BYTES as u64 {
            return Err(bad_input(
                "Tài liệu Photoshop không hợp lệ hoặc vượt 180 MB.",
            ));
        }
        Ok(file)
    }
}

fn missing() -> ApiError {
    ApiError(
        StatusCode::NOT_FOUND,
        "Phiên Photoshop đã hết hạn hoặc không tồn tại.",
    )
}

fn ticket_name(ticket: &str) -> bool {
    ticket.len() == 24 && ticket.bytes().all(|byte| byte.is_ascii_alphanumeric())
}

fn new_ticket(root: &FsPath) -> io::Result<tempfile::TempDir> {
    fs::create_dir_all(root)?;
    tempfile::Builder::new()
        .prefix("")
        .rand_bytes(24)
        .tempdir_in(root)
}

pub(crate) fn write_status(folder: &FsPath, name: &str, message: &str) -> io::Result<()> {
    let mut temp = tempfile::NamedTempFile::new_in(folder)?;
    temp.write_all(message.as_bytes())?;
    temp.persist(folder.join(name)).map_err(|err| err.error)?;
    Ok(())
}

pub(crate) fn validate_source(source: &FsPath, native: bool) -> io::Result<(PathBuf, Job)> {
    let temp = env::temp_dir().canonicalize()?;
    let canonical = source.canonicalize()?;
    if canonical.parent() != Some(temp.as_path())
        || !canonical
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| {
                name.strip_prefix("LilyzonoAdobe-").is_some_and(|suffix| {
                    suffix.split_once('-').is_some_and(|(time, random)| {
                        !time.is_empty()
                            && !random.is_empty()
                            && time
                                .bytes()
                                .chain(random.bytes())
                                .all(|byte| byte.is_ascii_digit())
                    })
                })
            })
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Thư mục nguồn Photoshop không hợp lệ.",
        ));
    }
    let input = if native {
        canonical.join("input")
    } else {
        canonical.clone()
    };
    let invalid = |error: ApiError| io::Error::new(io::ErrorKind::InvalidData, error.1);
    let job = Job::read(&input).map_err(invalid)?;
    if native != job.action.is_some() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Chế độ Photoshop không hợp lệ.",
        ));
    }
    for index in 0..job.pages.len() {
        job.page(&input, index).map_err(invalid)?;
    }
    Ok((input, job))
}

pub fn stage(source: &FsPath, native: bool) -> io::Result<String> {
    let temp = env::temp_dir().canonicalize()?;
    let (input, _) = validate_source(source, native)?;
    let root = temp.join(SESSIONS);
    let session = new_ticket(&root)?;
    // Prune bridge inputs after a day. Pending Photoshop receipts remain available.
    for entry in fs::read_dir(&root)?.flatten() {
        if entry.file_name().to_str().is_some_and(ticket_name)
            && entry.file_type().is_ok_and(|kind| kind.is_dir())
            && entry
                .metadata()
                .and_then(|meta| meta.modified())
                .is_ok_and(|time| time.elapsed().is_ok_and(|age| age.as_secs() > 86_400))
        {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
    fs::rename(&input, session.path().join("input"))?;
    let destination = session.keep();
    let ticket = destination
        .file_name()
        .ok_or_else(|| io::Error::other("Thiếu tên phiên Photoshop."))?;
    Ok(ticket.to_string_lossy().into_owned())
}

fn locate_chromium() -> Result<PathBuf, Box<dyn std::error::Error>> {
    #[cfg(target_os = "windows")]
    {
        let roots = [
            env::var_os("ProgramW6432"),
            env::var_os("ProgramFiles"),
            env::var_os("ProgramFiles(x86)"),
            env::var_os("LOCALAPPDATA"),
        ];
        for root in roots.into_iter().flatten() {
            let base = PathBuf::from(root);
            for suffix in [
                "Google/Chrome/Application/chrome.exe",
                "Microsoft/Edge/Application/msedge.exe",
            ] {
                let candidate = base.join(suffix);
                if fs::metadata(&candidate).is_ok_and(|m| m.is_file()) {
                    return Ok(candidate);
                }
            }
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        for candidate in [
            "/usr/bin/google-chrome",
            "/usr/bin/chromium",
            "/usr/bin/chromium-browser",
            "/usr/bin/microsoft-edge",
        ] {
            let path = PathBuf::from(candidate);
            if fs::metadata(&path).is_ok_and(|m| m.is_file()) {
                return Ok(path);
            }
        }
    }
    Err("Cần cài Google Chrome hoặc Microsoft Edge để xử lý ảnh trong Photoshop.".into())
}

pub(crate) async fn run_native(
    source_dir: &FsPath,
    ticket: &str,
) -> Result<(), Box<dyn std::error::Error>> {
    let session = env::temp_dir().join(SESSIONS).join(ticket);
    write_status(source_dir, "ticket.txt", ticket)?;

    let worker_result: Result<(), Box<dyn std::error::Error>> = async {
        let executable = locate_chromium()?;
        let profile = env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(env::temp_dir)
            .join("Lilyzono")
            .join("PhotoshopWorker");
        fs::create_dir_all(&profile)?;
        let job = Job::read(&session.join("input")).map_err(|e| e.1)?;

        let origin = format!("http://127.0.0.1:{}", super::desktop::PHOTOSHOP_PORT);
        let mut command = tokio::process::Command::new(&executable);
        command
            .arg("--headless=new")
            .arg("--no-first-run")
            .arg("--no-default-browser-check")
            .arg("--disable-background-timer-throttling")
            .arg(format!("--user-data-dir={}", profile.display()))
            .arg(format!("{origin}/photoshop-worker.html#photoshop={ticket}"))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        #[cfg(target_os = "windows")]
        command.creation_flags(0x0800_0000);

        let mut browser = command.spawn().map_err(|_| {
            "Không chạy được bộ xử lý nền. Đóng phiên Lilyzono cũ và thử lại."
        })?;
        let extra_ms: u64 = if job.choose_fonts == Some(true) {
            2_730_000
        } else {
            30_000
        };
        let timeout = Duration::from_millis(job.pages.len() as u64 * 480_000 + extra_ms);
        let deadline = Instant::now() + timeout;

        let res = loop {
            if session.join("done.txt").is_file() {
                // Allow worker fetch POST /status to receive HTTP 204 before tearing down child.
                tokio::time::sleep(Duration::from_millis(150)).await;
                break Ok(());
            }
            if source_dir.join("cancel.txt").is_file() {
                break Err("Đã hủy tác vụ Photoshop.".into());
            }
            match browser.try_wait() {
                Ok(Some(_)) | Err(_) => {
                    break Err("Không chạy được bộ xử lý nền. Đóng phiên Lilyzono cũ và thử lại.".into());
                }
                Ok(None) => {}
            }
            if Instant::now() >= deadline {
                break Err("Bộ xử lý mất quá nhiều thời gian. Kiểm tra mạng tải model và thử lại.".into());
            }
            tokio::time::sleep(Duration::from_millis(450)).await;
        };

        if browser.try_wait().ok().flatten().is_none() {
            let _ = browser.start_kill();
            let _ = tokio::time::timeout(Duration::from_millis(2500), browser.wait()).await;
        }
        res
    }
    .await;

    if let Err(err) = &worker_result {
        let _ = write_status(&session, "done.txt", &format!("error\n{err}"));
    }
    worker_result
}

fn lookup(ticket: &str) -> Result<(PathBuf, PathBuf, Job), ApiError> {
    if !ticket_name(ticket) {
        return Err(missing());
    }
    let session = env::temp_dir().join(SESSIONS).join(ticket);
    let input = session.join("input");
    let job = Job::read(&input)?;
    Ok((session, input, job))
}

fn check_origin(headers: &HeaderMap, message: &'static str) -> Result<(), ApiError> {
    let origin = format!("http://127.0.0.1:{}", super::desktop::PHOTOSHOP_PORT);
    if headers
        .get(header::ORIGIN)
        .and_then(|value| value.to_str().ok())
        != Some(origin.as_str())
    {
        return Err(ApiError(StatusCode::FORBIDDEN, message));
    }
    Ok(())
}

async fn manifest(Path(ticket): Path<String>) -> ApiResult {
    let (_, _, job) = lookup(&ticket)?;
    Ok(Json(job).into_response())
}

async fn translation(Path(ticket): Path<String>) -> ApiResult {
    let (_, input, job) = lookup(&ticket)?;
    if job.action.as_deref() != Some("typeset") {
        return Err(ApiError(
            StatusCode::METHOD_NOT_ALLOWED,
            "Phương thức không được hỗ trợ.",
        ));
    }
    let file = input.join("translation.bin");
    let metadata = fs::symlink_metadata(&file)
        .map_err(|_| bad_input("Tệp bản dịch tối đa 2 MB."))?;
    if !metadata.is_file() || metadata.len() > TRANSLATION_LIMIT as u64 {
        return Err(bad_input("Tệp bản dịch tối đa 2 MB."));
    }
    let bytes = tokio::fs::read(file).await.map_err(io_error)?;
    Ok(([(header::CONTENT_TYPE, "application/octet-stream")], bytes).into_response())
}

#[derive(Deserialize)]
struct StatusPayload {
    #[serde(rename = "type")]
    kind: String,
    message: String,
}

async fn post_status(
    Path(ticket): Path<String>,
    headers: HeaderMap,
    bytes: Bytes,
) -> ApiResult {
    check_origin(&headers, "Chỉ Lilyzono trên máy được gửi dữ liệu.")?;
    let (session, _, job) = lookup(&ticket)?;
    if job.action.is_none() {
        return Err(ApiError(
            StatusCode::METHOD_NOT_ALLOWED,
            "Phương thức không được hỗ trợ.",
        ));
    }
    if bytes.len() > STATUS_LIMIT {
        return Err(ApiError(
            StatusCode::PAYLOAD_TOO_LARGE,
            "Dữ liệu tác vụ quá dài.",
        ));
    }
    let payload: StatusPayload = serde_json::from_slice(&bytes)
        .map_err(|_| bad_input("Trạng thái tác vụ không hợp lệ."))?;
    if !matches!(payload.kind.as_str(), "progress" | "done" | "error")
        || payload.message.encode_utf16().count() > 400
    {
        return Err(bad_input("Trạng thái tác vụ không hợp lệ."));
    }
    let name = if payload.kind == "progress" {
        "progress.txt"
    } else {
        "done.txt"
    };
    let text = format!("{}\n{}", payload.kind, payload.message);
    tokio::task::spawn_blocking(move || write_status(&session, name, &text))
        .await
        .map_err(|error| io_error(io::Error::other(error)))?
        .map_err(io_error)?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

async fn post_font_scan(
    Path(ticket): Path<String>,
    headers: HeaderMap,
    bytes: Bytes,
) -> ApiResult {
    check_origin(&headers, "Chỉ Lilyzono trên máy được gửi dữ liệu.")?;
    let (session, _, job) = lookup(&ticket)?;
    if job.choose_fonts != Some(true) {
        return Err(ApiError(
            StatusCode::METHOD_NOT_ALLOWED,
            "Phương thức không được hỗ trợ.",
        ));
    }
    if bytes.len() > FONT_SCAN_LIMIT {
        return Err(ApiError(
            StatusCode::PAYLOAD_TOO_LARGE,
            "Dữ liệu tác vụ quá dài.",
        ));
    }
    let text = std::str::from_utf8(&bytes)
        .map_err(|_| bad_input("Dữ liệu font không hợp lệ."))?
        .to_owned();
    tokio::task::spawn_blocking(move || write_status(&session, "font-scan.tsv", &text))
        .await
        .map_err(|error| io_error(io::Error::other(error)))?
        .map_err(io_error)?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

fn valid_frame_key(key: &str) -> bool {
    let Some((left, right)) = key.split_once(':') else {
        return false;
    };
    (1..=2).contains(&left.len())
        && (1..=4).contains(&right.len())
        && left.bytes().all(|b| b.is_ascii_digit())
        && right.bytes().all(|b| b.is_ascii_digit())
}

fn valid_font_choice(choice: &Value) -> bool {
    if choice.is_null() {
        return true;
    }
    let Some(obj) = choice.as_object() else {
        return false;
    };
    if !obj.get("italic").is_some_and(Value::is_boolean) {
        return false;
    }
    ["postscript", "name", "style"].iter().all(|field| {
        obj.get(*field)
            .and_then(Value::as_str)
            .is_some_and(|s| s.encode_utf16().count() <= 160)
    })
}

fn read_font_picks(session: &FsPath) -> Result<Option<Value>, ApiError> {
    let file = session.join("font-pick.json");
    let metadata = match fs::symlink_metadata(&file) {
        Ok(meta) => meta,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(io_error(err)),
    };
    if !metadata.is_file() || metadata.len() > FONT_PICK_LIMIT {
        return Err(bad_input("Không đọc được các font đã chọn."));
    }
    let raw = fs::read(&file).map_err(io_error)?;
    let trimmed = raw.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&raw);
    let chosen: Value =
        serde_json::from_slice(trimmed).map_err(|_| bad_input("Dữ liệu chọn font không hợp lệ."))?;
    let Some(obj) = chosen.as_object() else {
        return Err(bad_input("Dữ liệu chọn font không hợp lệ."));
    };
    let Some(frames) = obj.get("frames").and_then(Value::as_object) else {
        return Err(bad_input("Dữ liệu chọn font không hợp lệ."));
    };
    let Some(kinds) = obj.get("kinds").and_then(Value::as_object) else {
        return Err(bad_input("Dữ liệu chọn font không hợp lệ."));
    };
    if frames
        .iter()
        .any(|(k, v)| !valid_frame_key(k) || !valid_font_choice(v))
        || kinds.iter().any(|(k, v)| {
            !matches!(k.as_str(), "normal" | "thought" | "square" | "sfx") || !valid_font_choice(v)
        })
    {
        return Err(bad_input("Dữ liệu chọn font không hợp lệ."));
    }
    Ok(Some(chosen))
}

async fn get_font_pick(Path(ticket): Path<String>) -> ApiResult {
    let (session, _, job) = lookup(&ticket)?;
    if job.choose_fonts != Some(true) {
        return Err(ApiError(
            StatusCode::METHOD_NOT_ALLOWED,
            "Phương thức không được hỗ trợ.",
        ));
    }
    match read_font_picks(&session)? {
        Some(choices) => Ok(Json(choices).into_response()),
        None => Ok(StatusCode::NO_CONTENT.into_response()),
    }
}

async fn post_text_plan(
    Path((ticket, index)): Path<(String, usize)>,
    headers: HeaderMap,
    bytes: Bytes,
) -> ApiResult {
    check_origin(&headers, "Chỉ Lilyzono trên máy được gửi dữ liệu.")?;
    let (session, _, job) = lookup(&ticket)?;
    if job.action.as_deref() != Some("typeset") || index >= job.pages.len() {
        return Err(bad_input("Trang dàn chữ Photoshop không hợp lệ."));
    }
    if bytes.len() > TEXT_PLAN_LIMIT {
        return Err(ApiError(
            StatusCode::PAYLOAD_TOO_LARGE,
            "Dữ liệu tác vụ quá dài.",
        ));
    }
    let text = std::str::from_utf8(&bytes)
        .map_err(|_| bad_input("Trang dàn chữ Photoshop không hợp lệ."))?
        .to_owned();
    let filename = format!("{index}.typeset.tsv");
    tokio::task::spawn_blocking(move || write_status(&session, &filename, &text))
        .await
        .map_err(|error| io_error(io::Error::other(error)))?
        .map_err(io_error)?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

async fn page(Path((ticket, index)): Path<(String, usize)>) -> ApiResult {
    let (_, input, job) = lookup(&ticket)?;
    let file = job.page(&input, index)?;
    let content_type = if job.layers { PSD_MIME } else { "image/png" };
    Ok((
        [(header::CONTENT_TYPE, content_type)],
        tokio::fs::read(file).await.map_err(io_error)?,
    )
        .into_response())
}

fn save(ticket: &str, index: usize, bytes: &Bytes) -> Result<(), ApiError> {
    let (session, input, job) = lookup(ticket)?;
    let original = job.page(&input, index)?;
    let invalid = || bad_input("PSD từ Lilyzono không hợp lệ hoặc vượt giới hạn.");
    let output = lilyzono_psd::read::OpenDocument::read(bytes).map_err(|_| invalid())?;
    let dimensions = if job.layers {
        let data = fs::read(original).map_err(io_error)?;
        lilyzono_psd::read::OpenDocument::read(&data)
            .map_err(|_| invalid())?
            .dimensions()
    } else {
        image::image_dimensions(original)
            .map_err(|_| bad_input("Không đọc được ảnh gốc Photoshop."))?
    };
    if output.dimensions() != dimensions {
        return Err(bad_input("PSD và ảnh Photoshop phải cùng kích thước."));
    }
    if job.action.is_some() {
        let mut temp = tempfile::NamedTempFile::new_in(&session).map_err(io_error)?;
        temp.write_all(bytes).map_err(io_error)?;
        temp.persist(session.join(format!("{index}.psd")))
            .map_err(|error| io_error(error.error))?;
    } else {
        let receipt = new_ticket(&env::temp_dir().join(OUTBOX)).map_err(io_error)?;
        fs::write(receipt.path().join("result.psd"), bytes).map_err(io_error)?;
        let mode = if job.layers { "open" } else { "lettering" };
        write_status(
            receipt.path(),
            "ready.txt",
            &format!("{mode}\n{}\n{}\n", job.documents[index], job.pages[index]),
        )
        .map_err(io_error)?;
        let _ = receipt.keep();
    }
    Ok(())
}

async fn output(
    State(saving_lock): State<Arc<Semaphore>>,
    Path((ticket, index)): Path<(String, usize)>,
    headers: HeaderMap,
    bytes: Bytes,
) -> ApiResult {
    check_origin(&headers, "Chỉ Lilyzono trên máy được gửi PSD.")?;
    if headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        != Some(PSD_MIME)
    {
        return Err(ApiError(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "Cần gửi tệp PSD.",
        ));
    }
    let _permit = saving_lock.try_acquire_owned().map_err(|_| {
        ApiError(
            StatusCode::SERVICE_UNAVAILABLE,
            "Đang lưu một PSD khác. Hãy thử lại.",
        )
    })?;
    tokio::task::spawn_blocking(move || {
        let _hold = _permit;
        save(&ticket, index, &bytes)
    })
    .await
    .map_err(|error| io_error(io::Error::other(error)))??;
    Ok(StatusCode::NO_CONTENT.into_response())
}

pub fn routes() -> Result<Router, Box<dyn std::error::Error>> {
    let saving_lock = Arc::new(Semaphore::new(1));
    Ok(Router::new()
        .route("/api/photoshop/{ticket}", get(manifest))
        .route("/api/photoshop/{ticket}/translation", get(translation))
        .route("/api/photoshop/{ticket}/status", post(post_status))
        .route("/api/photoshop/{ticket}/font-scan", post(post_font_scan))
        .route("/api/photoshop/{ticket}/font-pick", get(get_font_pick))
        .route(
            "/api/photoshop/{ticket}/text-plan/{index}",
            post(post_text_plan),
        )
        .route(
            "/api/photoshop/{ticket}/{index}",
            get(page).merge(post(output)),
        )
        .with_state(saving_lock)
        .layer(DefaultBodyLimit::max(MAX_BYTES))
        .layer(middleware::map_response(|mut response: Response| async {
            response
                .headers_mut()
                .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
            response.headers_mut().insert(
                "cross-origin-resource-policy",
                HeaderValue::from_static("same-origin"),
            );
            response
        })))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::Request;
    use image::{ImageBuffer, Rgba};
    use serde_json::json;
    use tower::ServiceExt;

    fn tiny_png(w: u32, h: u32) -> Vec<u8> {
        let img: ImageBuffer<Rgba<u8>, Vec<u8>> = ImageBuffer::new(w, h);
        let mut buf = io::Cursor::new(Vec::new());
        img.write_to(&mut buf, image::ImageFormat::Png).unwrap();
        buf.into_inner()
    }

    fn tiny_psd(w: u32, h: u32) -> Vec<u8> {
        let mut doc = lilyzono_psd::Document::new(w, h).unwrap();
        let rgba = vec![255u8; (w * h * 4) as usize];
        doc.layer(
            lilyzono_psd::Layer {
                name: "Xóa chữ".into(),
                left: 0,
                top: 0,
                width: w,
                height: h,
                visible: true,
                opacity: 255,
                blend: String::new(),
                text: None,
                type_data: Vec::new(),
            },
            rgba.clone(),
        )
        .unwrap();
        doc.finish(rgba).unwrap()
    }

    #[tokio::test]
    async fn photoshop_routes_support_browser_and_native_modes() {
        let stamp = format!(
            "LilyzonoAdobe-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        );
        let source_browser = env::temp_dir().join(format!("{stamp}1"));
        fs::create_dir_all(&source_browser).unwrap();
        fs::write(source_browser.join("0.png"), tiny_png(8, 8)).unwrap();
        fs::write(
            source_browser.join("request.json"),
            serde_json::to_vec(&json!({
                "pages": ["001.png"],
                "layers": false,
                "documents": [42]
            }))
            .unwrap(),
        )
        .unwrap();

        let ticket = stage(&source_browser, false).unwrap();
        let app = routes().unwrap();

        // Origin check enforced on POST
        let forbidden = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/photoshop/{ticket}/0"))
                    .header(header::CONTENT_TYPE, PSD_MIME)
                    .body(Body::from(tiny_psd(8, 8)))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(forbidden.status(), StatusCode::FORBIDDEN);

        // Dimension mismatch rejected with 422
        let wrong_dim = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/photoshop/{ticket}/0"))
                    .header(header::ORIGIN, "http://127.0.0.1:16343")
                    .header(header::CONTENT_TYPE, PSD_MIME)
                    .body(Body::from(tiny_psd(16, 16)))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(wrong_dim.status(), StatusCode::UNPROCESSABLE_ENTITY);

        // Browser save writes receipt to OUTBOX
        let outbox_before: std::collections::HashSet<PathBuf> = fs::read_dir(env::temp_dir().join(OUTBOX))
            .ok()
            .into_iter()
            .flatten()
            .filter_map(|e| e.ok().map(|x| x.path()))
            .collect();
        let ok = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/photoshop/{ticket}/0"))
                    .header(header::ORIGIN, "http://127.0.0.1:16343")
                    .header(header::CONTENT_TYPE, PSD_MIME)
                    .body(Body::from(tiny_psd(8, 8)))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ok.status(), StatusCode::NO_CONTENT);
        let outbox_after: Vec<PathBuf> = fs::read_dir(env::temp_dir().join(OUTBOX))
            .unwrap()
            .filter_map(|e| e.ok().map(|x| x.path()))
            .filter(|p| !outbox_before.contains(p))
            .collect();
        assert_eq!(outbox_after.len(), 1);
        let ready = fs::read_to_string(outbox_after[0].join("ready.txt")).unwrap();
        assert_eq!(ready, "lettering\n42\n001.png\n");
        let _ = fs::remove_dir_all(&outbox_after[0]);
        let _ = fs::remove_dir_all(env::temp_dir().join(SESSIONS).join(&ticket));
        let _ = fs::remove_dir_all(&source_browser);

        // Now test native typeset session with chooseFonts, font-scan, font-pick, translation, status, text-plan
        let source_native = env::temp_dir().join(format!("{stamp}2"));
        let input_native = source_native.join("input");
        fs::create_dir_all(&input_native).unwrap();
        fs::write(input_native.join("0.png"), tiny_png(10, 10)).unwrap();
        fs::write(input_native.join("translation.bin"), b"=== 001.png ===\nXin chao\n").unwrap();
        fs::write(
            input_native.join("request.json"),
            serde_json::to_vec(&json!({
                "pages": ["001.png"],
                "layers": false,
                "documents": [77],
                "action": "typeset",
                "language": "vi",
                "readingOrder": "rtl",
                "translation": "script.txt",
                "chooseFonts": true
            }))
            .unwrap(),
        )
        .unwrap();

        let native_ticket = stage(&source_native, true).unwrap();
        let session_dir = env::temp_dir().join(SESSIONS).join(&native_ticket);

        let tr_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/photoshop/{native_ticket}/translation"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(tr_res.status(), StatusCode::OK);

        let status_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/photoshop/{native_ticket}/status"))
                    .header(header::ORIGIN, "http://127.0.0.1:16343")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"type":"progress","message":"Đang xử lý"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(status_res.status(), StatusCode::NO_CONTENT);
        assert_eq!(
            fs::read_to_string(session_dir.join("progress.txt")).unwrap(),
            "progress\nĐang xử lý"
        );

        let scan_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/photoshop/{native_ticket}/font-scan"))
                    .header(header::ORIGIN, "http://127.0.0.1:16343")
                    .body(Body::from("p\t0\t10\t10\t001.png"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(scan_res.status(), StatusCode::NO_CONTENT);
        assert!(session_dir.join("font-scan.tsv").is_file());

        // No font-pick yet -> 204
        let pick_none = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/photoshop/{native_ticket}/font-pick"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(pick_none.status(), StatusCode::NO_CONTENT);

        // Invalid font-pick -> 422
        fs::write(session_dir.join("font-pick.json"), br#"{"frames":{"bad":null},"kinds":{}}"#).unwrap();
        let pick_bad = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/photoshop/{native_ticket}/font-pick"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(pick_bad.status(), StatusCode::UNPROCESSABLE_ENTITY);

        // Valid font-pick -> 200
        fs::write(
            session_dir.join("font-pick.json"),
            br#"{"frames":{"0:0":{"name":"Comic","postscript":"ComicNeue-Bold","style":"Bold","italic":false}},"kinds":{"sfx":null}}"#,
        )
        .unwrap();
        let pick_ok = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/photoshop/{native_ticket}/font-pick"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(pick_ok.status(), StatusCode::OK);

        // Text plan upload
        let plan_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/photoshop/{native_ticket}/text-plan/0"))
                    .header(header::ORIGIN, "http://127.0.0.1:16343")
                    .body(Body::from("size\t10\t10\t3\n"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(plan_res.status(), StatusCode::NO_CONTENT);
        assert!(session_dir.join("0.typeset.tsv").is_file());

        // Native PSD save writes directly to session/{index}.psd
        let native_save = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/photoshop/{native_ticket}/0"))
                    .header(header::ORIGIN, "http://127.0.0.1:16343")
                    .header(header::CONTENT_TYPE, PSD_MIME)
                    .body(Body::from(tiny_psd(10, 10)))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(native_save.status(), StatusCode::NO_CONTENT);
        assert!(session_dir.join("0.psd").is_file());

        let _ = fs::remove_dir_all(&session_dir);
        let _ = fs::remove_dir_all(&source_native);
    }
}
