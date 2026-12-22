//! Speech for LilyDive: what the user says as text.
//!
//! The models are an optional download. Sound stays in memory: it is never
//! written to disk and never leaves the computer.

mod graph;
mod listen;
mod mel;
mod voice;

use crate::{Install, cpu_threads, files, lock};
use listen::{Shape, Vocabulary};
use ort::{
    environment::Environment,
    ep,
    session::{
        RunOptions, Session,
        builder::{GraphOptimizationLevel, SessionBuilder},
    },
};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering::SeqCst},
    },
    thread,
};

const fn pinned(
    name: &'static str,
    url: &'static str,
    sha256: &'static str,
    bytes: u64,
) -> files::Pinned {
    files::Pinned {
        name,
        url,
        sha256,
        bytes,
    }
}

const VOCABULARY: files::Pinned = pinned(
    "whisper-vocab.json",
    "https://huggingface.co/onnx-community/whisper-large-v3-turbo/resolve/360ebcde2559d60bb474678be3c1de9ef347d01a/vocab.json",
    "e2aa043ef015641d363d8288e7c241c85e36a5c761fb303598e0710233344387",
    1_036_558,
);

const DETECTOR: files::Pinned = pinned(
    "silero-vad.onnx",
    "https://huggingface.co/onnx-community/silero-vad/resolve/e71cae966052b992a7eca6b17738916ce0eca4ec/onnx/model.onnx",
    "a4a068cd6cf1ea8355b84327595838ca748ec29a25bc91fc82e6c299ccdc5808",
    2_243_022,
);

struct Whisper {
    shape: Shape,
    /// Encoder, decoder, vocabulary, voice detector.
    files: [files::Pinned; 4],
}

/// Whisper large-v3-turbo. On 25 recordings of Vietnamese it got 11% of the
/// words wrong against 24% for [`SMALL`], but its encoder takes 9 s on the CPU
/// of an i7-13650HX and 0.3 s on its RTX 4060.
const LARGE: Whisper = Whisper {
    shape: listen::TURBO,
    files: [
        pinned(
            "whisper-turbo-encoder.onnx",
            "https://huggingface.co/onnx-community/whisper-large-v3-turbo/resolve/360ebcde2559d60bb474678be3c1de9ef347d01a/onnx/encoder_model_q4f16.onnx",
            "aafd3383f1aa372db0825a885730ebbbae7e34871ec0460428663c69641a63d0",
            369_974_078,
        ),
        pinned(
            "whisper-turbo-decoder.onnx",
            "https://huggingface.co/onnx-community/whisper-large-v3-turbo/resolve/360ebcde2559d60bb474678be3c1de9ef347d01a/onnx/decoder_model_merged_q4f16.onnx",
            "45981cdd958a4c8e1447839850d2e6e27e30974ccbe31b4a1e5ebe9ad8965a5f",
            193_505_017,
        ),
        VOCABULARY,
        DETECTOR,
    ],
};

/// Whisper small, for computers whose graphics card cannot run [`LARGE`].
const SMALL: Whisper = Whisper {
    shape: listen::SMALL,
    files: [
        pinned(
            "whisper-small-encoder.onnx",
            "https://huggingface.co/onnx-community/whisper-small/resolve/36050c46d777d46dc4b5f43f6d90574fc38f8732/onnx/encoder_model_int8.onnx",
            "2601c9eb2d345c5916d4576d36f663a7c96589740fb2273828c48c3fc2c7db75",
            92_326_127,
        ),
        pinned(
            "whisper-small-decoder.onnx",
            "https://huggingface.co/onnx-community/whisper-small/resolve/36050c46d777d46dc4b5f43f6d90574fc38f8732/onnx/decoder_model_merged_int8.onnx",
            "ec07c3cbb64172c39791e26ee870a65ac22b458c36722bfe2776b3dbf741e0c9",
            156_750_845,
        ),
        VOCABULARY,
        DETECTOR,
    ],
};

struct Listener {
    shape: Shape,
    gpu: bool,
    encoder: Session,
    decoder: Session,
    vocabulary: Vocabulary,
    /// The recording before and its words, as tokens. The next one begins with
    /// them when the user is still speaking.
    before: (Vec<f32>, Vec<usize>),
}

/// What the engine found out about this computer when it prepared.
#[derive(Clone)]
pub(crate) struct Runtime {
    pub env: Environment,
    /// Provider that runs the page models: "cuda", "directml", "openvino" or "cpu".
    pub provider: &'static str,
}

pub(crate) struct Speech {
    dir: PathBuf,
    install: Mutex<Install>,
    /// Open while the microphone is on, so that it need not load for every
    /// sentence. It takes 0.3 to 0.6 GB.
    listener: Mutex<Option<Listener>>,
    /// Counts the recordings. A newer one ends the work on those before.
    newest: AtomicU64,
    /// Ends the first and longest part of that work, which cannot look at `newest`.
    encoding: Mutex<Option<Arc<RunOptions>>>,
    /// 2 MB, so it stays.
    detector: Mutex<Option<voice::Detector>>,
    /// The graphics card could not run [`LARGE`]. Tried again after a restart:
    /// it may only have been short of memory.
    gpu_failed: AtomicBool,
}

impl Speech {
    pub fn new(models_dir: &Path) -> Speech {
        Speech {
            dir: models_dir.join("speech"),
            install: Mutex::new(Install::Idle),
            listener: Mutex::new(None),
            newest: AtomicU64::new(0),
            encoding: Mutex::new(None),
            detector: Mutex::new(None),
            gpu_failed: AtomicBool::new(false),
        }
    }

    fn large(&self, provider: &str) -> bool {
        matches!(provider, "cuda" | "directml") && !self.gpu_failed.load(SeqCst)
    }

    fn whisper(&self, provider: &str) -> &'static Whisper {
        if self.large(provider) { &LARGE } else { &SMALL }
    }

    /// Each file was checked against its hash when it was downloaded.
    fn installed(&self, files: &[files::Pinned]) -> bool {
        files.iter().all(|file| {
            fs::metadata(self.dir.join(file.name)).is_ok_and(|found| found.len() == file.bytes)
        })
    }

    /// absent, downloading (done), ready or failed (error), and the size of the download.
    pub fn status(&self, provider: &str) -> Value {
        let files = &self.whisper(provider).files;
        let bytes: u64 = files.iter().map(|file| file.bytes).sum();
        match lock(&self.install).clone() {
            Install::Running { done, .. } => {
                json!({"state": "downloading", "bytes": bytes, "done": done})
            }
            _ if self.installed(files) => json!({"state": "ready", "bytes": bytes}),
            Install::Failed(error) => json!({"state": "failed", "bytes": bytes, "error": error}),
            Install::Idle | Install::Done => json!({"state": "absent", "bytes": bytes}),
        }
    }

    /// Downloads the models in the background.
    pub fn install(self: &Arc<Self>, provider: &str) {
        let files = &self.whisper(provider).files;
        let total = files.iter().map(|file| file.bytes).sum();
        {
            let mut install = lock(&self.install);
            if matches!(*install, Install::Running { .. }) {
                return;
            }
            *install = Install::Running { done: 0, total };
        }
        let speech = Arc::clone(self);
        thread::spawn(move || {
            let mut before = 0;
            let mut result = Ok(());
            for file in files {
                result = files::ensure(&speech.dir, file, |received, _| {
                    *lock(&speech.install) = Install::Running {
                        done: before + received,
                        total,
                    };
                })
                .map(drop);
                if result.is_err() {
                    break;
                }
                before += file.bytes;
            }
            *lock(&speech.install) = match result {
                Ok(()) => Install::Done,
                Err(error) => Install::Failed(error),
            };
        });
    }

    fn builder(env: &Environment, gpu: Option<&str>) -> Result<SessionBuilder, String> {
        let error = |e: ort::Error| e.to_string();
        let builder = Session::builder(env)
            .map_err(error)?
            .with_optimization_level(GraphOptimizationLevel::Level3)
            .map_err(|e| e.to_string())?;
        Ok(match gpu {
            Some("cuda") => builder
                .with_execution_providers([ep::CUDA::default().build().error_on_failure()])
                .map_err(|e| e.to_string())?,
            Some(_) => builder
                .with_memory_pattern(false)
                .map_err(|e| e.to_string())?
                .with_execution_providers([ep::DirectML::default()
                    .with_performance_preference(
                        ep::directml::PerformancePreference::HighPerformance,
                    )
                    .with_device_filter(ep::directml::DeviceFilter::Gpu)
                    .build()
                    .error_on_failure()])
                .map_err(|e| e.to_string())?,
            None => builder
                .with_intra_threads(cpu_threads())
                .map_err(|e| e.to_string())?,
        })
    }

    fn session(&self, env: &Environment, name: &str, gpu: Option<&str>) -> Result<Session, String> {
        Self::builder(env, gpu)?
            .commit_from_file(self.dir.join(name))
            .map_err(|e| e.to_string())
    }

    fn read(&self, file: &files::Pinned) -> Result<Vec<u8>, String> {
        fs::read(self.dir.join(file.name)).map_err(|e| format!("{}: {e}", file.name))
    }

    /// Falls back to the small model, if it is there, when the graphics card fails.
    fn open_listener(&self, runtime: &Runtime) -> Result<Listener, String> {
        let large = self.large(runtime.provider);
        self.open_whisper(runtime).or_else(|error| {
            if large && !self.large(runtime.provider) && self.installed(&SMALL.files) {
                return self.open_whisper(runtime);
            }
            Err(error)
        })
    }

    fn open_whisper(&self, runtime: &Runtime) -> Result<Listener, String> {
        let whisper = self.whisper(runtime.provider);
        if !self.installed(&whisper.files) {
            return Err("The speech model is not downloaded".into());
        }
        let [encoder, decoder, vocabulary, _] = &whisper.files;
        let gpu = self.large(runtime.provider).then_some(runtime.provider);
        let (encoder, decoder) =
            graph::arrange(&self.read(encoder)?, &self.read(decoder)?, whisper.shape)?;
        Ok(Listener {
            shape: whisper.shape,
            gpu: gpu.is_some(),
            encoder: Self::builder(&runtime.env, gpu)
                .and_then(|mut builder| {
                    builder
                        .commit_from_memory(&encoder)
                        .map_err(|e| e.to_string())
                })
                .map_err(|error| self.without_gpu(gpu.is_some(), error))?,
            // Always on the CPU: on DirectML the decoder writes nonsense after
            // the first token, in the q4f16 and the q4 export alike.
            decoder: Self::builder(&runtime.env, None)?
                .commit_from_memory(&decoder)
                .map_err(|e| e.to_string())?,
            vocabulary: Vocabulary::parse(&self.read(vocabulary)?)?,
            before: Default::default(),
        })
    }

    /// Notes that the graphics card cannot do it, so the small model is offered instead.
    fn without_gpu(&self, gpu: bool, error: String) -> String {
        if gpu {
            self.gpu_failed.store(true, SeqCst);
        }
        error
    }

    /// Loads the model before the user speaks.
    pub fn open(&self, runtime: &Runtime) -> Result<(), String> {
        let mut listener = lock(&self.listener);
        if listener.is_none() {
            let mut opened = self.open_listener(runtime)?;
            // The first run on a graphics card takes three times as long as the
            // ones after it. An error comes again with the first recording.
            let _ = self.encode(&mut opened, &[0.0; mel::RATE], &|| false);
            *listener = Some(opened);
        }
        Ok(())
    }

    /// Whether anyone spoke in these samples so far, and for how long they have been quiet.
    pub fn heard(&self, runtime: &Runtime, samples: &[f32]) -> Result<voice::Heard, String> {
        if !self.installed(&[DETECTOR]) {
            return Err("The speech model is not downloaded".into());
        }
        let mut slot = lock(&self.detector);
        if slot.is_none() {
            let session = self.session(&runtime.env, DETECTOR.name, None)?;
            *slot = Some(voice::Detector::new(session));
        }
        slot.as_mut().expect("opened above").hear(samples)
    }

    /// What the recording holds, or an error soon after it is `late`.
    fn encode(
        &self,
        listener: &mut Listener,
        samples: &[f32],
        late: &dyn Fn() -> bool,
    ) -> Result<listen::Heard, String> {
        let options = Arc::new(RunOptions::new().map_err(|e| e.to_string())?);
        *lock(&self.encoding) = Some(Arc::clone(&options));
        // A newer recording that came before the line above found nothing to end.
        let heard = if late() {
            Err("There is a newer recording".into())
        } else {
            listen::encode(&mut listener.encoder, listener.shape, samples, &options)
        };
        *lock(&self.encoding) = None;
        heard
    }

    /// Recognizes the beginning of a recording while the user still speaks, so
    /// that [`Self::listen`] takes less time for all of it. Only with [`LARGE`]:
    /// the numbers of the small decoder, and so its words, depend a little on
    /// how many tokens it reads at once.
    pub fn draft(&self, runtime: &Runtime, samples: &[f32]) -> Result<(), String> {
        if self.large(runtime.provider) && !samples.is_empty() {
            self.listen(runtime, samples)?;
        }
        Ok(())
    }

    /// Text of mono samples at [`mel::RATE`]; none when nobody spoke, or when
    /// a newer recording came meanwhile.
    /// The model stays open for the next recording; without samples it is freed.
    pub fn listen(&self, runtime: &Runtime, samples: &[f32]) -> Result<Option<String>, String> {
        let turn = self.newest.fetch_add(1, SeqCst) + 1;
        let late = || self.newest.load(SeqCst) != turn;
        if let Some(older) = lock(&self.encoding).as_ref() {
            let _ = older.terminate();
        }
        let mut slot = lock(&self.listener);
        let samples = &samples[..samples.len().min(mel::MAX_SAMPLES)];
        if samples.is_empty() {
            *slot = None;
            if let Some(detector) = lock(&self.detector).as_mut() {
                detector.forget();
            }
            return Ok(None);
        }
        if late() {
            return Ok(None);
        }
        if !self.heard(runtime, samples)?.speech {
            return Ok(None);
        }
        // Back in its place only when all went well.
        let mut listener = match slot.take() {
            Some(listener) => listener,
            None => self.open_listener(runtime)?,
        };
        let mut heard = self.encode(&mut listener, samples, &late);
        if heard.is_err() && late() {
            *slot = Some(listener);
            return Ok(None);
        }
        if let Err(error) = heard {
            let error = self.without_gpu(listener.gpu, error);
            if !listener.gpu || !self.installed(&SMALL.files) {
                return Err(error);
            }
            listener = self.open_listener(runtime)?;
            heard = self.encode(&mut listener, samples, &late);
        }
        let heard = heard?;
        let (sound, draft) = std::mem::take(&mut listener.before);
        let draft = if listener.gpu && samples.starts_with(&sound) {
            draft
        } else {
            Vec::new()
        };
        let words = listen::transcribe(
            &mut listener.decoder,
            listener.shape,
            &heard,
            samples.len(),
            &draft,
            &late,
        )?;
        let text = listener.vocabulary.text(&words);
        listener.before = (samples.to_vec(), words);
        *slot = Some(listener);
        if late() {
            return Ok(None);
        }
        Ok(text.chars().any(char::is_alphanumeric).then_some(text))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_file_is_pinned_and_the_size_is_told() {
        let speech = Speech::new(Path::new("/nonexistent"));
        assert_eq!(speech.status("cpu")["state"], "absent");
        assert_eq!(speech.status("cuda")["bytes"], 566_758_675);
        assert_eq!(speech.status("openvino")["bytes"], 252_356_552);
        for file in LARGE.files.iter().chain(&SMALL.files) {
            assert_eq!(file.sha256.len(), 64);
            assert!(file.url.starts_with("https://huggingface.co/"));
        }
    }

    #[test]
    fn a_graphics_card_that_failed_is_not_tried_again() {
        let speech = Speech::new(Path::new("/nonexistent"));
        assert!(speech.large("directml"));
        assert_eq!(speech.without_gpu(false, "a".into()), "a");
        assert!(speech.large("directml"));
        speech.without_gpu(true, "no memory".into());
        assert!(!speech.large("directml"));
    }
}
