//! The JVR translation models, run by llama.cpp instead of WebView2.
//!
//! WebView2 keeps a second copy of the weights in memory and computes through
//! WebGPU. llama.cpp maps the file and shares the layers between the graphics
//! card and the processor by the memory that is free, so a model larger than
//! the card still runs.
//!
//! `llama-server` from the official Vulkan build is fetched when a model is
//! installed, like the packs in [`crate::packs`]. It runs as a child process
//! that ends with the app, listens on the loopback address only and answers
//! nobody without the key made for that run. It gets text, and is stopped after
//! [`IDLE`] without work so that it does not hold the graphics card.

use crate::{
    Install,
    cut::{Cut, Experts},
    files,
    files::Pinned,
    lock,
    packs::{self, Http, Part, Source},
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs::{self, OpenOptions},
    io::{self, BufRead, BufReader, Read, Write},
    net::TcpListener,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering::SeqCst},
    },
    thread,
    time::{Duration, Instant},
};

const IDLE: Duration = Duration::from_secs(600);
/// Reading 13 GB from a slow disk takes minutes.
const LOAD: Duration = Duration::from_secs(900);

/// Disk space left over after a download, llama.cpp included.
const SPARE: u64 = 500_000_000;

const RUNNER_ID: &str = "llama.cpp-b13633-vulkan-x64";
const RELEASES: &str = "https://github.com/ggml-org/llama.cpp/releases/download/";

/// The files `llama-server` loads. It picks the processor build that fits.
const RUNNER: [Part; 24] = [
    llama(
        "llama-server.exe",
        10_240,
        "af813b68390ba4cd1a944f68f6df91f3d081348e6ccd179725a3c76834ede2bb",
    ),
    llama(
        "llama-server-impl.dll",
        10_680_320,
        "d8ffbf1459c7703b2abe5808b7b830c8976b99d78808003e6adddb4da6d06db9",
    ),
    llama(
        "llama-common.dll",
        8_943_104,
        "a465175b573658e6831610d9e43fd92231cd3f2744a6284ae422704c755d0535",
    ),
    llama(
        "llama.dll",
        4_719_616,
        "161267d1c30eebbfef029ee9d90a7e53b7e1307be0e2f4626b576aa95dc4c3e9",
    ),
    llama(
        "mtmd.dll",
        3_515_904,
        "ef968b6458ad3059c739bf71117bf66040982584f44902f24699895a4a1c4645",
    ),
    llama(
        "ggml.dll",
        78_848,
        "267b90921482da33195de9d4e443e9668e8ccbed7d161638afd561c417830457",
    ),
    llama(
        "ggml-base.dll",
        892_416,
        "2f708f4c078e12e5612880022f313da989b2ce2433fb53a3b4c41f2bc5319867",
    ),
    llama(
        "ggml-vulkan.dll",
        8_465_408,
        "76c8d91752df0e8e5cd375d0b89109507c4f1d75111286a4288096845daa987b",
    ),
    llama(
        "libomp.dll",
        856_064,
        "1e4222f195d84e7355109d778e751dfe3c085e42c947f7fe3d7853181329dd40",
    ),
    llama(
        "ggml-cpu-alderlake.dll",
        1_545_728,
        "8db0ff15329b3c916f0aa92ddca4966d6057d346b84483e55dc95b30b34d3db9",
    ),
    llama(
        "ggml-cpu-cannonlake.dll",
        1_783_296,
        "d67f4647483eb07b2bfa2d55592c97f7d1496f5eb3a85db44ef7aa21879e4d75",
    ),
    llama(
        "ggml-cpu-cascadelake.dll",
        1_751_040,
        "fcad77a387452dabd7b28dc8b5bcf346ef514d3fe2e42a2c23f22541789864cd",
    ),
    llama(
        "ggml-cpu-cooperlake.dll",
        1_760_256,
        "0aa8346db98d4b5518a51a611e9f2876ba28362c095f850df24dd71418e8b08b",
    ),
    llama(
        "ggml-cpu-haswell.dll",
        1_554_432,
        "041e69cd3aa4143b0b9e6e7f899ea8c2af7d05015b9192b0c9de2261d0a875c6",
    ),
    llama(
        "ggml-cpu-icelake.dll",
        1_761_792,
        "0236d5c1bc7009f452325d1c33d425b5d43835f0062b313721e34e5bcba9a682",
    ),
    llama(
        "ggml-cpu-ivybridge.dll",
        1_420_800,
        "c0997db4cb29a2a5f1804f5b21b96cbfdd3ab722785c3fc35cd88de3ce1b3f5e",
    ),
    llama(
        "ggml-cpu-piledriver.dll",
        1_415_680,
        "0d9679f68d633ff50e6c4e173c44c0d7fd586decac759a01c27f3e5638160c33",
    ),
    llama(
        "ggml-cpu-sandybridge.dll",
        1_392_128,
        "4db8aa612149a37a63e90ff8341d15e1f3fefc10bf688b0824bf997fd2bbcec9",
    ),
    llama(
        "ggml-cpu-sapphirerapids.dll",
        2_040_320,
        "e942e51d74a06ae2663c069c54cd440f6a126e97b37bffc1a0c7625be5c0fe1c",
    ),
    llama(
        "ggml-cpu-skylakex.dll",
        1_775_104,
        "5fd31180dc018c87cbda51c85192ad21512d3e898d367634151763d6f1c0d24c",
    ),
    llama(
        "ggml-cpu-sse42.dll",
        1_014_272,
        "a1da4dd82a6ef215da2f7c277765224ad07ed3065e1eba2022e0e6774b9207bc",
    ),
    llama(
        "ggml-cpu-x64.dll",
        1_002_496,
        "556387f8078ed39df47d44cf0f4c27fa4101748b661a8156301a9ffe8f6b4fef",
    ),
    llama(
        "ggml-cpu-zen4.dll",
        1_771_008,
        "11e2daa8ed5732e8786150585bf50f99b23ccf6d45ab539a58cdc7e0835298fc",
    ),
    llama(
        "LICENSE-LLVM-OpenMP",
        19_741,
        "fdad1758a9e1f9d5a81e18879b3406772115edc92c24bfa36b70c654f325e8e4",
    ),
];

const fn llama(member: &'static str, bytes: u64, sha256: &'static str) -> Part {
    Part {
        wheel: "b13633/llama-b13633-bin-win-vulkan-x64.zip",
        member,
        bytes,
        sha256,
    }
}

/// Layers go to the graphics card until 1 GB of it is left, the rest is
/// computed by the processor. Quantising the cache costs no quality here.
const SETTINGS: &[&str] = &[
    "--fit",
    "on",
    "--fit-target",
    "1024",
    "-fa",
    "on",
    "-ctk",
    "q8_0",
    "-ctv",
    "q8_0",
    "--jinja",
    "--no-ui",
    "--offline",
    "--cache-ram",
    "0",
];

/// Half the logical processors, 8 at most. The threads wait for each other after every
/// layer, so one on a slow or busy core holds up the rest.
fn threads() -> usize {
    let logical = thread::available_parallelism().map_or(8, usize::from);
    (logical / 2).clamp(1, 8)
}

const fn weights(
    name: &'static str,
    url: &'static str,
    bytes: u64,
    sha256: &'static str,
) -> Pinned {
    Pinned {
        name,
        url,
        sha256,
        bytes,
    }
}

/// JVR 9 Quality is the file Studio pins in jvr9-storage.ts. JVR 7 is a better file than the one
/// that fits WebView2, with 96 of the 128 experts in each layer.
pub const MODELS: &[Model] = &[
    Model {
        id: "jvr-9-quality",
        files: &[
            weights(
                "JVR-9-12B-QAT-Q4_0-00001-of-00004.gguf",
                "https://huggingface.co/surinatheworld/JVR/resolve/cfb0cdcca07fdfe5741def2157f79281f1b2eb25/jvr9-quality/JVR-9-12B-QAT-Q4_0-00001-of-00004.gguf",
                1_913_116_448,
                "4ad84151e856ff7496e73e7bbaf19a5ef2cbebbb48cfd4fe6ab2d6834436132a",
            ),
            weights(
                "JVR-9-12B-QAT-Q4_0-00002-of-00004.gguf",
                "https://huggingface.co/surinatheworld/JVR/resolve/cfb0cdcca07fdfe5741def2157f79281f1b2eb25/jvr9-quality/JVR-9-12B-QAT-Q4_0-00002-of-00004.gguf",
                1_888_776_864,
                "c25ffcd77105d784ea0ed87aa74674a19747c6b4a28ebe2fc5bc778d90d63888",
            ),
            weights(
                "JVR-9-12B-QAT-Q4_0-00003-of-00004.gguf",
                "https://huggingface.co/surinatheworld/JVR/resolve/cfb0cdcca07fdfe5741def2157f79281f1b2eb25/jvr9-quality/JVR-9-12B-QAT-Q4_0-00003-of-00004.gguf",
                1_898_727_008,
                "6180d1705bbef256847bf13ce15bd9c43cd49321f97b8b255c9a4eb4900f8fe1",
            ),
            weights(
                "JVR-9-12B-QAT-Q4_0-00004-of-00004.gguf",
                "https://huggingface.co/surinatheworld/JVR/resolve/cfb0cdcca07fdfe5741def2157f79281f1b2eb25/jvr9-quality/JVR-9-12B-QAT-Q4_0-00004-of-00004.gguf",
                1_015_736_928,
                "e532a03128040b33c66838d24ea338f2d744182e1537421c3888ed3d21ae99b8",
            ),
        ],
        experts: None,
        context: 4096,
        slots: 1,
    },
    Model {
        id: "jvr",
        files: &[weights(
            "JVR-7-26B-A4B-QAT-96-experts.gguf",
            "https://huggingface.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF/resolve/7b92b5b28818151e8669af2e45e88d6086f490dd/gemma-4-26B-A4B-it-qat-UD-Q4_K_XL.gguf",
            11_026_638_144,
            "49d6400f198a73b49dc8a5b05fef5d6adf49a9cf0f756a82d7c807d6956c625c",
        )],
        // The rest got the least to do, by the squares of their inputs, while the whole model
        // translated pages written for this count.
        experts: Some(Experts {
            header: 15_824_000,
            keep: include_str!("../data/jvr7-experts.txt"),
        }),
        context: 12_288,
        slots: 3,
    },
];

pub struct Model {
    /// Studio's name for it.
    pub id: &'static str,
    pub files: &'static [Pinned],
    /// For a model that leaves out part of its experts. `files` then holds one file, with the
    /// address of the published one and the size and checksum of what stays.
    pub experts: Option<Experts>,
    /// Tokens for the request of the fullest page with the thinking and the text of every reply.
    pub context: usize,
    /// How many replies to one request it can write at a time. They share the request, and
    /// together they take less time than one after the other.
    pub slots: usize,
}

fn model(id: &str) -> Result<&'static Model, String> {
    MODELS
        .iter()
        .find(|m| m.id == id)
        .ok_or_else(|| format!("The engine has no model {id}"))
}

impl Model {
    fn bytes(&self) -> u64 {
        self.files.iter().map(|file| file.bytes).sum()
    }
}

struct Running {
    id: &'static str,
    child: Child,
    port: u16,
    key: String,
    used: Instant,
}

impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

pub struct Jvr {
    runner: PathBuf,
    dir: PathBuf,
    install: Mutex<(&'static str, Install)>,
    /// Counts the requests to stop. Work that sees it change gives up.
    stops: AtomicU64,
    /// Held for the length of a translation: there is one model and one card.
    running: Mutex<Option<Running>>,
}

impl Jvr {
    /// `packs_dir` gets llama.cpp and `models_dir` the weights.
    pub fn new(packs_dir: &Path, models_dir: &Path) -> Jvr {
        Jvr {
            runner: packs_dir.join("llama"),
            dir: models_dir.join("jvr"),
            install: Mutex::new(("", Install::Idle)),
            stops: AtomicU64::new(0),
            running: Mutex::new(None),
        }
    }

    fn installed(&self, model: &Model) -> bool {
        packs::installed(&self.runner, RUNNER_ID, &RUNNER)
            && model.files.iter().all(|file| {
                fs::metadata(self.dir.join(file.name)).is_ok_and(|found| found.len() == file.bytes)
            })
    }

    /// For each model: absent, downloading (done), ready or failed (error),
    /// and the size of the download.
    pub fn status(&self) -> Value {
        let (id, install) = lock(&self.install).clone();
        let states = MODELS.iter().map(|model| {
            let bytes = model.bytes();
            let state = match &install {
                Install::Running { done, .. } if id == model.id => {
                    json!({"state": "downloading", "bytes": bytes, "done": done})
                }
                _ if self.installed(model) => json!({"state": "ready", "bytes": bytes}),
                Install::Failed(error) if id == model.id => {
                    json!({"state": "failed", "bytes": bytes, "error": error})
                }
                _ => json!({"state": "absent", "bytes": bytes}),
            };
            (model.id.to_string(), state)
        });
        Value::Object(states.collect())
    }

    /// Downloads llama.cpp and the model in the background. What is already on
    /// the disk is kept, also from a download that was broken off.
    pub fn install(self: &Arc<Self>, id: &str) -> Result<(), String> {
        let model = model(id)?;
        let total = model.bytes();
        {
            let mut install = lock(&self.install);
            if matches!(install.1, Install::Running { .. }) {
                return if install.0 == model.id {
                    Ok(())
                } else {
                    Err("Another model is being downloaded".into())
                };
            }
            *install = (model.id, Install::Running { done: 0, total });
        }
        let jvr = Arc::clone(self);
        let stops = self.stops.load(SeqCst);
        thread::spawn(move || {
            let result = jvr.fetch(model, total, stops);
            *lock(&jvr.install) = (
                model.id,
                match result {
                    Ok(()) => Install::Done,
                    Err(_) if jvr.stops.load(SeqCst) != stops => Install::Idle,
                    Err(error) => Install::Failed(error),
                },
            );
        });
        Ok(())
    }

    fn fetch(&self, model: &'static Model, total: u64, stops: u64) -> Result<(), String> {
        fs::create_dir_all(&self.dir).map_err(|e| format!("{}: {e}", self.dir.display()))?;
        let have: u64 = (model.files.iter())
            .flat_map(|file| [file.name.to_string(), format!("{}.part", file.name)])
            .filter_map(|name| Some(fs::metadata(self.dir.join(name)).ok()?.len()))
            .sum();
        let need = total.saturating_sub(have) + SPARE;
        if let Some(free) = free_space(&self.dir).filter(|free| *free < need) {
            let gb = |bytes: u64| bytes as f64 / 1e9;
            return Err(format!(
                "{:.1} GB of disk space is needed and {:.1} GB is free",
                gb(need),
                gb(free)
            ));
        }
        if !packs::installed(&self.runner, RUNNER_ID, &RUNNER) {
            packs::install(&self.runner, RUNNER_ID, &RUNNER, &Http, RELEASES, |_, _| {})?;
        }
        let mut before = 0;
        for file in model.files {
            let done = fs::metadata(self.dir.join(file.name)).is_ok_and(|m| m.len() == file.bytes);
            let cut = match &model.experts {
                Some(experts) if !done => Some(Cut::new(&Http, file.url, experts)?),
                _ => None,
            };
            let source: &dyn Source = cut.as_ref().map_or(&Http, |cut| cut);
            download(&self.dir, file, source, &mut |received| {
                *lock(&self.install) = (
                    model.id,
                    Install::Running {
                        done: before + received,
                        total,
                    },
                );
                self.stops.load(SeqCst) == stops
            })?;
            before += file.bytes;
        }
        Ok(())
    }

    /// Breaks off the download and the translation under way.
    pub fn stop(&self) {
        self.stops.fetch_add(1, SeqCst);
    }

    /// Ends llama.cpp, which frees the graphics card and the memory.
    pub fn close(&self) {
        self.stop();
        *lock(&self.running) = None;
    }

    /// Deletes the weights of every JVR model kept here.
    pub fn remove(&self) -> Result<(), String> {
        self.close();
        match fs::remove_dir_all(&self.dir) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => {
                Err(format!("{}: {e}", self.dir.display()))
            }
            _ => Ok(()),
        }
    }

    fn start(&self, model: &'static Model, stops: u64) -> Result<Running, String> {
        let port = TcpListener::bind(("127.0.0.1", 0))
            .and_then(|socket| socket.local_addr())
            .map_err(|e| e.to_string())?
            .port();
        let key = random_key()?;
        let log = self.runner.join("llama.log");
        let _ = fs::remove_file(&log);
        let mut command = Command::new(self.runner.join("llama-server.exe"));
        command
            .arg("-m")
            .arg(self.dir.join(model.files[0].name))
            .arg("--log-file")
            .arg(&log)
            .args(SETTINGS)
            .args(["-c", &model.context.to_string(), "--kv-unified"])
            .args(["-np", &model.slots.to_string()])
            .args(["-t", &threads().to_string()])
            .args(["--host", "127.0.0.1", "--port", &port.to_string()])
            // Not on the command line, which other programs can read.
            .env("LLAMA_API_KEY", &key)
            // With cooperative matrices the answer is random text on an RTX 4060
            // with driver 560.94. Without them only the prompt is read slower.
            .env("GGML_VK_DISABLE_COOPMAT", "1")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        let child = spawn(&mut command)?;
        let mut running = Running {
            id: model.id,
            child,
            port,
            key,
            used: Instant::now(),
        };
        let health = format!("http://127.0.0.1:{port}/health");
        let agent = files::http();
        loop {
            if agent.get(&health).call().is_ok() {
                return Ok(running);
            }
            if let Ok(Some(status)) = running.child.try_wait() {
                return Err(format!("llama.cpp stopped ({status}): {}", tail(&log)));
            }
            if self.stops.load(SeqCst) != stops {
                return Err("Stopped".into());
            }
            if running.used.elapsed() > LOAD {
                return Err("llama.cpp did not load the model in time".into());
            }
            thread::sleep(Duration::from_millis(200));
        }
    }

    /// Answers a chat completion request with the whole reply. `body` is what
    /// llama-server takes at /v1/chat/completions.
    pub fn chat(self: &Arc<Self>, id: &str, body: &[u8]) -> Result<Value, String> {
        let model = model(id)?;
        if !self.installed(model) {
            return Err(format!("{id} is not downloaded"));
        }
        let mut request: Value = serde_json::from_slice(body).map_err(|e| e.to_string())?;
        // Read piece by piece, so that a stop takes effect before the reply is complete.
        request["stream"] = json!(true);
        let stops = self.stops.load(SeqCst);
        let mut slot = lock(&self.running);
        let alive = slot
            .as_mut()
            .is_some_and(|r| r.id == model.id && matches!(r.child.try_wait(), Ok(None)));
        if !alive {
            // Frees the card before the next model asks what is free.
            *slot = None;
            *slot = Some(self.start(model, stops)?);
            self.stop_when_idle();
        }
        let running = slot.as_mut().ok_or("llama.cpp is not running")?;
        let response = files::http()
            .post(format!(
                "http://127.0.0.1:{}/v1/chat/completions",
                running.port
            ))
            .header("Authorization", format!("Bearer {}", running.key))
            .header("Content-Type", "application/json")
            .config()
            .http_status_as_error(false)
            .build()
            .send(request.to_string())
            .map_err(|e| e.to_string())?;
        let ok = response.status().is_success();
        let mut reader = BufReader::new(response.into_body().into_reader());
        let reply = if ok {
            gather(reader, || self.stops.load(SeqCst) == stops)
        } else {
            let mut text = String::new();
            let _ = reader.read_to_string(&mut text);
            Err(format!("llama.cpp: {text}"))
        };
        running.used = Instant::now();
        reply
    }

    fn stop_when_idle(self: &Arc<Self>) {
        let jvr = Arc::downgrade(self);
        thread::spawn(move || {
            loop {
                thread::sleep(Duration::from_secs(20));
                let Some(jvr) = jvr.upgrade() else { return };
                // Taken while a translation runs, and then the model is in use.
                let Ok(mut slot) = jvr.running.try_lock() else {
                    continue;
                };
                match slot.as_ref() {
                    Some(running) if running.used.elapsed() < IDLE => {}
                    _ => {
                        *slot = None;
                        return;
                    }
                }
            }
        });
    }
}

/// Puts a streamed reply together in the form of one that is not streamed. With several replies
/// to one request, each event says which of them it belongs to.
fn gather(reader: impl BufRead, go_on: impl Fn() -> bool) -> Result<Value, String> {
    #[derive(Default)]
    struct Choice {
        content: String,
        finish: Value,
        tokens: u64,
    }
    let mut choices: BTreeMap<u64, Choice> = BTreeMap::new();
    for line in reader.lines() {
        if !go_on() {
            return Err("Stopped".into());
        }
        let line = line.map_err(|e| e.to_string())?;
        let Some(data) = line.strip_prefix("data: ") else {
            continue;
        };
        if data == "[DONE]" {
            break;
        }
        let event: Value = serde_json::from_str(data).map_err(|e| e.to_string())?;
        if let Some(error) = event.get("error") {
            return Err(format!("llama.cpp: {error}"));
        }
        let Some(part) = event["choices"].get(0) else {
            continue;
        };
        let choice = choices
            .entry(part["index"].as_u64().unwrap_or(0))
            .or_default();
        if let Some(text) = part["delta"]["content"].as_str() {
            choice.content += text;
        }
        if !part["finish_reason"].is_null() {
            choice.finish = part["finish_reason"].clone();
        }
        if let Some(n) = event["timings"]["predicted_n"].as_u64() {
            choice.tokens = n;
        }
    }
    if choices.is_empty() || choices.values().any(|choice| choice.finish.is_null()) {
        return Err("llama.cpp broke off its reply".into());
    }
    let tokens: u64 = choices.values().map(|choice| choice.tokens).sum();
    let choices: Vec<Value> = (choices.into_iter())
        .map(|(index, choice)| {
            json!({
                "index": index,
                "finish_reason": choice.finish,
                "message": {"role": "assistant", "content": choice.content},
            })
        })
        .collect();
    Ok(json!({ "choices": choices, "usage": {"completion_tokens": tokens} }))
}

/// Fetches `file` into `dir`, going on from what an earlier try left. The name
/// changes to the final one only after the SHA-256 matches. `progress` gets the
/// bytes on the disk and returns false to stop.
fn download(
    dir: &Path,
    file: &Pinned,
    source: &dyn Source,
    progress: &mut dyn FnMut(u64) -> bool,
) -> Result<(), String> {
    let target = dir.join(file.name);
    if fs::metadata(&target).is_ok_and(|m| m.len() == file.bytes) {
        return Ok(());
    }
    fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let part = dir.join(format!("{}.part", file.name));
    let mut out = OpenOptions::new()
        .create(true)
        .read(true)
        .append(true)
        .open(&part)
        .map_err(|e| format!("{}: {e}", part.display()))?;
    let error = |e: io::Error| e.to_string();
    let mut hash = Sha256::new();
    let mut have = io::copy(&mut out, &mut hash).map_err(error)?;
    if have > file.bytes {
        out.set_len(0).map_err(error)?;
        (hash, have) = (Sha256::new(), 0);
    }
    let mut buffer = vec![0u8; 1 << 20];
    let mut failures = 0;
    while have < file.bytes {
        // A long download loses its connection now and then.
        let read = source
            .range(file.url, have, file.bytes - have)
            .and_then(|mut body| {
                loop {
                    let n = body.read(&mut buffer).map_err(error)?;
                    if n == 0 {
                        return Ok(());
                    }
                    hash.update(&buffer[..n]);
                    out.write_all(&buffer[..n]).map_err(error)?;
                    have += n as u64;
                    failures = 0;
                    if !progress(have) {
                        return Ok(());
                    }
                }
            });
        if !progress(have) {
            return Err("Stopped".into());
        }
        if have < file.bytes {
            failures += 1;
            if failures > 5 {
                return Err(read.err().unwrap_or_else(|| "Connection lost".into()));
            }
            thread::sleep(Duration::from_secs(failures));
        }
    }
    out.sync_all().map_err(error)?;
    drop(out);
    if format!("{:x}", hash.finalize()) != file.sha256 {
        let _ = fs::remove_file(&part);
        return Err(format!("SHA-256 mismatch for {}", file.name));
    }
    fs::rename(&part, &target).map_err(error)
}

fn tail(log: &Path) -> String {
    let text = fs::read(log).unwrap_or_default();
    let text = String::from_utf8_lossy(&text);
    let lines: Vec<&str> = text.lines().rev().take(4).collect();
    lines.into_iter().rev().collect::<Vec<_>>().join(" ")
}

/// 32 random bytes in hex.
fn random_key() -> Result<String, String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|e| e.to_string())?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

/// Bytes the user may still write in `dir`, when Windows tells.
#[cfg(windows)]
fn free_space(dir: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let path: Vec<u16> = dir.as_os_str().encode_wide().chain([0]).collect();
    let mut free = 0u64;
    // SAFETY: the path ends in a zero and `free` outlives the call; the other
    // two results may be null.
    let ok = unsafe {
        GetDiskFreeSpaceExW(
            path.as_ptr(),
            &mut free,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    (ok != 0).then_some(free)
}

#[cfg(not(windows))]
fn free_space(_: &Path) -> Option<u64> {
    None
}

/// Starts a program without a console window, in a job that ends with the app.
#[cfg(windows)]
fn spawn(command: &mut Command) -> Result<Child, String> {
    use std::os::windows::{io::AsRawHandle, process::CommandExt};
    use std::sync::OnceLock;
    use windows_sys::Win32::System::{
        JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
            SetInformationJobObject,
        },
        Threading::CREATE_NO_WINDOW,
    };
    /// The job's handle is never closed, so Windows closes it with the app.
    static JOB: OnceLock<usize> = OnceLock::new();
    let job = *JOB.get_or_init(|| {
        // SAFETY: no name and default security; the struct is plain data of the
        // size passed with it.
        unsafe {
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                (&raw const limits).cast(),
                size_of_val(&limits) as u32,
            );
            job as usize
        }
    });
    let mut child = command
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| format!("llama.cpp: {e}"))?;
    // SAFETY: both handles are open.
    if unsafe { AssignProcessToJobObject(job as _, child.as_raw_handle() as _) } == 0 {
        let error = io::Error::last_os_error();
        let _ = child.kill();
        return Err(format!("llama.cpp: {error}"));
    }
    Ok(child)
}

#[cfg(not(windows))]
fn spawn(command: &mut Command) -> Result<Child, String> {
    command.spawn().map_err(|e| format!("llama.cpp: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Memory(&'static [u8], Mutex<usize>);

    impl Source for Memory {
        fn len(&self, _: &str) -> Result<u64, String> {
            Ok(self.0.len() as u64)
        }
        /// Gives at most as many bytes per connection as the test allows.
        fn range(&self, _: &str, start: u64, count: u64) -> Result<Box<dyn Read + '_>, String> {
            let count = (count as usize).min(*lock(&self.1));
            let start = start as usize;
            Ok(Box::new(io::Cursor::new(
                self.0[start..start + count].to_vec(),
            )))
        }
    }

    const HELLO: Pinned = Pinned {
        name: "hello.gguf",
        url: "mem:",
        sha256: "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
        bytes: 5,
    };

    fn temp(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("lilyzono-jvr-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn a_broken_download_goes_on_where_it_stopped() {
        let dir = temp("resume");
        let source = Memory(b"hello", Mutex::new(3));
        let stopped = download(&dir, &HELLO, &source, &mut |_| false);
        assert_eq!(stopped, Err("Stopped".into()));
        assert_eq!(fs::read(dir.join("hello.gguf.part")).unwrap(), b"hel");
        let mut seen = vec![];
        *lock(&source.1) = 5;
        download(&dir, &HELLO, &source, &mut |n| {
            seen.push(n);
            true
        })
        .unwrap();
        assert_eq!(seen, [5, 5]);
        assert_eq!(fs::read(dir.join("hello.gguf")).unwrap(), b"hello");
        assert!(!dir.join("hello.gguf.part").exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_file_with_other_bytes_is_not_kept() {
        let dir = temp("hash");
        let source = Memory(b"jello", Mutex::new(5));
        assert!(download(&dir, &HELLO, &source, &mut |_| true).is_err());
        assert!(!dir.join("hello.gguf").exists() && !dir.join("hello.gguf.part").exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_streamed_reply_is_put_together() {
        let stream = "data: {\"choices\":[{\"finish_reason\":null,\"delta\":{\"role\":\"assistant\",\"content\":null}}]}\n\n\
            data: {\"choices\":[{\"finish_reason\":null,\"delta\":{\"reasoning_content\":\"...\"}}]}\n\n\
            data: {\"choices\":[{\"finish_reason\":null,\"delta\":{\"content\":\"1| Chào \"}}]}\n\n\
            data: {\"choices\":[{\"finish_reason\":null,\"delta\":{\"content\":\"cậu\"}}]}\n\n\
            data: {\"choices\":[{\"finish_reason\":\"stop\",\"delta\":{}}],\"timings\":{\"predicted_n\":7}}\n\n\
            data: [DONE]\n\n";
        let reply = gather(stream.as_bytes(), || true).unwrap();
        assert_eq!(reply["choices"][0]["message"]["content"], "1| Chào cậu");
        assert_eq!(reply["choices"][0]["finish_reason"], "stop");
        assert_eq!(reply["usage"]["completion_tokens"], 7);
        assert!(gather(stream.as_bytes(), || false).is_err());
        let cut = &stream[..stream
            .find("data: {\"choices\":[{\"finish_reason\":\"stop\"")
            .unwrap()];
        assert!(gather(cut.as_bytes(), || true).is_err());
        assert!(gather(&b"data: {\"error\":{\"message\":\"no\"}}\n"[..], || true).is_err());

        let part = |index: u64, text: &str, finish: Value| {
            let choice =
                json!({"index": index, "delta": {"content": text}, "finish_reason": finish});
            let timings = (!finish.is_null()).then(|| json!({"predicted_n": 4}));
            format!(
                "data: {}\n\n",
                json!({"choices": [choice], "timings": timings})
            )
        };
        let drafts = [
            part(1, "1| Này ", Value::Null),
            part(0, "1| Chào cậu", Value::Null),
            part(1, "cậu", json!("length")),
            part(0, "", json!("stop")),
        ];
        let reply = gather(drafts.concat().as_bytes(), || true).unwrap();
        let said = |i: usize| (reply["choices"][i]["message"]["content"].as_str()).unwrap();
        assert_eq!((said(0), said(1)), ("1| Chào cậu", "1| Này cậu"));
        assert_eq!(reply["choices"][1]["finish_reason"], "length");
        assert_eq!(reply["usage"]["completion_tokens"], 8);
        let unfinished = drafts[..3].concat();
        assert!(gather(unfinished.as_bytes(), || true).is_err());
    }

    #[test]
    fn models_and_runner_are_pinned() {
        for model in MODELS {
            assert!(model.bytes() > 4_000_000_000);
            for file in model.files {
                assert_eq!(file.sha256.len(), 64);
                assert!(file.url.contains("/resolve/"));
                assert!(file.url.ends_with(file.name) || model.experts.is_some());
            }
        }
        for part in RUNNER {
            assert_eq!(part.sha256.len(), 64);
        }
        assert!(RUNNER.iter().any(|part| part.name() == "llama-server.exe"));
    }

    /// cargo test -- --ignored: fetches llama.cpp from GitHub and the start
    /// of a model from Hugging Face, and breaks that download off.
    #[test]
    #[ignore]
    fn the_servers_hold_the_pinned_files() {
        let packs = temp("real-packs");
        let jvr = Arc::new(Jvr::new(&packs, &temp("real-models")));
        jvr.install(MODELS[0].id).unwrap();
        let part = jvr.dir.join(format!("{}.part", MODELS[0].files[0].name));
        let begun = Instant::now();
        while fs::metadata(&part).map_or(0, |m| m.len()) < 20_000_000 {
            let state = &jvr.status()[MODELS[0].id];
            assert_eq!(state["state"], "downloading", "{state}");
            assert!(begun.elapsed() < Duration::from_secs(300));
            thread::sleep(Duration::from_millis(100));
        }
        assert!(packs::installed(&jvr.runner, RUNNER_ID, &RUNNER));
        let version = Command::new(jvr.runner.join("llama-server.exe"))
            .arg("--version")
            .output()
            .unwrap();
        assert!(version.status.success(), "{version:?}");
        jvr.stop();
        while jvr.status()[MODELS[0].id]["state"] == "downloading" {
            thread::sleep(Duration::from_millis(100));
        }
        assert_eq!(jvr.status()[MODELS[0].id]["state"], "absent");
        jvr.remove().unwrap();
        assert!(!part.exists());
        fs::remove_dir_all(packs).unwrap();
    }

    #[test]
    fn nothing_is_installed_in_an_empty_folder() {
        let jvr = Arc::new(Jvr::new(&temp("packs"), &temp("models")));
        let status = jvr.status();
        for model in MODELS {
            assert_eq!(status[model.id]["state"], "absent");
        }
        assert!(jvr.chat(MODELS[0].id, b"{}").is_err());
        assert!(jvr.chat("other", b"{}").is_err());
        assert!(jvr.install("other").is_err());
        jvr.remove().unwrap();
    }
}
