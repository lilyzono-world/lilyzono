use super::*;
use serde_json::Value;

/// The steps of LilyDive rely on a sign-in found in order for this long.
const CHECKED: Duration = Duration::from_secs(120);

pub(super) fn chat<T: Answer>(
    root: &Path,
    request: &ChatBody,
    job: &Job,
    checked: &Mutex<Option<Instant>>,
) -> Result<ChatReply<T>, Error> {
    ask(&claude_executable()?, root, request, job, checked)
}

fn ask<T: Answer>(
    executable: &Path,
    root: &Path,
    request: &ChatBody,
    job: &Job,
    checked: &Mutex<Option<Instant>>,
) -> Result<ChatReply<T>, Error> {
    let mut checked = checked.lock().unwrap_or_else(PoisonError::into_inner);
    let recent = T::QUICK && checked.is_some_and(|at| at.elapsed() < CHECKED);
    if !recent {
        *checked = None;
        sign_in(executable, root, job)?;
        *checked = Some(Instant::now());
    }
    let reply = plan(executable, root, request, job);
    if recent && matches!(reply, Err(Error::Failed)) {
        // Whoever has signed out since is told so.
        *checked = None;
        sign_in(executable, root, job)?;
    }
    reply
}

fn sign_in(executable: &Path, root: &Path, job: &Job) -> Result<(), Error> {
    let cwd = WorkingDir::create(root)?;
    let (exit, output) = run_cli(
        command(executable, &cwd.0, AUTH_ARGS, false),
        None,
        &Job {
            deadline: job.deadline.min(Instant::now() + STATUS_TIMEOUT),
            ..job.clone()
        },
    )?;
    check_auth(exit, &output)
}

fn plan<T: Answer>(
    executable: &Path,
    root: &Path,
    request: &ChatBody,
    job: &Job,
) -> Result<ChatReply<T>, Error> {
    let cwd = WorkingDir::create(root)?;
    let mut child = command(executable, &cwd.0, PLAN_ARGS, true);
    if T::QUICK {
        // The CLI sends it only to models that have effort levels.
        child.args(["--effort", "low"]);
    }
    if let Some(model) = request.provider.model(&request.model)? {
        child.args(["--model", model]);
    }
    let (exit, output) = run_cli(child, Some(chat_input::<T>(request)), job)?;
    if exit != Some(0) {
        return Err(Error::Failed);
    }
    parse(&output)
}

fn usage_window(value: &Value) -> Option<Window> {
    let fraction = value["utilization"].as_f64()?;
    if !(0.0..=1.0).contains(&fraction) {
        return None;
    }
    Window::new(fraction * 100.0, &value["resetsAt"])
}

fn merge_usage(info: &Value, limits: &mut Limits) {
    let windows = &info["unifiedWindows"];
    if let Some(window) = usage_window(&windows["five_hour"]) {
        limits.five_hour = Some(window);
    }
    if let Some(window) = usage_window(&windows["seven_day"]) {
        limits.weekly = Some(window);
    }
    if let Some(window) = usage_window(info) {
        match info["rateLimitType"].as_str() {
            Some("five_hour") => limits.five_hour = Some(window),
            Some("seven_day") => limits.weekly = Some(window),
            _ => {}
        }
    }
}

pub(super) fn parse<T: Answer>(output: &[u8]) -> Result<ChatReply<T>, Error> {
    let mut limits = Limits::default();
    let mut final_result = None;
    for line in output
        .split(|&c| c == b'\n')
        .filter(|line| !line.iter().all(u8::is_ascii_whitespace))
    {
        let event: Value = serde_json::from_slice(line).map_err(|_| Error::Failed)?;
        match event["type"].as_str() {
            Some("rate_limit_event") => merge_usage(&event["rate_limit_info"], &mut limits),
            Some("result")
                if final_result.is_none()
                    && event["subtype"] == "success"
                    && event["is_error"] == false =>
            {
                final_result = Some(T::parse(
                    event["result"].as_str().ok_or(Error::Failed)?.as_bytes(),
                )?);
            }
            Some("result") | None => return Err(Error::Failed),
            _ => {}
        }
    }
    Ok(ChatReply {
        plan: final_result.ok_or(Error::Failed)?,
        limits: limits.any(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Notes the first word of each call, and answers as the CLI does while `out` does not exist.
    const STAND_IN: &str = "@echo off\r\n\
        echo %1>>\"%~dp0calls\"\r\n\
        if \"%1\"==\"auth\" goto auth\r\n\
        echo %*>>\"%~dp0args\"\r\n\
        if exist \"%~dp0out\" exit /b 1\r\n\
        type \"%~dp0%~n0.json\"\r\n\
        exit /b 0\r\n\
        :auth\r\n\
        if exist \"%~dp0out\" (echo {\"loggedIn\":false}) else echo {\"loggedIn\":true,\"authMethod\":\"claude.ai\",\"apiProvider\":\"firstParty\"}\r\n";

    #[test]
    fn steps_check_the_sign_in_once_and_ask_for_low_effort() {
        let root = tempfile::tempdir().unwrap();
        let exe = |name: &str, answer: Value| {
            let result = json!({"type":"result","subtype":"success","is_error":false,"result":answer.to_string()});
            fs::write(root.path().join(format!("{name}.json")), result.to_string()).unwrap();
            let exe = root.path().join(format!("{name}.cmd"));
            fs::write(&exe, STAND_IN).unwrap();
            exe
        };
        let step = exe("step", json!({"steps":[{"action":"wait"}]}));
        let chat = exe("chat", json!({"action":"detect"}));
        let request = ChatBody {
            provider: Provider::Claude,
            model: "haiku".into(),
            command: "x".into(),
            history: Vec::new(),
        };
        let checked = Mutex::new(None);
        fn send<T: Answer>(
            exe: &Path,
            request: &ChatBody,
            checked: &Mutex<Option<Instant>>,
        ) -> Result<(), Error> {
            let work = exe.with_extension("work");
            ask::<T>(exe, &work, request, &Job::new(PLAN_TIMEOUT), checked).map(|_| ())
        }
        let lines = |name: &str| {
            let text = fs::read_to_string(root.path().join(name)).unwrap();
            fs::remove_file(root.path().join(name)).unwrap();
            text.lines().map(str::to_owned).collect::<Vec<_>>()
        };

        for _ in 0..3 {
            assert_eq!(send::<dive::Steps>(&step, &request, &checked), Ok(()));
        }
        assert_eq!(lines("calls"), ["auth", "-p", "-p", "-p"]);
        for args in lines("args") {
            assert!(args.ends_with("--effort low --model haiku"), "{args}");
        }
        // A chat message always checks.
        assert_eq!(send::<Plan>(&chat, &request, &checked), Ok(()));
        assert_eq!(lines("calls"), ["auth", "-p"]);
        assert!(!lines("args")[0].contains("--effort"));

        // Signed out since the check.
        fs::write(root.path().join("out"), "").unwrap();
        let login = Err(Error::Login);
        assert_eq!(send::<dive::Steps>(&step, &request, &checked), login);
        assert_eq!(lines("calls"), ["-p", "auth"]);
        assert_eq!(send::<dive::Steps>(&step, &request, &checked), login);
        assert_eq!(lines("calls"), ["auth"]);
    }
}
