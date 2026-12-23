use super::{Answer, ChatBody, ChatReply, Error, Job, Model, Provider, valid_model_id};
use serde::de::{IgnoredAny, MapAccess, Visitor, value::MapAccessDeserializer};
use serde::{Deserialize, Deserializer};
use serde_json::{Value, json};
use std::time::Duration;
use std::{collections::HashSet, fmt, io::ErrorKind, marker::PhantomData, sync::mpsc, thread};

const MAX_CATALOG_ROWS: usize = 256;
const MAX_CONNECT_MODELS: usize = 200;
const MAX_RESPONSE: u64 = 128 * 1024;
const MAX_OUTPUT_TOKENS: u32 = 4096;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(2);

pub(super) fn models(provider: Provider, job: &Job) -> Result<Vec<Model>, Error> {
    let mut models = catalog(provider, job)?;
    models.truncate(MAX_CONNECT_MODELS);
    Ok(models)
}

fn catalog(provider: Provider, job: &Job) -> Result<Vec<Model>, Error> {
    parse_models(&fetch(provider, None, job)?)
}

pub(super) fn chat<T: Answer>(request: &ChatBody, job: &Job) -> Result<ChatReply<T>, Error> {
    if !valid_model_id(&request.model) {
        return Err(Error::Invalid);
    }
    let catalog = catalog(request.provider, job)?;
    if !catalog.iter().any(|model| model.id == request.model) {
        return Err(Error::Invalid);
    }
    ask(request, |body| {
        fetch(request.provider, Some(body.to_string()), job)
    })
}

fn ask<T: Answer>(
    request: &ChatBody,
    send: impl Fn(Value) -> Result<Vec<u8>, Error>,
) -> Result<ChatReply<T>, Error> {
    let body = payload::<T>(request);
    // Ollama turns thinking off for this and takes it for models that do not think. LM Studio does
    // not list such a field for this endpoint.
    if T::QUICK && request.provider == Provider::Ollama {
        let mut quick = body.clone();
        quick["reasoning_effort"] = json!("none");
        match send(quick) {
            // Versions 0.11.5 to 0.12.3 know the field but refuse "none".
            Err(Error::Failed) => {}
            answer => return parse_completion(&answer?),
        }
    }
    parse_completion(&send(body)?)
}

fn payload<T: Answer>(request: &ChatBody) -> Value {
    let mut messages = Vec::with_capacity(2 + request.history.len());
    messages.push(json!({"role": "system", "content": T::INSTRUCTIONS}));
    messages.extend(
        request
            .history
            .iter()
            .map(|message| json!({"role": message.role, "content": message.text})),
    );
    messages.push(json!({"role": "user", "content": request.command}));
    json!({
        "model": request.model,
        "messages": messages,
        "stream": false,
        "max_tokens": MAX_OUTPUT_TOKENS,
        // Small models rarely keep to JSON when only told to.
        "response_format": {
            "type": "json_schema",
            "json_schema": {"name": "studio_plan", "strict": true, "schema": T::schema()},
        },
    })
}

/// The request blocks until the model has answered, so it runs on a thread of
/// its own. After a cancel that thread only waits for the answer and drops it.
fn fetch(provider: Provider, body: Option<String>, job: &Job) -> Result<Vec<u8>, Error> {
    let remaining = job.time_left()?;
    let (send, answer) = mpsc::sync_channel(1);
    thread::Builder::new()
        .spawn(move || {
            let _ = send.send(exchange(provider, body, remaining));
        })
        .map_err(|_| Error::Failed)?;
    job.wait(&answer)
}

fn exchange(
    provider: Provider,
    body: Option<String>,
    remaining: Duration,
) -> Result<Vec<u8>, Error> {
    // The only request inputs from the browser are JSON values, never URL or header pieces.
    let (models_url, chat_url) = match provider {
        Provider::Ollama => (
            "http://127.0.0.1:11434/v1/models",
            "http://127.0.0.1:11434/v1/chat/completions",
        ),
        Provider::Lmstudio => (
            "http://127.0.0.1:1234/v1/models",
            "http://127.0.0.1:1234/v1/chat/completions",
        ),
        _ => return Err(Error::Invalid),
    };
    let client = ureq::Agent::new_with_config(
        ureq::Agent::config_builder()
            .proxy(None)
            .max_redirects(0)
            .http_status_as_error(false)
            .max_response_header_size(16 * 1024)
            .timeout_connect(Some(remaining.min(CONNECT_TIMEOUT)))
            .timeout_global(Some(remaining))
            .build(),
    );
    let mut response = match body {
        None => client
            .get(models_url)
            .header("Accept", "application/json")
            .call(),
        Some(body) => client
            .post(chat_url)
            .header("Accept", "application/json")
            .header("Content-Type", "application/json")
            .send(body),
    }
    .map_err(transport_error)?;
    match response.status().as_u16() {
        200 => (),
        401 | 403 => return Err(Error::Login),
        404 => return Err(Error::Missing),
        408 | 504 => return Err(Error::Timeout),
        409 | 429 | 503 => return Err(Error::Busy),
        _ => return Err(Error::Failed),
    }
    response
        .body_mut()
        .with_config()
        .limit(MAX_RESPONSE)
        .read_to_vec()
        .map_err(transport_error)
}

fn transport_error(error: ureq::Error) -> Error {
    match error {
        ureq::Error::Timeout(_) => Error::Timeout,
        ureq::Error::ConnectionFailed => Error::Missing,
        ureq::Error::Io(error) => match error.kind() {
            ErrorKind::ConnectionRefused => Error::Missing,
            ErrorKind::TimedOut | ErrorKind::WouldBlock => Error::Timeout,
            _ => Error::Failed,
        },
        _ => Error::Failed,
    }
}

// Force object encoding (Serde otherwise also accepts arrays for structs), while
// keeping typed field validation and duplicate-field rejection for known fields.
struct Object<T>(T);

impl<'de, T: Deserialize<'de>> Deserialize<'de> for Object<T> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct ObjectVisitor<T>(PhantomData<T>);

        impl<'de, T: Deserialize<'de>> Visitor<'de> for ObjectVisitor<T> {
            type Value = Object<T>;

            fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str("a JSON object")
            }

            fn visit_map<M: MapAccess<'de>>(self, map: M) -> Result<Self::Value, M::Error> {
                T::deserialize(MapAccessDeserializer::new(map)).map(Object)
            }
        }

        deserializer.deserialize_map(ObjectVisitor(PhantomData))
    }
}

#[derive(Deserialize)]
struct ModelList {
    #[serde(rename = "object")]
    kind: Option<String>,
    data: Vec<Object<ModelEntry>>,
    error: Option<IgnoredAny>,
}

#[derive(Deserialize)]
struct ModelEntry {
    id: String,
}

fn parse_models(body: &[u8]) -> Result<Vec<Model>, Error> {
    let Object(list): Object<ModelList> =
        serde_json::from_slice(body).map_err(|_| Error::Failed)?;
    if list.error.is_some()
        || list.kind.as_deref().is_some_and(|kind| kind != "list")
        || list.data.len() > MAX_CATALOG_ROWS
    {
        return Err(Error::Failed);
    }
    let mut seen = HashSet::new();
    let mut models = Vec::with_capacity(list.data.len());
    for Object(ModelEntry { id }) in &list.data {
        // LM Studio lists embedding models too, under this prefix. They cannot chat.
        if valid_model_id(id) && !id.starts_with("text-embedding-") && seen.insert(id) {
            models.push(Model {
                lowest_effort: None,
                name: id.clone(),
                id: id.clone(),
            });
        }
    }
    Ok(models)
}

#[derive(Deserialize)]
struct Completion {
    #[serde(rename = "object")]
    kind: Option<String>,
    choices: Vec<Object<Choice>>,
    error: Option<IgnoredAny>,
}

#[derive(Deserialize)]
struct Choice {
    index: Option<u64>,
    finish_reason: String,
    message: Object<AssistantMessage>,
}

#[derive(Deserialize)]
struct AssistantMessage {
    role: String,
    content: String,
    tool_calls: Option<Vec<IgnoredAny>>,
    function_call: Option<IgnoredAny>,
    refusal: Option<IgnoredAny>,
}

fn parse_completion<T: Answer>(body: &[u8]) -> Result<ChatReply<T>, Error> {
    let Object(completion): Object<Completion> =
        serde_json::from_slice(body).map_err(|_| Error::Failed)?;
    let [Object(choice)] = completion.choices.as_slice() else {
        return Err(Error::Failed);
    };
    let message = &choice.message.0;
    if completion.error.is_some()
        || completion
            .kind
            .as_deref()
            .is_some_and(|kind| kind != "chat.completion")
        || choice.index.is_some_and(|index| index != 0)
        || choice.finish_reason != "stop"
        || message.role != "assistant"
        || message.content.trim().is_empty()
        || message
            .tool_calls
            .as_ref()
            .is_some_and(|calls| !calls.is_empty())
        || message.function_call.is_some()
        || message.refusal.is_some()
    {
        return Err(Error::Failed);
    }
    Ok(ChatReply {
        plan: T::parse_schema(&message.content)?,
        limits: None,
    })
}

#[cfg(test)]
mod tests {
    use super::super::{INSTRUCTIONS, Plan, dive::Steps, plan_schema};
    use super::*;

    #[test]
    fn catalog_uses_only_safe_ids_in_order() {
        let body = br#"{"object":"list","data":[{"id":"llama3.2:latest"},{"id":"acme/qwen-v2+it"},{"id":"llama3.2:latest"},{"id":"model..path"}]}"#;
        let list = parse_models(body).unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].id, "llama3.2:latest");
        assert_eq!(list[1].id, "acme/qwen-v2+it");
        assert_eq!(list[1].name, list[1].id);
        assert!(
            parse_models(br#"{"object":"list","data":[]}"#)
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn rejects_malformed_and_oversize_catalogs() {
        for body in [
            "{}",
            r#"{"data":[["model"]]}"#,
            r#"{"data":[{"id":3}]}"#,
            r#"{"data":[{"id":"a","id":"b"}]}"#,
            r#"{"data":[],"data":[]}"#,
            r#"{"object":"model","data":[]}"#,
            r#"{"data":[],"error":{"message":"failed"}}"#,
        ] {
            assert!(parse_models(body.as_bytes()).is_err(), "{body}");
        }
        let over_limit = json!({"data": vec![json!({"id":"a"}); MAX_CATALOG_ROWS + 1]});
        assert!(parse_models(over_limit.to_string().as_bytes()).is_err());
    }

    fn completion() -> Value {
        json!({
            "object": "chat.completion",
            "choices": [{"index": 0, "finish_reason": "stop", "message": {
                "role": "assistant", "content": "{\"action\":\"detect\"}", "tool_calls": []
            }}],
        })
    }

    #[test]
    fn completion_is_a_single_strict_plan_without_usage() {
        let reply = parse_completion::<Plan>(completion().to_string().as_bytes())
            .ok()
            .unwrap();
        assert_eq!(
            serde_json::to_value(reply).unwrap(),
            json!({"plan": {"action":"detect"}, "limits":null})
        );
        for content in [
            "",
            "   ",
            "[1]",
            "```json\n{}\n```",
            r#"{"action":"detect","extra":true}"#,
            r#"{"action":"detect"}{"action":"cleanup"}"#,
        ] {
            let mut body = completion();
            body["choices"][0]["message"]["content"] = json!(content);
            assert!(parse_completion::<Plan>(body.to_string().as_bytes()).is_err());
        }
    }

    #[test]
    fn rejects_errors_truncation_tools_and_ambiguous_choices() {
        let base = completion();
        let choice = base["choices"][0].clone();
        let mut body = base.clone();
        body["choices"] = json!([choice, choice]);
        assert!(parse_completion::<Plan>(body.to_string().as_bytes()).is_err());
        body["choices"] = json!([]);
        assert!(parse_completion::<Plan>(body.to_string().as_bytes()).is_err());
        body = base.clone();
        body["error"] = json!({"message": "failed"});
        assert!(parse_completion::<Plan>(body.to_string().as_bytes()).is_err());
        for reason in ["length", "tool_calls", "content_filter"] {
            let mut body = base.clone();
            body["choices"][0]["finish_reason"] = json!(reason);
            assert!(parse_completion::<Plan>(body.to_string().as_bytes()).is_err());
        }
        for (field, value) in [
            ("role", json!("user")),
            ("content", Value::Null),
            ("tool_calls", json!([{"id":"call_1"}])),
            ("tool_calls", json!({})),
            ("function_call", json!({"name":"tool"})),
            ("refusal", json!("no")),
        ] {
            let mut body = base.clone();
            body["choices"][0]["message"][field] = value;
            assert!(parse_completion::<Plan>(body.to_string().as_bytes()).is_err());
        }
    }

    #[test]
    fn request_only_contains_bounded_text_chat_fields() {
        let request: ChatBody = serde_json::from_value(json!({
            "provider":"ollama", "model":"llama3.2:latest", "command":"current",
            "history":[{"role":"user","text":"earlier"},{"role":"assistant","text":"answer"}]
        }))
        .unwrap();
        assert_eq!(
            payload::<Plan>(&request),
            json!({
                "model":"llama3.2:latest",
                "stream":false,
                "max_tokens":MAX_OUTPUT_TOKENS,
                "response_format":{"type":"json_schema","json_schema":{
                    "name":"studio_plan","strict":true,"schema":plan_schema()
                }},
                "messages":[
                    {"role":"system","content":INSTRUCTIONS},
                    {"role":"user","content":"earlier"},
                    {"role":"assistant","content":"answer"},
                    {"role":"user","content":"current"}
                ]
            })
        );
    }

    #[test]
    fn only_steps_with_ollama_turn_thinking_off() {
        fn sent<T: Answer>(
            provider: &str,
            answers: &[Result<&str, Error>],
        ) -> (Option<Error>, Vec<Value>) {
            let request: ChatBody = serde_json::from_value(
                json!({"provider":provider,"model":"m","command":"current","history":[]}),
            )
            .unwrap();
            let sent = std::cell::RefCell::new(Vec::new());
            let reply = ask::<T>(&request, |body| {
                sent.borrow_mut().push(body);
                let mut answer = completion();
                let answered = answers[sent.borrow().len() - 1].clone();
                answered.map(|content| {
                    answer["choices"][0]["message"]["content"] = json!(content);
                    answer.to_string().into_bytes()
                })
            });
            (reply.err(), sent.into_inner())
        }
        let step = Ok(r#"{"steps":[{"action":"wait","target":null,"text":null}]}"#);
        let plan = Ok(r#"{"action":"detect"}"#);

        let (error, bodies) = sent::<Steps>("ollama", std::slice::from_ref(&step));
        assert_eq!((error, bodies.len()), (None, 1));
        assert_eq!(bodies[0]["reasoning_effort"], "none");
        // The rules come first, as they are the same in every request.
        assert_eq!(bodies[0]["messages"][0]["role"], "system");
        assert_eq!(bodies[0]["messages"][0]["content"], Steps::INSTRUCTIONS);

        let (error, bodies) = sent::<Steps>("ollama", &[Err(Error::Failed), step.clone()]);
        assert_eq!((error, bodies.len()), (None, 2));
        assert!(bodies[1].get("reasoning_effort").is_none());

        for error in [Error::Cancelled, Error::Timeout, Error::Busy] {
            let (answer, bodies) = sent::<Steps>("ollama", &[Err(error.clone())]);
            assert_eq!((answer, bodies.len()), (Some(error), 1));
        }
        for (error, bodies) in [
            sent::<Steps>("lmstudio", &[step]),
            sent::<Plan>("ollama", &[plan]),
        ] {
            assert_eq!((error, bodies.len()), (None, 1));
            assert!(bodies[0].get("reasoning_effort").is_none());
        }
    }
}
