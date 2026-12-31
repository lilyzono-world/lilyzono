//! Native inference for the Lilyzono Windows app.
//!
//! Studio runs the same two heavy models in the browser with WebGPU or WASM.
//! Inside the app it can hand them to this engine instead, which runs them
//! with ONNX Runtime on CUDA or DirectML when available and on all CPU cores
//! otherwise. Processing comes from crates/pipeline, the same code Studio's
//! WASM core runs, so both paths produce the same layout and cleanup.
//!
//! Requests arrive through [`Engine::handle`] as small HTTP-like messages:
//!
//! - `GET /status` reports readiness and starts preparing in the background,
//!   unless the caller asks for `?prepare=0`.
//! - `POST /highres?device=gpu|cpu` takes the 1x3x1920x1920 f32 input and
//!   returns the 1500 label logits and 1200 box values; the mask logits stay
//!   here under the `X-Engine-Id` of the run.
//! - `POST /highres/page?width=W&height=H&device=gpu|cpu` does the same from
//!   the page's RGB bytes (W x H x 3), resizing and normalizing here with the
//!   code Studio's WASM core uses. It moves 4 to 8 times less data than the
//!   f32 tensor.
//! - `POST /highres/masks?id=N` takes u32 query indices and returns those
//!   480x480 mask logits in order.
//! - `POST /highres/layout?width=W&height=H&device=gpu|cpu&rtl=1|0` takes the
//!   page's RGB bytes and returns its finished layout (`Layout::encode`:
//!   numbers as little-endian f64, then mask bytes). `/status` reports
//!   `"layout": true`; Studio uses the two calls above with older apps.
//! - `POST /lama?width=W&height=H&device=gpu|cpu` takes RGB (3xHxW) followed
//!   by the mask (HxW) as f32 and returns the 3xHxW output.
//! - `POST /read/views?width=W&height=H&views=L,T,W,H;...&device=gpu|cpu` takes the
//!   page's RGBA bytes and returns the 300 surest detections in each view as f64: left,
//!   top, right and bottom on the page, score and label. With `&picture=NAME` and no
//!   body it looks at the picture the app gave to [`Engine::hold`]. `POST
//!   /read/crops?sizes=W,H;...&device=gpu|cpu` takes RGBA crops one after another and
//!   returns `[{"text": ..., "confidence": ...}]`. `/status` tells under `"reader"` how
//!   far they are and what runs them; `POST /read/open` prepares them without HighRes.
//! - `POST /speech/listen?language=vi` (or `en`) takes mono 16 kHz f32 samples and
//!   returns `{"text": ...}`, null when nobody spoke or when a newer recording came
//!   before it was done. The language is the likelier one; both are understood.
//!   With `&only=ja` the user speaks that language instead.
//!   `POST /speech/open` loads the models ahead of it, also with `?only=`, and they stay
//!   loaded until `POST /speech/close`. `POST /speech/heard` takes the samples
//!   so far and returns `{"speech": bool, "quiet": seconds}`. `/status` reports
//!   `"speech": true` when the app came with these models.
//! - `GET /speech/languages` lists what `only` can be as `[{"code", "ready", "bytes",
//!   "received"}]`. `POST /speech/fetch?only=ja` downloads the model of one that is not
//!   ready and answers when it is there; `received` counts the bytes meanwhile. `/status`
//!   reports `"speechLanguages": true`.

pub mod ahead;
pub mod files;
pub mod highres_attention;
mod highres_ov;
pub mod lama_dml;
mod lama_shape;
mod onnx_edit;
pub mod onnx_float;
mod onnx_steps;
pub mod packs;
pub mod reader;
mod speech;

use lilyzono_pipeline::{detections::View, highres, highres::layout, image};
use ort::{
    environment::Environment,
    ep,
    session::{RunOptions, Session, builder::GraphOptimizationLevel},
    value::TensorRef,
};
use serde_json::{Value, json};
use std::{
    borrow::Cow,
    fs,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, MutexGuard,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

pub const HIGHRES_SIDE: usize = 1920;
pub const HIGHRES_QUERIES: usize = 300;
pub const HIGHRES_MASK_SIDE: usize = 480;
const HIGHRES_LABELS: usize = 1500;
const HIGHRES_BOXES: usize = 1200;
/// Largest LaMa window Studio sends, with room to spare.
const LAMA_MAX_SIDE: usize = 2048;
/// Four per Fourier unit in the pinned LaMa Manga graph.
const LAMA_DFT_MATMULS: usize = 144;
/// Pages Studio may open the engine from.
pub const ALLOWED_ORIGINS: [&str; 1] = ["https://lilyzono.pages.dev"];

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Device {
    Gpu,
    Cpu,
}

impl Device {
    fn index(self) -> usize {
        self as usize
    }
    fn parse(query: &str) -> Device {
        match param(query, "device") {
            Some("cpu") => Device::Cpu,
            _ => Device::Gpu,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum Phase {
    Idle,
    Downloading {
        file: &'static str,
        received: u64,
        total: u64,
    },
    Loading,
    Ready,
    Failed(String),
}

struct Model {
    session: Session,
    provider: &'static str,
    options: RunOptions,
}

impl Model {
    fn new(session: Session, provider: &'static str) -> Result<Model, String> {
        let mut options = RunOptions::new().map_err(|e| e.to_string())?;
        if provider == "cuda" {
            // Without this the CUDA arena keeps every page's peak and an 8 GB
            // card runs out by the second page (about 100 s instead of 2.4 s).
            options
                .set("memory.enable_memory_arena_shrinkage", "gpu:0")
                .map_err(|e| e.to_string())?;
        }
        Ok(Model {
            session,
            provider,
            options,
        })
    }
}

#[derive(Default)]
struct Models {
    /// Indexed by [`Device::index`].
    highres: [Option<Model>; 2],
    lama: [Option<Model>; 2],
}

impl Models {
    fn slot(&mut self, kind: Kind, device: Device) -> &mut Option<Model> {
        match kind {
            Kind::HighRes => &mut self.highres[device.index()],
            Kind::Lama => &mut self.lama[device.index()],
        }
    }
}

struct Masks {
    id: u64,
    logits: Vec<f32>,
}

pub struct Engine {
    runtime: PathBuf,
    models_dir: PathBuf,
    pins: [files::Pinned; 2],
    phase: Mutex<Phase>,
    /// When a model could not be prepared: `phase` is then failed, or ready
    /// without LaMa.
    failed_at: Mutex<Option<Instant>>,
    /// Since when the processor runs HighRes in place of a graphics card that
    /// failed and could not be opened again.
    card_lost: Mutex<Option<Instant>>,
    /// Whether a thread of [`Engine::prepare`] is at work.
    preparing: AtomicBool,
    /// Held while a model is downloaded and opened, one at a time.
    opening: Mutex<()>,
    env: Mutex<Option<Environment>>,
    models: Mutex<Models>,
    masks: Mutex<Option<Masks>>,
    next_id: Mutex<u64>,
    /// Folder holding the optional packs, when the app manages them.
    packs_dir: Option<PathBuf>,
    /// The pack this process loaded ONNX Runtime from, if any.
    active: Option<&'static packs::Pack>,
    /// Indexed like [`PACKS`].
    installs: [Mutex<Install>; 2],
    /// What each model was opened with on the GPU, indexed by [`Kind`]. Kept
    /// apart from `models`, which stays locked while a page runs: Studio waits
    /// 3 seconds for /status.
    loaded: [Mutex<Option<&'static str>>; 2],
    speech: speech::Speech,
    reader: reader::Reader,
    ahead: ahead::Ahead,
}

/// Studio asks for the state often; what failed is not repeated each time.
const RETRY_AFTER: Duration = Duration::from_secs(60);

/// The optional runtimes (see [`packs`]), in order of preference.
const PACKS: [&packs::Pack; 2] = [&packs::CUDA, &packs::OPENVINO];

#[derive(Default, Clone)]
enum Install {
    #[default]
    Idle,
    Running {
        done: u64,
        total: u64,
    },
    Done,
    Failed(String),
}

pub struct Request {
    pub method: String,
    pub path: String,
    pub query: String,
    pub origin: Option<String>,
    pub body: Vec<u8>,
}

#[derive(Debug)]
pub struct Response {
    pub status: u16,
    pub headers: Vec<(&'static str, String)>,
    pub body: Vec<u8>,
}

fn param<'q>(query: &'q str, key: &str) -> Option<&'q str> {
    query
        .split('&')
        .filter_map(|pair| pair.split_once('='))
        .find(|(k, _)| *k == key)
        .map(|(_, v)| v)
}

/// cuDNN loads its sub-libraries (cudnn_graph64_9.dll and others) by bare
/// name, which Windows does not look for next to cudnn64_9.dll. Adding the
/// runtime's folder to the DLL search path covers those loads too;
/// AddDllDirectory would not, since cuDNN passes no search flags.
#[cfg(windows)]
fn search_beside(runtime: &Path) {
    use std::os::windows::ffi::OsStrExt;
    if let Some(dir) = runtime.parent() {
        let wide: Vec<u16> = dir.as_os_str().encode_wide().chain([0]).collect();
        // SAFETY: a NUL-terminated UTF-16 path that outlives the call.
        unsafe { windows_sys::Win32::System::LibraryLoader::SetDllDirectoryW(wide.as_ptr()) };
    }
}

#[cfg(not(windows))]
fn search_beside(_: &Path) {}

/// HighRes with its attention computed `block` queries at a time. The graph as
/// exported gives the same layout, only slower.
fn attention(model: &[u8], block: usize) -> Cow<'_, [u8]> {
    highres_attention::rewrite(model, &highres_attention::HIGHRES, block)
        .map_or(Cow::Borrowed(model), Cow::Owned)
}

/// ONNX Runtime's default uses every core. On an i7-13650HX (6 P-cores,
/// 8 E-cores, 20 threads) 8 threads ran LaMa in 2.3 s against 4.9 s and
/// HighRes in 29.5 s against 34.5 s; the slow E-cores hold back each step.
fn cpu_threads() -> usize {
    let logical = thread::available_parallelism().map_or(4, |n| n.get());
    (logical / 2).clamp(1, 8)
}

fn on_card(provider: &str) -> bool {
    matches!(provider, "cuda" | "directml")
}

fn size(query: &str, key: &str) -> Option<usize> {
    param(query, key).and_then(|v| v.parse().ok())
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub fn f32s(bytes: &[u8]) -> Result<Vec<f32>, String> {
    if !bytes.len().is_multiple_of(4) {
        return Err("Body is not a list of f32 values".into());
    }
    Ok(bytes
        .as_chunks::<4>()
        .0
        .iter()
        .map(|b| f32::from_le_bytes(*b))
        .collect())
}

pub fn bytes_of(values: &[f32]) -> Vec<u8> {
    let mut out = Vec::with_capacity(values.len() * 4);
    for v in values {
        out.extend_from_slice(&v.to_le_bytes());
    }
    out
}

fn ms(since: Instant) -> String {
    format!("{:.1}", since.elapsed().as_secs_f64() * 1000.0)
}

impl Engine {
    /// `runtime` is the onnxruntime.dll to load; models go to `models_dir`.
    pub fn new(runtime: PathBuf, models_dir: PathBuf) -> Arc<Engine> {
        Self::with_models(runtime, models_dir, files::HIGHRES, files::LAMA)
    }

    /// Like [`Engine::new`] with other model files, for tests.
    pub fn with_models(
        runtime: PathBuf,
        models_dir: PathBuf,
        highres: files::Pinned,
        lama: files::Pinned,
    ) -> Arc<Engine> {
        Arc::new(Self::raw(runtime, models_dir, [highres, lama]))
    }

    fn raw(runtime: PathBuf, models_dir: PathBuf, pins: [files::Pinned; 2]) -> Engine {
        Engine {
            loaded: Default::default(),
            // The app ships these models next to its own ONNX Runtime.
            speech: speech::Speech::new(
                runtime.with_file_name("speech"),
                models_dir.join("speech"),
            ),
            reader: reader::Reader::default(),
            ahead: ahead::Ahead::default(),
            runtime,
            models_dir,
            pins,
            phase: Mutex::new(Phase::Idle),
            failed_at: Mutex::new(None),
            card_lost: Mutex::new(None),
            preparing: AtomicBool::new(false),
            opening: Mutex::default(),
            env: Mutex::new(None),
            models: Mutex::new(Models::default()),
            masks: Mutex::new(None),
            next_id: Mutex::new(0),
            packs_dir: None,
            active: None,
            installs: Default::default(),
        }
    }

    /// Like [`Engine::new`], with the optional packs kept under `packs_dir`
    /// (one folder each). ONNX Runtime is loaded from the first pack that is
    /// complete, usable here and has not failed here before: CUDA when the
    /// NVIDIA driver is present, then OpenVINO. Otherwise from `runtime`.
    pub fn with_packs(runtime: PathBuf, models_dir: PathBuf, packs_dir: PathBuf) -> Arc<Engine> {
        let active = PACKS.into_iter().find(|pack| {
            let dir = packs_dir.join(pack.dir);
            (pack.id != packs::CUDA.id || packs::driver_present())
                && pack.installed(&dir)
                && !dir.join(packs::FAILED).exists()
        });
        let mut engine = Self::raw(runtime, models_dir, [files::HIGHRES, files::LAMA]);
        if let Some(pack) = active {
            engine.runtime = packs_dir.join(pack.dir).join("onnxruntime.dll");
        }
        engine.packs_dir = Some(packs_dir);
        engine.active = active;
        Arc::new(engine)
    }

    /// Path of the ONNX Runtime library this engine loads.
    pub fn runtime(&self) -> &Path {
        &self.runtime
    }

    fn pack_index(name: &str) -> Option<usize> {
        PACKS.iter().position(|pack| pack.dir == name)
    }

    /// Starts fetching a pack ("cuda" or "openvino") in the background. The
    /// app uses it from the next start.
    pub fn install_pack(self: &Arc<Self>, name: &str) -> Result<(), String> {
        let (Some(index), Some(root)) = (Self::pack_index(name), self.packs_dir.clone()) else {
            return Err(format!("No {name} pack in this build"));
        };
        let pack = PACKS[index];
        if pack.id == packs::CUDA.id && !packs::driver_present() {
            return Err("No NVIDIA driver found".into());
        }
        {
            let mut install = lock(&self.installs[index]);
            if matches!(*install, Install::Running { .. }) {
                return Ok(());
            }
            *install = Install::Running {
                done: 0,
                total: pack.total_bytes(),
            };
        }
        let engine = Arc::clone(self);
        let dir = root.join(pack.dir);
        thread::spawn(move || {
            let result = pack.install(&dir, |done, total| {
                *lock(&engine.installs[index]) = Install::Running { done, total };
            });
            *lock(&engine.installs[index]) = match result {
                Ok(()) => Install::Done,
                Err(error) => Install::Failed(error),
            };
        });
        Ok(())
    }

    /// absent, downloading (done/total), restart (used from the next start),
    /// active, or failed (error).
    fn pack_status(&self, index: usize) -> Value {
        let Some(root) = &self.packs_dir else {
            return Value::Null;
        };
        let pack = PACKS[index];
        let dir = root.join(pack.dir);
        let failed = fs::read_to_string(dir.join(packs::FAILED)).ok();
        let active = self.active.is_some_and(|a| a.id == pack.id);
        let install = lock(&self.installs[index]).clone();
        let (state, extra) = match install {
            Install::Running { done, total } => {
                ("downloading", json!({"done": done, "total": total}))
            }
            Install::Failed(error) => ("failed", json!({"error": error})),
            Install::Done => ("restart", json!({})),
            Install::Idle if active => ("active", json!({})),
            Install::Idle if failed.is_some() => ("failed", json!({"error": failed})),
            Install::Idle if pack.installed(&dir) => ("restart", json!({})),
            Install::Idle => ("absent", json!({})),
        };
        let mut out = json!({"state": state, "bytes": pack.total_bytes()});
        if pack.id == packs::CUDA.id {
            out["driver"] = json!(packs::driver_present());
        }
        if let (Value::Object(out), Value::Object(extra)) = (&mut out, extra) {
            out.extend(extra);
        }
        out
    }

    /// Notes that the active pack failed, so the next start skips it.
    fn pack_failed(&self, error: &str) {
        if let (Some(pack), Some(root)) = (self.active, &self.packs_dir) {
            let _ = fs::write(root.join(pack.dir).join(packs::FAILED), error);
        }
    }

    pub fn phase(&self) -> Phase {
        lock(&self.phase).clone()
    }

    fn set_phase(&self, phase: Phase) {
        *lock(&self.phase) = phase;
    }

    fn environment(&self) -> Result<Environment, String> {
        let mut env = lock(&self.env);
        if let Some(env) = &*env {
            return Ok(env.clone());
        }
        if !self.runtime.is_file() {
            return Err(format!(
                "ONNX Runtime not found at {}",
                self.runtime.display()
            ));
        }
        search_beside(&self.runtime);
        let created = ort::init_from(&self.runtime)
            .map_err(|e| e.to_string())?
            .with_name("lilyzono")
            .build()
            .map_err(|e| e.to_string())?;
        *env = Some(created.clone());
        Ok(created)
    }

    fn model_path(&self, which: &files::Pinned) -> Result<PathBuf, String> {
        let before = self.phase();
        let path = files::ensure(&self.models_dir, which, |received, total| {
            let mut phase = lock(&self.phase);
            // LaMa may still be fetched when HighRes is ready. Studio cleans
            // with its own meanwhile and need not wait.
            if !matches!(*phase, Phase::Ready) {
                *phase = Phase::Downloading {
                    file: which.name,
                    received,
                    total,
                };
            }
        });
        // The download is over; opening the model comes next.
        let mut phase = lock(&self.phase);
        if matches!(*phase, Phase::Downloading { .. }) {
            *phase = before;
        }
        path
    }

    /// Downloads both models and opens their GPU sessions once, in the
    /// background. Safe to call repeatedly. After a failure, such as a lost
    /// connection, a later call tries again.
    pub fn prepare(self: &Arc<Self>) {
        {
            let mut phase = lock(&self.phase);
            let start = match *phase {
                Phase::Idle => true,
                Phase::Failed(_) | Phase::Ready => {
                    lock(&self.failed_at).is_some_and(|at| at.elapsed() >= RETRY_AFTER)
                }
                Phase::Loading | Phase::Downloading { .. } => false,
            };
            if !start || self.preparing.swap(true, Ordering::AcqRel) {
                return;
            }
            if !matches!(*phase, Phase::Ready) {
                *phase = Phase::Loading;
            }
        }
        let engine = Arc::clone(self);
        thread::spawn(move || {
            // HighRes decides readiness. LaMa on the GPU is optional: when no
            // provider takes it, /status reports "lama": null and Studio keeps
            // LaMa on WebGPU. When its file could not be downloaded, a later call
            // tries again.
            let result = engine.with_model(Kind::HighRes, Device::Gpu, |_| Ok(()));
            let missing = result.is_ok()
                && engine
                    .with_model(Kind::Lama, Device::Gpu, |_| Ok(()))
                    .is_err()
                && !engine
                    .models_dir
                    .join(engine.pins[Kind::Lama as usize].name)
                    .is_file();
            *lock(&engine.failed_at) = (result.is_err() || missing).then(Instant::now);
            engine.set_phase(match result {
                Ok(()) => Phase::Ready,
                Err(error) => Phase::Failed(error),
            });
            engine.preparing.store(false, Ordering::Release);
            engine.prepare_reader();
        });
    }

    fn open(&self, kind: Kind, device: Device) -> Result<Model, String> {
        let env = self.environment()?;
        let path = self.model_path(&self.pins[kind as usize])?;
        let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
        let bytes = match kind {
            Kind::HighRes => bytes,
            Kind::Lama => {
                let mut bytes = bytes;
                lama_shape::allow_lama_windows(&mut bytes)?;
                bytes
            }
        };
        let base = || {
            Session::builder(&env)
                .map_err(|e| e.to_string())?
                .with_optimization_level(GraphOptimizationLevel::Level3)
                .map_err(|e| e.to_string())
        };
        let openvino = self.active.is_some_and(|p| p.id == packs::OPENVINO.id);
        if openvino && matches!(kind, Kind::HighRes) {
            // The OpenVINO build has no GPU provider; its CPU plugin runs
            // HighRes about 40% faster than ONNX Runtime's CPU kernels.
            let session = highres_ov::for_openvino(&bytes).and_then(|patched| {
                base()?
                    .with_execution_providers([ep::OpenVINO::default()
                        .with_device_type("CPU")
                        .build()
                        .error_on_failure()])
                    .map_err(|e| e.to_string())?
                    .commit_from_memory(&patched)
                    .map_err(|e| e.to_string())
            });
            match session {
                Ok(session) => return Model::new(session, "openvino"),
                Err(error) => self.pack_failed(&error),
            }
        }
        if device == Device::Gpu && !openvino {
            // Measured on an RTX 4060: TF32 changes HighRes boxes (IoU 0.4-0.7
            // against CPU), so it stays off. fp16 models are worse still.
            let cuda = base()?.with_execution_providers([ep::CUDA::default()
                .with_conv_algorithm_search(ep::cuda::ConvAlgorithmSearch::Heuristic)
                .with_tf32(false)
                .with_arena_extend_strategy(ep::ArenaExtendStrategy::SameAsRequested)
                .build()
                .error_on_failure()]);
            let cuda = cuda.map_err(|e| e.to_string()).and_then(|mut builder| {
                builder
                    .commit_from_memory(&bytes)
                    .map_err(|e| e.to_string())
            });
            match cuda {
                Ok(session) => return Model::new(session, "cuda"),
                // The pack's runtime has no DirectML: note the failure so the
                // next start goes back to the bundled runtime.
                Err(error) if self.active.is_some_and(|p| p.id == packs::CUDA.id) => {
                    // Not when only the card is away: it ran on CUDA before.
                    let worked = *lock(&self.loaded[kind as usize]) == Some("cuda")
                        || lock(&self.card_lost).is_some();
                    if !worked {
                        self.pack_failed(&error);
                    }
                }
                Err(_) => {}
            }
            // DirectML needs two changes measured on an RTX 4060: HighRes runs
            // only with graph fusion off (E_OUTOFMEMORY otherwise), and LaMa
            // only after its 5-D DFT MatMuls are rewritten (88 ms).
            let dml_bytes = match kind {
                Kind::HighRes => Some(attention(&bytes, highres_attention::DIRECTML_BLOCK)),
                Kind::Lama => lama_dml::rewrite_dft_matmuls(&bytes)
                    .ok()
                    .filter(|(_, count)| *count == LAMA_DFT_MATMULS)
                    .map(|(rewritten, _)| Cow::Owned(rewritten)),
            };
            if let Some(dml_bytes) = dml_bytes {
                let mut builder = base()?
                    .with_memory_pattern(false)
                    .map_err(|e| e.to_string())?;
                builder = match kind {
                    Kind::HighRes => builder
                        .with_config_entry("ep.dml.disable_graph_fusion", "1")
                        .map_err(|e| e.to_string())?,
                    Kind::Lama => builder
                        .with_dimension_override("batch", 1)
                        .map_err(|e| e.to_string())?,
                };
                let dml = builder.with_execution_providers([ep::DirectML::default()
                    .with_performance_preference(
                        ep::directml::PerformancePreference::HighPerformance,
                    )
                    .with_device_filter(ep::directml::DeviceFilter::Gpu)
                    .build()
                    .error_on_failure()]);
                if let Ok(mut builder) = dml
                    && let Ok(session) = builder.commit_from_memory(&dml_bytes)
                {
                    return Model::new(session, "directml");
                }
            }
            if matches!(kind, Kind::Lama) {
                return Err("No GPU provider for LaMa".into());
            }
            // HighRes on all CPU cores still beats the browser's WASM path.
        }
        let bytes = match kind {
            Kind::HighRes => attention(&bytes, usize::MAX),
            Kind::Lama => Cow::Borrowed(&bytes[..]),
        };
        let session = base()?
            .with_intra_threads(cpu_threads())
            .map_err(|e| e.to_string())?
            .commit_from_memory(&bytes)
            .map_err(|e| e.to_string())?;
        Model::new(session, "cpu")
    }

    /// The models, with this one open.
    fn opened(&self, kind: Kind, device: Device) -> Result<MutexGuard<'_, Models>, String> {
        loop {
            let mut models = lock(&self.models);
            if models.slot(kind, device).is_some() {
                return Ok(models);
            }
            // Pages go on with the models that are open while this one is
            // downloaded and opened.
            drop(models);
            let _one = lock(&self.opening);
            if lock(&self.models).slot(kind, device).is_none() {
                let model = self.open(kind, device)?;
                let provider = model.provider;
                *lock(&self.models).slot(kind, device) = Some(model);
                if matches!(device, Device::Gpu) {
                    let before = lock(&self.loaded[kind as usize]).replace(provider);
                    let mut card_lost = lock(&self.card_lost);
                    if matches!(kind, Kind::HighRes)
                        && (card_lost.is_some() || before.is_some_and(on_card))
                    {
                        *card_lost = (!on_card(provider)).then(Instant::now);
                    }
                }
            }
        }
    }

    fn with_model<R>(
        &self,
        kind: Kind,
        device: Device,
        mut run: impl FnMut(&mut Model) -> Result<R, String>,
    ) -> Result<R, String> {
        if matches!((kind, device), (Kind::HighRes, Device::Gpu))
            && lock(&self.card_lost).is_some_and(|at| at.elapsed() >= RETRY_AFTER)
        {
            // The processor has stood in long enough; the card may be back.
            lock(&self.models).highres[Device::Gpu.index()] = None;
        }
        let mut models = self.opened(kind, device)?;
        let model = models.slot(kind, device).as_mut().expect("opened above");
        let on_card = on_card(model.provider);
        match run(model) {
            // After a driver reset, or when another program took the memory,
            // everything opened on the card before stays broken. Windows gives
            // out the lost device until the last session on it is closed, so
            // both models are closed, and this one is opened and run again.
            Err(_) if on_card => {
                models.highres[Device::Gpu.index()] = None;
                models.lama[Device::Gpu.index()] = None;
                drop(models);
                self.close_card_reader();
                let mut models = self.opened(kind, device)?;
                run(models.slot(kind, device).as_mut().expect("opened above"))
            }
            result => result,
        }
    }

    /// Lets go of what HighRes and LaMa have open on a card.
    fn close_card_models(&self) {
        let mut models = lock(&self.models);
        models.highres[Device::Gpu.index()] = None;
        models.lama[Device::Gpu.index()] = None;
    }

    pub fn status(&self) -> Value {
        let provider = |kind: Kind| *lock(&self.loaded[kind as usize]);
        let phase = match self.phase() {
            Phase::Idle => json!({"phase": "idle"}),
            Phase::Loading => json!({"phase": "loading"}),
            Phase::Ready if lock(&self.failed_at).is_some() => {
                json!({"phase": "ready", "retry": true})
            }
            Phase::Ready => json!({"phase": "ready"}),
            Phase::Failed(error) => json!({"phase": "failed", "error": error}),
            Phase::Downloading {
                file,
                received,
                total,
            } => {
                json!({"phase": "downloading", "file": file, "received": received, "total": total})
            }
        };
        json!({
            "engine": env!("CARGO_PKG_VERSION"),
            "state": phase,
            "highres": provider(Kind::HighRes),
            "lama": provider(Kind::Lama),
            "cuda": self.pack_status(0),
            "openvino": self.pack_status(1),
            // Studio runs the whole HighRes layout here only when this is set;
            // older apps answer no such field.
            "layout": true,
            // The same for the /speech routes.
            "speech": self.speech.there(),
            // Of /speech/languages, /speech/fetch and `only`.
            "speechLanguages": true,
            // Of the /read routes; older apps answer no such field.
            "reader": self.reader.status(),
        })
    }

    fn handle_read(
        &self,
        request: &Request,
    ) -> Result<(Vec<u8>, &'static str, &'static str), String> {
        let device = Device::parse(&request.query);
        // Lists of numbers: `1,2;3,4`.
        let rows = |key: &str| -> Option<Vec<Vec<f64>>> {
            let list = param(&request.query, key)?;
            let row = |row: &str| row.split(',').map(|v| v.parse().ok()).collect();
            list.split(';').map(row).collect()
        };
        if request.path == "/read/views" {
            let (Some(width), Some(height)) = (
                size(&request.query, "width"),
                size(&request.query, "height"),
            ) else {
                return Err("Expected ?width= and ?height=".into());
            };
            let view = |row: Vec<f64>| match row[..] {
                [left, top, width, height] => Some(View {
                    left,
                    top,
                    width,
                    height,
                }),
                _ => None,
            };
            let views: Option<Vec<View>> =
                rows("views").and_then(|rows| rows.into_iter().map(view).collect());
            let views = views.ok_or("Expected ?views=left,top,width,height;...")?;
            let (found, provider) = match param(&request.query, "picture") {
                Some(name) => self.read_held(name, [width, height], &views, device)?,
                None => {
                    self.read_others();
                    self.read_views(&request.body, width, height, &views, device)?
                }
            };
            let body = found
                .iter()
                .flatten()
                .flat_map(|d| [d.left, d.top, d.right, d.bottom, d.score, d.label])
                .flat_map(f64::to_le_bytes)
                .collect();
            return Ok((body, "application/octet-stream", provider));
        }
        let mut rest = &request.body[..];
        let mut crops = Vec::new();
        for row in rows("sizes").ok_or("Expected ?sizes=width,height;...")? {
            let [width, height] = row[..] else {
                return Err("Expected ?sizes=width,height;...".into());
            };
            let (width, height) = (width as usize, height as usize);
            let bytes = width.saturating_mul(height).saturating_mul(4);
            let (rgba, after) = rest
                .split_at_checked(bytes)
                .ok_or("The crops are shorter than their sizes")?;
            rest = after;
            crops.push(reader::Crop {
                width,
                height,
                rgba,
            });
        }
        let (read, provider) = self.read_crops(&crops, device)?;
        let read: Vec<Value> = read
            .into_iter()
            .map(|read| json!({"text": read.text, "confidence": read.confidence}))
            .collect();
        Ok((
            json!(read).to_string().into_bytes(),
            "application/json",
            provider,
        ))
    }

    fn handle_speech(&self, request: &Request) -> Result<(Vec<u8>, &'static str), String> {
        let action = request.path.trim_start_matches("/speech");
        let spoken = || speech::Spoken::parse(param(&request.query, "only"));
        let answer = match (request.method.as_str(), action) {
            ("GET", "/languages") => self.speech.languages(),
            ("POST", "/fetch") => {
                self.speech.fetch(spoken()?)?;
                json!({})
            }
            ("POST", "/open") => {
                self.speech.open(spoken()?)?;
                json!({})
            }
            ("POST", "/close") => {
                self.speech.close();
                json!({})
            }
            ("POST", "/heard") => {
                let heard = self.speech.heard(&f32s(&request.body)?)?;
                json!({"speech": heard.speech, "quiet": heard.quiet})
            }
            ("POST", "/listen") => {
                let samples = f32s(&request.body)?;
                let expected = param(&request.query, "language")
                    .filter(|code| matches!(*code, "vi" | "en"))
                    .ok_or("Expected ?language=vi or ?language=en")?;
                json!({"text": self.speech.listen(&samples, spoken()?, expected)?})
            }
            _ => return Err("No such speech request".into()),
        };
        Ok((answer.to_string().into_bytes(), "application/json"))
    }

    /// Runs HighRes: class logits then boxes, what `keep` takes from those and
    /// every query's mask logits, and the provider that ran it. The logits are
    /// 276 MB, so `keep` reads them where the model left them.
    fn run_highres<T>(
        &self,
        input: &[f32],
        device: Device,
        keep: impl Fn(&[f32], &[f32]) -> Result<T, String>,
    ) -> Result<(Vec<f32>, T, &'static str), String> {
        if input.len() != 3 * HIGHRES_SIDE * HIGHRES_SIDE {
            return Err("HighRes input must be 1x3x1920x1920".into());
        }
        self.with_model(Kind::HighRes, device, |model| {
            let tensor =
                TensorRef::from_array_view(([1usize, 3, HIGHRES_SIDE, HIGHRES_SIDE], input))
                    .map_err(|e| e.to_string())?;
            let outputs = model
                .session
                .run_with_options(ort::inputs!["input" => tensor], &model.options)
                .map_err(|e| e.to_string())?;
            let read = |name: &str, len: usize| -> Result<&[f32], String> {
                let (_, data) = outputs[name]
                    .try_extract_tensor::<f32>()
                    .map_err(|e| e.to_string())?;
                if data.len() != len {
                    return Err(format!("HighRes output {name} has {} values", data.len()));
                }
                Ok(data)
            };
            let mut head = read("labels", HIGHRES_LABELS)?.to_vec();
            head.extend_from_slice(read("dets", HIGHRES_BOXES)?);
            let masks = read(
                "masks",
                HIGHRES_QUERIES * HIGHRES_MASK_SIDE * HIGHRES_MASK_SIDE,
            )?;
            let kept = keep(&head, masks)?;
            Ok((head, kept, model.provider))
        })
    }

    /// Runs HighRes and keeps its mask logits for [`Engine::highres_masks`].
    pub fn highres(
        &self,
        input: &[f32],
        device: Device,
    ) -> Result<(u64, Vec<f32>, &'static str), String> {
        let (head, masks, provider) =
            self.run_highres(input, device, |_, masks| Ok(masks.to_vec()))?;
        let id = {
            let mut next = lock(&self.next_id);
            *next += 1;
            *next
        };
        *lock(&self.masks) = Some(Masks { id, logits: masks });
        Ok((id, head, provider))
    }

    /// [`Engine::highres`] from the page's RGB bytes.
    pub fn highres_page(
        &self,
        rgb: &[u8],
        width: usize,
        height: usize,
        device: Device,
    ) -> Result<(u64, Vec<f32>, &'static str), String> {
        let input = highres::input::tensor(rgb, width, height, HIGHRES_SIDE)
            .ok_or("HighRes page must be width x height x 3 RGB bytes")?;
        self.highres(&input, device)
    }

    /// The page's finished layout from its RGB bytes, in the form of
    /// `Layout::encode`: the numbers as little-endian f64, then the mask
    /// bytes. Everything after the model runs here too, so no mask logits
    /// cross to Studio.
    pub fn highres_layout(
        &self,
        rgb: Vec<u8>,
        width: u32,
        height: u32,
        device: Device,
        rtl: bool,
    ) -> Result<(Vec<u8>, &'static str), String> {
        let input = highres::input::tensor(&rgb, width as usize, height as usize, HIGHRES_SIDE)
            .ok_or("HighRes page must be width x height x 3 RGB bytes")?;
        let (_, (plan, projected), provider) =
            self.run_highres(&input, device, |head, masks| {
                let (logits, boxes) = head.split_at(HIGHRES_LABELS);
                let plan = layout::plan(logits, boxes, width, height)?;
                let side = HIGHRES_MASK_SIDE * HIGHRES_MASK_SIDE;
                let projected = plan
                    .mask_queries()
                    .iter()
                    .map(|&query| {
                        let logits = &masks[query as usize * side..(query as usize + 1) * side];
                        let mask = layout::project_mask(logits, width, height, HIGHRES_MASK_SIDE);
                        (query, mask)
                    })
                    .collect();
                Ok((plan, projected))
            })?;
        let page = image::RgbImage::from_raw(width, height, rgb)
            .ok_or("HighRes page must be width x height x 3 RGB bytes")?;
        let (numbers, mask_bytes) = plan.finish(&projected, &page, rtl)?.encode();
        let mut body = Vec::with_capacity(numbers.len() * 8 + mask_bytes.len());
        for number in numbers {
            body.extend_from_slice(&number.to_le_bytes());
        }
        body.extend_from_slice(&mask_bytes);
        Ok((body, provider))
    }

    pub fn highres_masks(&self, id: u64, queries: &[u32]) -> Result<Vec<f32>, String> {
        let masks = lock(&self.masks);
        let Some(masks) = masks.as_ref().filter(|m| m.id == id) else {
            return Err("Those HighRes masks are no longer kept".into());
        };
        let side = HIGHRES_MASK_SIDE * HIGHRES_MASK_SIDE;
        let mut out = Vec::with_capacity(queries.len() * side);
        for &q in queries {
            let q = q as usize;
            if q >= HIGHRES_QUERIES {
                return Err("Invalid HighRes mask query".into());
            }
            out.extend_from_slice(&masks.logits[q * side..(q + 1) * side]);
        }
        Ok(out)
    }

    pub fn lama(
        &self,
        rgb_and_mask: &[f32],
        width: usize,
        height: usize,
        device: Device,
    ) -> Result<(Vec<f32>, &'static str), String> {
        if !(8..=LAMA_MAX_SIDE).contains(&width) || !(8..=LAMA_MAX_SIDE).contains(&height) {
            return Err("LaMa window size is out of range".into());
        }
        let area = width * height;
        if rgb_and_mask.len() != area * 4 {
            return Err("LaMa input must be RGB then mask, as f32".into());
        }
        let (rgb, hidden) = rgb_and_mask.split_at(area * 3);
        self.with_model(Kind::Lama, device, |model| {
            let image = TensorRef::from_array_view(([1usize, 3, height, width], rgb))
                .map_err(|e| e.to_string())?;
            let mask = TensorRef::from_array_view(([1usize, 1, height, width], hidden))
                .map_err(|e| e.to_string())?;
            let outputs = model
                .session
                .run_with_options(
                    ort::inputs!["image" => image, "mask" => mask],
                    &model.options,
                )
                .map_err(|e| e.to_string())?;
            let (_, data) = outputs["output"]
                .try_extract_tensor::<f32>()
                .map_err(|e| e.to_string())?;
            if data.len() != area * 3 {
                return Err("LaMa output size does not match".into());
            }
            // A card that stopped responding can report success and return no
            // picture. LaMa repeats the known pixels, so zeros are wrong where
            // they are not black.
            let shown = (0..area * 3).any(|i| hidden[i % area] < 0.5 && rgb[i] > 0.1);
            if data.iter().any(|v| !v.is_finite()) || (shown && data.iter().all(|&v| v == 0.0)) {
                return Err("LaMa returned no picture".into());
            }
            Ok((data.to_vec(), model.provider))
        })
    }

    fn cors(origin: &str) -> Vec<(&'static str, String)> {
        vec![
            ("Access-Control-Allow-Origin", origin.to_string()),
            ("Access-Control-Allow-Methods", "GET, POST".into()),
            ("Access-Control-Allow-Headers", "Content-Type".into()),
            (
                "Access-Control-Expose-Headers",
                "X-Engine-Id, X-Engine-Ms, X-Engine-Provider".into(),
            ),
            ("Access-Control-Max-Age", "600".into()),
            ("Cross-Origin-Resource-Policy", "cross-origin".into()),
            ("Vary", "Origin".into()),
            ("Cache-Control", "no-store".into()),
        ]
    }

    /// Answers one request from Studio. Never panics on bad input.
    pub fn handle(self: &Arc<Self>, request: Request) -> Response {
        // Only the app's own WebView reaches the engine, and that WebView only
        // navigates to Studio. A request without Origin therefore comes from
        // Studio; any other origin is refused.
        let Some(origin) = (match request.origin.as_deref() {
            None => Some(ALLOWED_ORIGINS[0]),
            Some(o) => ALLOWED_ORIGINS.iter().copied().find(|a| *a == o),
        }) else {
            return Response {
                status: 403,
                headers: vec![("Content-Type", "text/plain".into())],
                body: b"Forbidden".to_vec(),
            };
        };
        let mut headers = Self::cors(origin);
        let started = Instant::now();
        let result: Result<(Vec<u8>, &'static str), String> =
            match (request.method.as_str(), request.path.as_str()) {
                ("OPTIONS", _) => Ok((Vec::new(), "text/plain")),
                ("POST", "/cuda/install" | "/openvino/install") => {
                    let name = request
                        .path
                        .trim_start_matches('/')
                        .trim_end_matches("/install");
                    self.install_pack(name).map(|()| {
                        let index = Self::pack_index(name).unwrap_or(0);
                        (
                            self.pack_status(index).to_string().into_bytes(),
                            "application/json",
                        )
                    })
                }
                ("GET", "/status") => {
                    if param(&request.query, "prepare") != Some("0") {
                        self.prepare();
                    }
                    Ok((self.status().to_string().into_bytes(), "application/json"))
                }
                ("POST", "/highres" | "/highres/page") => {
                    let device = Device::parse(&request.query);
                    let run = if request.path == "/highres" {
                        f32s(&request.body).and_then(|input| self.highres(&input, device))
                    } else {
                        match (
                            size(&request.query, "width"),
                            size(&request.query, "height"),
                        ) {
                            (Some(w), Some(h)) => self.highres_page(&request.body, w, h, device),
                            _ => Err("Expected ?width= and ?height=".into()),
                        }
                    };
                    run.map(|(id, head, provider)| {
                        headers.push(("X-Engine-Id", id.to_string()));
                        headers.push(("X-Engine-Provider", provider.to_string()));
                        (bytes_of(&head), "application/octet-stream")
                    })
                }
                ("POST", "/highres/layout") => {
                    let rtl = param(&request.query, "rtl") != Some("0");
                    match (
                        size(&request.query, "width"),
                        size(&request.query, "height"),
                    ) {
                        (Some(w), Some(h)) if w <= u32::MAX as usize && h <= u32::MAX as usize => {
                            let device = Device::parse(&request.query);
                            self.highres_layout(request.body, w as u32, h as u32, device, rtl)
                                .map(|(body, provider)| {
                                    headers.push(("X-Engine-Provider", provider.to_string()));
                                    (body, "application/octet-stream")
                                })
                        }
                        _ => Err("Expected ?width= and ?height=".into()),
                    }
                }
                ("POST", "/highres/masks") => {
                    let id = param(&request.query, "id").and_then(|v| v.parse().ok());
                    let queries: Vec<u32> = request
                        .body
                        .as_chunks::<4>()
                        .0
                        .iter()
                        .map(|b| u32::from_le_bytes(*b))
                        .collect();
                    match id {
                        Some(id) if request.body.len().is_multiple_of(4) => self
                            .highres_masks(id, &queries)
                            .map(|masks| (bytes_of(&masks), "application/octet-stream")),
                        _ => Err("Expected ?id= and u32 queries".into()),
                    }
                }
                ("POST", "/lama") => {
                    match (
                        size(&request.query, "width"),
                        size(&request.query, "height"),
                    ) {
                        (Some(width), Some(height)) => f32s(&request.body)
                            .and_then(|input| {
                                self.lama(&input, width, height, Device::parse(&request.query))
                            })
                            .map(|(output, provider)| {
                                headers.push(("X-Engine-Provider", provider.to_string()));
                                (bytes_of(&output), "application/octet-stream")
                            }),
                        _ => Err("Expected ?width= and ?height=".into()),
                    }
                }
                ("POST", "/read/open") => {
                    self.prepare_reader();
                    Ok((b"{}".to_vec(), "application/json"))
                }
                ("POST", "/read/views" | "/read/crops") => {
                    self.handle_read(&request).map(|(body, kind, provider)| {
                        headers.push(("X-Engine-Provider", provider.to_string()));
                        (body, kind)
                    })
                }
                (_, path) if path == "/speech" || path.starts_with("/speech/") => {
                    self.handle_speech(&request)
                }
                _ => {
                    return Response {
                        status: 404,
                        headers,
                        body: b"Not found".to_vec(),
                    };
                }
            };
        headers.push(("X-Engine-Ms", ms(started)));
        match result {
            Ok((body, kind)) => {
                headers.push(("Content-Type", kind.to_string()));
                Response {
                    status: if request.method == "OPTIONS" {
                        204
                    } else {
                        200
                    },
                    headers,
                    body,
                }
            }
            Err(error) => {
                headers.push(("Content-Type", "text/plain; charset=utf-8".to_string()));
                Response {
                    status: 500,
                    headers,
                    body: error.into_bytes(),
                }
            }
        }
    }
}

#[derive(Clone, Copy)]
enum Kind {
    HighRes,
    Lama,
}

/// Where the app keeps the optional packs (`cuda/`, `openvino/`).
pub fn packs_dir(base: &Path) -> PathBuf {
    base.join("engine")
}

/// Where the app keeps the runtime and models: `<base>/engine/...`.
pub fn default_paths(base: &Path) -> (PathBuf, PathBuf) {
    let root = base.join("engine");
    (
        root.join("runtime").join("onnxruntime.dll"),
        root.join("models"),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(
        method: &str,
        path: &str,
        query: &str,
        origin: Option<&str>,
        body: Vec<u8>,
    ) -> Request {
        Request {
            method: method.into(),
            path: path.into(),
            query: query.into(),
            origin: origin.map(str::to_string),
            body,
        }
    }

    fn engine() -> Arc<Engine> {
        Engine::new(
            PathBuf::from("/nonexistent/onnxruntime.dll"),
            std::env::temp_dir(),
        )
    }

    #[test]
    fn other_origins_are_refused() {
        let e = engine();
        for origin in [
            Some("null"),
            Some("https://example.org"),
            Some("http://lilyzono.pages.dev"),
        ] {
            assert_eq!(
                e.handle(request("GET", "/status", "", origin, vec![]))
                    .status,
                403
            );
        }
    }

    #[test]
    fn checking_status_without_preparing_leaves_the_engine_idle() {
        let e = engine();
        let response = e.handle(request("GET", "/status", "prepare=0", None, vec![]));
        assert_eq!(response.status, 200);
        let body: Value = serde_json::from_slice(&response.body).unwrap();
        assert_eq!(body["state"]["phase"], "idle");
        assert!(body["lama"].is_null());
        assert!(matches!(e.phase(), Phase::Idle));
    }

    #[test]
    fn requests_without_origin_come_from_studio() {
        let r = engine().handle(request("OPTIONS", "/status", "", None, vec![]));
        assert_eq!(r.status, 204);
        assert!(
            r.headers
                .iter()
                .any(|(k, v)| *k == "Access-Control-Allow-Origin" && v == ALLOWED_ORIGINS[0])
        );
    }

    #[test]
    fn preflight_and_cors_headers() {
        let e = engine();
        let r = e.handle(request(
            "OPTIONS",
            "/highres",
            "",
            Some(ALLOWED_ORIGINS[0]),
            vec![],
        ));
        assert_eq!(r.status, 204);
        assert!(
            r.headers
                .iter()
                .any(|(k, v)| *k == "Access-Control-Allow-Origin" && v == ALLOWED_ORIGINS[0])
        );
        assert!(
            r.headers
                .iter()
                .any(|(k, _)| *k == "Cross-Origin-Resource-Policy")
        );
    }

    #[test]
    fn bad_input_is_an_error_not_a_panic() {
        let e = engine();
        let o = Some(ALLOWED_ORIGINS[0]);
        assert_eq!(
            e.handle(request("POST", "/highres", "", o, vec![0; 7]))
                .status,
            500
        );
        assert_eq!(
            e.handle(request("POST", "/highres", "", o, vec![0; 8]))
                .status,
            500
        );
        assert_eq!(
            e.handle(request(
                "POST",
                "/lama",
                "width=4&height=4",
                o,
                vec![0; 256]
            ))
            .status,
            500
        );
        assert_eq!(
            e.handle(request("POST", "/lama", "", o, vec![])).status,
            500
        );
        for query in ["", "width=4&height=4"] {
            let response = e.handle(request("POST", "/highres/page", query, o, vec![0; 47]));
            assert_eq!(response.status, 500);
        }
        assert_eq!(
            e.handle(request("POST", "/highres/masks", "id=1", o, vec![0; 4]))
                .status,
            500
        );
        assert_eq!(
            e.handle(request("GET", "/nothing", "", o, vec![])).status,
            404
        );
    }

    #[test]
    fn missing_runtime_reports_failure() {
        let e = engine();
        let o = Some(ALLOWED_ORIGINS[0]);
        assert_eq!(
            e.handle(request("GET", "/status", "", o, vec![])).status,
            200
        );
        for _ in 0..100 {
            if matches!(e.phase(), Phase::Failed(_)) {
                // Asked again at once, it does not repeat what just failed; later it does.
                e.prepare();
                assert!(matches!(e.phase(), Phase::Failed(_)));
                *lock(&e.failed_at) = Instant::now().checked_sub(RETRY_AFTER);
                e.prepare();
                let failed_again =
                    || lock(&e.failed_at).is_some_and(|at| at.elapsed() < RETRY_AFTER);
                while !failed_again() {
                    thread::sleep(Duration::from_millis(5));
                }
                return;
            }
            thread::sleep(std::time::Duration::from_millis(20));
        }
        panic!("expected a failed phase, got {:?}", e.phase());
    }

    #[test]
    fn a_download_is_reported_and_is_over_when_the_file_is_there() {
        use std::io::{Read, Write};
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/x.onnx", server.local_addr().unwrap());
        let (go, wait) = std::sync::mpsc::channel::<()>();
        thread::spawn(move || {
            let mut stream = server.accept().unwrap().0;
            let _ = stream.read(&mut [0; 1024]).unwrap();
            stream
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 3\r\n\r\nab")
                .unwrap();
            wait.recv().unwrap();
            stream.write_all(b"c").unwrap();
        });
        let dir = std::env::temp_dir().join(format!("lilyzono-download-{}", std::process::id()));
        let pinned = files::Pinned {
            name: "x.onnx",
            url: Box::leak(url.into_boxed_str()),
            sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
            bytes: 3,
        };
        let e = Engine::with_models(PathBuf::from("/nonexistent"), dir.clone(), pinned, pinned);
        e.set_phase(Phase::Loading);
        let asked = Arc::clone(&e);
        let path = thread::spawn(move || asked.model_path(&asked.pins[0]));
        let halfway = Phase::Downloading {
            file: "x.onnx",
            received: 2,
            total: 3,
        };
        for _ in 0..500 {
            if e.phase() == halfway {
                break;
            }
            thread::sleep(std::time::Duration::from_millis(10));
        }
        assert_eq!(e.phase(), halfway);
        go.send(()).unwrap();
        assert_eq!(path.join().unwrap().unwrap(), dir.join("x.onnx"));
        assert_eq!(e.phase(), Phase::Loading);
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// ONNX Runtime's environment can be made once per process, even after it was
    /// dropped. The app has one engine; the tests that open models share it here.
    fn share_environment(engine: &Engine) {
        static SHARED: Mutex<Option<Environment>> = Mutex::new(None);
        let mut shared = lock(&SHARED);
        if let Some(made) = &*shared {
            *lock(&engine.env) = Some(made.clone());
        } else {
            *shared = Some(engine.environment().unwrap());
        }
    }

    /// Needs LILYZONO_TEST_ORT, like tests/runtime.rs.
    #[test]
    fn a_model_that_failed_on_the_card_is_opened_again() {
        let Some(runtime) = std::env::var_os("LILYZONO_TEST_ORT") else {
            return;
        };
        let pinned = |name| files::Pinned {
            name,
            url: "not-a-url",
            sha256: "",
            bytes: 0,
        };
        let engine = Engine::with_models(
            runtime.into(),
            Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures"),
            pinned("highres-standin.onnx"),
            pinned("lama-standin.onnx"),
        );
        share_environment(&engine);
        // Stand-ins for the sessions of a card that was reset.
        for kind in [Kind::HighRes, Kind::Lama] {
            let mut model = engine.open(kind, Device::Cpu).unwrap();
            model.provider = "directml";
            *lock(&engine.models).slot(kind, Device::Gpu) = Some(model);
        }
        let mut runs = 0;
        let mut run = |works: usize| {
            runs = 0;
            engine.with_model(Kind::HighRes, Device::Gpu, |_| {
                runs += 1;
                if runs < works {
                    Err("887A0006".to_string())
                } else {
                    Ok(runs)
                }
            })
        };
        assert_eq!(run(2), Ok(2));
        assert!(lock(&engine.models).lama[Device::Gpu.index()].is_none());
        assert!(engine.status()["highres"].is_string());

        // The processor stands in for a while, then the card is tried again.
        let stand_in = |since: Option<Instant>| {
            let mut model = engine.open(Kind::HighRes, Device::Cpu).unwrap();
            model.provider = "stand-in";
            lock(&engine.models).highres[Device::Gpu.index()] = Some(model);
            *lock(&engine.card_lost) = since;
            engine
                .with_model(Kind::HighRes, Device::Gpu, |model| Ok(model.provider))
                .unwrap()
        };
        assert_eq!(stand_in(Some(Instant::now())), "stand-in");
        let opened = stand_in(Instant::now().checked_sub(RETRY_AFTER));
        assert_ne!(opened, "stand-in");
        assert_eq!(lock(&engine.card_lost).is_some(), !on_card(opened));
    }

    #[test]
    fn a_lama_that_could_not_be_downloaded_is_asked_for_again() {
        let Some(runtime) = std::env::var_os("LILYZONO_TEST_ORT") else {
            return;
        };
        let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
        let dir = std::env::temp_dir().join(format!("lilyzono-lama-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let bring = |name| fs::copy(fixtures.join(name), dir.join(name)).unwrap();
        let pinned = |name| files::Pinned {
            name,
            url: "not-a-url",
            sha256: "",
            bytes: 0,
        };
        bring("highres-standin.onnx");
        let engine = Engine::with_models(
            runtime.into(),
            dir.clone(),
            pinned("highres-standin.onnx"),
            pinned("lama-standin.onnx"),
        );
        share_environment(&engine);
        let prepared = || {
            engine.prepare();
            while engine.preparing.load(Ordering::Acquire) {
                // Once HighRes is there, Studio does not wait for LaMa again.
                assert!(lock(&engine.failed_at).is_none() || engine.phase() == Phase::Ready);
                thread::sleep(Duration::from_millis(5));
            }
            engine.status()["state"].clone()
        };
        assert_eq!(prepared(), json!({"phase": "ready", "retry": true}));
        bring("lama-standin.onnx");
        // Not at once, and then only until it is there.
        assert_eq!(prepared(), json!({"phase": "ready", "retry": true}));
        *lock(&engine.failed_at) = Instant::now().checked_sub(RETRY_AFTER);
        assert_eq!(prepared(), json!({"phase": "ready"}));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn status_does_not_wait_for_a_model() {
        let e = engine();
        let _loading = lock(&e.models);
        let (sender, receiver) = std::sync::mpsc::channel();
        let asked = Arc::clone(&e);
        thread::spawn(move || sender.send(asked.status()));
        let status = receiver.recv_timeout(std::time::Duration::from_secs(5));
        assert_eq!(status.expect("an answer")["highres"], Value::Null);
    }

    #[test]
    fn masks_are_served_by_query_from_the_last_run() {
        let e = engine();
        let side = HIGHRES_MASK_SIDE * HIGHRES_MASK_SIDE;
        let mut logits = vec![0.0; HIGHRES_QUERIES * side];
        logits[2 * side] = 2.0;
        logits[5 * side + 1] = 5.0;
        *lock(&e.masks) = Some(Masks { id: 7, logits });
        let out = e.highres_masks(7, &[5, 2]).unwrap();
        assert_eq!(out.len(), 2 * side);
        assert_eq!((out[1], out[side]), (5.0, 2.0));
        assert!(e.highres_masks(6, &[1]).is_err());
        assert!(e.highres_masks(7, &[300]).is_err());
    }

    #[test]
    fn pack_states_are_reported() {
        let o = Some(ALLOWED_ORIGINS[0]);
        let plain = engine();
        assert_eq!(plain.status()["cuda"], Value::Null);
        assert_eq!(plain.status()["openvino"], Value::Null);
        let refused = plain.handle(request("POST", "/openvino/install", "", o, vec![]));
        assert_eq!(refused.status, 500);
        let dir = std::env::temp_dir().join(format!("lilyzono-packs-{}", std::process::id()));
        let e = Engine::with_packs("/nonexistent".into(), "/nonexistent".into(), dir.clone());
        let status = e.status();
        assert_eq!(status["cuda"]["bytes"], packs::CUDA.total_bytes());
        assert_eq!(status["openvino"]["state"], "absent");
        assert_eq!(status["openvino"]["bytes"], packs::OPENVINO.total_bytes());
        assert!(status["openvino"].get("driver").is_none());
        assert_eq!(e.runtime(), Path::new("/nonexistent"));
        if !packs::driver_present() {
            assert_eq!(status["cuda"]["state"], "absent");
            let refused = e.handle(request("POST", "/cuda/install", "", o, vec![]));
            assert_eq!(refused.status, 500);
            assert!(!dir.exists(), "nothing is downloaded without a driver");
        }
    }

    #[test]
    fn f32_round_trip() {
        let values = [1.5f32, -2.0, f32::MAX];
        assert_eq!(f32s(&bytes_of(&values)).unwrap(), values);
        assert!(f32s(&[0, 0, 0]).is_err());
    }
}
