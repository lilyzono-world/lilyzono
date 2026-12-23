//! Against a server on this computer that answers the way OpenAI's documentation says theirs does.
//! No test signs in anywhere.

use super::super::{Pages, Plan, dive::Steps};
use super::*;
use ring::signature::{KeyPair, RSA_PKCS1_SHA256, RsaKeyPair};
use std::collections::HashMap;

/// Made for these tests and used nowhere else.
const KEY: &[u8] = include_bytes!("test-key.der");
const CLIENT: &str = "oaiapp_test";

struct Asked {
    path: String,
    token: Option<String>,
    body: String,
}

impl Asked {
    fn form(&self) -> HashMap<String, String> {
        form_urlencoded::parse(self.body.as_bytes())
            .into_owned()
            .collect()
    }

    fn json(&self) -> Value {
        serde_json::from_str(&self.body).unwrap()
    }
}

type Answers = dyn Fn(&Asked, usize) -> (u16, String) + Send + Sync;

/// The app's side and the server's side of one test. The server is told how often the same path was
/// asked for before.
struct Fixture {
    chatgpt: Arc<ChatGpt>,
    asked: Arc<Mutex<Vec<Asked>>>,
    folder: tempfile::TempDir,
}

fn job() -> Job {
    Job::new(Duration::from_secs(20))
}

fn read_request(stream: &TcpStream) -> Option<Asked> {
    let mut reader = BufReader::new(stream);
    let mut first = String::new();
    reader.read_line(&mut first).ok()?;
    let path = first.split(' ').nth(1)?.to_owned();
    let (mut length, mut token) = (0, None);
    loop {
        let mut line = String::new();
        reader.read_line(&mut line).ok()?;
        let Some((name, value)) = line.trim().split_once(": ") else {
            break;
        };
        match name.to_ascii_lowercase().as_str() {
            "content-length" => length = value.parse().ok()?,
            "authorization" => token = value.strip_prefix("Bearer ").map(ToOwned::to_owned),
            _ => {}
        }
    }
    let mut body = vec![0; length];
    reader.read_exact(&mut body).ok()?;
    let body = String::from_utf8(body).ok()?;
    Some(Asked { path, token, body })
}

impl Fixture {
    fn new(answers: impl Fn(&Asked, usize) -> (u16, String) + Send + Sync + 'static) -> Self {
        let answers: Box<Answers> = Box::new(answers);
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let asked: Arc<Mutex<Vec<Asked>>> = Arc::default();
        let log = Arc::clone(&asked);
        thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                let Some(request) = read_request(&stream) else {
                    continue;
                };
                let before = log
                    .lock()
                    .unwrap()
                    .iter()
                    .filter(|earlier| earlier.path == request.path)
                    .count();
                let (status, body) = answers(&request, before);
                log.lock().unwrap().push(request);
                let _ = write!(
                    stream,
                    "HTTP/1.1 {status} X\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
            }
        });
        let folder = tempfile::tempdir().unwrap();
        let service = Service {
            auth: base.clone(),
            api: format!("{base}/v1"),
        };
        Self {
            chatgpt: Arc::new(ChatGpt::at(&folder.path().join("agent"), service)),
            asked,
            folder,
        }
    }

    /// Signed in, with a token that is good for `left` seconds.
    fn signed_in(self, left: u64) -> Self {
        self.sign_in_again(left);
        self
    }

    fn sign_in_again(&self, left: u64) {
        self.chatgpt
            .save(&Account {
                host_id: "urn:uuid:test".into(),
                client_id: Some(CLIENT.into()),
                subject: Some("user-1".into()),
                email: Some("a@example.org".into()),
                without_plan: false,
                tokens: Some(Tokens {
                    access: "access-1".into(),
                    refresh: "refresh-1".into(),
                    expires_at: now() + left,
                }),
            })
            .unwrap();
    }

    fn asked(&self, path: &str) -> Vec<Asked> {
        let mut log = self.asked.lock().unwrap();
        let (these, others) = log.drain(..).partition(|request| request.path == path);
        *log = others;
        these
    }

    fn ask(&self, body: Value) -> Result<Text, Error> {
        self.chatgpt.respond(body, &job())
    }
}

fn pair() -> RsaKeyPair {
    RsaKeyPair::from_der(KEY).unwrap()
}

fn keys() -> Value {
    let public = RsaPublicKeyComponents::<Vec<u8>>::from(pair().public_key());
    let number = |bytes: &[u8]| BASE64_URL_SAFE_NO_PAD.encode(bytes);
    json!({"keys": [
        {"kty": "RSA", "kid": "other", "n": "AQAB", "e": "AQAB"},
        {
            "kty": "RSA", "kid": "test", "alg": "RS256", "use": "sig",
            "n": number(&public.n),
            "e": number(&public.e),
        },
    ]})
}

fn sign(head: &Value, claims: &Value) -> String {
    let part = |value: &Value| BASE64_URL_SAFE_NO_PAD.encode(value.to_string());
    let signed = format!("{}.{}", part(head), part(claims));
    let pair = pair();
    let mut signature = vec![0; pair.public_key().modulus_len()];
    pair.sign(
        &RSA_PKCS1_SHA256,
        &SystemRandom::new(),
        signed.as_bytes(),
        &mut signature,
    )
    .unwrap();
    format!("{signed}.{}", BASE64_URL_SAFE_NO_PAD.encode(signature))
}

fn claims(issuer: &str, nonce: &str) -> Value {
    json!({
        "iss": issuer, "aud": [CLIENT], "sub": "user-1", "email": "a@example.org",
        "nonce": nonce, "exp": now() + 600,
    })
}

fn token_reply(access: &str, refresh: &str) -> Value {
    json!({
        "access_token": access, "refresh_token": refresh, "token_type": "Bearer",
        "expires_in": 3600, "scope": SCOPE,
    })
}

fn events(rows: &[Value]) -> String {
    let named = |row: &Value| {
        let name = row["type"].as_str().unwrap();
        format!("event: {name}\ndata: {row}\n\n")
    };
    rows.iter().map(named).collect()
}

fn says(text: &str) -> Value {
    json!({"type": "response.output_item.done", "item": {
        "type": "message", "role": "assistant", "content": [{"type": "output_text", "text": text}],
    }})
}

fn completed() -> Value {
    json!({"type": "response.completed", "response": {"usage": {"input_tokens": 12, "output_tokens": 3}}})
}

/// The user's browser: asks for the page the link names as the way back.
fn browse(link: &str, query: &dyn Fn(&HashMap<String, String>) -> String) -> String {
    let given: HashMap<String, String> = Url::parse(link)
        .unwrap()
        .query_pairs()
        .into_owned()
        .collect();
    let back = Url::parse(&given["redirect_uri"]).unwrap();
    assert_eq!(
        (back.host_str(), back.path()),
        (Some("127.0.0.1"), "/auth/callback")
    );
    let get = |target: &str| {
        let mut stream = TcpStream::connect(("127.0.0.1", back.port().unwrap())).unwrap();
        write!(
            stream,
            "GET {target} HTTP/1.1\r\nHost: 127.0.0.1\r\nAccept: */*\r\n\r\n"
        )
        .unwrap();
        let mut page = String::new();
        stream.read_to_string(&mut page).unwrap();
        page
    };
    // What a browser asks for by itself, and what another page could send, change nothing.
    for target in ["/favicon.ico", "/auth/callback?code=forged&state=wrong"] {
        assert!(get(target).starts_with("HTTP/1.1 404"));
    }
    get(&format!("{}?{}", back.path(), query(&given)))
}

/// Signs in with a browser that answers with `query`, and gives the link it was sent to and the
/// page it ended on.
fn sign_in(
    fixture: &Fixture,
    another: bool,
    query: impl Fn(&HashMap<String, String>) -> String + Send + 'static,
) -> (Result<(), Error>, HashMap<String, String>, String) {
    let (send, receive) = mpsc::channel();
    let result = fixture.chatgpt.sign_in(
        another,
        move |link| {
            let link = link.to_owned();
            thread::spawn(move || {
                let page = browse(&link, &query);
                let given = Url::parse(&link).unwrap();
                let given = given.query_pairs().into_owned().collect();
                send.send((given, page)).unwrap();
            });
        },
        &job(),
    );
    let (given, page) = receive.recv_timeout(Duration::from_secs(5)).unwrap();
    (result, given, page)
}

/// A server that signs `change`d claims, with the nonce that `nonce` holds.
fn openai(
    nonce: &Arc<Mutex<String>>,
    change: impl Fn(&mut Value, &mut Value) + Send + Sync + 'static,
) -> Fixture {
    let nonce = Arc::clone(nonce);
    let issuer: Arc<Mutex<String>> = Arc::default();
    let its_issuer = Arc::clone(&issuer);
    let fixture = Fixture::new(move |asked, _| match asked.path.as_str() {
        "/api/accounts/oauth/token" => {
            let mut claims = claims(&its_issuer.lock().unwrap(), &nonce.lock().unwrap());
            let mut reply = token_reply("access-1", "refresh-1");
            change(&mut claims, &mut reply);
            reply["id_token"] = json!(sign(&json!({"alg": "RS256", "kid": "test"}), &claims));
            (200, reply.to_string())
        }
        "/.well-known/jwks.json" => (200, keys().to_string()),
        _ => (404, String::new()),
    });
    fixture
        .chatgpt
        .service
        .auth
        .clone_into(&mut issuer.lock().unwrap());
    fixture
}

fn agrees(
    nonce: &Arc<Mutex<String>>,
) -> impl Fn(&HashMap<String, String>) -> String + Send + 'static {
    let nonce = Arc::clone(nonce);
    move |given| {
        given["nonce"].clone_into(&mut nonce.lock().unwrap());
        format!(
            "code=the-code&scope=openid&client_id={CLIENT}&state={}",
            given["state"]
        )
    }
}

#[test]
fn the_first_sign_in_registers_the_app_and_a_later_one_uses_its_id() {
    let nonce = Arc::default();
    let fixture = openai(&nonce, |_, _| {});
    let before = fixture.chatgpt.connection(Vec::new());
    assert_eq!(
        (before.state, before.account),
        (ConnectionState::Ready, None)
    );

    let (result, link, page) = sign_in(&fixture, false, agrees(&nonce));
    assert_eq!(result, Ok(()));
    assert!(page.starts_with("HTTP/1.1 200") && page.contains("Đã đăng nhập"));
    for (name, value) in [
        ("client_id", "dynamic_agent_client"),
        ("agent_name_hint", "Lilyzono"),
        ("response_type", "code"),
        ("scope", SCOPE),
        ("resource", "https://api.openai.com/v1"),
        ("code_challenge_method", "S256"),
    ] {
        assert_eq!(link[name], value);
    }
    let host = link["ext_agent_host_id"].clone();
    assert!(host.starts_with("urn:uuid:") && host.as_bytes()[9 + 14] == b'4');
    let form = fixture.asked("/api/accounts/oauth/token").remove(0).form();
    assert_eq!(form["client_id"], CLIENT);
    assert_eq!(form["code"], "the-code");
    assert_eq!(form["redirect_uri"], link["redirect_uri"]);
    // The link has only the digest of what the exchange proves.
    let digest = BASE64_URL_SAFE_NO_PAD.encode(Sha256::digest(&form["code_verifier"]));
    assert_eq!(digest, link["code_challenge"]);

    let account = fixture.chatgpt.load();
    assert_eq!(account.tokens.as_ref().unwrap().access, "access-1");
    assert_eq!(account.host_id, host);
    let now_connected = fixture.chatgpt.connection(Vec::new());
    assert_eq!(now_connected.state, ConnectionState::Connected);
    assert_eq!(now_connected.account.as_deref(), Some("a@example.org"));

    fixture
        .chatgpt
        .save(&Account {
            tokens: None,
            ..account
        })
        .unwrap();
    // OpenAI may leave the ID out when it is not new.
    let its_nonce = Arc::clone(&nonce);
    let (result, link, _) = sign_in(&fixture, false, move |given| {
        given["nonce"].clone_into(&mut its_nonce.lock().unwrap());
        format!("code=x&state={}", given["state"])
    });
    assert_eq!(result, Ok(()));
    assert_eq!(link["client_id"], CLIENT);
    assert_eq!(link["ext_agent_host_id"], host);
    assert_eq!(link["login_hint"], "a@example.org");
    assert!(!link.contains_key("agent_name_hint") && !link.contains_key("prompt"));
}

#[test]
fn the_file_holds_nothing_that_can_be_read() {
    let fixture = Fixture::new(|_, _| (404, String::new())).signed_in(3600);
    let file = fixture.folder.path().join("agent").join("chatgpt.bin");
    let sealed = fs::read(&file).unwrap();
    for secret in ["access-1", "refresh-1", "a@example.org"] {
        assert!(
            !sealed
                .windows(secret.len())
                .any(|part| part == secret.as_bytes())
        );
    }
    assert!(fixture.chatgpt.load().tokens.is_some());
    // A damaged file means signing in again, not an error that stays.
    fs::write(&file, b"not a sealed file").unwrap();
    assert_eq!(fixture.chatgpt.load(), Account::default());
}

#[test]
fn a_sign_in_that_is_declined_or_does_not_check_out_leaves_no_tokens() {
    let nonce: Arc<Mutex<String>> = Arc::default();
    let fixture = openai(&nonce, |_, _| {});
    let (result, _, page) = sign_in(&fixture, false, |given| {
        format!("error=access_denied&state={}", given["state"])
    });
    assert_eq!(result, Err(Error::Plan));
    assert!(page.contains("Chưa đăng nhập được"));
    assert!(fixture.asked("/api/accounts/oauth/token").is_empty());
    // Without an ID of its own, the app is not registered.
    let (result, _, _) = sign_in(&fixture, false, |given| {
        format!("code=x&state={}", given["state"])
    });
    assert_eq!(result, Err(Error::Failed));
    let (result, _, _) = sign_in(&fixture, false, |given| {
        format!(
            "error=server_error&error_description=Try%20later&state={}",
            given["state"]
        )
    });
    assert_eq!(result, Err(Error::Rejected("Try later".into())));

    type Change = fn(&mut Value, &mut Value);
    let changes: [(Change, Error); 6] = [
        (|claims, _| claims["nonce"] = json!("old"), Error::Failed),
        (|claims, _| claims["aud"] = json!("another"), Error::Failed),
        (
            |claims, _| claims["iss"] = json!("https://example.org"),
            Error::Failed,
        ),
        (
            |claims, _| claims["exp"] = json!(now() - 600),
            Error::Failed,
        ),
        (|claims, _| claims["sub"] = json!(""), Error::Failed),
        // Signed in, but the box for the plan was not ticked.
        (
            |_, reply| reply["scope"] = json!("openid email"),
            Error::Plan,
        ),
    ];
    for (i, (change, error)) in changes.into_iter().enumerate() {
        let fixture = openai(&nonce, change);
        let (result, _, _) = sign_in(&fixture, false, agrees(&nonce));
        assert_eq!(result, Err(error.clone()), "change {i}");
        let account = fixture.chatgpt.load();
        assert!(account.tokens.is_none(), "change {i}");
        assert_eq!(account.client_id.as_deref(), Some(CLIENT), "change {i}");
        // The next attempt goes on with the registration this one made.
        let (_, link, _) = sign_in(&fixture, false, agrees(&nonce));
        assert_eq!(link["client_id"], CLIENT);
        assert_eq!(link.contains_key("prompt"), error == Error::Plan);
    }
}

type Link = HashMap<String, String>;

/// A server that refuses the first `refusals` codes, the way OpenAI does. The browser agrees each
/// time and follows where it is sent; its links and last page are given back.
fn refuse_codes(refusals: usize) -> (Fixture, Result<(), Error>, Vec<Link>, String) {
    let nonce: Arc<Mutex<String>> = Arc::default();
    let issuer: Arc<Mutex<String>> = Arc::default();
    let (its_nonce, its_issuer) = (Arc::clone(&nonce), Arc::clone(&issuer));
    let fixture = Fixture::new(move |asked, before| match asked.path.as_str() {
        "/api/accounts/oauth/token" if before < refusals => {
            (400, json!({"error": "invalid_grant"}).to_string())
        }
        "/api/accounts/oauth/token" => {
            let mut reply = token_reply("access-1", "refresh-1");
            let claims = claims(&its_issuer.lock().unwrap(), &its_nonce.lock().unwrap());
            reply["id_token"] = json!(sign(&json!({"alg": "RS256", "kid": "test"}), &claims));
            (200, reply.to_string())
        }
        "/.well-known/jwks.json" => (200, keys().to_string()),
        _ => (404, String::new()),
    });
    fixture
        .chatgpt
        .service
        .auth
        .clone_into(&mut issuer.lock().unwrap());
    let (send, receive) = mpsc::channel();
    let agree = agrees(&nonce);
    let result = fixture.chatgpt.sign_in(
        false,
        move |link| {
            let mut link = link.to_owned();
            thread::spawn(move || {
                let mut links = Vec::new();
                loop {
                    let page = browse(&link, &agree);
                    let given = Url::parse(&link).unwrap();
                    links.push(given.query_pairs().into_owned().collect());
                    match page.split("<a href=\"").nth(1) {
                        Some(rest) => link = rest.split('"').next().unwrap().replace("&amp;", "&"),
                        None => return send.send((links, page)).unwrap(),
                    }
                }
            });
        },
        &job(),
    );
    let (links, page) = receive.recv_timeout(Duration::from_secs(5)).unwrap();
    (fixture, result, links, page)
}

#[test]
fn a_new_registration_whose_code_is_refused_is_asked_for_once_more_with_its_id() {
    let (fixture, result, links, page) = refuse_codes(1);
    assert_eq!(result, Ok(()));
    assert!(page.contains("Đã đăng nhập"));
    let clients: Vec<&str> = links
        .iter()
        .map(|link| link["client_id"].as_str())
        .collect();
    assert_eq!(clients, ["dynamic_agent_client", CLIENT]);
    assert!(!links[1].contains_key("agent_name_hint"));
    // The account is chosen first, and signed in to anew the second time.
    let prompts: Vec<&str> = links.iter().map(|link| link["prompt"].as_str()).collect();
    assert_eq!(prompts, ["select_account", "login"]);
    assert_eq!(links[0]["ext_agent_host_id"], links[1]["ext_agent_host_id"]);
    for secret in ["state", "nonce", "code_challenge"] {
        assert_ne!(links[0][secret], links[1][secret]);
    }
    assert_eq!(fixture.asked("/api/accounts/oauth/token").len(), 2);
    assert!(fixture.chatgpt.load().tokens.is_some());
}

#[test]
fn an_id_that_never_led_to_a_sign_in_does_not_stand_in_the_way_of_another_account() {
    let (fixture, result, links, page) = refuse_codes(2);
    assert_eq!(result, Err(Error::Ungranted));
    assert!(page.contains("Chưa đăng nhập được"));
    assert_eq!(links.len(), 2);
    let account = fixture.chatgpt.load();
    assert_eq!((account.client_id, account.tokens), (None, None));
    assert_eq!(account.host_id, links[0]["ext_agent_host_id"]);
}

#[test]
fn another_account_is_registered_anew_and_a_wrong_one_is_refused() {
    let nonce = Arc::default();
    let fixture = openai(&nonce, |claims, _| claims["sub"] = json!("user-2")).signed_in(3600);
    let signed_out = Account {
        tokens: None,
        ..fixture.chatgpt.load()
    };
    fixture.chatgpt.save(&signed_out).unwrap();
    let (result, _, _) = sign_in(&fixture, false, agrees(&nonce));
    assert_eq!(result, Err(Error::Account));
    assert_eq!(fixture.chatgpt.load(), signed_out);
    let (result, link, _) = sign_in(&fixture, true, agrees(&nonce));
    assert_eq!(result, Ok(()));
    assert_eq!(link["client_id"], "dynamic_agent_client");
    assert!(!link.contains_key("login_hint"));
    assert_eq!(fixture.chatgpt.load().subject.as_deref(), Some("user-2"));
}

#[test]
fn a_cancel_ends_the_wait_for_the_browser() {
    let fixture = Fixture::new(|_, _| (404, String::new()));
    let job = job();
    let cancelled = Arc::clone(&job.cancelled);
    let result = fixture.chatgpt.sign_in(
        false,
        |_| cancelled.store(true, std::sync::atomic::Ordering::Relaxed),
        &job,
    );
    assert_eq!(result, Err(Error::Cancelled));
    assert!(fixture.chatgpt.load().client_id.is_none());
}

#[test]
fn an_id_token_needs_openais_signature() {
    let check = |token: &str, keys: &Value| {
        identity(
            token,
            keys,
            &Expected {
                issuer: "https://auth.openai.com",
                client: CLIENT,
                nonce: "n",
                now: now(),
            },
        )
    };
    let claims = claims("https://auth.openai.com", "n");
    let good = sign(&json!({"alg": "RS256", "kid": "test"}), &claims);
    assert_eq!(check(&good, &keys()).unwrap().subject, "user-1");

    let mut forged = claims.clone();
    forged["sub"] = json!("user-9");
    let forged = BASE64_URL_SAFE_NO_PAD.encode(forged.to_string());
    let parts: Vec<&str> = good.split('.').collect();
    let unsigned = BASE64_URL_SAFE_NO_PAD.encode(r#"{"alg":"none","kid":"test"}"#);
    for token in [
        format!("{}.{forged}.{}", parts[0], parts[2]),
        format!("{unsigned}.{}.", parts[1]),
        format!("{}.{}", parts[0], parts[1]),
        sign(&json!({"alg": "RS256", "kid": "unknown"}), &claims),
        sign(&json!({"alg": "HS256", "kid": "test"}), &claims),
        String::new(),
    ] {
        assert_eq!(check(&token, &keys()), Err(Error::Failed), "{token}");
    }
    assert_eq!(check(&good, &json!({"keys": []})), Err(Error::Failed));
}

#[test]
fn a_token_is_renewed_before_it_expires_and_only_once() {
    let renew = |asked: &Asked, before: usize| match asked.path.as_str() {
        // A used refresh token is refused, as OpenAI does.
        "/api/accounts/oauth/token" if before == 0 => {
            (200, token_reply("access-2", "refresh-2").to_string())
        }
        _ => (400, json!({"error": "invalid_grant"}).to_string()),
    };
    let fixture = Fixture::new(renew).signed_in(60);
    let tokens: Vec<_> = thread::scope(|scope| {
        let ask = || fixture.chatgpt.access(None, &job());
        let asks: Vec<_> = (0..4).map(|_| scope.spawn(ask)).collect();
        asks.into_iter().map(|ask| ask.join().unwrap()).collect()
    });
    assert_eq!(tokens, vec![Ok("access-2".to_owned()); 4]);
    let asked = fixture.asked("/api/accounts/oauth/token");
    assert_eq!(asked.len(), 1);
    let form = asked[0].form();
    assert_eq!(form["grant_type"], "refresh_token");
    assert_eq!(form["refresh_token"], "refresh-1");
    assert_eq!(form["client_id"], CLIENT);
    assert!(!form.contains_key("scope"));
    assert_eq!(fixture.chatgpt.load().tokens.unwrap().refresh, "refresh-2");
}

#[test]
fn only_a_refresh_token_that_is_dead_ends_the_sign_in() {
    for body in [
        json!({"error": "invalid_grant", "error_description": "x"}),
        json!({"error": {"code": "refresh_token_reused", "message": "x"}}),
    ] {
        let body = body.to_string();
        let fixture = Fixture::new(move |_, _| (400, body.clone())).signed_in(0);
        assert_eq!(fixture.chatgpt.access(None, &job()), Err(Error::Login));
        let account = fixture.chatgpt.load();
        assert!(account.tokens.is_none());
        assert_eq!(account.client_id.as_deref(), Some(CLIENT));
    }
    let fixture = Fixture::new(|_, _| (503, String::new())).signed_in(0);
    let error = fixture.chatgpt.access(None, &job());
    assert_eq!(error, Err(Error::Unavailable));
    assert!(fixture.chatgpt.load().tokens.is_some());
    // While the old one still works, the user notices nothing.
    let fixture = Fixture::new(|_, _| (503, String::new())).signed_in(60);
    assert_eq!(
        fixture.chatgpt.access(None, &job()),
        Ok("access-1".to_owned())
    );
}

#[test]
fn signing_out_ends_the_session_and_always_forgets_the_tokens() {
    let fixture = Fixture::new(|_, _| (200, String::new())).signed_in(3600);
    assert_eq!(fixture.chatgpt.sign_out(&job()), Ok(()));
    let form = fixture.asked("/api/accounts/oauth/revoke").remove(0).form();
    assert_eq!(form["token"], "refresh-1");
    assert_eq!(form["token_type_hint"], "refresh_token");
    let account = fixture.chatgpt.load();
    assert!(account.tokens.is_none());
    assert_eq!(account.client_id.as_deref(), Some(CLIENT));
    assert_eq!(fixture.chatgpt.sign_out(&job()), Ok(()));

    let fixture = Fixture::new(|_, _| (400, String::new())).signed_in(3600);
    assert_eq!(fixture.chatgpt.sign_out(&job()), Err(Error::Unrevoked));
    assert!(fixture.chatgpt.load().tokens.is_none());
}

#[test]
fn models_are_the_ones_meant_to_be_offered_in_openais_order() {
    let list = json!({"models": [
        {"slug": "gpt-b", "display_name": "GPT B", "visibility": "list",
         "supported_reasoning_levels": [{"effort": "low"}, {"effort": "none"}]},
        {"slug": "gpt-hidden", "display_name": "Hidden", "visibility": "hide"},
        {"slug": "gpt-a", "display_name": " GPT A ", "visibility": "list"},
        {"slug": "gpt-a", "display_name": "Again", "visibility": "list"},
        {"slug": "a/../b", "display_name": "Path", "visibility": "list"},
        {"slug": "gpt-c", "display_name": "a\nb", "visibility": "list"},
        {"slug": "gpt-d", "visibility": "list"},
    ]});
    let fixture = Fixture::new(move |_, _| (200, list.to_string())).signed_in(3600);
    let models = fixture.chatgpt.list(&job()).unwrap();
    let ids: Vec<_> = models
        .iter()
        .map(|model| (model.id.as_str(), model.name.as_str()))
        .collect();
    assert_eq!(ids, [("gpt-b", "GPT B"), ("gpt-a", "GPT A")]);
    let asked = fixture.asked("/v1/models");
    assert_eq!(asked[0].token.as_deref(), Some("access-1"));
    // Quick is as little as the model offers. A page gets a little thought.
    for (model, quick, effort) in [
        ("gpt-b", true, "none"),
        ("gpt-b", false, "low"),
        ("gpt-a", true, "low"),
        ("gpt-new", false, "low"),
    ] {
        assert_eq!(fixture.chatgpt.effort(model, quick), effort, "{model}");
    }
    assert!(parse_models(b"{}").is_err());
}

#[test]
fn the_answer_is_the_last_message_of_a_stream_that_was_completed() {
    let read = |rows: &[Value]| read_events(events(rows).as_bytes(), &job()).map_err(Error::from);
    let mut announced = says("I will translate.");
    announced["item"]["phase"] = json!("commentary");
    assert_eq!(
        read(&[
            json!({"type": "response.created"}),
            json!({"type": "response.output_item.done", "item": {"type": "reasoning"}}),
            announced,
            json!({"type": "response.output_text.delta", "delta": "Ch"}),
            says("Chào"),
            completed(),
            says("late"),
        ]),
        Ok(Text {
            text: "Chào".into(),
            usage: Some(Usage {
                input: 12,
                output: 3
            }),
        })
    );
    let failed = |code: &str| json!({"type": "response.failed", "response": {"error": {"code": code, "message": "Words"}}});
    for (rows, error) in [
        // Cut off.
        (vec![says("Chào")], Error::Network),
        (vec![completed()], Error::Failed),
        (
            vec![
                says("x"),
                failed("subscription_sharing_usage_limit_exceeded"),
            ],
            Error::Limit,
        ),
        (
            vec![failed("subscription_sharing_usage_unavailable")],
            Error::Unavailable,
        ),
        (vec![failed("other")], Error::Rejected("Words".into())),
        (
            vec![json!({"type": "error", "code": "x", "message": "Bad\u{7}\nline"})],
            Error::Rejected("Bad  line".into()),
        ),
        (
            vec![
                json!({"type": "response.incomplete", "response": {"incomplete_details": {"reason": "content_filter"}}}),
            ],
            Error::Rejected("content_filter".into()),
        ),
    ] {
        assert_eq!(read(&rows), Err(error), "{rows:?}");
    }
    let refusal = json!({"type": "response.output_item.done", "item": {"type": "message", "content": [{"type": "refusal", "refusal": "No"}]}});
    assert_eq!(
        read(&[refusal, completed()]),
        Err(Error::Rejected("No".into()))
    );
    let job = Job::new(Duration::from_secs(5));
    job.cancelled
        .store(true, std::sync::atomic::Ordering::Relaxed);
    let stopped = read_events(events(&[says("x"), completed()]).as_bytes(), &job);
    assert_eq!(stopped.map_err(Error::from), Err(Error::Cancelled));
}

#[test]
fn a_request_has_only_fields_the_plan_route_takes() {
    let fixture = Fixture::new(|asked, _| {
        let steps = asked.body.contains("LilyDive");
        let plan = r#"{"action":"translate","text":null,"pages":3}"#;
        let step = r#"{"steps":[{"action":"wait","target":null,"text":null}]}"#;
        (
            200,
            events(&[says(if steps { step } else { plan }), completed()]),
        )
    })
    .signed_in(3600);
    let request: ChatBody = serde_json::from_value(json!({
        "provider": "chatgpt", "model": "gpt-6", "command": "Dịch đi",
        "history": [{"role": "user", "text": "Chào"}, {"role": "assistant", "text": "Chào bạn"}],
    }))
    .unwrap();
    let reply = fixture.chatgpt.chat::<Plan>(&request, &job()).unwrap();
    let pages = Some(Pages::Number(3.try_into().unwrap()));
    assert_eq!(reply.plan, Plan::Translate { pages });
    fixture.chatgpt.chat::<Steps>(&request, &job()).unwrap();
    let page: TranslateBody = serde_json::from_value(json!({
        "id": "p-1", "model": "gpt-6", "instructions": "Dịch sang tiếng Việt",
        "turns": [{"input": "trang 1", "output": "bản dịch 1"}],
        "text": "trang 2", "image": "data:image/png;base64,AAAA", "quick": false,
    }))
    .unwrap();
    let text = fixture.chatgpt.translate(page, &job()).unwrap();
    assert_eq!(text.usage.unwrap().output, 3);

    let asked = fixture.asked("/v1/responses");
    assert_eq!(asked.len(), 3);
    for request in &asked {
        assert_eq!(request.token.as_deref(), Some("access-1"));
        let body = request.json();
        assert_eq!(
            (&body["store"], &body["stream"]),
            (&json!(false), &json!(true))
        );
        for name in body.as_object().unwrap().keys() {
            let taken = [
                "model",
                "instructions",
                "input",
                "text",
                "reasoning",
                "store",
                "stream",
            ];
            assert!(taken.contains(&name.as_str()), "{name}");
        }
    }
    let [plan, steps, page] = [0, 1, 2].map(|i| asked[i].json());
    assert!(plan.get("reasoning").is_none());
    assert_eq!(plan["text"]["format"]["schema"], Plan::schema());
    assert_eq!(
        plan["input"][2],
        json!({"role": "user", "content": "Dịch đi"})
    );
    assert_eq!(steps["reasoning"]["effort"], "low");
    assert_eq!(
        page["input"],
        json!([
            {"role": "user", "content": "trang 1"},
            {"role": "assistant", "content": "bản dịch 1"},
            {"role": "user", "content": [
                {"type": "input_text", "text": "trang 2"},
                {"type": "input_image", "image_url": "data:image/png;base64,AAAA"},
            ]},
        ])
    );
}

#[test]
fn a_refused_token_is_renewed_once_and_a_field_the_model_lacks_is_left_out() {
    let fixture = Fixture::new(|asked, before| match asked.path.as_str() {
        "/api/accounts/oauth/token" => (200, token_reply("access-2", "refresh-2").to_string()),
        _ if asked.token.as_deref() == Some("access-1") => {
            (401, json!({"detail": "Unauthorized"}).to_string())
        }
        _ if asked.body.contains("reasoning") => {
            let error = json!({"message": "Unsupported", "param": "reasoning.effort", "code": "unsupported_value"});
            (400, json!({"error": error}).to_string())
        }
        _ if before < 3 => (503, String::new()),
        _ => (200, events(&[says("Xong"), completed()])),
    })
    .signed_in(3600);
    let body = json!({"model": "m", "reasoning": {"effort": "none"}});
    assert_eq!(fixture.ask(body).unwrap().text, "Xong");
    // Refused token, refused field, busy server, answer.
    assert_eq!(fixture.asked("/v1/responses").len(), 4);

    let fixture = Fixture::new(|asked, _| match asked.path.as_str() {
        "/api/accounts/oauth/token" => (200, token_reply("access-2", "refresh-2").to_string()),
        _ => (401, json!({"detail": "Unauthorized"}).to_string()),
    })
    .signed_in(3600);
    assert_eq!(fixture.ask(json!({})), Err(Error::Login));
    assert_eq!(fixture.asked("/v1/responses").len(), 2);
}

#[test]
fn a_sign_in_that_openai_refuses_does_not_stand_in_the_way_of_the_next_one() {
    let refusals = [
        (401, json!({"detail": "Unauthorized"}), Error::Login),
        (
            403,
            json!({"error": {"code": "subscription_sharing_user_not_eligible"}}),
            Error::Plan,
        ),
    ];
    for (status, body, expected) in refusals {
        let text = body.to_string();
        let fixture = Fixture::new(move |asked, _| match asked.path.as_str() {
            "/api/accounts/oauth/token" => (200, token_reply("access-2", "refresh-2").to_string()),
            _ => (status, text.clone()),
        });
        for asks in [
            (|fixture| fixture.chatgpt.list(&job()).map(|_| ())) as fn(&Fixture) -> _,
            |fixture| fixture.ask(json!({})).map(|_| ()),
        ] {
            let fixture = &fixture;
            fixture.sign_in_again(3600);
            assert_eq!(asks(fixture), Err(expected.clone()));
            let account = fixture.chatgpt.load();
            assert!(account.tokens.is_none(), "{body}");
            assert_eq!(account.without_plan, expected == Error::Plan);
            assert_eq!(account.email.as_deref(), Some("a@example.org"));
        }
        // A newer sign-in stays.
        fixture.sign_in_again(3600);
        let refusal = Refusal::read(status, body.to_string().as_bytes());
        assert_eq!(
            fixture.chatgpt.refused(refusal.into(), "access-0"),
            expected
        );
        assert!(fixture.chatgpt.load().tokens.is_some());
    }
}

#[test]
fn a_refusal_says_what_the_user_can_do() {
    let error = |code: &str, message: &str| json!({"error": {"code": code, "message": message}});
    for (status, body, expected) in [
        (
            429,
            error("subscription_sharing_usage_limit_exceeded", "x"),
            Error::Limit,
        ),
        (
            403,
            error("subscription_sharing_user_not_eligible", "x"),
            Error::Plan,
        ),
        (
            403,
            json!({"detail": "Region not supported"}),
            Error::Rejected("Region not supported".into()),
        ),
        (
            400,
            error("model_not_found", "No such model"),
            Error::Rejected("No such model".into()),
        ),
        (404, json!("?"), Error::Failed),
        // A code alone is still something to look up.
        (
            400,
            json!({"error": "invalid_client"}),
            Error::Rejected("invalid_client".into()),
        ),
    ] {
        let text = body.to_string();
        let fixture = Fixture::new(move |_, _| (status, text.clone())).signed_in(3600);
        assert_eq!(fixture.ask(json!({"model": "m"})), Err(expected), "{body}");
        // None of these is worth asking again.
        assert_eq!(fixture.asked("/v1/responses").len(), 1, "{body}");
    }
    let fixture = Fixture::new(|_, _| (200, String::new()));
    assert_eq!(fixture.ask(json!({})), Err(Error::Login));
    assert!(fixture.asked("/v1/responses").is_empty());
}
