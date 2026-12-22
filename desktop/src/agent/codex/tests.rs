use super::*;

fn messages(rows: &[Value]) -> Vec<u8> {
    rows.iter()
        .map(|value| format!("{value}\n"))
        .collect::<String>()
        .into_bytes()
}

fn reply(id: u64, result: Value) -> Value {
    json!({"id":id,"result":result})
}
fn event(method: &str, params: Value) -> Value {
    json!({"method":method,"params":params})
}

fn model(lowest_effort: Option<&'static str>) -> Model {
    Model {
        id: "gpt-next".into(),
        name: "GPT Next".into(),
        lowest_effort,
    }
}

fn run_fixture<T>(
    rows: &[Value],
    work: impl FnOnce(&mut Rpc<Vec<u8>, &[u8]>) -> Result<T, Error>,
) -> (Result<T, Error>, Vec<Value>) {
    let rows = messages(rows);
    let mut rpc = Rpc::new(
        Vec::new(),
        rows.as_slice(),
        Instant::now() + Duration::from_secs(3),
    );
    let result = work(&mut rpc);
    let sent = rpc
        .input
        .split(|c| *c == b'\n')
        .filter(|row| !row.is_empty())
        .map(|row| serde_json::from_slice(row).unwrap())
        .collect();
    (result, sent)
}

#[test]
fn status_and_usage_never_start_login_or_turn() {
    let (value, sent) = run_fixture(
        &[
            reply(1, json!({})),
            event("account/updated", json!({})),
            reply(
                2,
                json!({"account":{"type":"chatgpt","email":"private@example.org"}}),
            ),
            reply(
                3,
                json!({"rateLimits":{"primary":{"usedPercent":4,"windowDurationMins":300}}}),
            ),
        ],
        |rpc| {
            rpc.initialize()?;
            assert_eq!(rpc.account_state()?, ConnectionState::Connected);
            Ok(parse_limits(&rpc.call("account/rateLimits/read", None)?))
        },
    );
    assert!(value.unwrap().five_hour.is_some());
    assert_eq!(sent[0]["method"], "initialize");
    assert_eq!(sent[1], json!({"method":"initialized"}));
    assert_eq!(
        sent[2],
        json!({"id":2,"method":"account/read","params":{"refreshToken":false}})
    );
    assert_eq!(sent[3], json!({"id":3,"method":"account/rateLimits/read"}));
    assert_eq!(sent.len(), 4);
    for account in [json!(null), json!({"type":"apiKey"})] {
        assert_eq!(
            run_fixture(&[reply(1, json!({"account":account}))], |rpc| rpc
                .account_state())
            .0,
            Ok(ConnectionState::Ready)
        );
    }
}

#[test]
fn login_only_opens_official_url_and_waits_for_correlated_success() {
    const LOGIN: &str = "https://auth.openai.com/oauth/authorize?client_id=fixture&state=opaque";
    for url in [
        "https://auth.openai.com.evil.test/oauth/authorize?q=1",
        "http://auth.openai.com/oauth/authorize?q=1",
        "https://user@auth.openai.com/oauth/authorize?q=1",
        "https://@auth.openai.com/oauth/authorize?q=1",
        "https://auth.openai.com:8443/oauth/authorize?q=1",
        "https://auth.openai.com/oauth/token?q=1",
        "https://auth.openai.com/oauth/authorize?q=1#fragment",
    ] {
        assert!(!safe_login_url(url), "{url}");
    }
    assert!(safe_login_url(LOGIN));
    for account in [json!({"type":"chatgpt"}), json!(null)] {
        let expected = if account.is_null() {
            Err(Error::Login)
        } else {
            Ok(())
        };
        let mut opened = Vec::new();
        let (value, sent) = run_fixture(
            &[
                reply(1, json!({"account":null})),
                reply(
                    2,
                    json!({"type":"chatgpt","loginId":"login-123","authUrl":LOGIN}),
                ),
                event(
                    "account/login/completed",
                    json!({"loginId":"other-login","success":false}),
                ),
                event(
                    "account/login/completed",
                    json!({"loginId":"login-123","success":true}),
                ),
                reply(3, json!({"account":account})),
            ],
            |rpc| rpc.login(|url| opened.push(url.to_owned())),
        );
        assert_eq!(value, expected);
        assert_eq!(opened, [LOGIN]);
        assert_eq!(
            sent[1],
            json!({"id":2,"method":"account/login/start","params":{"type":"chatgpt"}})
        );
        assert!(
            sent.iter()
                .all(|message| !message.to_string().contains(LOGIN))
        );
    }
    let denied = run_fixture(
        &[
            reply(1, json!({"account":null})),
            reply(
                2,
                json!({"type":"chatgpt","loginId":"login-123","authUrl":"https://untrusted.test"}),
            ),
        ],
        |rpc| rpc.login(|_| panic!("must not open")),
    )
    .0;
    assert_eq!(denied, Err(Error::Failed));
}

#[test]
fn catalog_paginates_and_exposes_only_safe_name_and_unique_slug() {
    let (actual, sent) = run_fixture(
        &[
            reply(
                1,
                json!({"data":[
            {"id":"internal-id","model":"gpt-next","displayName":"GPT Next","private":"hidden"},
            {"model":"bad/../unsafe","displayName":"No"},
            {"model":"gpt-hidden","displayName":"No","hidden":true},
            {"model":"gpt-blank","displayName":" "}
        ],"nextCursor":"opaque cursor"}),
            ),
            reply(
                2,
                json!({"data":[
            {"model":"gpt-next","displayName":"Duplicate"},
            {"id":"gpt-second","displayName":" GPT Second "},
            {"id":"gpt-bad","displayName":"line\nbreak"}
        ],"nextCursor":null}),
            ),
        ],
        |rpc| rpc.model_list(),
    );
    assert_eq!(
        serde_json::to_value(actual.unwrap()).unwrap(),
        json!([{"id":"gpt-next","name":"GPT Next"},{"id":"gpt-second","name":"GPT Second"}])
    );
    assert_eq!(sent[0]["params"]["includeHidden"], false);
    assert_eq!(sent[1]["params"]["cursor"], "opaque cursor");
    let looped = run_fixture(
        &[
            reply(1, json!({"data":[],"nextCursor":"same"})),
            reply(2, json!({"data":[],"nextCursor":"same"})),
        ],
        |rpc| rpc.model_list(),
    );
    assert_eq!(looped.0, Err(Error::Failed));
    let pages = (1..=MAX_PAGES as u64)
        .map(|id| reply(id, json!({"data":[],"nextCursor":format!("cursor-{id}")})))
        .collect::<Vec<_>>();
    let bounded = run_fixture(&pages, |rpc| rpc.model_list());
    assert_eq!(bounded.0, Err(Error::Failed));
    assert_eq!(bounded.1.len(), MAX_PAGES);
}

#[test]
fn turns_require_matching_final_action_and_reject_requests_and_tools() {
    let agent = |turn: &str, text: &str| {
        event(
            "item/completed",
            json!({"threadId":"thread-1","turnId":turn,"item":{"type":"agentMessage","text":text}}),
        )
    };
    let complete = |status: &str| {
        event(
            "turn/completed",
            json!({"threadId":"thread-1","turn":{"id":"turn-2","status":status,"error":null}}),
        )
    };
    let thread_and_turn = [
        reply(1, json!({"thread":{"id":"thread-1"}})),
        reply(2, json!({"turn":{"id":"turn-2"}})),
    ];
    let mut fixture = thread_and_turn.to_vec();
    fixture.extend([
        agent("other-turn", r#"{"action":"translate"}"#),
        agent("turn-2", r#"{"action":"export"}"#),
        complete("completed"),
    ]);
    let (plan, sent) = run_fixture(&fixture, |rpc| {
        rpc.chat::<Plan>(
            &model(None),
            Path::new(r"C:\app\agent"),
            r#"{"command":"export","history":[]}"#,
        )
    });
    assert_eq!(plan, Ok(Plan::Export {}));
    assert_eq!(sent[1]["params"]["outputSchema"], plan_schema());
    assert_eq!(sent[0]["params"]["sandbox"], "read-only");
    assert_eq!(sent[0]["params"]["approvalPolicy"], "never");
    assert_eq!(sent[0]["params"]["ephemeral"], true);
    assert_eq!(sent[0]["params"]["developerInstructions"], INSTRUCTIONS);
    assert_eq!(
        sent[1]["params"]["input"][0]["text"],
        r#"{"command":"export","history":[]}"#
    );
    for rejected in [
        json!({"id":19,"method":"item/commandExecution/requestApproval"}),
        event(
            "item/started",
            json!({"threadId":"thread-1","turnId":"turn-2","item":{"type":"commandExecution"}}),
        ),
        agent("turn-2", r#"{"action":"export","extra":true}"#),
        complete("failed"),
        complete("completed"),
    ] {
        let mut fixture = thread_and_turn.to_vec();
        fixture.push(rejected);
        assert!(
            run_fixture(&fixture, |rpc| rpc.chat::<Plan>(
                &model(None),
                Path::new("unused"),
                "{}"
            ))
            .0
            .is_err()
        );
    }
}

/// The events are those Codex 0.179.0 sends, shortened.
#[test]
fn announcements_and_reconnects_do_not_end_a_turn() {
    let item = |phase: &str, text: &str| {
        event(
            "item/completed",
            json!({"threadId":"t","turnId":"u","item":{"type":"agentMessage","phase":phase,"text":text}}),
        )
    };
    let error = |retry: bool| {
        event(
            "error",
            json!({"threadId":"t","turnId":"u","willRetry":retry,"error":{"message":"Reconnecting... 2/5"}}),
        )
    };
    let run = |rows: Vec<Value>| {
        let mut fixture = vec![
            reply(1, json!({"thread":{"id":"t"}})),
            reply(2, json!({"turn":{"id":"u"}})),
        ];
        fixture.extend(rows);
        fixture.push(event(
            "turn/completed",
            json!({"threadId":"t","turn":{"id":"u","status":"completed","error":null}}),
        ));
        run_fixture(&fixture, |rpc| {
            rpc.chat::<Plan>(&model(None), Path::new("unused"), "{}")
        })
        .0
    };
    let answer = item("final_answer", r#"{"action":"detect","text":null}"#);
    assert_eq!(
        run(vec![
            error(true),
            item("commentary", "Let me look."),
            answer.clone()
        ]),
        Ok(Plan::Detect {})
    );
    assert_eq!(run(vec![error(false), answer]), Err(Error::Failed));
    assert_eq!(
        run(vec![item("commentary", r#"{"action":"export"}"#)]),
        Err(Error::Failed)
    );
}

#[test]
fn isolated_process_arguments_do_not_use_external_auth_home_or_shell() {
    let exe = Path::new(r"C:\app\agent\runtime\codex.exe");
    let cwd = Path::new(r"C:\app\agent\1-1");
    let profile = Path::new(r"C:\app\agent\chatgpt-profile");
    let process = process(exe, cwd, profile);
    assert_eq!(process.get_program(), exe);
    assert_eq!(process.get_current_dir(), Some(cwd));
    assert_eq!(
        process
            .get_args()
            .map(|arg| arg.to_str().unwrap())
            .collect::<Vec<_>>(),
        ARGS
    );
    for override_name in OVERRIDES.iter().filter(|&&name| name != "CODEX_HOME") {
        assert!(
            process
                .get_envs()
                .any(|(name, value)| name == *override_name && value.is_none())
        );
    }
    assert!(
        process
            .get_envs()
            .any(|(name, value)| name == "CODEX_HOME" && value == Some(profile.as_os_str()))
    );
}

#[test]
fn only_steps_use_the_least_reasoning_the_model_lists() {
    let listed = |efforts: &[&str]| {
        lowest_effort(&json!(
            efforts
                .iter()
                .map(|effort| json!({"reasoningEffort":effort,"description":""}))
                .collect::<Vec<_>>()
        ))
    };
    assert_eq!(listed(&["high", "low", "medium"]), Some("low"));
    assert_eq!(listed(&["low", "none"]), Some("none"));
    assert_eq!(listed(&["made-up", "xhigh"]), Some("xhigh"));
    assert_eq!(listed(&["made-up"]), None);
    assert_eq!(lowest_effort(&Value::Null), None);

    let row = json!({"model":"gpt-next","displayName":"GPT Next","supportedReasoningEfforts":[{"reasoningEffort":"medium"},{"reasoningEffort":"low"}]});
    let list = json!({"data":[row],"nextCursor":null});
    let (models, _) = run_fixture(&[reply(1, list)], |rpc| rpc.model_list());
    assert_eq!(models, Ok(vec![model(Some("low"))]));

    fn turn<T: Answer>(effort: Option<&'static str>) -> Value {
        let rows = [
            reply(1, json!({"thread":{"id":"t"}})),
            reply(2, json!({"turn":{"id":"u"}})),
        ];
        let (_, sent) = run_fixture(&rows, |rpc| {
            rpc.chat::<T>(&model(effort), Path::new("unused"), "{}")
        });
        assert_eq!(sent[1]["method"], "turn/start");
        sent[1]["params"].clone()
    }
    assert_eq!(turn::<dive::Steps>(Some("low"))["effort"], "low");
    assert!(turn::<dive::Steps>(None).get("effort").is_none());
    assert!(turn::<Plan>(Some("low")).get("effort").is_none());
}

/// Stands in for `codex app-server`. Its answer to a turn is a finish that names its process, the
/// thread, the effort and the threads it was told to let go. A goal of "break" ends in a request
/// for approval, except in the first thread of a process; "hang" is never answered, and before the
/// answer to "flood N" come N lines of 1,000 characters.
const STAND_IN: &str = r#"
$threads = 0; $gone = ''
function Send($value) { [Console]::Out.WriteLine((ConvertTo-Json $value -Compress -Depth 9)) }
while ($null -ne ($line = [Console]::In.ReadLine())) {
    $m = ConvertFrom-Json $line
    $result = @{}
    switch ($m.method) {
        'initialized' { continue }
        'account/read' { $result = @{account=@{type='chatgpt'}} }
        'model/list' { $result = @{data=@(@{model='gpt-next';displayName='GPT Next';supportedReasoningEfforts=@(@{reasoningEffort='low'},@{reasoningEffort='high'})});nextCursor=$null} }
        'thread/start' { $threads++; $result = @{thread=@{id="t$threads"}} }
        'thread/unsubscribe' { $gone += $m.params.threadId }
        'turn/start' { $result = @{turn=@{id='u'}} }
    }
    if ($m.id) { Send @{id=$m.id;result=$result} }
    if ($m.method -eq 'turn/start') {
        $thread = $m.params.threadId; $text = $m.params.input[0].text
        if ($text -match 'hang') { continue }
        if ($text -match 'break' -and $threads -gt 1) { Send @{id=99;method='item/commandExecution/requestApproval'}; continue }
        if ($text -match 'flood (\d+)') { $line = '{"method":"x","params":"' + ('y' * 1000) + '"}'; for ($i = 0; $i -lt [int]$Matches[1]; $i++) { [Console]::Out.WriteLine($line) } }
        $answer = ConvertTo-Json -Compress -Depth 9 @{steps=@(@{action='finish';target=$null;text="$PID $thread $($m.params.effort) [$gone]"})}
        Send @{method='item/completed';params=@{threadId=$thread;turnId='u';item=@{type='agentMessage';text=$answer}}}
        Send @{method='turn/completed';params=@{threadId=$thread;turn=@{id='u';status='completed';error=$null}}}
    }
}"#;

struct Fixture {
    root: tempfile::TempDir,
    kept: Kept<Planner>,
    started: std::cell::Cell<usize>,
}

impl Fixture {
    fn new() -> Self {
        Self {
            root: tempfile::tempdir().unwrap(),
            kept: Kept::new(IDLE),
            started: Default::default(),
        }
    }

    fn step(&self, goal: &str, job: &Job) -> Result<Vec<String>, Error> {
        let request = ChatBody {
            provider: Provider::Codex,
            model: "gpt-next".into(),
            command: goal.into(),
            history: Vec::new(),
        };
        let steps: dive::Steps = ask(&request, job, &self.kept, || {
            self.started.set(self.started.get() + 1);
            let cwd = WorkingDir::create(self.root.path())?;
            let args = ["-NoProfile", "-NonInteractive", "-Command", STAND_IN];
            Server::spawn(
                command(Path::new("powershell.exe"), &cwd.0, &args, true),
                cwd,
            )
        })?;
        let answer = serde_json::to_value(steps).unwrap();
        let text = answer["steps"][0]["text"].as_str().unwrap();
        Ok(text.split(' ').map(str::to_owned).collect())
    }

    /// The folders of running app-servers; a folder goes after its process.
    fn folders(&self) -> usize {
        fs::read_dir(self.root.path()).unwrap().count()
    }
}

#[test]
fn steps_share_an_app_server_but_no_thread() {
    let fixture = Fixture::new();
    let step = |goal| fixture.step(goal, &Job::new(PLAN_TIMEOUT)).unwrap();
    let first = step("one");
    assert_eq!(first[1..], ["t1", "low", "[]"]);
    assert_eq!(step("two"), [&first[0], "t2", "low", "[t1]"]);
    assert_eq!(step("three"), [&first[0], "t3", "low", "[t1t2]"]);
    assert_eq!((fixture.started.get(), fixture.folders()), (1, 1));

    // A request for approval is still an error. It ends the process, and a new one gets the step.
    let fresh = step("break");
    assert_ne!(fresh[0], first[0]);
    assert_eq!(fresh[1..], ["t1", "low", "[]"]);
    assert_eq!((fixture.started.get(), fixture.folders()), (2, 1));

    // The same when the process has ended between two steps.
    let mut planner = fixture.kept.take().unwrap();
    planner.server.child.0.kill().unwrap();
    planner.server.child.0.wait().unwrap();
    fixture.kept.put(planner);
    assert_ne!(step("four")[0], fresh[0]);
    assert_eq!((fixture.started.get(), fixture.folders()), (3, 1));

    drop(fixture.kept.take());
    assert_eq!(fixture.folders(), 0);
}

#[test]
fn a_cancel_or_timeout_ends_the_kept_app_server() {
    let fixture = Fixture::new();
    for cancel in [true, false] {
        fixture.step("one", &Job::new(PLAN_TIMEOUT)).unwrap();
        let started = fixture.started.get();
        let job = Job::new(if cancel {
            PLAN_TIMEOUT
        } else {
            Duration::from_millis(300)
        });
        let cancelled = Arc::clone(&job.cancelled);
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(300));
            cancelled.store(cancel, Ordering::Relaxed);
        });
        let error = if cancel {
            Error::Cancelled
        } else {
            Error::Timeout
        };
        assert_eq!(fixture.step("hang", &job), Err(error));
        assert!(fixture.kept.take().is_none());
        assert_eq!(fixture.started.get(), started);
        // The reading thread removes the folder once it sees that the process is gone.
        let give_up = Instant::now() + CANCEL_WAIT;
        while fixture.folders() > 0 && Instant::now() < give_up {
            thread::sleep(POLL);
        }
        assert_eq!(fixture.folders(), 0);
    }
}

#[test]
fn each_step_may_read_as_much_as_a_request_of_its_own() {
    let fixture = Fixture::new();
    let lines = MAX_STDOUT / 1_000;
    let step = |lines: usize| fixture.step(&format!("flood {lines}"), &Job::new(PLAN_TIMEOUT));
    let first = step(lines * 2 / 3).unwrap();
    assert_eq!(step(lines * 2 / 3).unwrap()[..2], [&first[0], "t2"]);
    assert_eq!(step(lines + 1), Err(Error::Failed));
    // Tried once more with a new process, and no more than that.
    assert_eq!(fixture.started.get(), 2);
    assert!(fixture.kept.take().is_none());
}

#[test]
fn a_cancel_and_any_other_request_end_the_kept_app_server() {
    let fixture = Fixture::new();
    let agent = Agent::new(Path::new("unused-test-path"));
    let job = Job::new(PLAN_TIMEOUT);
    let stops: [&dyn Fn(); 2] = [&|| agent.cancel(), &|| {
        assert_eq!(agent.handle(Call::Progress, &job), Err(Error::Invalid));
    }];
    for stop in stops {
        fixture.step("one", &job).unwrap();
        agent.codex.put(fixture.kept.take().unwrap());
        assert_eq!(fixture.folders(), 1);
        stop();
        assert_eq!(fixture.folders(), 0);
    }
}
