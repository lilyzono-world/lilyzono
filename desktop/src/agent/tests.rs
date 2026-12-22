use super::*;
use serde_json::Value;

fn request(path: &str, body: impl Into<Vec<u8>>) -> Request<Vec<u8>> {
    Request::post(format!("{SCHEME}://localhost{path}"))
        .header(header::ORIGIN, ORIGIN)
        .header(header::CONTENT_TYPE, "application/json")
        .body(body.into())
        .unwrap()
}

fn chat_body() -> Value {
    json!({"provider":"claude","model":"default","command":"Chào\r\nbạn\t!","history":[{"role":"assistant","text":"Xin chào\nTôi có thể giúp gì?"}]})
}

fn chat(body: Value) -> Result<Call, Error> {
    parse_request(&request("/chat", body.to_string()))
}

#[test]
fn chat_and_limits_replace_old_routes_and_cors_is_exact() {
    assert_eq!(
        parse_request(&request("/limits", r#"{"provider":"codex"}"#)),
        Ok(Call::Limits)
    );
    for route in [
        "/status",
        "/plan",
        "/chat/",
        "/chat?",
        "/chat?x=1",
        "/%63hat",
        "/LIMITS",
    ] {
        assert_eq!(
            parse_request(&request(route, chat_body().to_string())),
            Err(Error::Invalid),
            "{route}"
        );
    }
    for route in ["/chat", "/dive", "/limits", "/connect"] {
        let make = |origin: &str, headers: &str| {
            Request::builder()
                .method(Method::OPTIONS)
                .uri(format!("{SCHEME}://localhost{route}"))
                .header(header::ORIGIN, origin)
                .header(header::ACCESS_CONTROL_REQUEST_METHOD, "POST")
                .header(header::ACCESS_CONTROL_REQUEST_HEADERS, headers)
                .body(Vec::new())
                .unwrap()
        };
        assert_eq!(
            parse_request(&make(ORIGIN, "content-type")),
            Ok(Call::Preflight)
        );
        assert_eq!(
            parse_request(&make(ORIGIN, "content-type, authorization")),
            Err(Error::Invalid)
        );
        assert_eq!(
            parse_request(&make("https://example.org", "content-type")),
            Err(Error::Invalid)
        );
    }
    let cors = failure(Error::Invalid, false);
    assert_eq!(cors.headers()[header::CACHE_CONTROL], "no-store");
    assert!(
        !cors
            .headers()
            .contains_key(header::ACCESS_CONTROL_ALLOW_ORIGIN)
    );
    assert_eq!(
        preflight().headers()[header::ACCESS_CONTROL_ALLOW_ORIGIN],
        ORIGIN
    );
    assert!(
        initialization_script()
            .contains("Object.defineProperty(globalThis, '__lilyzonoAgent', { value: true })")
    );
}

#[test]
fn rejects_wrong_origin_authority_and_sensitive_headers() {
    for uri in [
        "lilyzono-agent://localhost.evil.org/chat",
        "lilyzono-agent://user@localhost/chat",
        "lilyzono-agent://localhost:443/chat",
        "https://lilyzono-agent.localhost/chat",
    ] {
        let mut req = request("/chat", chat_body().to_string());
        *req.uri_mut() = uri.parse().unwrap();
        assert_eq!(parse_request(&req), Err(Error::Invalid));
    }
    for (field, value) in [
        (header::COOKIE, "x=y"),
        (header::AUTHORIZATION, "Bearer fake"),
        (header::CONTENT_ENCODING, "gzip"),
        (header::HOST, "other"),
        (header::CONTENT_LENGTH, "2"),
        (header::CONTENT_TYPE, "text/plain"),
        (header::ORIGIN, "null"),
    ] {
        let mut req = request("/chat", chat_body().to_string());
        req.headers_mut()
            .insert(field, HeaderValue::from_static(value));
        assert_eq!(parse_request(&req), Err(Error::Invalid));
    }
    let mut req = request("/chat", chat_body().to_string());
    req.headers_mut()
        .append(header::ORIGIN, HeaderValue::from_static(ORIGIN));
    assert_eq!(parse_request(&req), Err(Error::Invalid));
    req.headers_mut().remove(header::ORIGIN);
    assert_eq!(parse_request(&req), Err(Error::Invalid));
}

#[test]
fn validates_and_serializes_only_bounded_chat_text_and_history() {
    let Call::Chat(payload) = chat(chat_body()).unwrap() else {
        panic!("expected chat")
    };
    let input: Value = serde_json::from_str(&chat_input::<Plan>(&payload)).unwrap();
    assert_eq!(input["command"], chat_body()["command"]);
    assert_eq!(input["history"], chat_body()["history"]);
    assert_eq!(input.as_object().unwrap().len(), 3);
    for body in [
        r#"{"provider":"claude","model":"default","command":"x","command":"y","history":[]}"#,
        r#"{"provider":"claude","model":"default","command":"x","history":[["user","x"]]}"#,
        r#"{"provider":"claude","model":"default","command":"x","history":[{"role":"user","role":"assistant","text":"x"}]}"#,
    ] {
        assert_eq!(parse_request(&request("/chat", body)), Err(Error::Invalid));
    }
    for (key, value) in [
        ("command", json!("a\u{0000}b")),
        ("command", json!(" \r\n\t")),
        ("command", json!("界".repeat(MAX_COMMAND + 1))),
        ("history", json!([{"role":"system","text":"x"}])),
        ("history", json!([{"role":"assistant","text":"\u{0085}x"}])),
        (
            "history",
            json!([{"role":"user","text":"x","path":"C:\\file"}]),
        ),
        (
            "history",
            json!([{"role":"user","text":"界".repeat(MAX_MESSAGE + 1)}]),
        ),
        (
            "history",
            json!(vec![json!({"role":"user","text":"x"}); MAX_HISTORY + 1]),
        ),
        ("path", json!("C:\\file")),
    ] {
        let mut body = chat_body();
        body[key] = value;
        assert_eq!(chat(body), Err(Error::Invalid), "{key}");
    }
    let mut body = chat_body();
    body["command"] = json!("界".repeat(MAX_COMMAND));
    body["history"] = json!(vec![
        json!({"role":"user","text":"🙂".repeat(MAX_MESSAGE)});
        MAX_HISTORY
    ]);
    assert!(chat(body).is_ok());
    let mut oversized = serde_json::to_vec(&chat_body()).unwrap();
    oversized.resize(MAX_BODY + 1, b' ');
    assert_eq!(
        parse_request(&request("/chat", oversized)),
        Err(Error::Invalid)
    );
}

#[test]
fn accepts_only_fixed_provider_model_pairs() {
    for (provider, models) in [
        ("claude", &["sonnet", "opus", "haiku"][..]),
        ("gemini", &["auto", "pro", "flash", "flash-lite"][..]),
    ] {
        let mut body = chat_body();
        body["provider"] = json!(provider);
        for model in models.iter().copied().chain(["default"]) {
            body["model"] = json!(model);
            assert!(chat(body.clone()).is_ok(), "{provider}/{model}");
        }
        for model in ["", "--policy", "C:\\temp", "default --yolo", "DEFAULT"] {
            body["model"] = json!(model);
            assert_eq!(chat(body.clone()), Err(Error::Invalid));
        }
    }
    let mut body = chat_body();
    body["model"] = json!("gpt-5.4");
    assert_eq!(chat(body), Err(Error::Invalid));
    for body in [
        r#"{"provider":"claude"}"#,
        r#"{"provider":"gemini"}"#,
        r#"{"provider":"codex","model":"default"}"#,
        r#"{"provider":"codex","provider":"codex"}"#,
    ] {
        assert_eq!(
            parse_request(&request("/limits", body)),
            Err(Error::Invalid)
        );
    }
}

#[test]
fn strict_actions_and_reply_text_cannot_carry_metadata() {
    for valid in [
        r#"{"action":"detect"}"#,
        r#"{"action":"cleanup"}"#,
        r#"{"action":"translate"}"#,
        r#"{"action":"export"}"#,
        r#"{"action":"reply","text":"Chào\r\nbạn!"}"#,
    ] {
        assert_eq!(
            serde_json::to_string(&parse_plan(valid.as_bytes()).unwrap()).unwrap(),
            valid
        );
    }
    for invalid in [
        r#"{"action":"detect","text":"x"}"#,
        r#"{"action":"reply","text":null}"#,
        r#"{"action":"reply","text":"\n\t"}"#,
        r#"{"action":"reply","text":"x\u0000y"}"#,
        r#"{"action":"reply","text":"x","text":"y"}"#,
        r#"{"action":"reply","text":"x","limits":{}}"#,
        r#"{"action":"batch","title":"x"}"#,
        r#"{"action":"reply","action":"export","text":"x"}"#,
        r#"{"action":"reply"}"#,
        r#"{"action":"export"}{}"#,
        r#"["detect"]"#,
    ] {
        assert_eq!(
            parse_plan(invalid.as_bytes()),
            Err(Error::Invalid),
            "{invalid}"
        );
    }
    let long = json!({"action":"reply","text":"x".repeat(MAX_MESSAGE + 1)}).to_string();
    assert_eq!(parse_plan(long.as_bytes()), Err(Error::Invalid));
}

#[test]
fn authentication_checks_only_expected_success_indicators() {
    assert_eq!(
        check_auth(
            Some(0),
            br#"{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty"}"#
        ),
        Ok(())
    );
    assert_eq!(
        check_auth(
            Some(0),
            br#"{"loggedIn":true,"authMethod":"apiKey","apiProvider":"firstParty"}"#
        ),
        Err(Error::Login)
    );
    assert_eq!(
        check_auth(Some(0), br#"{"loggedIn":true,"loggedIn":false}"#),
        Err(Error::Failed)
    );
}

#[test]
fn lily_dive_sends_a_goal_the_screen_and_its_steps_as_data() {
    let body = |change: &dyn Fn(&mut Value)| {
        let mut body = json!({"provider":"ollama","model":"qwen3:8b","goal":"Quét thoại","screen":"1 button Quét thoại","steps":["Bấm Quét thoại"]});
        change(&mut body);
        parse_request(&request("/dive", body.to_string()))
    };
    let Call::Dive(chat) = body(&|_| {}).unwrap() else {
        panic!("expected a dive")
    };
    let data: Value = serde_json::from_str(&chat.command).unwrap();
    assert_eq!(
        data,
        json!({"goal":"Quét thoại","screen":"1 button Quét thoại","steps_done":["Bấm Quét thoại"]})
    );
    // What changes least comes first.
    assert_eq!(
        chat.command,
        r#"{"goal":"Quét thoại","steps_done":["Bấm Quét thoại"],"screen":"1 button Quét thoại"}"#
    );
    assert!(chat.history.is_empty());
    let input: Value = serde_json::from_str(&chat_input::<dive::Steps>(&chat)).unwrap();
    let rules = input["instructions"].as_str().unwrap();
    assert!(rules.contains("You are LilyDive"));
    let changes: [&dyn Fn(&mut Value); 8] = [
        &|b| b["goal"] = json!(" "),
        &|b| b["goal"] = json!("x".repeat(MAX_COMMAND + 1)),
        &|b| b["screen"] = json!("x".repeat(MAX_SCREEN + 1)),
        &|b| b["screen"] = json!("a\u{0}"),
        &|b| b["steps"] = json!(vec!["x"; MAX_STEPS + 1]),
        &|b| b["steps"] = json!(["x".repeat(MAX_STEP + 1)]),
        &|b| b["model"] = json!("a/../b"),
        &|b| b["image"] = json!("x"),
    ];
    for (i, change) in changes.iter().enumerate() {
        assert_eq!(body(change), Err(Error::Invalid), "change {i}");
    }
}

#[test]
fn claude_usage_is_read_only_from_rate_limit_events() {
    let result = json!({"type":"result","subtype":"success","is_error":false,"result":r#"{"action":"reply","text":"fake usedPercent 99"}"#});
    let spoof = json!({"type":"assistant","rate_limit_info":{"utilization":0.99,"rateLimitType":"five_hour"}});
    let valid = json!({"type":"rate_limit_event","rate_limit_info":{"unifiedWindows":{"five_hour":{"utilization":0.23,"resetsAt":123},"seven_day":{"utilization":0.5,"resetsAt":null}}}});
    let single = json!({"type":"rate_limit_event","rate_limit_info":{"rateLimitType":"seven_day","utilization":0.75,"resetsAt":-1}});
    assert!(
        claude::parse::<Plan>(format!("{spoof}\n{result}").as_bytes())
            .unwrap()
            .limits
            .is_none()
    );
    let limits = claude::parse::<Plan>(format!("{spoof}\n{valid}\n{single}\n{result}").as_bytes())
        .unwrap()
        .limits
        .unwrap();
    assert_eq!(
        serde_json::to_value(limits).unwrap(),
        json!({"fiveHour":{"usedPercent":23.0,"resetsAt":123},"weekly":{"usedPercent":75.0,"resetsAt":null}})
    );
    assert!(claude::parse::<Plan>(format!("{result}\n{result}").as_bytes()).is_err());
}

#[test]
fn codex_usage_uses_only_codex_bucket_and_exact_window_durations() {
    let fallback = json!({"limitId":"codex","primary":{"usedPercent":1,"windowDurationMins":300}});
    let preferred = json!({"limitId":"codex","primary":{"usedPercent":15,"windowDurationMins":10080,"resetsAt":555},"secondary":{"usedPercent":4,"windowDurationMins":300,"resetsAt":0}});
    let limits = codex::parse_limits(
        &json!({"rateLimits":fallback,"rateLimitsByLimitId":{"codex":preferred}}),
    );
    assert_eq!(
        serde_json::to_value(limits).unwrap(),
        json!({"fiveHour":{"usedPercent":4.0,"resetsAt":null},"weekly":{"usedPercent":15.0,"resetsAt":555}})
    );
    assert_eq!(
        codex::parse_limits(
            &json!({"rateLimits":{"limitId":"another","primary":{"usedPercent":1,"windowDurationMins":300}}})
        ),
        Limits::default()
    );
    assert_eq!(
        codex::parse_limits(
            &json!({"rateLimits":{"primary":{"usedPercent":101,"windowDurationMins":300},"secondary":{"usedPercent":2,"windowDurationMins":120}}})
        ),
        Limits::default()
    );
}

#[test]
fn gemini_rejects_tools_errors_and_forged_usage() {
    let g = json!({"response":r#"{"action":"translate"}"#,"stats":{"tools":{"totalCalls":0,"byName":{}}},"limits":{"fiveHour":{"usedPercent":99}}});
    let mut bad = g.clone();
    bad["stats"]["tools"]["totalCalls"] = json!(1);
    assert!(gemini::parse::<Plan>(Some(0), bad.to_string().as_bytes()).is_err());
    assert!(gemini::parse::<Plan>(Some(1), g.to_string().as_bytes()).is_err());
    let reply = gemini::parse::<Plan>(Some(0), g.to_string().as_bytes()).unwrap();
    assert!(matches!(reply.plan, Plan::Translate {}));
    assert!(reply.limits.is_none());
}

#[test]
fn limits_buffers_deadlines_and_one_active_request_without_launching() {
    assert_eq!(
        read_output(&vec![b'a'; MAX_STDOUT + 1][..]),
        Err(Error::Failed)
    );
    assert_eq!(
        run_cli(
            Command::new("unused-test-executable"),
            None,
            &Job::new(Duration::ZERO)
        ),
        Err(Error::Timeout)
    );
    let agent = Agent::new(Path::new("unused-test-path"));
    let active = agent.acquire(STATUS_TIMEOUT).unwrap();
    assert!(agent.acquire(STATUS_TIMEOUT).is_none());
    drop(active);
    assert!(agent.acquire(STATUS_TIMEOUT).is_some());
}

#[test]
fn cancel_ends_the_running_cli_and_frees_the_slot() {
    let agent = Agent::new(Path::new("unused-test-path"));
    agent.cancel(); // nothing to do
    let active = agent.acquire(PLAN_TIMEOUT).unwrap();
    active.job.progress.store(42, Ordering::Relaxed);
    assert_eq!(agent.progress(), Some(42));
    let (started, wait) = mpsc::channel();
    let worker = thread::spawn(move || {
        let mut child = Command::new("cmd.exe");
        // Waits for input that never comes.
        child
            .args(["/d", "/c", "pause"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped());
        started.send(()).unwrap();
        let result = run_cli(child, None, &active.job);
        drop(active);
        result
    });
    wait.recv().unwrap();
    let begin = Instant::now();
    agent.cancel();
    assert!(begin.elapsed() < CANCEL_WAIT);
    assert_eq!(agent.progress(), None);
    assert_eq!(worker.join().unwrap(), Err(Error::Cancelled));
    let next = agent.acquire(STATUS_TIMEOUT).unwrap();
    assert!(next.job.time_left().is_ok());
}

#[test]
fn what_is_kept_goes_when_taken_replaced_or_idle() {
    let kept = Kept::new(Duration::from_millis(200));
    let first = Arc::new(());
    kept.put(Arc::clone(&first));
    assert!(kept.take().is_some());
    assert!(kept.take().is_none());
    kept.put(Arc::clone(&first));
    kept.put(Arc::new(()));
    assert_eq!(Arc::strong_count(&first), 1);
    // Taking it out and putting it back starts the time again.
    for _ in 0..4 {
        thread::sleep(Duration::from_millis(80));
        kept.put(kept.take().unwrap());
    }
    kept.put(Arc::clone(&first));
    let give_up = Instant::now() + CANCEL_WAIT;
    while Arc::strong_count(&first) > 1 && Instant::now() < give_up {
        thread::sleep(POLL);
    }
    assert_eq!(Arc::strong_count(&first), 1);
    assert!(kept.take().is_none());
}

#[test]
fn a_new_agent_removes_only_empty_working_folders() {
    let home = tempfile::tempdir().unwrap();
    let root = home.path().join("agent");
    for name in ["12-0", "12-1", "chatgpt-profile", "codex-0", "12-x"] {
        fs::create_dir_all(root.join(name)).unwrap();
    }
    fs::write(root.join("12-1").join("note"), "").unwrap();
    Agent::new(home.path());
    let mut left: Vec<_> = fs::read_dir(&root)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    left.sort();
    assert_eq!(left, ["12-1", "12-x", "chatgpt-profile", "codex-0"]);
}

#[test]
fn schema_plans_drop_the_unused_text_of_an_action() {
    for text in ["null", r#""ignored""#] {
        assert_eq!(
            parse_schema_plan(&format!(r#"{{"action":"detect","text":{text}}}"#)),
            Ok(Plan::Detect {})
        );
    }
    assert_eq!(
        parse_schema_plan(r#"{"action":"reply","text":"Chào"}"#),
        Ok(Plan::Reply {
            text: "Chào".to_owned()
        })
    );
    for invalid in [
        r#"{"action":"reply","text":null}"#,
        r#"{"action":"exec","text":null}"#,
        r#"{"action":"detect","path":"x"}"#,
        r#"["detect"]"#,
        "Chào",
    ] {
        assert_eq!(parse_schema_plan(invalid), Err(Error::Invalid), "{invalid}");
    }
}

#[test]
fn cancel_and_progress_take_no_fields() {
    for (route, call) in [("/cancel", Call::Cancel), ("/progress", Call::Progress)] {
        assert_eq!(parse_request(&request(route, "{}")), Ok(call));
        assert_eq!(
            parse_request(&request(route, r#"{"provider":"codex"}"#)),
            Err(Error::Invalid)
        );
    }
}

#[test]
fn accepts_only_approved_connect_operations_and_dynamic_model_ids() {
    for operation in ["status", "install", "login", "logout", "models"] {
        let body = json!({"provider":"codex","operation":operation}).to_string();
        assert!(matches!(
            parse_request(&request("/connect", body)),
            Ok(Call::Connect(_))
        ));
    }
    for provider in ["ollama", "lmstudio"] {
        let allowed = json!({"provider":provider,"operation":"models"}).to_string();
        assert!(matches!(
            parse_request(&request("/connect", allowed)),
            Ok(Call::Connect(_))
        ));
        for operation in ["status", "install", "login", "logout"] {
            let body = json!({"provider":provider,"operation":operation}).to_string();
            assert_eq!(
                parse_request(&request("/connect", body)),
                Err(Error::Invalid)
            );
        }
    }
    for body in [
        r#"{"provider":"claude","operation":"models"}"#,
        r#"{"provider":"codex","operation":"models","extra":true}"#,
        r#"{"provider":"codex","operation":"login","operation":"models"}"#,
        r#"{"provider":"codex","operation":"exec"}"#,
    ] {
        assert_eq!(
            parse_request(&request("/connect", body)),
            Err(Error::Invalid)
        );
    }
    for provider in ["codex", "ollama", "lmstudio"] {
        let mut body = chat_body();
        body["provider"] = json!(provider);
        for model in [
            "llama3.1:8b",
            "gpt-5.4",
            "user/token-1_2+4",
            "qwen3-8b@q4_k_m",
        ] {
            body["model"] = json!(model);
            assert!(chat(body.clone()).is_ok());
        }
        for model in ["", "/abc", "--model", "x/../y", "a space", "é", "a\\b"] {
            body["model"] = json!(model);
            assert_eq!(chat(body.clone()), Err(Error::Invalid), "{model}");
        }
    }
    assert!(valid_model_id(&"a".repeat(128)));
    assert!(!valid_model_id(&"a".repeat(129)));
}
