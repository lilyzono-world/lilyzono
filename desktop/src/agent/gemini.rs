use super::*;
use serde_json::Value;

const POLICY: &str = "[[rule]]\ntoolName = \"*\"\ndecision = \"deny\"\npriority = 999\n";
const GEMINI_ARGS: &[&str] = &[
    "--output-format",
    "json",
    "--extensions",
    "none",
    "--policy",
    "studio-policy.toml",
    "--prompt",
    INSTRUCTIONS,
];
const OVERRIDES: &[&str] = &[
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
    "GOOGLE_CLOUD_ACCESS_TOKEN",
    "GOOGLE_APPLICATION_CREDENTIALS",
    "NODE_OPTIONS",
    "NODE_PATH",
];

pub(super) fn chat(root: &Path, request: &ChatBody, deadline: Instant) -> Result<ChatReply, Error> {
    let node = env_path("ProgramFiles")
        .ok_or(Error::Missing)?
        .join(r"nodejs\node.exe");
    let cli = env_path("APPDATA")
        .ok_or(Error::Missing)?
        .join(r"npm\node_modules\@google\gemini-cli\dist\index.js");
    require_file(&node)?;
    require_file(&cli)?;
    let cwd = WorkingDir::create(root)?;
    let policy = cwd.0.join("studio-policy.toml");
    // The CLI treats an ordinary --policy file as user tier. Managed policy
    // retains priority; do not use --admin-policy or edit the CLI's settings.
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&policy)
        .and_then(|mut file| file.write_all(POLICY.as_bytes()))
        .map_err(|_| Error::Failed)?;
    let result = (|| {
        let mut process = command(&node, &cwd.0, &[], true);
        process.arg(cli).args(GEMINI_ARGS).env("NO_BROWSER", "true");
        for var in OVERRIDES {
            process.env_remove(var);
        }
        if let Some(model) = request.provider.model(&request.model)? {
            process.args(["--model", model]);
        }
        let json =
            json!({"command": request.command, "history": request.history}).to_string() + "\n";
        let (exit, output) = run_cli(process, Some(json), deadline)?;
        parse(exit, &output)
    })();
    let _ = fs::remove_file(policy);
    result
}

pub(super) fn parse(exit: Option<i32>, output: &[u8]) -> Result<ChatReply, Error> {
    let value: Value = serde_json::from_slice(output).map_err(|_| Error::Failed)?;
    if exit != Some(0) || value.get("error").is_some_and(|error| !error.is_null()) {
        let error = &value["error"];
        return Err(if error["type"] == "FatalAuthenticationError"
            || error["message"].as_str().is_some_and(|message| message.starts_with("Manual authorization is required but the current session is non-interactive"))
        { Error::Login } else { Error::Failed });
    }
    // No fallback for CLI versions that don't provide the documented tool metrics.
    let tools = &value["stats"]["tools"];
    if tools["totalCalls"].as_u64() != Some(0)
        || tools["byName"]
            .as_object()
            .is_some_and(|tools| !tools.is_empty())
    {
        return Err(Error::Failed);
    }
    Ok(ChatReply {
        plan: parse_plan(value["response"].as_str().ok_or(Error::Failed)?.as_bytes())?,
        limits: None,
    })
}
