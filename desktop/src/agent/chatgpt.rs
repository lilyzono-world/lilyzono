//! Sign in with ChatGPT, the way OpenAI offers it to open-source apps
//! (<https://developers.openai.com/siwc/token-sharing-open-source>, read on 2026-12-23): the user
//! agrees in their own browser, the app gets tokens of its own, and what it asks the Responses API
//! counts towards the user's ChatGPT plan. Nothing has to be installed.
//!
//! The tokens stay in one file that only this Windows account can open. They go to OpenAI and
//! nowhere else, and never to Studio.

use super::{
    Answer, ChatBody, ChatReply, Connection, ConnectionState, Error, Job, MAX_MODELS, Model,
    Operation, POLL, TranslateBody, valid_model_id, valid_text,
};
use base64::{Engine, prelude::BASE64_URL_SAFE_NO_PAD};
use ring::{
    rand::{SecureRandom, SystemRandom},
    signature::{RSA_PKCS1_2048_8192_SHA256, RsaPublicKeyComponents},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{BufRead, BufReader, ErrorKind, Read, Write},
    net::{Ipv4Addr, TcpListener, TcpStream},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, PoisonError, mpsc},
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use url::{Url, form_urlencoded};

/// The name under which a user's first sign-in registers this app. OpenAI then issues an ID.
const NEW_CLIENT: &str = "dynamic_agent_client";
const APP_NAME: &str = "Lilyzono";
const RESOURCE: &str = "https://api.openai.com/v1";
const SCOPE: &str = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
/// Without this one the tokens identify the user but do not let the app use their plan.
const PLAN_SCOPE: &str = "chatgpt.tokens.use.direct";
const CALLBACK_PATH: &str = "/auth/callback";
/// A token is replaced when it has less than this left.
const EXPIRES_SOON: u64 = 5 * 60;
/// Clocks differ.
const LEEWAY: u64 = 5 * 60;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// How long signing in, refreshing and listing may wait for one answer.
const ACCOUNT_TIMEOUT: Duration = Duration::from_secs(20);
/// The waits before asking a busy server again.
const RETRIES: [Duration; 2] = [Duration::from_secs(1), Duration::from_secs(3)];
const MAX_REQUEST_HEAD: usize = 64 * 1024;
const MAX_REPLY: u64 = 1024 * 1024;
const MAX_STREAM: u64 = 16 * 1024 * 1024;
const MAX_DETAIL: usize = 240;
/// What OpenAI calls a refresh token that will never work again.
const DEAD_REFRESH: [&str; 6] = [
    "invalid_grant",
    "invalid_refresh_token",
    "token_expired",
    "refresh_token_expired",
    "refresh_token_invalidated",
    "refresh_token_reused",
];

/// What is known about the user's account, as it is stored.
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
struct Account {
    /// Names this installation. It says nothing about the user, and stays the same.
    host_id: String,
    /// Issued on the first sign-in. It belongs to one ChatGPT account and is used again after
    /// signing out.
    client_id: Option<String>,
    subject: Option<String>,
    email: Option<String>,
    /// The user signed in, but did not let the app use their plan.
    without_plan: bool,
    tokens: Option<Tokens>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
struct Tokens {
    access: String,
    refresh: String,
    /// In seconds since 1970.
    expires_at: u64,
}

#[derive(Deserialize)]
struct TokenReply {
    access_token: String,
    refresh_token: Option<String>,
    id_token: Option<String>,
    expires_in: u64,
    scope: Option<String>,
}

/// One trip to OpenAI's page. None of its secrets is used for another.
struct Attempt {
    link: Url,
    redirect: String,
    state: String,
    nonce: String,
    verifier: String,
}

/// Where OpenAI is. The tests have a server of their own.
struct Service {
    auth: String,
    api: String,
}

pub(super) struct ChatGpt {
    file: PathBuf,
    service: Service,
    http: ureq::Agent,
    /// Held while the file is read and replaced: a refresh token works only once.
    account: Mutex<()>,
    /// As last listed, for the thinking each model offers.
    models: Mutex<Vec<Model>>,
}

/// A model's answer, and the tokens it took where the service says so.
#[derive(Debug, Default, PartialEq, Serialize)]
pub(super) struct Text {
    text: String,
    usage: Option<Usage>,
}

#[derive(Debug, PartialEq, Serialize)]
struct Usage {
    input: u64,
    output: u64,
}

/// An answer with a status other than 200, or a stream that says it failed.
#[derive(Debug, Default)]
struct Refusal {
    status: u16,
    code: String,
    param: String,
    message: String,
}

impl Refusal {
    fn read(status: u16, body: &[u8]) -> Self {
        let body: Value = serde_json::from_slice(body).unwrap_or_default();
        let mut refusal = Self::new(&body["error"]);
        refusal.status = status;
        // Before a request reaches the model service, the only field may be this one.
        for field in ["error_description", "detail"] {
            if refusal.message.is_empty() {
                refusal.message = body[field].as_str().unwrap_or_default().to_owned();
            }
        }
        refusal
    }

    /// From an error object, or from the word OAuth has in its place.
    fn new(error: &Value) -> Self {
        let field = |name: &str| error[name].as_str().unwrap_or_default().to_owned();
        Self {
            status: 0,
            code: error
                .as_str()
                .map_or_else(|| field("code"), ToOwned::to_owned),
            param: field("param"),
            message: field("message"),
        }
    }

    fn temporary(&self) -> bool {
        self.code != "subscription_sharing_usage_limit_exceeded"
            && matches!(self.status, 429 | 500 | 502..=504 | 529)
    }

    fn into_error(self) -> Error {
        match (self.code.as_str(), self.status) {
            ("subscription_sharing_usage_limit_exceeded", _) => Error::Limit,
            (
                "subscription_sharing_user_not_eligible"
                | "chatpass_v2_scope_not_authorized"
                | "chatpass_v2_invalid_authorization_context",
                _,
            ) => Error::Plan,
            (_, 401) => Error::Login,
            (
                "subscription_sharing_usage_unavailable"
                | "subscription_sharing_user_unavailable"
                | "rate_limit_exceeded"
                | "server_is_overloaded",
                _,
            ) => Error::Unavailable,
            _ if self.temporary() => Error::Unavailable,
            // The service's own words say more than the app can, and its code more than nothing.
            _ if self.message.trim().is_empty() => rejected(&self.code),
            _ => rejected(&self.message),
        }
    }
}

fn rejected(message: &str) -> Error {
    let line: String = message
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .take(MAX_DETAIL)
        .collect();
    match line.trim() {
        "" => Error::Failed,
        line => Error::Rejected(line.to_owned()),
    }
}

impl ChatGpt {
    pub(super) fn new(root: &Path) -> Arc<Self> {
        Arc::new(Self::at(
            root,
            Service {
                auth: "https://auth.openai.com".into(),
                api: RESOURCE.into(),
            },
        ))
    }

    fn at(root: &Path, service: Service) -> Self {
        Self {
            file: root.join("chatgpt.bin"),
            service,
            http: ureq::Agent::config_builder()
                .max_redirects(0)
                .http_status_as_error(false)
                .timeout_connect(Some(CONNECT_TIMEOUT))
                .user_agent(concat!("Lilyzono-Desktop/", env!("CARGO_PKG_VERSION")))
                .tls_config(crate::update::tls())
                .build()
                .into(),
            account: Mutex::default(),
            models: Mutex::default(),
        }
    }

    pub(super) fn connect(
        self: &Arc<Self>,
        operation: Operation,
        job: &Job,
    ) -> Result<Connection, Error> {
        self.run(job, move |me, job| match operation {
            Operation::Status => Ok(me.connection(Vec::new())),
            Operation::Models => {
                let models = me.list(job)?;
                Ok(me.connection(models))
            }
            Operation::Login | Operation::Register => {
                me.sign_in(
                    operation == Operation::Register,
                    crate::desktop::open_link,
                    job,
                )?;
                Ok(me.connection(Vec::new()))
            }
            Operation::Logout => {
                me.sign_out(job)?;
                Ok(me.connection(Vec::new()))
            }
        })
    }

    pub(super) fn chat<T: Answer>(
        self: &Arc<Self>,
        request: &ChatBody,
        job: &Job,
    ) -> Result<ChatReply<T>, Error> {
        let body = self.payload::<T>(request);
        let reply = self.run(job, move |me, job| me.respond(body, job))?;
        Ok(ChatReply {
            plan: T::parse_schema(&reply.text)?,
            limits: None,
        })
    }

    /// Puts a page to the model. Studio wrote the instructions and reads the answer.
    pub(super) fn translate(
        self: &Arc<Self>,
        request: TranslateBody,
        job: &Job,
    ) -> Result<Text, Error> {
        let effort = self.effort(&request.model, request.quick);
        let mut input: Vec<Value> = request
            .turns
            .iter()
            .flat_map(|turn| {
                [
                    json!({"role": "user", "content": turn.input}),
                    json!({"role": "assistant", "content": turn.output}),
                ]
            })
            .collect();
        let mut page = vec![json!({"type": "input_text", "text": request.text})];
        if let Some(image) = request.image {
            page.push(json!({"type": "input_image", "image_url": image}));
        }
        input.push(json!({"role": "user", "content": page}));
        let body = json!({
            "model": request.model,
            "instructions": request.instructions,
            "input": input,
            "reasoning": {"effort": effort},
            "store": false,
            "stream": true,
        });
        self.run(job, move |me, job| me.respond(body, job))
    }

    /// Does `work`, which blocks, on a thread of its own. After a cancel that thread stops at its
    /// next step and its result is dropped.
    fn run<T: Send + 'static>(
        self: &Arc<Self>,
        job: &Job,
        work: impl FnOnce(&Self, &Job) -> Result<T, Error> + Send + 'static,
    ) -> Result<T, Error> {
        job.time_left()?;
        let (send, answer) = mpsc::sync_channel(1);
        let (me, its_job) = (Arc::clone(self), job.clone());
        thread::Builder::new()
            .spawn(move || {
                let _ = send.send(work(&me, &its_job));
            })
            .map_err(|_| Error::Failed)?;
        job.wait(&answer)
    }

    fn connection(&self, models: Vec<Model>) -> Connection {
        let account = self.load();
        Connection {
            state: if account.tokens.is_some() {
                ConnectionState::Connected
            } else {
                ConnectionState::Ready
            },
            models,
            account: account.email,
        }
    }

    // ---- The account and its file

    /// A file of another Windows account or a damaged one cannot be opened. Signing in once more
    /// replaces it.
    fn load(&self) -> Account {
        fs::read(&self.file)
            .ok()
            .and_then(|sealed| sealed::open(&sealed))
            .and_then(|text| serde_json::from_slice(&text).ok())
            .filter(|account: &Account| account.host_id.starts_with("urn:uuid:"))
            .unwrap_or_default()
    }

    fn save(&self, account: &Account) -> Result<(), Error> {
        let text = serde_json::to_vec(account).map_err(|_| Error::Failed)?;
        let folder = self.file.parent().ok_or(Error::Failed)?;
        let write = || {
            fs::create_dir_all(folder)?;
            let mut file = tempfile::NamedTempFile::new_in(folder)?;
            file.write_all(&sealed::close(&text)?)?;
            file.as_file().sync_all()?;
            file.persist(&self.file)?;
            std::io::Result::Ok(())
        };
        write().map_err(|_| Error::Failed)
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, ()> {
        self.account.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// A token that still works, replaced first when it is about to expire or is the `refused` one.
    fn access(&self, refused: Option<&str>, job: &Job) -> Result<String, Error> {
        let _one_at_a_time = self.lock();
        let mut account = self.load();
        let (Some(client), Some(old)) = (account.client_id.clone(), account.tokens.clone()) else {
            return Err(Error::Login);
        };
        let left = old.expires_at.saturating_sub(now());
        let refused = refused == Some(old.access.as_str());
        if !refused && left > EXPIRES_SOON {
            return Ok(old.access);
        }
        let form = [
            ("grant_type", "refresh_token"),
            ("client_id", &client),
            ("refresh_token", &old.refresh),
            ("resource", RESOURCE),
        ];
        let reply = match self.post_form("/api/accounts/oauth/token", &form, job) {
            Ok(reply) => reply,
            Err(Refused::By(refusal)) if DEAD_REFRESH.contains(&refusal.code.as_str()) => {
                account.tokens = None;
                self.save(&account)?;
                return Err(Error::Login);
            }
            // It could not be replaced now, but works for a few minutes more.
            Err(_) if !refused && left > 0 => return Ok(old.access),
            Err(refused) => return Err(refused.into()),
        };
        let reply: TokenReply = serde_json::from_slice(&reply).map_err(|_| Error::Failed)?;
        let tokens = Tokens {
            access: reply.access_token,
            refresh: reply.refresh_token.unwrap_or(old.refresh),
            expires_at: now().saturating_add(reply.expires_in),
        };
        let access = tokens.access.clone();
        account.tokens = Some(tokens);
        self.save(&account)?;
        Ok(access)
    }

    // ---- Signing in and out

    /// Opens the browser and waits until it comes back with the user's answer. `another` registers
    /// an account other than the one used last.
    fn sign_in(&self, another: bool, open: impl FnOnce(&str), job: &Job) -> Result<(), Error> {
        let mut account = self.load();
        if account.tokens.is_some() {
            return Ok(());
        }
        if account.host_id.is_empty() {
            account.host_id = format!("urn:uuid:{}", uuid()?);
            self.save(&account)?;
        }
        let mut known = if another {
            None
        } else {
            account.client_id.clone()
        };
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(|_| Error::Failed)?;
        let mut attempt = self.attempt(&listener, &account, known.as_deref(), false)?;
        open(attempt.link.as_str());

        let result = loop {
            let (mut browser, answer) = match wait_for_browser(&listener, &attempt.state, job) {
                Ok(came_back) => came_back,
                Err(error) => break Err(error),
            };
            let result = self.answered(&mut account, known.as_deref(), &attempt, answer, job);
            // OpenAI may refuse the code of a new registration. Its documentation says to ask once
            // more, with the ID it has just issued. Old sessions in the browser are a known cause,
            // so the user signs in there anew. The page in between says so and leads there.
            if result == Err(Error::Ungranted) && known.is_none() {
                known.clone_from(&account.client_id);
                attempt = self.attempt(&listener, &account, known.as_deref(), true)?;
                let _ = write_page(&mut browser, 200, &Page::Again(attempt.link.as_str()));
                continue;
            }
            // The page tells what came of it, so it is sent only now.
            let page = if result.is_ok() {
                Page::SignedIn
            } else {
                Page::Refused
            };
            let _ = write_page(&mut browser, 200, &page);
            break result;
        };
        // An ID that was used again and never led to a sign-in would keep the user from choosing
        // another account: OpenAI takes it from the one it was issued for only.
        if result.is_err() && known.is_some() && account.subject.is_none() {
            account.client_id = None;
            self.save(&account)?;
        }
        result
    }

    /// What is asked of OpenAI in the browser, with `known` as the app's ID or as a new app.
    /// `anew` has the user sign in to OpenAI again, whatever sessions the browser still has.
    fn attempt(
        &self,
        listener: &TcpListener,
        account: &Account,
        known: Option<&str>,
        anew: bool,
    ) -> Result<Attempt, Error> {
        let port = listener.local_addr().map_err(|_| Error::Failed)?.port();
        let redirect = format!("http://127.0.0.1:{port}{CALLBACK_PATH}");
        let (state, nonce, verifier) = (secret()?, secret()?, secret()?);
        let challenge = BASE64_URL_SAFE_NO_PAD.encode(Sha256::digest(&verifier));

        let mut link = Url::parse(&format!("{}/api/accounts/authorize", self.service.auth))
            .map_err(|_| Error::Failed)?;
        {
            let mut query = link.query_pairs_mut();
            query
                .append_pair("client_id", known.unwrap_or(NEW_CLIENT))
                .append_pair("ext_agent_host_id", &account.host_id)
                .append_pair("response_type", "code")
                .append_pair("redirect_uri", &redirect)
                .append_pair("scope", SCOPE)
                .append_pair("resource", RESOURCE)
                .append_pair("state", &state)
                .append_pair("nonce", &nonce)
                .append_pair("code_challenge_method", "S256")
                .append_pair("code_challenge", &challenge);
            if known.is_none() {
                // A registration belongs to one account and workspace. Without being asked, OpenAI
                // takes the one the browser used last, which may be the user's work account.
                query
                    .append_pair("agent_name_hint", APP_NAME)
                    .append_pair("prompt", "select_account");
            } else {
                if let Some(email) = &account.email {
                    query.append_pair("login_hint", email);
                }
                if anew {
                    query.append_pair("prompt", "login");
                } else if account.without_plan {
                    query.append_pair("prompt", "consent");
                }
            }
        }
        Ok(Attempt {
            link,
            redirect,
            state,
            nonce,
            verifier,
        })
    }

    fn answered(
        &self,
        account: &mut Account,
        known: Option<&str>,
        attempt: &Attempt,
        answer: Callback,
        job: &Job,
    ) -> Result<(), Error> {
        let code = match answer {
            Callback::Code { code, client } => {
                match (known, client) {
                    (Some(known), Some(client)) if *known != client => {
                        return Err(Error::Account);
                    }
                    (Some(_), _) => {}
                    (None, Some(client)) => {
                        // From now on, also when the rest of this attempt fails.
                        *account = Account {
                            host_id: account.host_id.clone(),
                            client_id: Some(client),
                            ..Account::default()
                        };
                        self.save(account)?;
                    }
                    (None, None) => return Err(Error::Failed),
                }
                code
            }
            Callback::Declined => return Err(Error::Plan),
            Callback::Failed(message) => return Err(rejected(&message)),
        };
        self.redeem(account, &code, attempt, job)
    }

    /// Trades the browser's code for tokens and checks whose they are.
    fn redeem(
        &self,
        account: &mut Account,
        code: &str,
        attempt: &Attempt,
        job: &Job,
    ) -> Result<(), Error> {
        let client = account.client_id.clone().ok_or(Error::Failed)?;
        let form = [
            ("grant_type", "authorization_code"),
            ("client_id", &client),
            ("code", code),
            ("code_verifier", &attempt.verifier),
            ("redirect_uri", &attempt.redirect),
            ("resource", RESOURCE),
        ];
        let reply = match self.post_form("/api/accounts/oauth/token", &form, job) {
            Err(Refused::By(refusal)) if refusal.code == "invalid_grant" => {
                return Err(Error::Ungranted);
            }
            reply => reply?,
        };
        let reply: TokenReply = serde_json::from_slice(&reply).map_err(|_| Error::Failed)?;
        let keys = format!("{}/.well-known/jwks.json", self.service.auth);
        let keys = self.get(&keys, None, job)?;
        let who = identity(
            reply.id_token.as_deref().ok_or(Error::Failed)?,
            &serde_json::from_slice(&keys).map_err(|_| Error::Failed)?,
            &Expected {
                issuer: &self.service.auth,
                client: &client,
                nonce: &attempt.nonce,
                now: now(),
            },
        )?;
        if account
            .subject
            .as_ref()
            .is_some_and(|subject| *subject != who.subject)
        {
            return Err(Error::Account);
        }
        account.subject = Some(who.subject);
        account.email = who.email;
        let granted = reply.scope.unwrap_or_default();
        account.without_plan = !granted.split(' ').any(|scope| scope == PLAN_SCOPE);
        if !account.without_plan {
            account.tokens = Some(Tokens {
                access: reply.access_token,
                refresh: reply.refresh_token.ok_or(Error::Failed)?,
                expires_at: now().saturating_add(reply.expires_in),
            });
        }
        // Not after the user cancelled.
        job.time_left()?;
        let _one_at_a_time = self.lock();
        self.save(account)?;
        if account.without_plan {
            return Err(Error::Plan);
        }
        Ok(())
    }

    /// Ends the session at OpenAI and forgets the tokens here, in any case the latter.
    fn sign_out(&self, job: &Job) -> Result<(), Error> {
        let _one_at_a_time = self.lock();
        let mut account = self.load();
        let Some(tokens) = account.tokens.take() else {
            return Ok(());
        };
        let client = account.client_id.clone().unwrap_or_default();
        let form = [
            ("token", tokens.refresh.as_str()),
            ("token_type_hint", "refresh_token"),
            ("client_id", &client),
        ];
        let revoked = self.patiently(job, || {
            self.post_form("/api/accounts/oauth/revoke", &form, job)
        });
        self.save(&account)?;
        self.models
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clear();
        revoked.map(|_| ()).map_err(|_| Error::Unrevoked)
    }

    // ---- Asking OpenAI

    fn list(&self, job: &Job) -> Result<Vec<Model>, Error> {
        let link = format!("{}/models", self.service.api);
        let ask = |token: &str| self.patiently(job, || self.get(&link, Some(token), job));
        let mut token = self.access(None, job)?;
        let body = match ask(&token) {
            Err(Refused::By(Refusal { status: 401, .. })) => {
                token = self.access(Some(&token), job)?;
                ask(&token)
            }
            answer => answer,
        };
        let body = body.map_err(|refused| self.refused(refused, &token))?;
        let models = parse_models(&body)?;
        models.clone_into(&mut self.models.lock().unwrap_or_else(PoisonError::into_inner));
        Ok(models)
    }

    /// `quick` takes the least thinking the model offers. Otherwise a little of it, which keeps a
    /// page within the time limit, as with an API key.
    fn effort(&self, model: &str, quick: bool) -> &'static str {
        let models = self.models.lock().unwrap_or_else(PoisonError::into_inner);
        let lowest = models
            .iter()
            .find(|known| known.id == model)
            .and_then(|known| known.lowest_effort);
        match lowest {
            Some(lowest) if quick || !matches!(lowest, "none" | "minimal") => lowest,
            _ => "low",
        }
    }

    fn payload<T: Answer>(&self, request: &ChatBody) -> Value {
        let mut input: Vec<Value> = request
            .history
            .iter()
            .map(|message| json!({"role": message.role, "content": message.text}))
            .collect();
        input.push(json!({"role": "user", "content": request.command}));
        let mut body = json!({
            "model": request.model,
            "instructions": T::INSTRUCTIONS,
            "input": input,
            "text": {"format": {
                "type": "json_schema", "name": "studio_plan", "strict": true, "schema": T::schema(),
            }},
            "store": false,
            "stream": true,
        });
        if T::QUICK {
            body["reasoning"] = json!({"effort": self.effort(&request.model, true)});
        }
        body
    }

    /// The model's answer to a Responses request. What the model does not take, as the service
    /// names it, is left out the second time.
    fn respond(&self, mut body: Value, job: &Job) -> Result<Text, Error> {
        let mut token = self.access(None, job)?;
        let mut renewed = false;
        loop {
            let sent = body.to_string();
            match self.patiently(job, || self.stream(&token, &sent, job)) {
                Err(Refused::By(refusal)) if refusal.status == 401 && !renewed => {
                    renewed = true;
                    token = self.access(Some(&token), job)?;
                }
                Err(Refused::By(refusal)) if refusal.status == 400 => {
                    let field = refusal.param.split('.').next().unwrap_or_default();
                    let optional = matches!(field, "reasoning" | "text");
                    let left_out = optional
                        && body
                            .as_object_mut()
                            .is_some_and(|body| body.remove(field).is_some());
                    if !left_out {
                        return Err(refusal.into_error());
                    }
                }
                answer => return answer.map_err(|refused| self.refused(refused, &token)),
            }
        }
    }

    /// A sign-in that OpenAI does not take, or without a plan to use, is forgotten. The next one
    /// then asks in the browser instead of finding this one again.
    fn refused(&self, refused: Refused, token: &str) -> Error {
        let error = refused.into();
        if matches!(error, Error::Login | Error::Plan) {
            let _one_at_a_time = self.lock();
            let mut account = self.load();
            // Not a newer one than was refused.
            if account
                .tokens
                .as_ref()
                .is_some_and(|tokens| tokens.access == token)
            {
                account.tokens = None;
                account.without_plan |= error == Error::Plan;
                // Should this fail, the next request is refused the same way.
                let _ = self.save(&account);
            }
        }
        error
    }

    fn stream(&self, token: &str, body: &str, job: &Job) -> Result<Text, Refused> {
        let mut response = self
            .http
            .post(format!("{}/responses", self.service.api))
            .config()
            .timeout_global(Some(job.time_left()?))
            .build()
            .header("Authorization", format!("Bearer {token}"))
            .header("Accept", "text/event-stream")
            .header("Content-Type", "application/json")
            .send(body)?;
        let status = response.status().as_u16();
        let body = response.body_mut();
        if status != 200 {
            return Err(Refusal::read(status, &read(body)?).into());
        }
        let stream = body.with_config().limit(MAX_STREAM).reader();
        read_events(BufReader::new(stream), job)
    }

    fn get(&self, link: &str, token: Option<&str>, job: &Job) -> Result<Vec<u8>, Refused> {
        let mut request = self
            .http
            .get(link)
            .config()
            .timeout_global(Some(job.time_left()?.min(ACCOUNT_TIMEOUT)))
            .build()
            .header("Accept", "application/json");
        if let Some(token) = token {
            request = request.header("Authorization", format!("Bearer {token}"));
        }
        whole(request.call()?)
    }

    fn post_form(&self, path: &str, form: &[(&str, &str)], job: &Job) -> Result<Vec<u8>, Refused> {
        let body = form_urlencoded::Serializer::new(String::new())
            .extend_pairs(form)
            .finish();
        let request = self
            .http
            .post(format!("{}{path}", self.service.auth))
            .config()
            .timeout_global(Some(job.time_left()?.min(ACCOUNT_TIMEOUT)))
            .build()
            .header("Accept", "application/json")
            .header("Content-Type", "application/x-www-form-urlencoded");
        whole(request.send(body)?)
    }

    /// Asks again, a few seconds later, when the server is only busy.
    fn patiently<T>(
        &self,
        job: &Job,
        mut ask: impl FnMut() -> Result<T, Refused>,
    ) -> Result<T, Refused> {
        for wait in RETRIES {
            match ask() {
                Err(Refused::By(refusal)) if refusal.temporary() => {}
                answer => return answer,
            }
            let until = std::time::Instant::now() + wait;
            while std::time::Instant::now() < until {
                thread::sleep(POLL.min(job.time_left()?));
            }
        }
        ask()
    }
}

/// Why there is no answer: the service gave a reason, or it was not asked at all.
#[derive(Debug)]
enum Refused {
    By(Refusal),
    Not(Error),
}

impl From<Refusal> for Refused {
    fn from(refusal: Refusal) -> Self {
        Self::By(refusal)
    }
}

impl From<Error> for Refused {
    fn from(error: Error) -> Self {
        Self::Not(error)
    }
}

impl From<ureq::Error> for Refused {
    fn from(error: ureq::Error) -> Self {
        Self::Not(match error {
            // Connecting has a limit of its own, long before the answer's.
            ureq::Error::Timeout(ureq::Timeout::Connect | ureq::Timeout::Resolve) => Error::Network,
            ureq::Error::Timeout(_) => Error::Timeout,
            ureq::Error::BodyExceedsLimit(_) => Error::Failed,
            _ => Error::Network,
        })
    }
}

impl From<Refused> for Error {
    fn from(refused: Refused) -> Self {
        match refused {
            Refused::By(refusal) => refusal.into_error(),
            Refused::Not(error) => error,
        }
    }
}

fn read(body: &mut ureq::Body) -> Result<Vec<u8>, ureq::Error> {
    body.with_config().limit(MAX_REPLY).read_to_vec()
}

fn whole(mut response: ureq::http::Response<ureq::Body>) -> Result<Vec<u8>, Refused> {
    let body = read(response.body_mut())?;
    match response.status().as_u16() {
        200 => Ok(body),
        status => Err(Refusal::read(status, &body).into()),
    }
}

/// Reads the answer as it is written, up to the event that says it is complete.
fn read_events(events: impl BufRead, job: &Job) -> Result<Text, Refused> {
    let mut answer = String::new();
    for line in events.lines() {
        job.time_left()?;
        let line = line.map_err(|error| match error.kind() {
            ErrorKind::TimedOut => Error::Timeout,
            _ => Error::Network,
        })?;
        // The event's name is in the data too.
        let Some(data) = line.strip_prefix("data:") else {
            continue;
        };
        let Ok(event) = serde_json::from_str::<Value>(data) else {
            continue;
        };
        match event["type"].as_str().unwrap_or_default() {
            "response.output_item.done" => {
                let item = &event["item"];
                // What a model says it is going to do is not its answer.
                if item["type"] != "message" || item["phase"] == "commentary" {
                    continue;
                }
                for part in item["content"].as_array().into_iter().flatten() {
                    match part["type"].as_str() {
                        Some("output_text") => {
                            answer += part["text"].as_str().unwrap_or_default();
                        }
                        Some("refusal") => {
                            let words = part["refusal"].as_str().unwrap_or_default();
                            return Err(rejected(words).into());
                        }
                        _ => {}
                    }
                }
            }
            "response.completed" => {
                if answer.trim().is_empty() {
                    return Err(Error::Failed.into());
                }
                let usage = &event["response"]["usage"];
                let usage = usage["input_tokens"]
                    .as_u64()
                    .zip(usage["output_tokens"].as_u64());
                return Ok(Text {
                    text: answer,
                    usage: usage.map(|(input, output)| Usage { input, output }),
                });
            }
            "response.failed" => return Err(Refusal::new(&event["response"]["error"]).into()),
            "error" => {
                let error = if event["error"].is_object() {
                    &event["error"]
                } else {
                    &event
                };
                return Err(Refusal::new(error).into());
            }
            "response.incomplete" => {
                let reason = &event["response"]["incomplete_details"]["reason"];
                return Err(rejected(reason.as_str().unwrap_or_default()).into());
            }
            _ => {}
        }
    }
    // Cut off before the end.
    Err(Error::Network.into())
}

/// The models meant to be offered, in OpenAI's order.
fn parse_models(body: &[u8]) -> Result<Vec<Model>, Error> {
    let list: Value = serde_json::from_slice(body).map_err(|_| Error::Failed)?;
    let mut models: Vec<Model> = Vec::new();
    for row in list["models"].as_array().ok_or(Error::Failed)? {
        let (Some(id), Some(name)) = (row["slug"].as_str(), row["display_name"].as_str()) else {
            continue;
        };
        let name = name.trim();
        if row["visibility"] == "list"
            && valid_model_id(id)
            && valid_text(name, 128)
            && !name.chars().any(char::is_control)
            && !models.iter().any(|known| known.id == id)
            && models.len() < MAX_MODELS
        {
            models.push(Model {
                id: id.to_owned(),
                name: name.to_owned(),
                lowest_effort: lowest_effort(&row["supported_reasoning_levels"]),
            });
        }
    }
    Ok(models)
}

/// The first of OpenAI's reasoning efforts, which go from least to most, that the model lists.
fn lowest_effort(listed: &Value) -> Option<&'static str> {
    let listed = listed.as_array()?;
    ["none", "minimal", "low", "medium", "high", "xhigh", "max"]
        .into_iter()
        .find(|effort| listed.iter().any(|row| row["effort"] == *effort))
}

// ---- The browser's way back

#[derive(Debug, PartialEq)]
enum Callback {
    Code {
        code: String,
        client: Option<String>,
    },
    Declined,
    Failed(String),
}

/// Answers on this computer only, until the page OpenAI sends the browser to is asked for.
/// Anything without this attempt's `state` did not come from there and changes nothing.
fn wait_for_browser(
    listener: &TcpListener,
    state: &str,
    job: &Job,
) -> Result<(TcpStream, Callback), Error> {
    listener.set_nonblocking(true).map_err(|_| Error::Failed)?;
    loop {
        let left = job.time_left()?;
        match listener.accept() {
            Ok((mut browser, _)) => {
                let target = read_target(&mut browser).unwrap_or_default();
                match parse_callback(&target, state) {
                    Some(callback) => return Ok((browser, callback)),
                    None => {
                        let _ = write_page(&mut browser, 404, &Page::Missing);
                    }
                }
            }
            Err(error) if error.kind() == ErrorKind::WouldBlock => thread::sleep(POLL.min(left)),
            Err(_) => return Err(Error::Failed),
        }
    }
}

/// What a GET request asks for. The rest of its head is read as well, or the browser would see
/// the connection fail.
fn read_target(browser: &mut TcpStream) -> std::io::Result<String> {
    browser.set_nonblocking(false)?;
    browser.set_read_timeout(Some(Duration::from_secs(2)))?;
    browser.set_write_timeout(Some(Duration::from_secs(2)))?;
    let mut head = Vec::new();
    let mut part = [0; 4096];
    while !head.windows(4).any(|end| end == b"\r\n\r\n") && head.len() < MAX_REQUEST_HEAD {
        match browser.read(&mut part)? {
            0 => break,
            read => head.extend_from_slice(&part[..read]),
        }
    }
    let head = String::from_utf8_lossy(&head);
    let mut words = head.lines().next().unwrap_or_default().split(' ');
    Ok(match (words.next(), words.next()) {
        (Some("GET"), Some(target)) => target.to_owned(),
        _ => String::new(),
    })
}

fn parse_callback(target: &str, state: &str) -> Option<Callback> {
    let query = target.strip_prefix(CALLBACK_PATH)?.strip_prefix('?')?;
    let field = |name: &str| {
        let mut values = form_urlencoded::parse(query.as_bytes()).filter(|(key, _)| key == name);
        let value = values.next()?.1.into_owned();
        (values.next().is_none() && !value.is_empty()).then_some(value)
    };
    if field("state").as_deref() != Some(state) {
        return None;
    }
    Some(match (field("error"), field("code")) {
        (Some(error), _) if error == "access_denied" => Callback::Declined,
        (Some(error), _) => Callback::Failed(field("error_description").unwrap_or(error)),
        (None, Some(code)) => Callback::Code {
            code,
            client: field("client_id").filter(|id| id != NEW_CLIENT),
        },
        (None, None) => Callback::Failed(String::new()),
    })
}

/// What the browser shows when it comes back to the app.
enum Page<'a> {
    SignedIn,
    Refused,
    /// OpenAI asks for one more sign-in, at this link.
    Again(&'a str),
    Missing,
}

/// The browser's language is not known to be the app's, so the page says it in both.
fn write_page(browser: &mut TcpStream, status: u16, page: &Page) -> std::io::Result<()> {
    let text = match page {
        Page::SignedIn => {
            "<h1>Đã đăng nhập ChatGPT cho Lilyzono</h1><p>Bạn có thể đóng trang này và quay lại ứng dụng.</p>\
             <h2>Lilyzono is signed in to ChatGPT</h2><p>You can close this page and go back to the app.</p>".into()
        }
        Page::Refused => {
            "<h1>Chưa đăng nhập được</h1><p>Hãy quay lại Lilyzono để xem lý do rồi thử lại.</p>\
             <h2>Not signed in</h2><p>Go back to Lilyzono to see why, then try again.</p>".into()
        }
        Page::Again(link) => {
            // The link is a parsed URL: of what HTML gives a meaning, only `&` is left in it.
            let link = link.replace('&', "&amp;");
            format!(
                "<h1>Còn một bước nữa</h1><p>OpenAI cần bạn đăng nhập lại để cấp quyền. Hãy chọn đúng tài khoản vừa rồi.</p>\
                 <p><a href=\"{link}\">Tiếp tục</a></p>\
                 <h2>One more step</h2><p>OpenAI needs you to sign in again before it gives access. Use the same account as just now.</p>\
                 <p><a href=\"{link}\">Continue</a></p>"
            )
        }
        Page::Missing => "<h1>404</h1>".into(),
    };
    let page = format!(
        "<!doctype html><html lang=\"vi\"><meta charset=\"utf-8\"><title>Lilyzono</title>\
         <style>body{{font:16px/1.5 \"Segoe UI\",system-ui,sans-serif;max-width:34rem;margin:15vh auto;padding:0 1rem;\
         color-scheme:light dark}}h1{{font-size:1.4rem}}h2{{font-size:1rem;margin-top:2rem}}</style>{text}</html>"
    );
    write!(
        browser,
        "HTTP/1.1 {status} {}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\n\
         Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'\r\n\
         Cache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\n{page}",
        if status == 200 { "OK" } else { "Not Found" },
        page.len(),
    )?;
    browser.flush()
}

// ---- Whose tokens they are

struct Expected<'a> {
    issuer: &'a str,
    client: &'a str,
    nonce: &'a str,
    now: u64,
}

#[derive(Debug, PartialEq)]
struct Identity {
    subject: String,
    email: Option<String>,
}

/// Checks an ID token as OpenID Connect asks: signed by OpenAI, for this app, for this attempt.
fn identity(token: &str, keys: &Value, expected: &Expected) -> Result<Identity, Error> {
    let decode = |part: &str| {
        BASE64_URL_SAFE_NO_PAD
            .decode(part)
            .map_err(|_| Error::Failed)
    };
    let (signed, signature) = token.rsplit_once('.').ok_or(Error::Failed)?;
    let (head, claims) = signed.split_once('.').ok_or(Error::Failed)?;
    let head: Value = serde_json::from_slice(&decode(head)?).map_err(|_| Error::Failed)?;
    if head["alg"] != "RS256" {
        return Err(Error::Failed);
    }
    let key = keys["keys"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|key| key["kty"] == "RSA" && key["kid"] == head["kid"])
        .ok_or(Error::Failed)?;
    let number = |name: &str| decode(key[name].as_str().unwrap_or_default());
    RsaPublicKeyComponents {
        n: number("n")?,
        e: number("e")?,
    }
    .verify(
        &RSA_PKCS1_2048_8192_SHA256,
        signed.as_bytes(),
        &decode(signature)?,
    )
    .map_err(|_| Error::Failed)?;

    let claims: Value = serde_json::from_slice(&decode(claims)?).map_err(|_| Error::Failed)?;
    let audience = &claims["aud"];
    let for_this_app = audience == expected.client
        || audience
            .as_array()
            .is_some_and(|all| all.iter().any(|one| one == expected.client));
    let subject = claims["sub"].as_str().unwrap_or_default();
    if claims["iss"] != expected.issuer
        || !for_this_app
        || claims["nonce"] != expected.nonce
        || claims["exp"]
            .as_u64()
            .is_none_or(|end| end.saturating_add(LEEWAY) < expected.now)
        || subject.is_empty()
    {
        return Err(Error::Failed);
    }
    let email = claims["email"].as_str().filter(|email| {
        valid_text(email, 254) && !email.chars().any(|c| c.is_control() || c.is_whitespace())
    });
    Ok(Identity {
        subject: subject.to_owned(),
        email: email.map(ToOwned::to_owned),
    })
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |time| time.as_secs())
}

fn random<const N: usize>() -> Result<[u8; N], Error> {
    let mut bytes = [0; N];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| Error::Failed)?;
    Ok(bytes)
}

fn secret() -> Result<String, Error> {
    Ok(BASE64_URL_SAFE_NO_PAD.encode(random::<32>()?))
}

/// A random UUID, version 4 of RFC 9562.
fn uuid() -> Result<String, Error> {
    let mut bits = u128::from_be_bytes(random()?);
    bits = bits & !(0xf << 76) | 4 << 76;
    bits = bits & !(0b11 << 62) | 0b10 << 62;
    let hex = format!("{bits:032x}");
    Ok(format!(
        "{}-{}-{}-{}-{}",
        &hex[..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..]
    ))
}

/// Windows' own protection for a user's secrets (DPAPI): only the same Windows account can open
/// what it closed.
mod sealed {
    use std::{io, ptr, slice};
    use windows_sys::Win32::{
        Foundation::LocalFree,
        Security::Cryptography::{
            CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData,
        },
    };

    fn blob(data: &[u8]) -> io::Result<CRYPT_INTEGER_BLOB> {
        Ok(CRYPT_INTEGER_BLOB {
            cbData: data.len().try_into().map_err(io::Error::other)?,
            // Windows only reads the input.
            pbData: data.as_ptr().cast_mut(),
        })
    }

    fn take(done: i32, output: &CRYPT_INTEGER_BLOB) -> io::Result<Vec<u8>> {
        if done == 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: after success Windows gives `cbData` bytes at `pbData`, which are the caller's
        // to free and are not used again.
        unsafe {
            let data = slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
            LocalFree(output.pbData.cast());
            Ok(data)
        }
    }

    pub(super) fn close(data: &[u8]) -> io::Result<Vec<u8>> {
        let (input, mut output) = (blob(data)?, blob(&[])?);
        // SAFETY: both blobs live through the call, and the optional parts are left out.
        let done = unsafe {
            CryptProtectData(
                &input,
                ptr::null(),
                ptr::null(),
                ptr::null(),
                ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        };
        take(done, &output)
    }

    pub(super) fn open(data: &[u8]) -> Option<Vec<u8>> {
        let (input, mut output) = (blob(data).ok()?, blob(&[]).ok()?);
        // SAFETY: as above.
        let done = unsafe {
            CryptUnprotectData(
                &input,
                ptr::null_mut(),
                ptr::null(),
                ptr::null(),
                ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        };
        take(done, &output).ok()
    }
}

#[cfg(test)]
mod tests;
