//! Speech for LilyDive: what the user says as text, and answers read aloud.
//!
//! Both are optional downloads. Sound stays in memory: it is never written to
//! disk and never leaves the computer.

mod listen;
mod mel;
mod say;
mod voice;

use crate::{Install, cpu_threads, files, lock};
use listen::{Shape, Vocabulary};
use ort::{
    environment::Environment,
    ep,
    session::{Session, builder::GraphOptimizationLevel},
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

const MAX_TEXT: usize = 8_000;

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

/// Supertonic 3 with its voice F1.
const VOICE: [files::Pinned; 6] = [
    pinned(
        "supertonic-duration.onnx",
        "https://huggingface.co/Supertone/supertonic-3/resolve/3cadd1ee6394adea1bd021217a0e650ede09a323/onnx/duration_predictor.onnx",
        "c3eb91414d5ff8a7a239b7fe9e34e7e2bf8a8140d8375ffb14718b1c639325db",
        3_700_147,
    ),
    pinned(
        "supertonic-text.onnx",
        "https://huggingface.co/Supertone/supertonic-3/resolve/3cadd1ee6394adea1bd021217a0e650ede09a323/onnx/text_encoder.onnx",
        "c7befd5ea8c3119769e8a6c1486c4edc6a3bc8365c67621c881bbb774b9902ff",
        36_416_150,
    ),
    pinned(
        "supertonic-estimator.onnx",
        "https://huggingface.co/Supertone/supertonic-3/resolve/3cadd1ee6394adea1bd021217a0e650ede09a323/onnx/vector_estimator.onnx",
        "883ac868ea0275ef0e991524dc64f16b3c0376efd7c320af6b53f5b780d7c61c",
        256_534_781,
    ),
    pinned(
        "supertonic-vocoder.onnx",
        "https://huggingface.co/Supertone/supertonic-3/resolve/3cadd1ee6394adea1bd021217a0e650ede09a323/onnx/vocoder.onnx",
        "085de76dd8e8d5836d6ca66826601f615939218f90e519f70ee8a36ed2a4c4ba",
        101_424_195,
    ),
    pinned(
        "supertonic-characters.json",
        "https://huggingface.co/Supertone/supertonic-3/resolve/3cadd1ee6394adea1bd021217a0e650ede09a323/onnx/unicode_indexer.json",
        "9bf7346e43883a81f8645c81224f786d43c5b57f3641f6e7671a7d6c493cb24f",
        277_676,
    ),
    pinned(
        "supertonic-voice.json",
        "https://huggingface.co/Supertone/supertonic-3/resolve/3cadd1ee6394adea1bd021217a0e650ede09a323/voice_styles/F1.json",
        "bbdec6ee00231c2c742ad05483df5334cab3b52fda3ba38e6a07059c4563dbc2",
        292_046,
    ),
];

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Part {
    Listen,
    Say,
}

struct Listener {
    shape: Shape,
    gpu: bool,
    encoder: Session,
    decoder: Session,
    vocabulary: Vocabulary,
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
    installs: [Mutex<Install>; 2],
    /// Open only from the press of the button until the text is there: the
    /// model takes 0.3 to 0.6 GB. The voice is opened for each answer.
    listener: Mutex<Option<Listener>>,
    /// 2 MB, so it stays.
    detector: Mutex<Option<Session>>,
    /// The graphics card could not run [`LARGE`]. Tried again after a restart:
    /// it may only have been short of memory.
    gpu_failed: AtomicBool,
    /// Held while the voice is open, so that only one is.
    saying: Mutex<()>,
    /// Counts the texts to say; only the latest one is wanted.
    said: AtomicU64,
}

impl Speech {
    pub fn new(models_dir: &Path) -> Speech {
        Speech {
            dir: models_dir.join("speech"),
            installs: Default::default(),
            listener: Mutex::new(None),
            detector: Mutex::new(None),
            gpu_failed: AtomicBool::new(false),
            saying: Mutex::new(()),
            said: AtomicU64::new(0),
        }
    }

    fn large(&self, provider: &str) -> bool {
        matches!(provider, "cuda" | "directml") && !self.gpu_failed.load(SeqCst)
    }

    fn whisper(&self, provider: &str) -> &'static Whisper {
        if self.large(provider) { &LARGE } else { &SMALL }
    }

    fn files(&self, part: Part, provider: &str) -> &'static [files::Pinned] {
        match part {
            Part::Listen => &self.whisper(provider).files,
            Part::Say => &VOICE,
        }
    }

    /// Each file was checked against its hash when it was downloaded.
    fn installed(&self, files: &[files::Pinned]) -> bool {
        files.iter().all(|file| {
            fs::metadata(self.dir.join(file.name)).is_ok_and(|found| found.len() == file.bytes)
        })
    }

    /// absent, downloading (done), ready or failed (error), and the size of the download.
    pub fn status(&self, provider: &str) -> Value {
        let describe = |part: Part| {
            let files = self.files(part, provider);
            let bytes: u64 = files.iter().map(|file| file.bytes).sum();
            match lock(&self.installs[part as usize]).clone() {
                Install::Running { done, .. } => {
                    json!({"state": "downloading", "bytes": bytes, "done": done})
                }
                _ if self.installed(files) => json!({"state": "ready", "bytes": bytes}),
                Install::Failed(error) => {
                    json!({"state": "failed", "bytes": bytes, "error": error})
                }
                Install::Idle | Install::Done => json!({"state": "absent", "bytes": bytes}),
            }
        };
        json!({"listen": describe(Part::Listen), "say": describe(Part::Say)})
    }

    /// Downloads what `part` needs in the background.
    pub fn install(self: &Arc<Self>, part: Part, provider: &str) {
        let files = self.files(part, provider);
        let total = files.iter().map(|file| file.bytes).sum();
        {
            let mut install = lock(&self.installs[part as usize]);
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
                    *lock(&speech.installs[part as usize]) = Install::Running {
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
            *lock(&speech.installs[part as usize]) = match result {
                Ok(()) => Install::Done,
                Err(error) => Install::Failed(error),
            };
        });
    }

    fn session(&self, env: &Environment, name: &str, gpu: Option<&str>) -> Result<Session, String> {
        let error = |e: ort::Error| e.to_string();
        let builder = Session::builder(env)
            .map_err(error)?
            .with_optimization_level(GraphOptimizationLevel::Level3)
            .map_err(|e| e.to_string())?;
        let mut builder = match gpu {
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
        };
        builder.commit_from_file(self.dir.join(name)).map_err(error)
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
        Ok(Listener {
            shape: whisper.shape,
            gpu: gpu.is_some(),
            encoder: self
                .session(&runtime.env, encoder.name, gpu)
                .map_err(|error| self.without_gpu(gpu.is_some(), error))?,
            // Always on the CPU: on DirectML the decoder writes nonsense after
            // the first token, in the q4f16 and the q4 export alike.
            decoder: self.session(&runtime.env, decoder.name, None)?,
            vocabulary: Vocabulary::parse(&self.read(vocabulary)?)?,
        })
    }

    /// Notes that the graphics card cannot do it, so the small model is offered instead.
    fn without_gpu(&self, gpu: bool, error: String) -> String {
        if gpu {
            self.gpu_failed.store(true, SeqCst);
        }
        error
    }

    /// Loads the model while the user is still speaking.
    pub fn open(&self, runtime: &Runtime) -> Result<(), String> {
        let mut listener = lock(&self.listener);
        if listener.is_none() {
            *listener = Some(self.open_listener(runtime)?);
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
            *slot = Some(self.session(&runtime.env, DETECTOR.name, None)?);
        }
        voice::detect(slot.as_mut().expect("opened above"), samples)
    }

    /// Text of mono samples at [`mel::RATE`]; none when nobody spoke.
    /// Without samples it only frees the model.
    pub fn listen(&self, runtime: &Runtime, samples: &[f32]) -> Result<Option<String>, String> {
        let mut slot = lock(&self.listener);
        let open = slot.take();
        let samples = &samples[..samples.len().min(mel::MAX_SAMPLES)];
        if samples.is_empty() || !self.heard(runtime, samples)?.speech {
            return Ok(None);
        }
        let mut listener = match open {
            Some(listener) => listener,
            None => self.open_listener(runtime)?,
        };
        let encode = |listener: &mut Listener| {
            listen::encode(&mut listener.encoder, listener.shape, samples)
                .map_err(|error| self.without_gpu(listener.gpu, error))
        };
        let heard = match encode(&mut listener) {
            Err(_) if listener.gpu && self.installed(&SMALL.files) => {
                listener = self.open_listener(runtime)?;
                encode(&mut listener)?
            }
            heard => heard?,
        };
        let text = listen::transcribe(
            &mut listener.decoder,
            listener.shape,
            &listener.vocabulary,
            &heard,
            samples.len(),
        )?;
        Ok(text.chars().any(char::is_alphanumeric).then_some(text))
    }

    /// Mono samples at [`say::RATE`]. A later text takes the place of this one,
    /// which then ends without a sound; an empty text only stops it.
    pub fn say(&self, runtime: &Runtime, text: &str, language: &str) -> Result<Vec<f32>, String> {
        if text.len() > MAX_TEXT || !matches!(language, "vi" | "en") {
            return Err("Expected up to 8000 bytes of Vietnamese or English".into());
        }
        if !self.installed(&VOICE) {
            return Err("The voice is not downloaded".into());
        }
        let turn = self.said.fetch_add(1, SeqCst) + 1;
        let wanted = || self.said.load(SeqCst) == turn;
        let _one = lock(&self.saying);
        if text.is_empty() || !wanted() {
            return Ok(Vec::new());
        }
        let [
            duration,
            text_encoder,
            estimator,
            vocoder,
            characters,
            style,
        ] = &VOICE;
        let session = |file: &files::Pinned| self.session(&runtime.env, file.name, None);
        let mut sessions = say::Sessions {
            duration: session(duration)?,
            text: session(text_encoder)?,
            estimator: session(estimator)?,
            vocoder: session(vocoder)?,
        };
        let voice = say::Voice::parse(&self.read(characters)?, &self.read(style)?)?;
        say::say(&mut sessions, &voice, text, language, &wanted)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_file_is_pinned_and_the_size_is_told() {
        let speech = Speech::new(Path::new("/nonexistent"));
        for provider in ["directml", "cpu"] {
            let status = speech.status(provider);
            assert_eq!(status["listen"]["state"], "absent");
            assert_eq!(status["say"]["bytes"], 398_644_995);
        }
        assert_eq!(speech.status("cuda")["listen"]["bytes"], 566_758_675);
        assert_eq!(speech.status("openvino")["listen"]["bytes"], 252_356_552);
        for file in LARGE.files.iter().chain(&SMALL.files).chain(&VOICE) {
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
