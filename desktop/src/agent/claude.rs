use super::*;
use serde_json::Value;

pub(super) fn chat<T: Answer>(
    root: &Path,
    request: &ChatBody,
    job: &Job,
) -> Result<ChatReply<T>, Error> {
    let executable = claude_executable()?;
    {
        let cwd = WorkingDir::create(root)?;
        let (exit, output) = run_cli(
            command(&executable, &cwd.0, AUTH_ARGS, false),
            None,
            &Job {
                deadline: job.deadline.min(Instant::now() + STATUS_TIMEOUT),
                ..job.clone()
            },
        )?;
        check_auth(exit, &output)?;
    }
    let cwd = WorkingDir::create(root)?;
    let mut child = command(&executable, &cwd.0, PLAN_ARGS, true);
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
