//! OpenAI's app-server protocol over stdio, using only Studio's private profile.

use super::*;
use serde_json::Value;
use std::{
    collections::{HashSet, VecDeque},
    io::{BufRead, BufReader},
};

const ARGS: &[&str] = &[
    "--disable",
    "shell_tool",
    "--disable",
    "apps",
    "--disable",
    "multi_agent",
    "-c",
    r#"web_search="disabled""#,
    "-c",
    r#"approval_policy="never""#,
    "-c",
    r#"sandbox_mode="read-only""#,
    "app-server",
    "--listen",
    "stdio://",
];
/// Codex features the planner has no use for. Any tool call ends the turn, and
/// plugins would load the account's own. They are set in the profile because
/// Codex ignores an unknown name there, but refuses to start with one in [`ARGS`].
const CONFIG: &str = "\
[features]
goals = false
hooks = false
image_generation = false
plugins = false
sleep_tool = false
tool_suggest = false
view_image = false

[skills.bundled]
enabled = false
";
const OVERRIDES: &[&str] = &[
    "OPENAI_API_KEY",
    "CODEX_API_KEY",
    "OPENAI_ACCESS_TOKEN",
    "CODEX_ACCESS_TOKEN",
    "CHATGPT_ACCESS_TOKEN",
    "CODEX_HOME",
    "OPENAI_BASE_URL",
    "CODEX_BASE_URL",
];
const MAX_PAGES: usize = 12;
const PAGE_SIZE: usize = 50;
const MAX_PENDING: usize = 256;

fn executable(root: &Path) -> Result<PathBuf, Error> {
    match runtime::executable(root) {
        Ok(exe) => return Ok(exe),
        Err(Error::Missing) => {}
        Err(error) => return Err(error),
    }
    let local = env_path("USERPROFILE").map(|base| base.join(r".local\bin\codex.exe"));
    let app = env_path("APPDATA").map(|base| base.join(r"npm\node_modules\@openai"));
    let (triple, package) = if cfg!(target_arch = "aarch64") {
        ("aarch64-pc-windows-msvc", "codex-win32-arm64")
    } else if cfg!(target_arch = "x86_64") {
        ("x86_64-pc-windows-msvc", "codex-win32-x64")
    } else {
        return Err(Error::Missing);
    };
    let vendor = |base: PathBuf| base.join("vendor").join(triple).join(r"bin\codex.exe");
    let monolithic = app.as_ref().map(|base| vendor(base.join("codex")));
    let nested = app
        .as_ref()
        .map(|base| vendor(base.join(r"codex\node_modules\@openai").join(package)));
    let sibling = app.map(|base| vendor(base.join(package)));
    for path in [local, monolithic, nested, sibling].into_iter().flatten() {
        match require_file(&path) {
            Ok(()) => return Ok(path),
            Err(Error::Missing) => {}
            Err(error) => return Err(error),
        }
    }
    Err(Error::Missing)
}

fn process(exe: &Path, cwd: &Path, profile: &Path) -> Command {
    let mut process = command(exe, cwd, ARGS, true);
    for name in OVERRIDES {
        process.env_remove(name);
    }
    process.env("CODEX_HOME", profile);
    process
}

type Session = Rpc<std::process::ChildStdin, BufReader<io::Take<std::process::ChildStdout>>>;

/// A running app-server. Dropping it ends the process before it removes the folder it runs in.
/// The process also ends by itself when the app does, as that closes its input.
struct Server {
    child: Running,
    rpc: Session,
    cwd: WorkingDir,
}

impl Server {
    fn spawn(mut process: Command, cwd: WorkingDir) -> Result<Self, Error> {
        let mut child = Running(process.spawn().map_err(|error| {
            if error.kind() == io::ErrorKind::NotFound {
                Error::Missing
            } else {
                Error::Failed
            }
        })?);
        let stdout = child.0.stdout.take().ok_or(Error::Failed)?;
        let stdin = child.0.stdin.take().ok_or(Error::Failed)?;
        let rpc = Rpc::new(stdin, BufReader::new(stdout.take(0)), Instant::now());
        Ok(Self { child, rpc, cwd })
    }

    /// Does `work` within the limits of one request. The server comes back only if all went well;
    /// after an error, a cancel or a timeout it is ended.
    fn run<T: Send + 'static>(
        self,
        job: &Job,
        work: impl FnOnce(&mut Session, &Path) -> Result<T, Error> + Send + 'static,
    ) -> Result<(T, Self), Error> {
        job.time_left()?;
        let Self {
            child,
            mut rpc,
            cwd,
        } = self;
        rpc.deadline = job.deadline;
        rpc.read_bytes = 0;
        rpc.output.get_mut().set_limit(MAX_STDOUT as u64 + 1);
        rpc.pending.clear();
        let (send, receive) = mpsc::sync_channel(1);
        thread::Builder::new()
            .spawn(move || {
                let answer = work(&mut rpc, &cwd.0);
                let _ = send.send(Ok((answer, rpc, cwd)));
            })
            .map_err(|_| Error::Failed)?;
        // Running's drop kills and reaps the sidecar, also on a cancel, a timeout or malformed data.
        let (answer, rpc, cwd) = job.wait(&receive)?;
        let server = Self { child, rpc, cwd };
        answer.map(|answer| (answer, server))
    }
}

fn start(root: &Path, exe: &Path) -> Result<Server, Error> {
    let cwd = WorkingDir::create(root)?;
    let profile = root.join("chatgpt-profile");
    fs::create_dir_all(&profile).map_err(|_| Error::Failed)?;
    // Don't reuse a redirected profile directory (including an NTFS junction).
    use std::os::windows::fs::MetadataExt;
    let metadata = fs::symlink_metadata(&profile).map_err(|_| Error::Failed)?;
    if !metadata.is_dir() || metadata.file_attributes() & 0x400 != 0 {
        return Err(Error::Failed);
    }
    fs::write(profile.join("config.toml"), CONFIG).map_err(|_| Error::Failed)?;
    Server::spawn(process(exe, &cwd.0, &profile), cwd)
}

/// Does `work` with an app-server of its own.
fn run<T: Send + 'static>(
    root: &Path,
    exe: &Path,
    job: &Job,
    work: impl FnOnce(&mut Session) -> Result<T, Error> + Send + 'static,
) -> Result<T, Error> {
    job.time_left()?;
    let (answer, _) = start(root, exe)?.run(job, move |rpc, _| {
        rpc.initialize()?;
        work(rpc)
    })?;
    Ok(answer)
}

pub(super) fn connect(root: &Path, operation: Operation, job: &Job) -> Result<Connection, Error> {
    if operation == Operation::Install {
        runtime::install(root, job)?;
        return Ok(Connection::new(ConnectionState::Ready));
    }
    let exe = match executable(root) {
        Ok(exe) => exe,
        Err(Error::Missing) if matches!(operation, Operation::Status | Operation::Models) => {
            return Ok(Connection::new(ConnectionState::Missing));
        }
        Err(error) => return Err(error),
    };
    run(root, &exe, job, move |rpc| {
        let state = match operation {
            Operation::Status | Operation::Models => rpc.account_state()?,
            Operation::Login => {
                rpc.login(crate::desktop::open_link)?;
                ConnectionState::Connected
            }
            Operation::Logout => {
                rpc.call("account/logout", None)?;
                ConnectionState::Ready
            }
            Operation::Install => return Err(Error::Invalid),
        };
        let models = if state == ConnectionState::Connected && operation == Operation::Models {
            rpc.model_list()?
        } else {
            Vec::new()
        };
        Ok(Connection { state, models })
    })
}

/// An app-server whose account is connected and has the model.
pub(super) struct Planner {
    server: Server,
    model: Model,
}

pub(super) fn chat<T: Answer>(
    root: &Path,
    request: &ChatBody,
    job: &Job,
    kept: &Kept<Planner>,
) -> Result<ChatReply<T>, Error> {
    let exe = executable(root)?;
    let plan = ask(request, job, kept, || start(root, &exe))?;
    Ok(ChatReply { plan, limits: None })
}

fn ask<T: Answer>(
    request: &ChatBody,
    job: &Job,
    kept: &Kept<Planner>,
    start: impl FnOnce() -> Result<Server, Error>,
) -> Result<T, Error> {
    let text = json!({"command":request.command,"history":request.history}).to_string();
    if let Some(Planner { server, model }) = kept.take()
        && model.id == request.model
    {
        let text = text.clone();
        let answer = server.run(job, move |rpc, cwd| {
            Ok((rpc.chat(&model, cwd, &text)?, model))
        });
        match answer {
            Ok(((plan, model), server)) => {
                kept.put(Planner { server, model });
                return Ok(plan);
            }
            // It may have stopped or lost its account since: once more with a new one.
            Err(Error::Failed) => {}
            Err(error) => return Err(error),
        }
    }
    job.time_left()?;
    let id = request.model.clone();
    let ((plan, model), server) = start()?.run(job, move |rpc, cwd| {
        rpc.initialize()?;
        if rpc.account_state()? != ConnectionState::Connected {
            return Err(Error::Login);
        }
        let mut models = rpc.model_list()?.into_iter();
        let model = models.find(|item| item.id == id).ok_or(Error::Invalid)?;
        Ok((rpc.chat(&model, cwd, &text)?, model))
    })?;
    if T::QUICK {
        kept.put(Planner { server, model });
    }
    Ok(plan)
}

pub(super) fn read_limits(root: &Path, job: &Job) -> Result<Limits, Error> {
    let exe = executable(root)?;
    run(root, &exe, job, |rpc| {
        if rpc.account_state()? != ConnectionState::Connected {
            return Err(Error::Login);
        }
        Ok(parse_limits(&rpc.call("account/rateLimits/read", None)?))
    })
}

struct Rpc<W, R> {
    input: W,
    output: R,
    deadline: Instant,
    next_id: u64,
    read_bytes: usize,
    pending: VecDeque<Value>,
    /// The thread of the last turn.
    thread: Option<String>,
}

impl<W: Write, R: BufRead> Rpc<W, R> {
    fn new(input: W, output: R, deadline: Instant) -> Self {
        Self {
            input,
            output,
            deadline,
            next_id: 1,
            read_bytes: 0,
            pending: VecDeque::new(),
            thread: None,
        }
    }

    fn write(&mut self, value: Value) -> Result<(), Error> {
        if Instant::now() >= self.deadline {
            return Err(Error::Timeout);
        }
        writeln!(self.input, "{value}")
            .and_then(|()| self.input.flush())
            .map_err(|_| Error::Failed)
    }

    fn read(&mut self) -> Result<Value, Error> {
        if Instant::now() >= self.deadline {
            return Err(Error::Timeout);
        }
        let mut line = Vec::new();
        let n = self
            .output
            .read_until(b'\n', &mut line)
            .map_err(|_| Error::Failed)?;
        self.read_bytes += n;
        if n == 0 || self.read_bytes > MAX_STDOUT || line.last() != Some(&b'\n') {
            return Err(Error::Failed);
        }
        let message: Value = serde_json::from_slice(&line).map_err(|_| Error::Failed)?;
        if !message.is_object() {
            return Err(Error::Failed);
        }
        Ok(message)
    }

    fn initialize(&mut self) -> Result<(), Error> {
        self.call(
            "initialize",
            Some(json!({"clientInfo":{"name":"lilyzono","version":env!("CARGO_PKG_VERSION")}})),
        )?;
        self.write(json!({"method":"initialized"}))
    }

    fn call(&mut self, method: &str, params: Option<Value>) -> Result<Value, Error> {
        let id = self.next_id;
        self.next_id += 1;
        let mut request = json!({"id":id,"method":method});
        if let Some(params) = params {
            request["params"] = params;
        }
        self.write(request)?;
        loop {
            let event = self.read()?;
            if event.get("method").is_some() {
                // No server requests are accepted, including approvals and tool calls.
                if event.get("id").is_some() || !event["method"].is_string() {
                    return Err(Error::Failed);
                }
                if self.pending.len() >= MAX_PENDING {
                    return Err(Error::Failed);
                }
                self.pending.push_back(event);
                continue;
            }
            if event["id"].as_u64() != Some(id)
                || event.get("error").is_some()
                || !event["result"].is_object()
            {
                return Err(Error::Failed);
            }
            return Ok(event["result"].clone());
        }
    }

    fn event(&mut self) -> Result<Value, Error> {
        let event = match self.pending.pop_front() {
            Some(event) => event,
            None => self.read()?,
        };
        if event.get("id").is_some() || !event["method"].is_string() {
            return Err(Error::Failed);
        }
        Ok(event)
    }

    fn account_state(&mut self) -> Result<ConnectionState, Error> {
        let reply = self.call("account/read", Some(json!({"refreshToken":false})))?;
        match reply.get("account") {
            Some(Value::Null) => Ok(ConnectionState::Ready),
            Some(account) if account["type"] == "chatgpt" => Ok(ConnectionState::Connected),
            Some(account) if account["type"].is_string() => Ok(ConnectionState::Ready),
            _ => Err(Error::Failed),
        }
    }

    fn login(&mut self, open: impl FnOnce(&str)) -> Result<(), Error> {
        if self.account_state()? == ConnectionState::Connected {
            return Ok(());
        }
        let start = self.call("account/login/start", Some(json!({"type":"chatgpt"})))?;
        if start["type"] != "chatgpt" {
            return Err(Error::Failed);
        }
        let login_id = event_id(&start["loginId"])?;
        let auth_url = start["authUrl"]
            .as_str()
            .filter(|url| safe_login_url(url))
            .ok_or(Error::Failed)?;
        if Instant::now() >= self.deadline {
            return Err(Error::Timeout);
        }
        open(auth_url);
        loop {
            let event = self.event()?;
            if event["method"] != "account/login/completed" {
                continue;
            }
            let completion = &event["params"];
            if completion["loginId"].as_str() != Some(login_id) {
                continue;
            }
            if completion["success"] != true || !completion["error"].is_null() {
                return Err(Error::Login);
            }
            break;
        }
        if self.account_state()? == ConnectionState::Connected {
            Ok(())
        } else {
            Err(Error::Login)
        }
    }

    fn model_list(&mut self) -> Result<Vec<Model>, Error> {
        let mut models = Vec::new();
        let mut ids = HashSet::new();
        let mut cursors = HashSet::new();
        let mut cursor: Option<String> = None;
        for _ in 0..MAX_PAGES {
            let page = self.call(
                "model/list",
                Some(json!({"cursor":cursor,"limit":PAGE_SIZE,"includeHidden":false})),
            )?;
            let rows = page["data"]
                .as_array()
                .filter(|rows| rows.len() <= PAGE_SIZE)
                .ok_or(Error::Failed)?;
            for row in rows {
                if row["hidden"] == true {
                    continue;
                }
                let Some(id) = row["model"]
                    .as_str()
                    .or_else(|| row["id"].as_str())
                    .filter(|id| valid_model_id(id))
                else {
                    continue;
                };
                let Some(name) = row["displayName"]
                    .as_str()
                    .map(str::trim)
                    .filter(|name| valid_text(name, 128) && !name.chars().any(char::is_control))
                else {
                    continue;
                };
                if ids.insert(id.to_owned()) {
                    models.push(Model {
                        id: id.to_owned(),
                        name: name.to_owned(),
                        lowest_effort: lowest_effort(&row["supportedReasoningEfforts"]),
                    });
                }
                if models.len() == MAX_MODELS {
                    return Ok(models);
                }
            }
            if page["nextCursor"].is_null() {
                return Ok(models);
            }
            let next = page["nextCursor"]
                .as_str()
                .filter(|cursor| valid_text(cursor, 512) && !cursor.chars().any(char::is_control))
                .ok_or(Error::Failed)?;
            if !cursors.insert(next.to_owned()) {
                return Err(Error::Failed);
            }
            cursor = Some(next.to_owned());
        }
        Err(Error::Failed)
    }

    /// Every turn has a thread of its own, so nothing said in one reaches the next.
    fn chat<T: Answer>(&mut self, model: &Model, cwd: &Path, text: &str) -> Result<T, Error> {
        if let Some(last) = self.thread.take() {
            // Lets Codex unload it.
            self.call("thread/unsubscribe", Some(json!({"threadId":last})))?;
        }
        let start = self.call("thread/start", Some(json!({
            "model":model.id,"cwd":cwd,"ephemeral":true,"sandbox":"read-only","approvalPolicy":"never",
            "developerInstructions":T::INSTRUCTIONS
        })))?;
        let thread = event_id(&start["thread"]["id"])?;
        self.thread = Some(thread.to_owned());
        let mut turn = json!({"threadId":thread,"input":[{"type":"text","text":text,"text_elements":[]}],"outputSchema":T::schema()});
        if T::QUICK
            && let Some(effort) = model.lowest_effort
        {
            turn["effort"] = json!(effort);
        }
        let start = self.call("turn/start", Some(turn))?;
        let turn = event_id(&start["turn"]["id"])?;
        let mut plan = None;
        loop {
            let event = self.event()?;
            let params = &event["params"];
            if params["threadId"].as_str() != Some(thread) {
                continue;
            }
            match event["method"].as_str() {
                Some("item/started" | "item/completed")
                    if params["turnId"].as_str() == Some(turn) =>
                {
                    let item = &params["item"];
                    match item["type"].as_str() {
                        // Codex asks its models to announce what they do before they answer.
                        Some("agentMessage") if item["phase"] == "commentary" => {}
                        Some("agentMessage") if event["method"] == "item/completed" => {
                            if plan.is_some() {
                                return Err(Error::Invalid);
                            }
                            plan = Some(T::parse_schema(
                                item["text"].as_str().ok_or(Error::Failed)?,
                            )?);
                        }
                        Some("agentMessage" | "reasoning" | "userMessage" | "plan") => {}
                        _ => return Err(Error::Failed),
                    }
                }
                Some("turn/completed") if params["turn"]["id"].as_str() == Some(turn) => {
                    return if params["turn"]["status"] == "completed"
                        && params["turn"]["error"].is_null()
                    {
                        plan.ok_or(Error::Failed)
                    } else {
                        Err(Error::Failed)
                    };
                }
                // Codex reconnects by itself and says so; only the last error counts.
                Some("error")
                    if params["turnId"].as_str() == Some(turn) && params["willRetry"] != true =>
                {
                    return Err(Error::Failed);
                }
                _ => {}
            }
        }
    }
}

/// The first of Codex's reasoning efforts, which go from least to most, that the model lists.
fn lowest_effort(listed: &Value) -> Option<&'static str> {
    let listed = listed.as_array()?;
    ["none", "minimal", "low", "medium", "high", "xhigh", "max"]
        .into_iter()
        .find(|effort| listed.iter().any(|row| row["reasoningEffort"] == *effort))
}

fn event_id(value: &Value) -> Result<&str, Error> {
    value
        .as_str()
        .filter(|id| valid_model_id(id))
        .ok_or(Error::Failed)
}

fn safe_login_url(url: &str) -> bool {
    if url.len() > 8192
        || url.chars().any(|c| c.is_control() || c.is_whitespace())
        || !(url.starts_with("https://auth.openai.com/")
            || url.starts_with("https://auth.openai.com:443/"))
    {
        return false;
    }
    url::Url::parse(url).is_ok_and(|url| {
        url.scheme() == "https"
            && url.host_str() == Some("auth.openai.com")
            && url.port().is_none()
            && url.username().is_empty()
            && url.password().is_none()
            && url.path() == "/oauth/authorize"
            && url.query().is_some_and(|query| !query.is_empty())
            && url.fragment().is_none()
    })
}

pub(super) fn parse_limits(response: &Value) -> Limits {
    let preferred = response["rateLimitsByLimitId"].get("codex");
    let mut limits = Limits::default();
    let bucket = preferred.unwrap_or(&response["rateLimits"]);
    if !(bucket["limitId"].is_null() || bucket["limitId"] == "codex") {
        return limits;
    }
    for value in [&bucket["primary"], &bucket["secondary"]] {
        let Some(window) = value["usedPercent"]
            .as_f64()
            .and_then(|percent| Window::new(percent, &value["resetsAt"]))
        else {
            continue;
        };
        match value["windowDurationMins"].as_u64() {
            Some(300) => limits.five_hour = Some(window),
            Some(10_080) => limits.weekly = Some(window),
            _ => {}
        }
    }
    limits
}

#[cfg(test)]
mod tests;
